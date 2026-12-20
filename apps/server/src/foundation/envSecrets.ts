import {
	createCipheriv,
	createDecipheriv,
	hkdfSync,
	randomBytes,
} from "node:crypto";

/**
 * Secret project env var helpers (plans/020 I10).
 *
 * Secret values are encrypted at rest with AES-256-GCM using an HKDF-SHA256
 * key derived from the server's `apiTokenSecret` (the DATA_DIR secret that
 * also HMAC-hashes tokens). The row identity (`${projectId}:${key}`) is bound
 * as AAD so a ciphertext cannot be moved to another row without failing
 * authentication. Non-secret rows and pre-migration rows stay plaintext.
 *
 * The same `apiTokenSecret` travels inside server backups so a restore keeps
 * secret env values usable. A backup therefore contains both the ciphertexts
 * and the key material needed to decrypt them: it must be treated as sensitive
 * and encrypted when copied off the host. The archive does not contain the
 * plaintext of secret env values (non-secret vars stay plaintext in the DB).
 */
const PREFIX = "enc:v1:";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HKDF_INFO = Buffer.from("devicesdk:env-secret:v1", "utf8");

function deriveKey(apiTokenSecret: string): Buffer {
	return Buffer.from(
		hkdfSync(
			"sha256",
			Buffer.from(apiTokenSecret, "utf8"),
			Buffer.alloc(0),
			HKDF_INFO,
			32,
		),
	);
}

function aadFor(projectId: string, key: string): Buffer {
	return Buffer.from(`${projectId}:${key}`, "utf8");
}

export function isEncryptedEnvValue(value: string): boolean {
	return value.startsWith(PREFIX);
}

export function encryptEnvValue(
	plaintext: string,
	apiTokenSecret: string,
	projectId: string,
	key: string,
): string {
	const iv = randomBytes(IV_BYTES);
	const cipher = createCipheriv("aes-256-gcm", deriveKey(apiTokenSecret), iv, {
		authTagLength: TAG_BYTES,
	});
	cipher.setAAD(aadFor(projectId, key));
	const ciphertext = Buffer.concat([
		cipher.update(plaintext, "utf8"),
		cipher.final(),
	]);
	const tag = cipher.getAuthTag();
	return `${PREFIX}${iv.toString("base64url")}:${tag.toString("base64url")}:${ciphertext.toString("base64url")}`;
}

export function decryptEnvValue(
	stored: string,
	apiTokenSecret: string,
	projectId: string,
	key: string,
): string {
	if (!isEncryptedEnvValue(stored)) return stored;
	const parts = stored.slice(PREFIX.length).split(":");
	if (parts.length !== 3) {
		throw new Error("Invalid encrypted env value payload");
	}
	const [ivRaw, tagRaw, dataRaw] = parts;
	try {
		const decipher = createDecipheriv(
			"aes-256-gcm",
			deriveKey(apiTokenSecret),
			Buffer.from(ivRaw, "base64url"),
			{ authTagLength: TAG_BYTES },
		);
		decipher.setAAD(aadFor(projectId, key));
		decipher.setAuthTag(Buffer.from(tagRaw, "base64url"));
		const plaintext = Buffer.concat([
			decipher.update(Buffer.from(dataRaw, "base64url")),
			decipher.final(),
		]);
		return plaintext.toString("utf8");
	} catch {
		throw new Error("Failed to decrypt secret env value");
	}
}
