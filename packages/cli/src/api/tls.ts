import { request } from "./shared.js";

export interface TlsStatus {
	enabled: boolean;
	allow_plaintext: boolean;
	fingerprint: string;
	ca_pem: string;
	standby_ca_pem: string;
	cross_ca_pem: string;
	leaf_pem: string;
	not_after: string;
	sans: { dns: string[]; ips: string[] };
	pinned_ca_file: string | null;
}

export function tlsStatus(token: string): Promise<TlsStatus> {
	return request<TlsStatus>("/v1/admin/tls", {}, token);
}
