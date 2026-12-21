import { Buffer } from "node:buffer";
import { promises as dnsPromises } from "node:dns";
import type { ClientRequest, IncomingMessage } from "node:http";
import * as https from "node:https";
import type { ParsedCimdClientId } from "./clientId";
import { CIMD_MAX_BYTES, CIMD_TIMEOUT_MS } from "./constants";
import { isForbiddenParsedIp, isLoopbackParsedIp, parseIpAddress } from "./ip";
import { findNonEmptyProxyEnv } from "./proxyEnv";

export interface CimdResolvedAddress {
	address: string;
	family: 4 | 6;
}

export type CimdResolver = (hostname: string) => Promise<CimdResolvedAddress[]>;

export type CimdConnector = (
	options: https.RequestOptions,
	callback: (res: IncomingMessage) => void,
) => ClientRequest;

export type CimdFetchErrorCategory =
	| "dns_error"
	| "invalid_address"
	| "forbidden_address"
	| "timeout"
	| "network"
	| "redirect"
	| "http_status"
	| "content_type"
	| "encoding"
	| "too_large"
	| "bad_response"
	| "concurrency_limited"
	| "proxy_env";

const CIMD_FETCH_ERROR_CATEGORIES = new Set<string>([
	"dns_error",
	"invalid_address",
	"forbidden_address",
	"timeout",
	"network",
	"redirect",
	"http_status",
	"content_type",
	"encoding",
	"too_large",
	"bad_response",
	"concurrency_limited",
	"proxy_env",
]);

export class CimdFetchError extends Error {
	readonly category: CimdFetchErrorCategory;

	constructor(category: CimdFetchErrorCategory) {
		// The message is the category only: never include URLs or response data.
		super(category);
		this.name = "CimdFetchError";
		this.category = category;
	}
}

export interface CimdFetchOptions {
	/** Total deadline from DNS start to the last response byte (default 5 s). */
	timeoutMs?: number;
	/** Maximum response size in bytes (default 5120). */
	maxBytes?: number;
	/** Injectable for tests; production uses the default A/AAAA resolver. */
	resolver?: CimdResolver;
	/** Injectable for tests; production uses node:https.request directly. */
	connector?: CimdConnector;
	/**
	 * Test-harness-only escape hatch for a local HTTPS server on loopback.
	 * Never configured from environment variables in production.
	 */
	allowLoopbackForTests?: boolean;
	now?: () => number;
}

export interface CimdFetchResult {
	text: string;
	cacheControl: string | null;
	status: 200;
}

function errorCode(error: unknown): string | undefined {
	if (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		typeof (error as { code?: unknown }).code === "string"
	) {
		return (error as { code: string }).code;
	}
	return undefined;
}

async function resolveFamily(
	resolve: (hostname: string) => Promise<string[]>,
	hostname: string,
): Promise<string[]> {
	try {
		return await resolve(hostname);
	} catch (error) {
		const code = errorCode(error);
		if (
			code === "ENOTFOUND" ||
			code === "ENODATA" ||
			code === "EAI_NONAME" ||
			code === "EAI_NODATA"
		) {
			return [];
		}
		throw new CimdFetchError("dns_error");
	}
}

/** Production resolver: asks for both A and AAAA records (no system lookup). */
export const defaultCimdResolver: CimdResolver = async (hostname) => {
	const [ipv4, ipv6] = await Promise.all([
		resolveFamily(dnsPromises.resolve4, hostname),
		resolveFamily(dnsPromises.resolve6, hostname),
	]);
	const addresses: CimdResolvedAddress[] = [
		...ipv4.map((address) => ({ address, family: 4 as const })),
		...ipv6.map((address) => ({ address, family: 6 as const })),
	];
	if (addresses.length === 0) throw new CimdFetchError("dns_error");
	return addresses;
};

