import { createHash } from "node:crypto";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { request } from "./shared.js";

export interface OtaKeyInfo {
	active: { key_id: string; public_pem: string };
	standby: { key_id: string; public_pem: string; private_in_data_dir: boolean };
	trust_seq: number;
}

export interface SignedOtaManifest {
	target: string;
	build: number;
	min_build: number;
	key_id: string;
	manifest: string;
	signature: string;
	sha256: string;
	size: number;
	created_at: number;
}

export async function otaKeys(token: string): Promise<OtaKeyInfo> {
	return request<OtaKeyInfo>("/v1/admin/ota/keys", {}, token);
}

export async function otaTrust(token: string): Promise<{ items: unknown[] }> {
	return request<{ items: unknown[] }>("/v1/admin/ota/trust", {}, token);
}

export async function otaReleases(
	token: string,
): Promise<{ items: SignedOtaManifest[] }> {
	return request<{ items: SignedOtaManifest[] }>(
		"/v1/admin/ota/releases",
		{},
		token,
	);
}

export async function otaSign(
	token: string,
	input: {
		target: string;
		build?: number;
		minBuild?: number;
		/** Local copy of the image, to pin the exact bytes being signed. */
		file?: string;
		version?: string;
	},
): Promise<SignedOtaManifest> {
	const bytes = input.file ? await readFile(input.file) : undefined;
	const result = await request<{ manifest: SignedOtaManifest }>(
		"/v1/admin/ota/sign",
		{
			method: "POST",
			body: JSON.stringify({
				target: input.target,
				...(input.build !== undefined ? { build: input.build } : {}),
				...(input.minBuild !== undefined ? { min_build: input.minBuild } : {}),
				...(bytes
					? {
							sha256: createHash("sha256").update(bytes).digest("hex"),
							size: bytes.length,
						}
					: {}),
				...(input.version ? { version: input.version } : {}),
			}),
		},
		token,
	);
	return result.manifest;
}

export interface EncryptedStandbyKey {
	format: 1;
	type: "ota_standby_key";
	key_id: string;
	kdf: "scrypt";
	salt: string;
	iv: string;
	tag: string;
	ciphertext: string;
}

export async function otaExportStandby(
	token: string,
	passphrase: string,
	out: string,
): Promise<{ key_id: string }> {
	const result = await request<{ key: EncryptedStandbyKey }>(
		"/v1/admin/ota/keys/standby/export",
		{
			method: "POST",
			body: JSON.stringify({ passphrase }),
		},
		token,
	);
	const blob = result.key;
	await writeFile(out, `${JSON.stringify(blob, null, 2)}\n`, { mode: 0o600 });
	await chmod(out, 0o600);

	// Prove the file decrypts before letting the server destroy its copy.
	const { scryptSync, createDecipheriv } = await import("node:crypto");
	const key = scryptSync(passphrase, Buffer.from(blob.salt, "base64"), 32);
	const decipher = createDecipheriv(
		"aes-256-gcm",
		key,
		Buffer.from(blob.iv, "base64"),
	);
	decipher.setAuthTag(Buffer.from(blob.tag, "base64"));
	const plain = Buffer.concat([
		decipher.update(Buffer.from(blob.ciphertext, "base64")),
		decipher.final(),
	]).toString("utf-8");
	if (!plain.includes("PRIVATE KEY")) {
		throw new Error("decrypted standby blob is not a PKCS#8 private key");
	}
	const { createHash } = await import("node:crypto");
	const plaintextSha256 = createHash("sha256").update(plain).digest("hex");

	await request(
		"/v1/admin/ota/keys/standby/confirm",
		{
			method: "POST",
			body: JSON.stringify({
				key_id: blob.key_id,
				plaintext_sha256: plaintextSha256,
			}),
		},
		token,
	);
	return { key_id: blob.key_id };
}

export async function otaPlan(
	token: string,
	projectId: string,
	deviceId: string,
	options: { build?: number; confirm?: boolean },
): Promise<unknown> {
	return request(
		`/v1/projects/${projectId}/devices/${deviceId}/ota`,
		{
			method: "POST",
			body: JSON.stringify({
				...(options.build !== undefined ? { build: options.build } : {}),
				...(options.confirm ? { confirm: true } : {}),
			}),
		},
		token,
		false,
	);
}

export async function otaStatus(
	token: string,
	projectId: string,
	deviceId: string,
): Promise<{ attempt: unknown }> {
	return request<{ attempt: unknown }>(
		`/v1/projects/${projectId}/devices/${deviceId}/ota`,
		{},
		token,
	);
}

export interface OtaDeviceOverview {
	device_id: string;
	state:
		| "update_available"
		| "up_to_date"
		| "updating"
		| "offline"
		| "unsupported";
	firmware_version: string | null;
	update: {
		target: string;
		build: number;
		version: string | null;
		approved: boolean;
	} | null;
	last_attempt: {
		build: number;
		status: string;
		result_code: string | null;
	} | null;
}

export async function otaProjectStatus(
	token: string,
	projectId: string,
): Promise<{ devices: OtaDeviceOverview[] }> {
	return request<{ devices: OtaDeviceOverview[] }>(
		`/v1/projects/${projectId}/ota`,
		{},
		token,
	);
}

export async function otaUpdateProject(
	token: string,
	projectId: string,
): Promise<{
	sent: number;
	devices: {
		device_id: string;
		sent: boolean;
		build?: number;
		error?: string;
	}[];
}> {
	return request(
		`/v1/projects/${projectId}/ota`,
		{ method: "POST", body: JSON.stringify({ confirm: true }) },
		token,
	);
}
