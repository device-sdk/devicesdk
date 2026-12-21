import { describe, expect, test } from "bun:test";
import {
	isLoopbackRedirectUri,
	isValidCimdRedirectUri,
	matchCimdRedirectUri,
	metadataHash,
	validateCimdDocument,
} from "../../src/oauth/cimd/document";

const CLIENT_ID = "https://client.example.test/metadata.json";

function validDoc(
	overrides: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		client_id: CLIENT_ID,
		client_name: "Example Client",
		redirect_uris: ["http://127.0.0.1:9999/cb"],
		...overrides,
	};
}

function reasonOf(doc: unknown, clientId = CLIENT_ID): string | null {
	const result = validateCimdDocument(clientId, doc);
	return result.ok ? null : result.reason;
}

describe("cimd document validation", () => {
	test("accepts a minimal public document and applies defaults", () => {
		const result = validateCimdDocument(CLIENT_ID, validDoc());
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.metadata).toEqual({
			client_id: CLIENT_ID,
			client_name: "Example Client",
			redirect_uris: ["http://127.0.0.1:9999/cb"],
			grant_types: ["authorization_code"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		});
		expect(result.hash).toMatch(/^[a-f0-9]{64}$/);
		expect(metadataHash(result.metadata)).toBe(result.hash);
	});

	test("rejects malformed documents and mismatched client_id", () => {
		expect(reasonOf(null)).toBe("invalid_document");
		expect(reasonOf([])).toBe("invalid_document");
		expect(reasonOf("{}")).toBe("invalid_document");
		expect(reasonOf(validDoc({ client_id: undefined }))).toBe(
			"client_id_mismatch",
		);
		expect(reasonOf(validDoc({ client_id: `${CLIENT_ID}?x=1` }))).toBe(
			"client_id_mismatch",
		);
		expect(
			reasonOf({
				...validDoc(),
				client_id: "https://client.example.test:443/metadata.json",
			}),
		).toBe("client_id_mismatch");
	});

	test("requires client_name and redirect_uris", () => {
		expect(reasonOf(validDoc({ client_name: undefined }))).toBe(
			"missing_client_name",
		);
		expect(reasonOf(validDoc({ client_name: "  " }))).toBe(
			"invalid_client_name",
		);
		expect(reasonOf(validDoc({ redirect_uris: undefined }))).toBe(
			"missing_redirect_uris",
		);
		expect(reasonOf(validDoc({ redirect_uris: [] }))).toBe(
			"invalid_redirect_uris",
		);
		expect(
			reasonOf({
				...validDoc(),
				redirect_uris: Array.from(
					{ length: 11 },
					(_, i) => `http://127.0.0.1:${1000 + i}/cb`,
				),
			}),
		).toBe("invalid_redirect_uris");
		for (const uri of [
			"http://localhost:9999/cb",
			"http://10.0.0.5/cb",
			"https://example.com/cb#frag",
			"https://user@example.com/cb",
			"cursor://oauth/callback",
			"app://callback",
			"javascript:alert(1)",
			"file:///tmp/cb",
			"not a url",
		]) {
			expect({
				uri,
				reason: reasonOf(validDoc({ redirect_uris: [uri] })),
			}).toEqual({ uri, reason: "invalid_redirect_uri" });
		}
	});

	test("accepts https and http literal loopback redirect URIs", () => {
		for (const uri of [
			"https://example.com/cb",
			"https://example.com:8443/cb?x=1",
			"http://127.0.0.1:9999/cb",
			"http://127.0.0.1/cb",
			"http://[::1]:3000/cb?app=1",
		]) {
			expect({ uri, ok: isValidCimdRedirectUri(uri) }).toEqual({
				uri,
				ok: true,
			});
		}
	});

	test("rejects client_secret* properties and symmetric auth methods", () => {
		expect(reasonOf(validDoc({ client_secret: "shh" }))).toBe(
			"forbidden_secret",
		);
		expect(reasonOf(validDoc({ client_secret_expires_at: 0 }))).toBe(
			"forbidden_secret",
		);
		expect(reasonOf(validDoc({ client_secret_uri: "https://x.test" }))).toBe(
			"forbidden_secret",
		);
		for (const method of [
			"client_secret_basic",
			"client_secret_post",
			"client_secret_jwt",
			"private_key_jwt",
		]) {
			expect({
				method,
				reason: reasonOf(validDoc({ token_endpoint_auth_method: method })),
			}).toEqual({ method, reason: "unsupported_auth_method" });
		}
		expect(
			reasonOf(
				validDoc({
					token_endpoint_auth_methods_supported: ["client_secret_basic"],
				}),
			),
		).toBe("forbidden_secret");
		expect(
			reasonOf(
				validDoc({
					token_endpoint_auth_methods_supported: ["private_key_jwt"],
				}),
			),
		).toBe("unsupported_auth_method");
	});

	test("accepts none auth declarations, including an extra asymmetric method", () => {
		for (const overrides of [
			{ token_endpoint_auth_method: "none" },
			{ token_endpoint_auth_methods_supported: ["none"] },
			{
				token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
			},
			{
				token_endpoint_auth_method: "none",
				token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
			},
		]) {
			expect(validateCimdDocument(CLIENT_ID, validDoc(overrides)).ok).toBe(
				true,
			);
		}
		expect(
			validateCimdDocument(
				CLIENT_ID,
				validDoc({
					token_endpoint_auth_method: "none",
					token_endpoint_auth_methods_supported: ["private_key_jwt"],
				}),
			).ok,
		).toBe(false);
	});

	test("validates jwks/jwks_uri conflicts and private key material", () => {
		expect(
			reasonOf(
				validDoc({
					jwks: { keys: [] },
					jwks_uri: "https://client.example.test/jwks.json",
				}),
			),
		).toBe("jwks_conflict");
		expect(reasonOf(validDoc({ jwks: { keys: "bad" } }))).toBe("invalid_jwks");
		expect(
			reasonOf(validDoc({ jwks: { keys: [{ kty: "RSA", d: "private" }] } })),
		).toBe("private_key_material");
		expect(
			reasonOf(validDoc({ jwks: { keys: [{ kty: "EC", p: "x" }] } })),
		).toBe("private_key_material");
		expect(
			reasonOf(validDoc({ jwks: { keys: [{ kty: "oct", k: "secret" }] } })),
		).toBe("private_key_material");
		expect(
			reasonOf(
				validDoc({
					jwks: {
						keys: [
							{
								kty: "EC",
								crv: "P-256",
								x: "public-x",
								y: "public-y",
							},
						],
					},
				}),
			),
		).toBeNull();
		expect(
			reasonOf(validDoc({ jwks_uri: "http://client.example.test/jwks" })),
		).toBe("invalid_jwks_uri");
		expect(
			reasonOf(validDoc({ jwks_uri: "https://client.example.test/jwks" })),
		).toBeNull();
	});

	test("intersects grant_types and response_types with supported values", () => {
		expect(reasonOf(validDoc({ grant_types: ["client_credentials"] }))).toBe(
			"unsupported_grant_types",
		);
		expect(
			reasonOf(
				validDoc({ grant_types: ["authorization_code", "client_credentials"] }),
			),
		).toBeNull();
		expect(reasonOf(validDoc({ response_types: ["token"] }))).toBe(
			"unsupported_response_types",
		);
		expect(
			reasonOf(validDoc({ response_types: ["code", "token"] })),
		).toBeNull();
	});

	test("hash changes when relevant metadata changes", () => {
		const a = validateCimdDocument(CLIENT_ID, validDoc());
		const b = validateCimdDocument(
			CLIENT_ID,
			validDoc({ client_name: "Renamed" }),
		);
		expect(a.ok && b.ok).toBe(true);
		if (a.ok && b.ok) {
			expect(a.hash).not.toBe(b.hash);
		}
	});
});

