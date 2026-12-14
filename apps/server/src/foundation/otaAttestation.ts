import { stat } from "node:fs/promises";

/**
 * GitHub attestation gate for OTA signing (plans/017 P2).
 *
 * The server does not invent a release signature for an arbitrary blob: the
 * admin endpoint verifies a GitHub build attestation for the exact cached
 * artifact before signing. `gh attestation verify` is the viable mechanism
 * (public repo, no new server credential required when the host has gh auth or
 * anonymous access); the command is injectable so tests and self-hosted
 * setups can use an equivalent verifier.
 *
 * Default: `gh attestation verify <file> --repo <owner/repo>`. Set
 * `DEVICESDK_OTA_ATTESTATION_CMD=/path/to/verifier` to override. A missing
 * command, non-zero exit or unreadable file is a hard refusal (503), never a
 * silent "signed anyway".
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

export async function verifyFirmwareAttestation(
	input: AttestationInput,
): Promise<void> {
	try {
		await stat(input.file);
	} catch {
		throw new AttestationError(
			"attestation_unavailable",
			"Cached firmware artifact is missing; cannot verify an attestation.",
		);
	}
	const command = process.env.DEVICESDK_OTA_ATTESTATION_CMD || "gh";
	let proc: ReturnType<typeof Bun.spawn>;
	try {
		proc = Bun.spawn(
			[command, "attestation", "verify", input.file, "--repo", input.repo],
			{ stdout: "pipe", stderr: "pipe" },
		);
	} catch {
		throw new AttestationError(
			"attestation_unavailable",
			"Cannot run the attestation verifier. Install gh or set DEVICESDK_OTA_ATTESTATION_CMD.",
		);
	}
	const exit = await proc.exited;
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
