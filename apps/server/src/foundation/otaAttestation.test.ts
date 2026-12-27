import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { TrustedRoot } from "@sigstore/protobuf-specs";
import {
	type AttestationError,
	verifyFirmwareAttestation,
	verifyProvenanceBundle,
} from "./otaAttestation";

// Real attestations of firmware-esp32@v1.0.0 and the Sigstore root of the time.
const fixtures = join(import.meta.dir, "../../tests/fixtures/attestation");
const { attestations } = await Bun.file(
	join(fixtures, "attestations.json"),
).json();
const root = TrustedRoot.fromJSON(
	await Bun.file(join(fixtures, "trusted-root.json")).json(),
);
const repo = "device-sdk/devicesdk";
const sha256 =
	"d5b01e03317d8713d2409e98acf6c1079058fd16171ff006115e8be432fa9348";
const input = { repo, sha256, cacheDir: "/nonexistent" };
const provenance = attestations[1].bundle;

async function codeOf(
	fetchImpl: () => Promise<Response>,
	override: Partial<typeof input> = {},
): Promise<string> {
	try {
		await verifyFirmwareAttestation(
			{ ...input, ...override },
			{ fetch: fetchImpl, trustedRoot: async () => root },
		);
		return "ok";
	} catch (error) {
		return (error as AttestationError).code;
	}
}

describe("firmware attestation", () => {
	const saved = process.env.DEVICESDK_OTA_ATTESTATION_CMD;
	beforeEach(() => {
		delete process.env.DEVICESDK_OTA_ATTESTATION_CMD;
	});
	afterEach(() => {
		if (saved !== undefined) process.env.DEVICESDK_OTA_ATTESTATION_CMD = saved;
	});

	test("accepts a published release among other attestations", async () => {
		expect(await codeOf(async () => Response.json({ attestations }))).toBe(
			"ok",
		);
	});

	test("fails closed", async () => {
		const ok = async () => Response.json({ attestations });
		expect(await codeOf(ok, { sha256: "a".repeat(64) })).toBe(
			"attestation_failed",
		);
		expect(await codeOf(ok, { repo: "someone/fork" })).toBe(
			"attestation_failed",
		);
		expect(await codeOf(async () => Response.json({ attestations: [] }))).toBe(
			"attestation_failed",
		);
		expect(await codeOf(async () => new Response("", { status: 404 }))).toBe(
			"attestation_failed",
		);
		expect(await codeOf(async () => new Response("", { status: 403 }))).toBe(
			"attestation_unavailable",
		);
		expect(
			await codeOf(async () => {
				throw new Error("offline");
			}),
		).toBe("attestation_unavailable");
	});

	test("rejects tampering, other signers and other predicates", () => {
		const check = (bundle: unknown, over = {}) =>
			verifyProvenanceBundle(bundle, root, { repo, sha256, ...over });
		expect(() => check(provenance)).not.toThrow();

		const tampered = structuredClone(provenance);
		const statement = JSON.parse(atob(tampered.dsseEnvelope.payload));
		statement.subject[0].digest.sha256 = "a".repeat(64);
		tampered.dsseEnvelope.payload = btoa(JSON.stringify(statement));
		expect(() => check(tampered, { sha256: "a".repeat(64) })).toThrow();

		// The workflow of the other family.
		expect(() => check(provenance, { family: "pico" })).toThrow(/identity/);
		// Dots in the repository name are literal, not wildcards.
		expect(() => check(provenance, { repo: "device.sdk/devicesdk" })).toThrow(
			/identity/,
		);
		expect(() => check(attestations[0].bundle)).toThrow();
	});
});
