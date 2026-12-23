import { createServer as createNetServer } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeviceSDKApiError, DeviceSDKNetworkError, request } from "./shared.js";

const fetchMock = vi.fn();
const originalApiUrl = process.env.DEVICESDK_API_URL;

function withCause(cause: unknown): TypeError {
	const error = new TypeError("fetch failed");
	(error as Error & { cause?: unknown }).cause = cause;
	return error;
}

function codeError(code: string, message = code): Error {
	return Object.assign(new Error(message), { code });
}

async function requestFailure(): Promise<unknown> {
	return request("/v1/user/me").catch((error: unknown) => error);
}

describe("transport error classification", () => {
	beforeEach(() => {
		process.env.DEVICESDK_API_URL = "https://127.0.0.1:28443";
		vi.stubGlobal("fetch", fetchMock);
		fetchMock.mockReset();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		if (originalApiUrl === undefined) {
			delete process.env.DEVICESDK_API_URL;
		} else {
			process.env.DEVICESDK_API_URL = originalApiUrl;
		}
	});

	it.each([
		"DEPTH_ZERO_SELF_SIGNED_CERT",
		"SELF_SIGNED_CERT_IN_CHAIN",
		"UNABLE_TO_VERIFY_LEAF_SIGNATURE",
		"UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
		"UNABLE_TO_GET_ISSUER_CERT",
	])("maps %s to tls_untrusted_ca with CA guidance", async (code) => {
		fetchMock.mockRejectedValueOnce(
			withCause(codeError(code, "self-signed certificate")),
		);

		const error = (await requestFailure()) as DeviceSDKNetworkError;
		expect(error).toBeInstanceOf(DeviceSDKNetworkError);
		expect(error).toBeInstanceOf(DeviceSDKApiError);
		expect(error.statusCode).toBe(0);
		expect(error.code).toBe("tls_untrusted_ca");
		expect(error.message).toContain("not trusted");
		expect(error.hint).toContain("DATA_DIR/tls/ca.pem");
		expect(error.hint).toContain("NODE_EXTRA_CA_CERTS");
		expect(error.hint).toContain("before the Node process starts");
		expect(error.hint).toContain("fingerprint");
		expect(error.hint).not.toContain("NODE_TLS_REJECT_UNAUTHORIZED");
	});

	it("finds TLS causes nested in an AggregateError", async () => {
		const aggregate = new AggregateError(
			[codeError("DEPTH_ZERO_SELF_SIGNED_CERT", "self-signed certificate")],
			"fetch failed",
		);
		fetchMock.mockRejectedValueOnce(withCause(aggregate));

		const error = (await requestFailure()) as DeviceSDKNetworkError;
		expect(error.code).toBe("tls_untrusted_ca");
		expect(error.hint).toContain("NODE_EXTRA_CA_CERTS");
	});

	it("maps ERR_TLS_CERT_ALTNAME_INVALID to tls_hostname_mismatch", async () => {
		fetchMock.mockRejectedValueOnce(
			withCause(
				codeError(
					"ERR_TLS_CERT_ALTNAME_INVALID",
					"Hostname/IP does not match certificate's altnames",
				),
			),
		);

		const error = (await requestFailure()) as DeviceSDKNetworkError;
		expect(error.code).toBe("tls_hostname_mismatch");
		expect(error.message).toContain("127.0.0.1");
		expect(error.hint).toContain("SAN");
		expect(error.hint).toContain("DATA_DIR/tls/ca.pem");
		expect(error.hint).toContain("NODE_EXTRA_CA_CERTS");
	});

	it("maps CERT_HAS_EXPIRED to tls_cert_expired", async () => {
		fetchMock.mockRejectedValueOnce(
			withCause(codeError("CERT_HAS_EXPIRED", "certificate has expired")),
		);

		const error = (await requestFailure()) as DeviceSDKNetworkError;
		expect(error.code).toBe("tls_cert_expired");
		expect(error.message).toContain("expired");
		expect(error.hint).toContain("NODE_EXTRA_CA_CERTS");
	});

	it("maps CERT_NOT_YET_VALID to tls_cert_not_yet_valid", async () => {
		fetchMock.mockRejectedValueOnce(
			withCause(
				codeError("CERT_NOT_YET_VALID", "certificate is not yet valid"),
			),
		);

		const error = (await requestFailure()) as DeviceSDKNetworkError;
		expect(error.code).toBe("tls_cert_not_yet_valid");
		expect(error.hint).toContain("clock");
	});

	it("maps https against a plaintext server to plaintext_server", async () => {
		fetchMock.mockRejectedValueOnce(
			withCause(
				codeError("ERR_SSL_WRONG_VERSION_NUMBER", "wrong version number"),
			),
		);

		const error = (await requestFailure()) as DeviceSDKNetworkError;
		expect(error.code).toBe("plaintext_server");
		expect(error.message).toContain("plain HTTP");
		expect(error.hint).toContain("http://127.0.0.1:28443");
		expect(error.hint).toContain("TLS_ENABLED=0");
		expect(error.hint).toContain("NODE_EXTRA_CA_CERTS");
	});

	it("does not map ENOTFOUND for a name containing altname to a certificate mismatch", async () => {
		process.env.DEVICESDK_API_URL = "https://altname.example:28443";
		fetchMock.mockRejectedValueOnce(
			withCause(
				codeError("ENOTFOUND", "getaddrinfo ENOTFOUND altname.example"),
			),
		);

		const error = await requestFailure();
		expect(error).toBeInstanceOf(TypeError);
		expect(error).not.toBeInstanceOf(DeviceSDKNetworkError);
		expect((error as TypeError).message).toBe("fetch failed");
	});

	it("leaves unrelated network failures untouched", async () => {
		fetchMock.mockRejectedValueOnce(
			withCause(codeError("ECONNREFUSED", "connect ECONNREFUSED")),
		);

		const error = await requestFailure();
		expect(error).toBeInstanceOf(TypeError);
		expect(error).not.toBeInstanceOf(DeviceSDKNetworkError);
		expect((error as TypeError).message).toBe("fetch failed");
	});

	it("keeps ECONNREFUSED on http:// as the original generic error", async () => {
		const server = createNetServer();
		const port = await new Promise<number>((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", () => {
				const address = server.address();
				server.close(() => {
					resolve(typeof address === "object" && address ? address.port : 1);
				});
			});
		});
		process.env.DEVICESDK_API_URL = `http://127.0.0.1:${port}`;
		fetchMock.mockRejectedValueOnce(
			withCause(
				codeError("ECONNREFUSED", `connect ECONNREFUSED 127.0.0.1:${port}`),
			),
		);

		const error = await requestFailure();
		expect(error).toBeInstanceOf(TypeError);
		expect(error).not.toBeInstanceOf(DeviceSDKNetworkError);
		expect((error as TypeError).message).toBe("fetch failed");
	});
});
