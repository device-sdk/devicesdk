import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import os from "node:os";
import path from "node:path";
import { EXIT } from "../exitCodes.js";
import { emitJsonError, isJsonMode } from "../output.js";
import {
	chooseServer,
	type DiscoveredServer,
	discoverServers,
} from "./mdnsDiscovery.js";

/** Default per-request timeout: a stalled server must not hang the CLI. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

const MAX_FETCH_PAGES = 100;

let verboseLogging = false;

export function setVerbose(verbose: boolean): void {
	verboseLogging = verbose;
}

/** True once any command turned on verbose logging (via setVerbose). */
export function isVerboseLogging(): boolean {
	return verboseLogging;
}

// DeviceSDK is self-hosted: there is no default cloud endpoint. The server
// URL comes from (in precedence order) the DEVICESDK_API_URL env var, an
// explicit `--host` flag (setApiUrl), the host stored in
// ~/.devicesdk/credentials.json by `devicesdk login --host <url>`, or - as a
// last resort - a search on the local network over mDNS.
let apiUrlOverride: string | null = null;
let storedHostCache: string | null | undefined;
let mdnsHostCache: string | null | undefined;

/**
 * Normalizes a user-supplied host: adds http:// when no scheme is given.
 *
 * The default stays http:// for backwards compatibility with explicit
 * plaintext development servers. Production servers serve TLS by default; an
 * http:// URL sent to one fails with the stable `tls_required` code and a hint
 * to switch to https:// instead of breaking existing plaintext setups silently.
 */