function validateResolvedAddresses(
	addresses: readonly CimdResolvedAddress[],
	allowLoopbackForTests: boolean,
): CimdResolvedAddress[] {
	if (!Array.isArray(addresses) || addresses.length === 0) {
		throw new CimdFetchError("dns_error");
	}
	const pinned: CimdResolvedAddress[] = [];
	for (const entry of addresses) {
		if (typeof entry?.address !== "string") {
			throw new CimdFetchError("invalid_address");
		}
		const parsed = parseIpAddress(entry.address);
		if (!parsed) throw new CimdFetchError("invalid_address");
		const forbidden = isForbiddenParsedIp(parsed);
		if (forbidden) {
			if (
				allowLoopbackForTests &&
				isLoopbackParsedIp(parsed) &&
				(parsed.family === 4 || parsed.family === 6)
			) {
				// Allowed only by the injected test harness for a local HTTPS server.
			} else {
				throw new CimdFetchError("forbidden_address");
			}
		}
		pinned.push({ address: entry.address.trim(), family: parsed.family });
	}
	if (pinned.length === 0) throw new CimdFetchError("dns_error");
	return pinned;
}

/**
 * Creates the custom `lookup` passed to node:https.request. It returns only
 * addresses that were already resolved and validated once; it NEVER calls DNS
 * again (pinning against DNS rebinding). Supports both `all: true` (Node 20+
 * happy-eyeballs style) and the legacy single-address callback.
 */
export function createPinnedLookup(
	addresses: readonly CimdResolvedAddress[],
): NonNullable<https.RequestOptions["lookup"]> {
	const pinned = addresses.map((entry) => ({
		address: entry.address,
		family: entry.family,
	}));
	const lookup = (
		_hostname: string,
		optionsOrCallback: unknown,
		maybeCallback?: unknown,
	): void => {
		let options: { all?: boolean; family?: number } = {};
		let callback: (...args: unknown[]) => void;
		if (typeof optionsOrCallback === "function") {
			callback = optionsOrCallback as (...args: unknown[]) => void;
		} else if (typeof optionsOrCallback === "number") {
			options = { family: optionsOrCallback };
			callback = maybeCallback as (...args: unknown[]) => void;
		} else {
			if (typeof optionsOrCallback === "object" && optionsOrCallback !== null) {
				options = optionsOrCallback as { all?: boolean; family?: number };
			}
			callback = maybeCallback as (...args: unknown[]) => void;
		}
		const family =
			options.family === 4 || options.family === 6 ? options.family : undefined;
		const filtered =
			family === undefined
				? pinned
				: pinned.filter((entry) => entry.family === family);
		if (filtered.length === 0) {
			const error = Object.assign(new Error("ENOTFOUND"), {
				code: "ENOTFOUND",
			});
			callback(error);
			return;
		}
		if (options.all === true) {
			callback(
				null,
				filtered.map((entry) => ({
					address: entry.address,
					family: entry.family,
				})),
			);
			return;
		}
		const first = filtered[0];
		callback(null, first.address, first.family);
	};
	return lookup as unknown as NonNullable<https.RequestOptions["lookup"]>;
}

function headerValue(value: string | string[] | undefined): string | undefined {
	if (Array.isArray(value)) return value[0];
	return value;
}

