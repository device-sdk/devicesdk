import {
	createCipheriv,
	createDecipheriv,
	createHash,
	randomBytes,
} from "node:crypto";

/**
 * Secret project env var helpers (plans/020 I10).
 *
 * Secret values are encrypted at rest with AES-256-GCM using a key derived
 * from the server's `apiTokenSecret` (the same DATA_DIR secret that HMAC-hashes
 * tokens and travels inside backups). A SQLite snapshot in a backup therefore
 * contains only ciphertext for secret variables, while a restore keeps the key
 * and the device runtime can still recover the real value. Non-secret rows and
 * pre-migration rows stay plaintext.
 */
const PREFIX = "enc:v1:";
const IV_BYTES = 12;
const TAG_BYTES = 16;

function deriveKey(apiTokenSecret: string): Buffer {
	return createHash("sha256")
		.update("devicesdk:env-secret:v1:")
		.update(apiTokenSecret)
		.digest();
}

export function isEncryptedEnvValue(value: string): boolean {
	return value.startsWith(PREFIX);
}

export function encryptEnvValue(
	plaintext: string,
	apiTokenSecret: string,
): string {
	const iv = randomBytes(IV_BYTES);
	const cipher = createCipheriv("aes-256-gcm", deriveKey(apiTokenSecret), iv, {
		authTagLength: TAG_BYTES,
	});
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
