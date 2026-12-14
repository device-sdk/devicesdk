import { stat } from "node:fs/promises";

/**
 * GitHub attestation gate for OTA signing (plans/017 P2).
 *
 * Fail closed: the verifier must succeed within 60 s. The signer workflow and
 * source ref are fixed to the release workflow; a generic attestation from
 * another workflow in the repo is not enough. `gh attestation verify` is the
 * default and needs no secret beyond the host's gh auth/network.
 *
 * The command override and timeout override are honoured only when
 * NODE_ENV=test. They are a test seam, NOT a production bypass.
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
	file: string;
	repo: string;
	sha256: string;
}

const DEFAULT_TIMEOUT_MS = 60_000;

export function attestationConfig(repo: string): {
	command: string;
	args: string[];
	timeoutMs: number;
} {
	const testMode = process.env.NODE_ENV === "test";
	const command =
		(testMode && process.env.DEVICESDK_OTA_ATTESTATION_CMD) || "gh";
	const timeoutMs =
		testMode && process.env.DEVICESDK_OTA_ATTESTATION_TIMEOUT_MS
			? Number(process.env.DEVICESDK_OTA_ATTESTATION_TIMEOUT_MS)
			: DEFAULT_TIMEOUT_MS;
	// The attestation is produced by the build job on the default branch; the
	// release tag is created later in the same run, so the real trusted ref is
	// refs/heads/main. Overrides are test-only, like the command.
	const signerWorkflow = testMode
		? (process.env.DEVICESDK_OTA_ATTESTATION_SIGNER_WORKFLOW ??
			`${repo}/.github/workflows/firmware-esp32.yml`)
		: `${repo}/.github/workflows/firmware-esp32.yml`;
	const sourceRef = testMode
		? (process.env.DEVICESDK_OTA_ATTESTATION_SOURCE_REF ?? "refs/heads/main")
		: "refs/heads/main";
	return {
		command,
		args: [
			"attestation",
			"verify",
			// file is appended by verifyFirmwareAttestation
			"--repo",
			repo,
			"--signer-workflow",
			signerWorkflow,
			"--source-ref",
			sourceRef,
		],
		timeoutMs:
			Number.isFinite(timeoutMs) && timeoutMs > 0
				? timeoutMs
				: DEFAULT_TIMEOUT_MS,
	};
}

export async function verifyFirmwareAttestation(
	input: AttestationInput,
): Promise<void> {
	try {
		await stat(input.file);
	} catch {
		throw new AttestationError(
			"attestation_unavailable",
			"Cached firmware snapshot is missing; cannot verify an attestation.",
		);
	}
	const config = attestationConfig(input.repo);
	const [first, second, ...rest] = config.args;
	let proc: ReturnType<typeof Bun.spawn>;
	try {
		proc = Bun.spawn([config.command, first, second, input.file, ...rest], {
			stdout: "pipe",
			stderr: "pipe",
		});
	} catch {
		throw new AttestationError(
			"attestation_unavailable",
			"Cannot run the attestation verifier. Install gh or set DEVICESDK_OTA_ATTESTATION_CMD in test mode.",
		);
	}
	const timer = setTimeout(() => {
		try {
			proc.kill("SIGKILL");
		} catch {
			/* already exited */
		}
	}, config.timeoutMs);
	const exit = await proc.exited;
	clearTimeout(timer);
	if (exit !== 0) {
		const stderr =
			typeof proc.stderr === "number"
				? ""
				: (await new Response(proc.stderr as ReadableStream).text()).slice(
						0,
						500,
					);
		throw new AttestationError(
			"attestation_failed",
			`GitHub attestation verification failed for sha256 ${input.sha256}${stderr ? `: ${stderr}` : ""}`,
		);
	}
}