function isJsonContentType(value: string): boolean {
	const mediaType = value.split(";", 1)[0]?.trim().toLowerCase() ?? "";
	if (mediaType === "application/json") return true;
	return /^application\/[a-z0-9!#$&^_.+-]+\+json$/.test(mediaType);
}

const defaultConnector: CimdConnector = (options, callback) =>
	https.request(options, callback);

/**
 * Fetches a Client ID Metadata Document with strict SSRF, timeout, redirect,
 * content-type, compression and size protections.
 */
export function fetchCimdDocument(
	parsed: ParsedCimdClientId,
	options: CimdFetchOptions = {},
): Promise<CimdFetchResult> {
	if (findNonEmptyProxyEnv(process.env) !== null) {
		return Promise.reject(new CimdFetchError("proxy_env"));
	}
	const timeoutMs = options.timeoutMs ?? CIMD_TIMEOUT_MS;
	const maxBytes = options.maxBytes ?? CIMD_MAX_BYTES;
	const now = options.now ?? Date.now;
	const resolver = options.resolver ?? defaultCimdResolver;
	const connector = options.connector ?? defaultConnector;
	const allowLoopbackForTests = options.allowLoopbackForTests === true;

	return new Promise<CimdFetchResult>((resolve, reject) => {
		let settled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let activeRequest: ClientRequest | undefined;
		let activeResponse: IncomingMessage | undefined;

		const finishResolve = (value: CimdFetchResult) => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			resolve(value);
		};
		const fail = (error: CimdFetchError) => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			try {
				activeResponse?.destroy();
			} catch {
				// Already destroyed.
			}
			try {
				activeRequest?.destroy();
			} catch {
				// Already destroyed.
			}
			reject(error);
		};

		const deadline = now() + timeoutMs;
		timer = setTimeout(() => fail(new CimdFetchError("timeout")), timeoutMs);

		void (async () => {
			try {
				let resolved: CimdResolvedAddress[];
				try {
					resolved = await resolver(parsed.hostnameAscii);
				} catch (error) {
					throw error instanceof CimdFetchError
						? error
						: new CimdFetchError("dns_error");
				}
				if (settled) return;
				if (now() >= deadline) throw new CimdFetchError("timeout");
				if (findNonEmptyProxyEnv(process.env) !== null) {
					throw new CimdFetchError("proxy_env");
				}
				const pinned = validateResolvedAddresses(
					resolved,
					allowLoopbackForTests,
				);
				const lookup = createPinnedLookup(pinned);
				const requestOptions: https.RequestOptions = {
					hostname: parsed.hostnameAscii,
					port: 443,
					path: parsed.requestPath,
					method: "GET",
					agent: false,
					headers: {
						Host: parsed.hostnameAscii,
						Accept: "application/json",
						"Accept-Encoding": "identity",
						Connection: "close",
					},
					servername: parsed.hostnameAscii,
					lookup,
					rejectUnauthorized: true,
				};
				const request = connector(requestOptions, (response) => {
					if (settled) {
						response.resume();
						return;
					}
					activeResponse = response;
					const status = response.statusCode ?? 0;
					if (status >= 300 && status < 400) {
						response.resume();
						fail(new CimdFetchError("redirect"));
						return;
					}
					if (status !== 200) {
						response.resume();
						fail(new CimdFetchError("http_status"));
						return;
					}
					const contentType = headerValue(response.headers["content-type"]);
					if (!contentType || !isJsonContentType(contentType)) {
						response.resume();
						fail(new CimdFetchError("content_type"));
						return;
					}
					const contentEncoding = headerValue(
						response.headers["content-encoding"],
					);
					if (
						contentEncoding &&
						contentEncoding.trim() !== "" &&
						contentEncoding.trim().toLowerCase() !== "identity"
					) {
						response.resume();
						fail(new CimdFetchError("encoding"));
						return;
					}
					const contentLength = headerValue(response.headers["content-length"]);
					if (contentLength !== undefined) {
						const trimmedLength = contentLength.trim();
						if (!/^\d+$/.test(trimmedLength)) {
							response.resume();
							fail(new CimdFetchError("bad_response"));
							return;
						}
						if (Number(trimmedLength) > maxBytes) {
							response.resume();
							fail(new CimdFetchError("too_large"));
							return;
						}
					}
					const chunks: Buffer[] = [];
					let total = 0;
					response.on("data", (chunk: Buffer | string) => {
						if (settled) return;
						const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
						total += buffer.length;
						if (total > maxBytes) {
							fail(new CimdFetchError("too_large"));
							return;
						}
						chunks.push(buffer);
					});
					response.on("end", () => {
						if (settled) return;
						if (now() >= deadline) {
							fail(new CimdFetchError("timeout"));
							return;
						}
						finishResolve({
							text: Buffer.concat(chunks).toString("utf8"),
							cacheControl:
								headerValue(response.headers["cache-control"]) ?? null,
							status: 200,
						});
					});
					response.on("error", () => fail(new CimdFetchError("network")));
					response.on("aborted", () => fail(new CimdFetchError("network")));
				});
				activeRequest = request;
				request.on("error", () => fail(new CimdFetchError("network")));
				request.end();
			} catch (error) {
				if (error instanceof CimdFetchError) fail(error);
				else fail(new CimdFetchError("network"));
			}
		})();
	});
}

/** Exposed for unit tests to assert the closed category set. */
export function isCimdFetchErrorCategory(value: string): boolean {
	return CIMD_FETCH_ERROR_CATEGORIES.has(value);
}