describe("cimd redirect URI matching", () => {
	test("https redirects match literally only", () => {
		expect(
			matchCimdRedirectUri(
				"https://example.com/cb?x=1",
				"https://example.com/cb?x=1",
			),
		).toBe(true);
		expect(
			matchCimdRedirectUri(
				"https://example.com/cb",
				"https://example.com:443/cb",
			),
		).toBe(false);
		expect(
			matchCimdRedirectUri(
				"https://example.com/cb",
				"https://example.com/cb?x=1",
			),
		).toBe(false);
		expect(
			matchCimdRedirectUri(
				"https://example.com/cb",
				"https://example.com/other",
			),
		).toBe(false);
	});

	test("loopback http redirects allow a variable port only", () => {
		expect(
			matchCimdRedirectUri(
				"http://127.0.0.1:9999/cb",
				"http://127.0.0.1:5555/cb",
			),
		).toBe(true);
		expect(
			matchCimdRedirectUri(
				"http://[::1]:9999/cb?x=1",
				"http://[::1]:5555/cb?x=1",
			),
		).toBe(true);
		expect(
			matchCimdRedirectUri("http://127.0.0.1/cb", "http://127.0.0.1:5555/cb"),
		).toBe(true);
		expect(
			matchCimdRedirectUri(
				"http://127.0.0.1:9999/cb",
				"http://127.0.0.1:5555/other",
			),
		).toBe(false);
		expect(
			matchCimdRedirectUri(
				"http://127.0.0.1:9999/cb?x=1",
				"http://127.0.0.1:5555/cb?x=2",
			),
		).toBe(false);
		expect(
			matchCimdRedirectUri("http://127.0.0.1:9999/cb", "http://[::1]:9999/cb"),
		).toBe(false);
		expect(
			matchCimdRedirectUri(
				"http://localhost:9999/cb",
				"http://localhost:5555/cb",
			),
		).toBe(false);
		expect(
			matchCimdRedirectUri(
				"https://127.0.0.1:9999/cb",
				"https://127.0.0.1:5555/cb",
			),
		).toBe(false);
	});

	test("loopback detection covers only http literal loopback", () => {
		expect(isLoopbackRedirectUri("http://127.0.0.1:9999/cb")).toBe(true);
		expect(isLoopbackRedirectUri("http://[::1]:9999/cb")).toBe(true);
		expect(isLoopbackRedirectUri("https://example.com/cb")).toBe(false);
		expect(isLoopbackRedirectUri("http://localhost:9999/cb")).toBe(false);
	});
});