export function normalizeHost(host: string): string {
	const trimmed = host.trim().replace(/\/+$/, "");
	if (/^https?:\/\//.test(trimmed)) return trimmed;
	return `http://${trimmed}`;
}

export function setApiUrl(url: string): void {
	apiUrlOverride = normalizeHost(url);
}

function readStoredHost(): string | null {
	try {
		const raw = readFileSync(
			path.join(os.homedir(), ".devicesdk", "credentials.json"),
			"utf-8",
		);
		const parsed = JSON.parse(raw) as { host?: unknown };
		return typeof parsed.host === "string" && parsed.host ? parsed.host : null;
	} catch {
		return null;
	}
}

/** Never guess: a deploy to the wrong server changes real hardware. */
function failToChoose(servers: DiscoveredServer[]): never {
	const message = "Found DeviceSDK servers on the network. Choose one:";
	const commands = servers.map(
		({ name, url }) => `devicesdk login --host ${url}  # ${name}`,
	);
	if (isJsonMode()) {
		emitJsonError(`${message} ${servers.map(({ url }) => url).join(", ")}`, {
			code: "no_server_configured",
			docs: "https://docs.devicesdk.com/cli/login/",
		});
	} else {
		console.error(`✗ ${message}\n\n  ${commands.join("\n  ")}\n`);
	}
	process.exit(EXIT.GENERIC);
}

export async function getApiUrl(): Promise<string> {
	if (process.env.DEVICESDK_API_URL) {
		// Normalize the env var the same way as --host / stored hosts so a bare
		// "192.168.1.5:8080" does not produce cryptic fetch failures.
		return normalizeHost(process.env.DEVICESDK_API_URL);
	}
	if (apiUrlOverride) return apiUrlOverride;
	if (storedHostCache === undefined) storedHostCache = readStoredHost();
	if (storedHostCache) return storedHostCache;

	if (mdnsHostCache === undefined) {
		const servers = await discoverServers();
		const server = chooseServer(servers);
		mdnsHostCache = server?.url ?? null;
		// Informational only. Keep stdout/stderr clean in JSON mode so the
		// caller's parser sees nothing but envelopes and events.
		if (server && !isJsonMode()) {
			console.error(
				`✓ Discovered DeviceSDK server ${server.name} at ${server.url} via mDNS.`,
			);
			for (const { name, url } of servers) {
				if (name !== server.name) console.error(`  Also found: ${name} ${url}`);
			}
			console.error(
				"  Use `devicesdk login --host <url>` to pin a different server.\n",
			);
		}
		if (!server && servers.length > 0) failToChoose(servers);
	}
	if (mdnsHostCache) return mdnsHostCache;

	if (isJsonMode()) {
		emitJsonError(
			"No DeviceSDK server configured. Run `devicesdk login --host https://<server>:8080` (plaintext development servers use http://) or set DEVICESDK_API_URL.",
			{
				code: "no_server_configured",
				docs: "https://docs.devicesdk.com/cli/login/",
			},
		);
	} else {
		console.error("✗ Error: No DeviceSDK server configured.\n");
		console.error(
			"  Connect this CLI to your self-hosted server with:\n" +
				"    NODE_EXTRA_CA_CERTS=/path/to/data/tls/ca.pem devicesdk login --host https://<server>:8080\n\n" +
				"  Production servers use HTTPS with the CA at DATA_DIR/tls/ca.pem;\n" +
				"  use http://<server>:8080 only for an explicit plaintext dev server.\n" +
				"  Or set the DEVICESDK_API_URL environment variable.",
		);
	}
	process.exit(EXIT.GENERIC);
}

export interface ApiResponse<T> {
	success: boolean;
	result: T;
}

export interface ApiError {
	success: false;
	error: {
		message: string;
		code?: string;
	};
}

/**
 * Error thrown by every CLI ↔ API call when the response is non-2xx.
 *
 * `statusCode` is the HTTP status. `code` is a stable identifier (e.g.
 * `"invalid_token"`, `"FIRMWARE_NOT_PUBLISHED"`) suitable for `===` comparison.
 * `docs` is an absolute URL to a docs page explaining the error. `hint` is the
 * server's actionable next step (e.g. which scope to request) and is surfaced
 * verbatim in both human and JSON output.
 *
 * @example
 * try { await deploy(); }
 * catch (err) {
 *   if (err instanceof DeviceSDKApiError) {
 *     if (err.code === "invalid_token") await login();
 *     console.error(err.message);
 *     if (err.hint) console.error(err.hint);
 *     if (err.docs) console.error(`See ${err.docs}`);
 *   }
 * }
 */
export class DeviceSDKApiError extends Error {
	constructor(
		message: string,
		public statusCode: number,
		public code?: string,
		public docs?: string,
		public responseBody?: unknown,
		public hint?: string,
	) {
		super(message);
		this.name = "DeviceSDKApiError";
	}
}

const AUTH_EXPIRED_CODES = new Set([
	"invalid_refresh_token",
	"invalid_token",
	"invalid_cli_token",
	"missing_credentials",
	"unauthorized",
]);

// Programmatic error codes are short ASCII identifiers (e.g.
// `FIRMWARE_NOT_PUBLISHED`, `invalid_refresh_token`). Anything else - full
// sentences, punctuation, very long strings - is a human message that must not
// pollute `DeviceSDKApiError.code`, since downstream consumers compare it with
// `===` against a known code.
function looksLikeErrorCode(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.length > 0 &&
		value.length <= 64 &&
		/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)
	);
}

function looksLikeUrl(value: unknown): value is string {
	return (
		typeof value === "string" &&
		(value.startsWith("https://") || value.startsWith("http://"))
	);
}

export interface ParsedErrorBody {
	message: string | undefined;
	code: string | undefined;
	docs: string | undefined;
	hint: string | undefined;
}

