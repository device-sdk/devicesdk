import type { TestServer } from "../harness";

export function form(fields: Record<string, string>): string {
	return new URLSearchParams(fields).toString();
}

export function base64UrlEncode(bytes: Uint8Array): string {
	let binary = "";
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

export async function generatePkcePair(): Promise<{
	verifier: string;
	challenge: string;
}> {
	const verifierBytes = new Uint8Array(32);
	crypto.getRandomValues(verifierBytes);
	const verifier = base64UrlEncode(verifierBytes);
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(verifier),
	);
	const challenge = base64UrlEncode(new Uint8Array(digest));
	return { verifier, challenge };
}

export function cookieValue(headers: Headers, name: string): string | null {
	const raw = headers.get("set-cookie") ?? "";
	const match = raw.match(new RegExp(`${name}=([^;]+)`));
	return match ? decodeURIComponent(match[1]) : null;
}

export function hiddenValue(html: string, name: string): string | null {
	const match = html.match(new RegExp(`name="${name}" value="([^"]*)"`));
	return match ? match[1] : null;
}

export function codeFromLocation(location: string | null): string {
	if (!location) throw new Error("no Location header");
	const url = new URL(location);
	const code = url.searchParams.get("code");
	if (!code) throw new Error(`no code in Location: ${location}`);
	return code;
}

export interface ConsentParams {
	clientId: string;
	redirectUri: string;
	codeChallenge: string;
	state?: string;
	scope?: string;
	headers?: Record<string, string>;
}

export function authorizeQuery(params: ConsentParams): Record<string, string> {
	const query: Record<string, string> = {
		response_type: "code",
		client_id: params.clientId,
		redirect_uri: params.redirectUri,
		code_challenge: params.codeChallenge,
		code_challenge_method: "S256",
	};
	if (params.state !== undefined) query.state = params.state;
	if (params.scope !== undefined) query.scope = params.scope;
	return query;
}

export function getConsent(
	srv: TestServer,
	token: string,
	params: ConsentParams,
) {
	return srv.get("/oauth/authorize", {
		token,
		headers: params.headers,
		query: authorizeQuery(params),
	});
}

export async function approveConsent(
	srv: TestServer,
	token: string,
	params: ConsentParams,
	page: { headers: Headers; text: string },
	options: {
		action?: "approve" | "deny";
		granted?: string[];
	} = {},
) {
	const action = options.action ?? "approve";
	const csrf = cookieValue(page.headers, "oauth_csrf");
	if (!csrf) throw new Error("no oauth_csrf cookie in consent response");
	const hashCookie = cookieValue(page.headers, "oauth_cimd_hash");
	const metadataHash = hiddenValue(page.text, "metadata_hash");
	const query = authorizeQuery(params);
	const body = new URLSearchParams({
		response_type: query.response_type,
		client_id: query.client_id,
		redirect_uri: query.redirect_uri,
		code_challenge: query.code_challenge,
		code_challenge_method: query.code_challenge_method,
		requested_scope: params.scope ?? "read write",
		...(params.state !== undefined ? { state: params.state } : {}),
		csrf_token: csrf,
		action,
	});
	if (metadataHash) body.set("metadata_hash", metadataHash);
	if (action === "approve") {
		for (const scope of options.granted ?? ["read", "write"]) {
			body.append("scope", scope);
		}
	}
	const cookieHeader = [
		`oauth_csrf=${csrf}`,
		hashCookie ? `oauth_cimd_hash=${hashCookie}` : null,
	]
		.filter((value): value is string => value !== null)
		.join("; ");
	return srv.post("/oauth/authorize", {
		token,
		headers: {
			...(params.headers ?? {}),
			"Content-Type": "application/x-www-form-urlencoded",
			Cookie: cookieHeader,
		},
		rawBody: body.toString(),
	});
}
