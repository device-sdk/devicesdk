import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalOtaManifest, canonicalTrustUpdate } from "./otaCanonical";
import {
	derEcdsaToRaw,
	keyIdFromSpki,
	pemToDer,
	rawEcdsaToDer,
} from "./otaCrypto";

const vectors = JSON.parse(
	readFileSync(
		join(
			import.meta.dir,
			"../../../../firmware/esp32/test/vectors/ota_signing_vectors.json",
		),
		"utf-8",
	),
) as {
	public_spki_der_b64: string;
	key_id: string;
	manifest: string;
	manifest_signature: string;
	trust_update: string;
	trust_signature: string;
};

async function publicKey(): Promise<CryptoKey> {
	return crypto.subtle.importKey(
		"spki",
		new Uint8Array(Buffer.from(vectors.public_spki_der_b64, "base64")),
		{ name: "ECDSA", namedCurve: "P-256" },
		false,
		["verify"],
	);
}

async function verify(signatureHex: string, message: string): Promise<boolean> {
	return crypto.subtle.verify(
		{ name: "ECDSA", hash: "SHA-256" },
		await publicKey(),
		derEcdsaToRaw(new Uint8Array(Buffer.from(signatureHex, "hex"))),
		new TextEncoder().encode(message),
	);
}

describe("OTA canonical vectors", () => {
	test("manifest vector is canonical, signed by the shared key", async () => {
		expect(vectors.manifest).toBe(
			canonicalOtaManifest({
				keyId: vectors.key_id,
				target: "esp32c61-8mb",
				build: 42,
				minBuild: 40,
				sha256: "a".repeat(64),
				size: 1266080,
			}),
		);
		expect(await verify(vectors.manifest_signature, vectors.manifest)).toBe(
			true,
		);
	});

	test("trust_update vector is canonical and signed", async () => {
		const parsed = JSON.parse(vectors.trust_update) as {
			key_id: string;
			trust_seq: number;
			ota_keys: string[];
			cas: string[];
		};
		const spki = new Uint8Array(
			Buffer.from(parsed.ota_keys[0] ?? "", "base64"),
		);
		expect(vectors.trust_update).toBe(
			canonicalTrustUpdate({
				keyId: parsed.key_id,
				trustSeq: parsed.trust_seq,
				otaKeysDer: [spki],
				casDer: [],
			}),
		);
		expect(await verify(vectors.trust_signature, vectors.trust_update)).toBe(
			true,
		);
	});

	test("rejects a swapped type and an extra field", async () => {
		const swapped = vectors.manifest.replace(
			'"type":"ota_manifest"',
			'"type":"trust_update"',
		);
		expect(await verify(vectors.manifest_signature, swapped)).toBe(false);
		const extra = vectors.manifest.replace(/}$/, ',"extra":1}');
		expect(await verify(vectors.manifest_signature, extra)).toBe(false);
	});

	test("rejects a signature from a key outside the slot", async () => {
		const other = await crypto.subtle.generateKey(
			{ name: "ECDSA", namedCurve: "P-256" },
			true,
			["sign", "verify"],
		);
		const raw = new Uint8Array(
			await crypto.subtle.sign(
				{ name: "ECDSA", hash: "SHA-256" },
				other.privateKey,
				new TextEncoder().encode(vectors.manifest),
			),
		);
		expect(
			await verify(
				Buffer.from(rawEcdsaToDer(raw)).toString("hex"),
				vectors.manifest,
			),
		).toBe(false);
	});

	test("key_id is the first 8 bytes of SHA-256(SPKI DER)", () => {
		const spki = new Uint8Array(
			Buffer.from(vectors.public_spki_der_b64, "base64"),
		);
		expect(vectors.key_id).toBe(keyIdFromSpki(spki));
		expect(
			pemToDer(
				`-----BEGIN PUBLIC KEY-----\n${Buffer.from(spki).toString("base64")}\n-----END PUBLIC KEY-----\n`,
			),
		).toEqual(spki);
	});
});