// Tolerate both the canonical
// `{ success: false, error: "string", code?, hint?, docs? }`
// and the legacy `{ error: { message, code } }` response shapes. Returns the
// human message, a stable identifier-shaped code, and the optional actionable
// hint and docs URL.
export function parseErrorBody(data: unknown): ParsedErrorBody {
	const obj = (data ?? undefined) as
		| { error?: unknown; code?: unknown; docs?: unknown; hint?: unknown }
		| undefined;
	const errorField = obj?.error;
	const errorString = typeof errorField === "string" ? errorField : undefined;
	const errorObject =
		errorField && typeof errorField === "object"
			? (errorField as {
					message?: unknown;
					code?: unknown;
					docs?: unknown;
					hint?: unknown;
				})
			: undefined;
	const message =
		(typeof errorObject?.message === "string"
			? errorObject.message
			: undefined) ?? errorString;
	const explicitCode = obj?.code ?? errorObject?.code;
	const code = looksLikeErrorCode(explicitCode)
		? explicitCode
		: looksLikeErrorCode(errorString)
			? errorString
			: undefined;
	const docsField = obj?.docs ?? errorObject?.docs;
	const docs = looksLikeUrl(docsField) ? docsField : undefined;
	const hintField = obj?.hint ?? errorObject?.hint;
	const hint =
		typeof hintField === "string" && hintField ? hintField : undefined;
	return { message, code, docs, hint };
}

function isAuthExpired(status: number, code: string | undefined): boolean {
	return status === 401 && code !== undefined && AUTH_EXPIRED_CODES.has(code);
}

// Build the human-facing message for an error response. Auth-expired sessions
// collapse to a single line; other 401s append a re-auth hint to whatever the
// server said; everything else falls back to a generic status line.
export function buildErrorMessage(
	status: number,
	parsed: ParsedErrorBody,
): string {
	if (isAuthExpired(status, parsed.code)) {
		return "Session expired - run `devicesdk login`.";
	}
	const base = parsed.message || `Request failed with status ${status}`;
	if (status === 401) {
		return `${base}\nPlease run \`devicesdk login\` to re-authenticate.`;
	}
	return base;
}

// Verbose mode is the escape hatch for raw response bodies; otherwise we keep
// the user-facing surface to a single line. Dumping JSON for every 4xx burns
// user attention without telling them what to do.
export function dumpResponseBodyIfVerbose(
	status: number,
	data: unknown,
	responseText: string | undefined,
): void {
	if (!verboseLogging || isJsonMode()) return;
	if ((data === null || data === undefined) && !responseText) return;
	console.error(`\nResponse body (${status}):`);
	try {
		console.error(JSON.stringify(data ?? responseText, null, 2));
	} catch {
		console.error(responseText ?? "");
	}
}

/**
 * A transport-level failure with a stable CLI code and an actionable hint
 * (untrusted/expired/mismatched TLS certificate, wrong scheme for the server).
 * Extends DeviceSDKApiError so every command's existing code/hint handling
 * surfaces it unchanged; `statusCode` is 0 because no HTTP response arrived.
 */
export class DeviceSDKNetworkError extends DeviceSDKApiError {
	constructor(message: string, code: string, hint: string, cause?: unknown) {
		super(message, 0, code, undefined, undefined, hint);
		this.name = "DeviceSDKNetworkError";
		if (cause !== undefined) {
			(this as Error & { cause?: unknown }).cause = cause;
		}
	}
}

interface ErrorDiagnostics {
	codes: Set<string>;
	messages: string[];
}

function collectErrorDiagnostics(
	error: unknown,
	out: ErrorDiagnostics,
	seen = new Set<unknown>(),
	depth = 0,
): void {
	if (!error || typeof error !== "object" || depth > 6 || seen.has(error)) {
		return;
	}
	seen.add(error);
	const obj = error as {
		code?: unknown;
		errno?: unknown;
		message?: unknown;
		cause?: unknown;
		errors?: unknown;
	};
	if (typeof obj.code === "string" && obj.code) out.codes.add(obj.code);
	if (typeof obj.errno === "string" && obj.errno) out.codes.add(obj.errno);
	if (typeof obj.message === "string" && obj.message) {
		out.messages.push(obj.message);
	}
	if (obj.cause !== undefined) {
		collectErrorDiagnostics(obj.cause, out, seen, depth + 1);
	}
	if (Array.isArray(obj.errors)) {
		for (const nested of obj.errors) {
			collectErrorDiagnostics(nested, out, seen, depth + 1);
		}
	}
}

