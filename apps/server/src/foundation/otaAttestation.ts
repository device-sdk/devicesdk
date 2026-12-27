import { type BundleWithDsseEnvelope, bundleFromJSON } from "@sigstore/bundle";
import { X509Certificate } from "@sigstore/core";
import { getTrustedRoot } from "@sigstore/tuf";
import { toSignedEntity, toTrustMaterial, Verifier } from "@sigstore/verify";

/**
 * GitHub attestation gate for OTA signing (plans/017 P2).
 *
 * Fail closed: the image digest must carry a build provenance attestation
 * issued to the release workflow on `refs/heads/main`; a generic attestation
 * from another workflow or ref in the repo is not enough. This is what
 * `gh attestation verify` checks, done in-process because the Docker image has
 * no `gh` and self-hosters should not need a GitHub login.
 *
 * DEVICESDK_OTA_ATTESTATION_CMD replaces the check with a command, and only
 * when NODE_ENV=test. It is a test seam, NOT a production bypass.
 */

export class AttestationError extends Error {
	readonly code: "attestation_unavailable" | "attestation_failed";

	constructor(
		code: "attestation_unavailable" | "attestation_failed",
		message: string,
	) {
		super(message);
		this.name = "AttestationError";
		this.code = code;
	}
}

export interface AttestationInput {
	repo: string;
	/** Each family has its own release workflow. */
	family?: "esp32" | "pico";
	sha256: string;
	/** Where the Sigstore trust root is cached. Must not be world-writable. */
	cacheDir: string;
}

type TrustedRoot = Parameters<typeof toTrustMaterial>[0];

const DEFAULT_TIMEOUT_MS = 60_000;
const ACTIONS_ISSUER = "https://token.actions.githubusercontent.com";
const PROVENANCE = "https://slsa.dev/provenance/v1";
/** Fulcio certificate extensions with the repository and ref that ran the build. */
const OID_SOURCE_REPO = "1.3.6.1.4.1.57264.1.12";
const OID_SOURCE_REF = "1.3.6.1.4.1.57264.1.14";
const SOURCE_REF = "refs/heads/main";

/** Exported for the artifact validator, which pins these in production mode. */
export function attestationPolicy(
	repo: string,
	family: "esp32" | "pico" = "esp32",
) {
	return {
		signer: `https://github.com/${repo}/.github/workflows/firmware-${family}.yml@${SOURCE_REF}`,
		issuer: ACTIONS_ISSUER,
		sourceRepo: `https://github.com/${repo}`,
		sourceRef: SOURCE_REF,
	};
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function certificateExtension(
	certificate: X509Certificate,
	oid: string,
): string | undefined {
	// extnValue is an OCTET STRING wrapping one DER UTF8String.
	return certificate.extension(oid)?.valueObj.subs[0]?.value.toString("utf-8");
}

/** Throws unless `json` proves that the release workflow built `sha256`. */
export function verifyProvenanceBundle(
	json: unknown,
	trustedRoot: TrustedRoot,
	input: Pick<AttestationInput, "repo" | "family" | "sha256">,
): void {
	const policy = attestationPolicy(input.repo, input.family);
	const bundle = bundleFromJSON(json);
	if (
		bundle.content.$case !== "dsseEnvelope" ||
		bundle.verificationMaterial.content.$case !== "certificate"
	) {
		throw new Error("not a certificate-signed attestation");
	}
	new Verifier(toTrustMaterial(trustedRoot)).verify(
		toSignedEntity(bundle as BundleWithDsseEnvelope),
		{
			// The library matches this as a pattern, so anchor and escape it.
			subjectAlternativeName: `^${escapeRegExp(policy.signer)}$`,
			extensions: { issuer: policy.issuer },
		},
	);
	const certificate = X509Certificate.parse(
		Buffer.from(bundle.verificationMaterial.content.certificate.rawBytes),
	);
	if (
		certificateExtension(certificate, OID_SOURCE_REPO) !== policy.sourceRepo ||
		certificateExtension(certificate, OID_SOURCE_REF) !== policy.sourceRef
	) {
		throw new Error("built from another repository or ref");
	}
	const statement = JSON.parse(
		bundle.content.dsseEnvelope.payload.toString("utf-8"),
	) as {
		predicateType?: string;
		subject?: { digest?: { sha256?: string } }[];
	};
	if (statement.predicateType !== PROVENANCE) {
		throw new Error(`unexpected predicate ${statement.predicateType}`);
	}
	if (!statement.subject?.some((s) => s.digest?.sha256 === input.sha256)) {
		throw new Error("the attestation covers a different file");
	}
}

async function runTestVerifier(command: string): Promise<boolean> {
	const timeoutMs =
		Number(process.env.DEVICESDK_OTA_ATTESTATION_TIMEOUT_MS) ||
		DEFAULT_TIMEOUT_MS;
	const proc = Bun.spawn([command], { stdout: "ignore", stderr: "ignore" });
	const timer = setTimeout(() => proc.kill("SIGKILL"), timeoutMs);
	const exit = await proc.exited;
	clearTimeout(timer);
	return exit === 0;
}

async function withTimeout<T>(work: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() => reject(new Error("timed out")),
			DEFAULT_TIMEOUT_MS,
		);
	});
	try {
		return await Promise.race([work, timeout]);
	} finally {
		clearTimeout(timer);
	}
}

/** `deps` is injectable for tests; the defaults talk to GitHub and Sigstore. */
export async function verifyFirmwareAttestation(
	input: AttestationInput,
	deps: {
		fetch?: (url: string, init: RequestInit) => Promise<Response>;
		trustedRoot?: () => Promise<TrustedRoot>;
	} = {},
): Promise<void> {
	const failed = (detail: string) =>
		new AttestationError(
			"attestation_failed",
			`GitHub attestation verification failed for sha256 ${input.sha256}: ${detail}`,
		);
	const testCommand =
		process.env.NODE_ENV === "test" &&
		process.env.DEVICESDK_OTA_ATTESTATION_CMD;
	if (testCommand) {
		if (await runTestVerifier(testCommand)) return;
		throw failed("test verifier");
	}

	let bundles: unknown[];
	let trustedRoot: TrustedRoot;
	try {
		const response = await (deps.fetch ?? fetch)(
			`https://api.github.com/repos/${input.repo}/attestations/sha256:${input.sha256}`,
			{
				headers: {
					Accept: "application/vnd.github+json",
					"User-Agent": "devicesdk-server",
				},
				signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
			},
		);
		if (response.status === 404) throw failed("no attestation was published");
		if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
		const body = (await response.json()) as {
			attestations?: { bundle?: unknown }[];
		};
		bundles = (body.attestations ?? []).map((item) => item.bundle);
		trustedRoot = await withTimeout(
			deps.trustedRoot?.() ?? getTrustedRoot({ cachePath: input.cacheDir }),
		);
	} catch (error) {
		if (error instanceof AttestationError) throw error;
		throw new AttestationError(
			"attestation_unavailable",
			`Cannot check the GitHub attestation: ${(error as Error).message}. The server needs internet access to approve a release.`,
		);
	}

	// Releases also carry attestations of other kinds; one valid match is enough.
	const reasons: string[] = [];
	for (const bundle of bundles) {
		try {
			verifyProvenanceBundle(bundle, trustedRoot, input);
			return;
		} catch (error) {
			reasons.push((error as Error).message);
		}
	}
	throw failed(reasons.join("; ") || "no attestation was published");
}
