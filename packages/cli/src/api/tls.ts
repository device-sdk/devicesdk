import { request } from "./shared.js";

export interface TlsStatus {
	enabled: boolean;
	allow_plaintext: boolean;
	fingerprint: string;
	leaf_fingerprint: string;
	ca_pem: string;
	standby_ca_pem: string;
	cross_ca_pem: string;
	leaf_pem: string;
	not_after: string;
	sans: { dns: string[]; ips: string[] };
	pinned_ca: boolean;
}

export function tlsStatus(token: string): Promise<TlsStatus> {
	return request<TlsStatus>("/v1/admin/tls", {}, token);
}

export interface EncryptedStandbyCa {
	format: 1;
	type: "tls_standby_ca_key";
	key_id: string;
	kdf: "scrypt";
	salt: string;
	iv: string;
	tag: string;
	ciphertext: string;
}

export async function tlsExportStandby(
	token: string,
	passphrase: string,
): Promise<EncryptedStandbyCa> {
	const result = await request<{ key: EncryptedStandbyCa }>(
		"/v1/admin/tls/standby/export",
		{ method: "POST", body: JSON.stringify({ passphrase }) },
		token,
	);
	return result.key;
}

export async function tlsConfirmStandby(
	token: string,
	keyId: string,
	plaintextSha256: string,
): Promise<void> {
	await request(
		"/v1/admin/tls/standby/confirm",
		{
			method: "POST",
			body: JSON.stringify({
				key_id: keyId,
				plaintext_sha256: plaintextSha256,
			}),
		},
		token,
	);
}