const UNTRUSTED_CA_CODES = new Set([
	"DEPTH_ZERO_SELF_SIGNED_CERT",
	"SELF_SIGNED_CERT_IN_CHAIN",
	"UNABLE_TO_VERIFY_LEAF_SIGNATURE",
	"UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
	"UNABLE_TO_GET_ISSUER_CERT",
	"CERT_UNTRUSTED",
	"ERR_TLS_CERT_UNTRUSTED",
	"ERR_TLS_CERT_SIGNER_NOT_FOUND",
]);

const TLS_CA_GUIDANCE =
	"Copy the server's DATA_DIR/tls/ca.pem over a channel you already trust (e.g. scp/SSH), compare the output of `openssl x509 -in <DATA_DIR>/tls/ca.pem -noout -fingerprint -sha256` run on the server with the same command on the received file, and set NODE_EXTRA_CA_CERTS=/path/to/ca.pem before the Node process starts. Use `devicesdk tls status` or GET /v1/admin/tls only from a machine that already trusts the CA. Never disable TLS verification.";

function tlsRequiredHint(host: string): string {
	return `Use https://${host} for this server (for example \`devicesdk login --host https://${host}\` or DEVICESDK_API_URL=https://${host}). If any request already went over http:// on an untrusted network, revoke/rotate the token you used: it may have been sent in cleartext. ${TLS_CA_GUIDANCE}`;
}

export function tlsRequiredError(
	rawUrl: string,
	options: { cause?: unknown; message?: string } = {},
): DeviceSDKNetworkError {
	const url = parseRequestUrl(rawUrl);
	const host = url?.host ?? rawUrl;
	return new DeviceSDKNetworkError(
		options.message ??
			`The server at ${host} is speaking TLS (HTTPS), but the CLI connected with http://.`,
		"tls_required",
		tlsRequiredHint(host),
		options.cause,
	);
}

interface NetworkClassification {
	code: string;
	message: string;
	hint: string;
}

function parseRequestUrl(raw: string): URL | null {
	try {
		const url = new URL(raw);
		if (url.protocol === "ws:") {
			return new URL(`http://${url.host}${url.pathname}${url.search}`);
		}
		if (url.protocol === "wss:") {
			return new URL(`https://${url.host}${url.pathname}${url.search}`);
		}
		if (url.protocol === "http:" || url.protocol === "https:") return url;
	} catch {
		// not a URL we can reason about
	}
	return null;
}

function classifyNetworkDiagnostics(
	diag: ErrorDiagnostics,
	url: URL,
): NetworkClassification | null {
	const text = diag.messages.join(" | ").toLowerCase();
	const host = url.host;
	if (
		diag.codes.has("ERR_TLS_CERT_ALTNAME_INVALID") ||
		/hostname\/ip does not match certificate'?s? altnames?|is not in the cert'?s? altnames?|does not match certificate|hostname mismatch|ip address mismatch/.test(
			text,
		)
	) {
		return {
			code: "tls_hostname_mismatch",
			message: `The server's TLS certificate does not match ${url.hostname}.`,
			hint: `Connect using a hostname or IP listed in the certificate SANs (configure the server's hostname/MDNS_HOSTNAME or use a reverse proxy certificate that covers ${url.hostname}), and trust the server CA DATA_DIR/tls/ca.pem with NODE_EXTRA_CA_CERTS=/path/to/ca.pem set before Node starts. Do not disable TLS verification.`,
		};
	}
	if (
		diag.codes.has("CERT_HAS_EXPIRED") ||
		/certificate has expired|expired certificate/.test(text)
	) {
		return {
			code: "tls_cert_expired",
			message: `The server's TLS certificate for ${host} has expired.`,
			hint: "Restart the DeviceSDK server so it rotates the expired leaf under DATA_DIR/tls/ (or fix this machine's clock). If the CA changed, trust DATA_DIR/tls/ca.pem with NODE_EXTRA_CA_CERTS=/path/to/ca.pem set before Node starts. Do not disable TLS verification.",
		};
	}
	if (
		diag.codes.has("CERT_NOT_YET_VALID") ||
		/certificate is not yet valid|not yet valid/.test(text)
	) {
		return {
			code: "tls_cert_not_yet_valid",
			message: `The server's TLS certificate for ${host} is not valid yet.`,
			hint: "Check this machine's clock; if it is correct, restart the DeviceSDK server to regenerate the leaf under DATA_DIR/tls/ and trust DATA_DIR/tls/ca.pem with NODE_EXTRA_CA_CERTS=/path/to/ca.pem set before Node starts. Do not disable TLS verification.",
		};
	}
	for (const code of diag.codes) {
		if (UNTRUSTED_CA_CODES.has(code)) {
			return {
				code: "tls_untrusted_ca",
				message: `Could not verify the server's TLS certificate for ${host}: the CA is not trusted.`,
				hint: TLS_CA_GUIDANCE,
			};
		}
	}
	if (
		/self[- ]signed certificate|unable to verify the first certificate|unable to get local issuer certificate|certificate issuer.*not found|unable to get issuer certificate/.test(
			text,
		)
	) {
		return {
			code: "tls_untrusted_ca",
			message: `Could not verify the server's TLS certificate for ${host}: the CA is not trusted.`,
			hint: TLS_CA_GUIDANCE,
		};
	}
	if (url.protocol === "https:") {
		const wrongVersion =
			diag.codes.has("ERR_SSL_WRONG_VERSION_NUMBER") ||
			diag.codes.has("ERR_SSL_PACKET_LENGTH_TOO_LONG") ||
			diag.codes.has("ERR_SSL_UNEXPECTED_RECORD") ||
			/wrong version number|tls_validate_record_header|packet length too long|http request sent to https port/.test(
				text,
			) ||
			(/wrong version number|ssl routines/.test(text) &&
				diag.codes.has("EPROTO"));
		if (wrongVersion) {
			return {
				code: "plaintext_server",
				message: `The server at ${host} answered plain HTTP, but the CLI connected with https://.`,
				hint: `Use http://${host} only if this is your own server running in explicit plaintext mode (TLS_ENABLED=0 + DEVICESDK_ALLOW_PLAINTEXT=1). Production DeviceSDK servers serve TLS by default; trust DATA_DIR/tls/ca.pem with NODE_EXTRA_CA_CERTS=/path/to/ca.pem set before the Node process starts. Do not disable TLS verification.`,
			};
		}
	}
	return null;
}

export type TlsProbeResult = "tls" | "not_tls" | "unreachable";

/** Probe whether an http:// host/port completes a TLS handshake. */
async function probeTlsUrl(url: URL): Promise<TlsProbeResult> {
	if (url.protocol !== "http:") return "unreachable";
	const hostname = url.hostname.replace(/^\[|\]$/g, "");
	const port = Number(url.port || 80);
	const { connect } = await import("node:tls");
	return new Promise((resolve) => {
		let settled = false;
		let tcpConnected = false;
		const finish = (
			value: TlsProbeResult,
			socket?: {
				destroy: () => void;
				end: () => void;
				unref?: () => void;
			},
		) => {
			if (settled) return;
			settled = true;
			try {
				if (value === "tls" && socket) {
					// Finish the handshake gracefully without sending application
					// data, then release the socket briefly later.
					socket.end();
					socket.unref?.();
					const timer = setTimeout(() => {
						try {
							socket.destroy();
						} catch {
							// best effort
						}
					}, 50);
					timer.unref?.();
				} else {
					socket?.destroy();
				}
			} catch {
				// best effort
			}
			resolve(value);
		};
		try {
			let socket: ReturnType<typeof connect> | undefined;
			socket = connect(
				{
					host: hostname,
					port,
					...(isIP(hostname) ? {} : { servername: hostname }),
					rejectUnauthorized: false,
				},
				() => finish("tls", socket),
			);
			socket.on("connect", () => {
				tcpConnected = true;
			});
			socket.setTimeout(1500, () => {
				finish(tcpConnected ? "not_tls" : "unreachable", socket);
			});
			socket.on("error", () => {
				finish(tcpConnected ? "not_tls" : "unreachable", socket);
			});
		} catch {
			resolve("unreachable");
		}
	});
}

export async function probeTlsEndpoint(
	rawUrl: string,
): Promise<TlsProbeResult> {
	const url = parseRequestUrl(rawUrl);
	if (!url) return "unreachable";
	return probeTlsUrl(url);
}

/**
 * Classifies fetch/WebSocket transport failures from the error's `cause`
 * chain (Node, Bun and undici shapes) into stable codes with actionable hints.
 * Returns null for failures outside these TLS/scheme categories so existing
 * error handling and codes stay unchanged.
 */
export async function classifyTransportError(
	error: unknown,
	rawUrl: string,
): Promise<DeviceSDKNetworkError | null> {
	if (error instanceof DeviceSDKNetworkError) return error;
	const url = parseRequestUrl(rawUrl);
	if (!url) return null;
	const diagnostics: ErrorDiagnostics = { codes: new Set(), messages: [] };
	collectErrorDiagnostics(error, diagnostics);
	const match = classifyNetworkDiagnostics(diagnostics, url);
	if (match) {
		return new DeviceSDKNetworkError(
			match.message,
			match.code,
			match.hint,
			error,
		);
	}
	if (url.protocol === "http:" && (await probeTlsUrl(url)) === "tls") {
		return tlsRequiredError(url.toString(), { cause: error });
	}
	return null;
}

/**
 * Wraps fetch for CLI/API calls: TLS/scheme failures become a
 * DeviceSDKNetworkError, while aborts and all other failures propagate exactly
 * as before (timeouts are mapped by runWithTimeout).
 */
export async function fetchWithNetworkErrors(
	input: string,
	init?: RequestInit,
): Promise<Response> {
	try {
		return await fetch(input, init);
	} catch (error) {
		if (isAbortError(error)) throw error;
		const classified = await classifyTransportError(error, input);
		if (classified) throw classified;
		throw error;
	}
}

/**
 * Thrown when an API request is aborted by the client-side timeout. Distinct
 * from {@link DeviceSDKApiError} (HTTP failures) and transport errors, so
 * callers can tell "server is unreachable / not responding" apart from "the
 * server answered with an error".
 */
export class DeviceSDKTimeoutError extends Error {
	constructor(timeoutMs: number) {
		super(`Server not responding after ${Math.round(timeoutMs / 1000)}s`);
		this.name = "DeviceSDKTimeoutError";
	}
}

export interface RequestOptions extends RequestInit {
	/** Abort the request after this many ms. Defaults to 60_000. */
	timeoutMs?: number;
}

function isAbortError(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		(error as { name?: unknown }).name === "AbortError"
	);
}

/**
 * Runs `run` with an abort signal that fires after `timeoutMs`. If the timeout
 * fires first, rejects with {@link DeviceSDKTimeoutError}; aborts requested by
 * the caller (via a signal they pass through) propagate unchanged.
 */
export async function runWithTimeout<T>(
	run: (signal: AbortSignal) => Promise<T>,
	timeoutMs: number,
): Promise<T> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		return await run(controller.signal);
	} catch (error) {
		if (controller.signal.aborted && isAbortError(error)) {
			throw new DeviceSDKTimeoutError(timeoutMs);
		}
		throw error;
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Composes multiple abort signals into a single one. Uses `AbortSignal.any`
 * when available; otherwise a tiny fallback forwards each signal's abort
 * (including already-aborted inputs) to a fresh controller - so a timeout and
 * a caller-supplied signal are BOTH honored on every supported engine. Call
 * `dispose()` once the composed signal is no longer needed to drop listeners.
 */
function composeAbortSignals(signals: AbortSignal[]): {
	signal: AbortSignal;
	dispose: () => void;
} {
	if (typeof AbortSignal.any === "function") {
		return { signal: AbortSignal.any(signals), dispose: () => {} };
	}
	const controller = new AbortController();
	const abort = () => controller.abort();
	const live = signals.filter((s) => !s.aborted);
	for (const s of live) s.addEventListener("abort", abort);
	// An input that is already aborted must abort the composed signal
	// immediately (fetch should fail fast, not wait for the timeout).
	if (signals.some((s) => s.aborted)) controller.abort();
	return {
		signal: controller.signal,
		dispose: () => {
			for (const s of live) s.removeEventListener("abort", abort);
		},
	};
}

/**
 * Combines the caller's abort signal with the runWithTimeout timeout signal.
 * Returns the composed signal plus a dispose() that releases the listeners.
 */
function combineSignals(
	callerSignal: AbortSignal | null | undefined,
	timeoutSignal: AbortSignal,
): { signal: AbortSignal; dispose: () => void } {
	if (!callerSignal) {
		return { signal: timeoutSignal, dispose: () => {} };
	}
	return composeAbortSignals([callerSignal, timeoutSignal]);
}

export async function request<T>(
	endpoint: string,
	options: RequestOptions = {},
	token?: string,
	unwrapResult: boolean = true,
): Promise<T> {
	const url = `${await getApiUrl()}${endpoint}`;
	const { timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS, ...fetchOptions } = options;
	const method = fetchOptions.method || "GET";
	// `new Headers(...)` accepts both plain objects and Headers instances, so
	// callers passing a real Headers object no longer lose it.
	const headers = new Headers(fetchOptions.headers);
	if (!headers.has("Content-Type")) {
		headers.set("Content-Type", "application/json");
	}

	if (token) {
		headers.set("Authorization", `Bearer ${token}`);
	}

	if (verboseLogging && !isJsonMode()) {
		console.log(`[request] ${method} ${url}`);
	}

	return runWithTimeout(async (timeoutSignal) => {
		const combined = combineSignals(fetchOptions.signal, timeoutSignal);
		try {
			const response = await fetchWithNetworkErrors(url, {
				...fetchOptions,
				headers,
				signal: combined.signal,
			});

			if (verboseLogging && !isJsonMode()) {
				console.log(`[request] Response status: ${response.status}`);
			}

			const responseText = await response.text();
			let data: unknown = null;
			try {
				data = responseText ? JSON.parse(responseText) : null;
			} catch {
				// response is not JSON
			}

			if (!response.ok) {
				const parsed = parseErrorBody(data);
				dumpResponseBodyIfVerbose(response.status, data, responseText);
				throw new DeviceSDKApiError(
					buildErrorMessage(response.status, parsed),
					response.status,
					parsed.code,
					parsed.docs,
					data ?? responseText,
					parsed.hint,
				);
			}

			// Some endpoints return data directly, others wrap in { success, result }
			const envelope =
				data && typeof data === "object"
					? (data as { success?: boolean; result?: unknown })
					: null;

			if (unwrapResult && envelope?.success === false) {
				const parsed = parseErrorBody(data);
				throw new DeviceSDKApiError(
					parsed.message || "Request failed",
					response.status,
					parsed.code,
					parsed.docs,
					data,
					parsed.hint,
				);
			}

			return (
				unwrapResult && envelope?.result !== undefined
					? envelope.result
					: (data ?? responseText)
			) as T;
		} finally {
			combined.dispose();
		}
	}, timeoutMs);
}

export async function fetchAllPages<T>(
	endpoint: string,
	token: string,
): Promise<T[]> {
	const all: T[] = [];
	let page = 1;
	const per_page = 100;
	let hasMore = true;
	while (hasMore) {
		if (page > MAX_FETCH_PAGES) {
			throw new Error(
				`Server returned more than ${MAX_FETCH_PAGES} pages for ${endpoint}; refusing to page further.`,
			);
		}
		const result = await request<{
			items: T[];
			page: number;
			per_page: number;
			has_more: boolean;
		}>(`${endpoint}?page=${page}&per_page=${per_page}`, {}, token);
		all.push(...result.items);
		hasMore = result.has_more;
		page++;
	}
	return all;
}
