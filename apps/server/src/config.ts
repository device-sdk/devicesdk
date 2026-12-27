import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { networkInterfaces, hostname as osHostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type AlertsConfig, parseAlertsConfig } from "./alerts/config";
import {
	type DailyBackupConfig,
	parseDailyBackupConfig,
} from "./backup/dailyConfig";
import { DEFAULT_SCRIPT_BLOCK_TIMEOUT_MS } from "./foundation/consts";
import { parseCimdAllowedHosts } from "./oauth/cimd/allowlist";
import {
	CIMD_CACHE_DEFAULT_TTL_SECONDS,
	CIMD_CACHE_MAX_TTL_SECONDS,
	CIMD_CACHE_MIN_TTL_SECONDS,
	CIMD_DEFAULT_CACHE_MAX_ENTRIES,
	CIMD_DEFAULT_MAX_CONCURRENCY,
	CIMD_DEFAULT_RATE_GLOBAL_PER_MIN,
	CIMD_DEFAULT_RATE_PER_HOST_PER_MIN,
	CIMD_DEFAULT_RATE_PER_IP_PER_MIN,
	CIMD_DEFAULT_RATE_PER_URL_PER_MIN,
	CIMD_MAX_BYTES,
	CIMD_TIMEOUT_MS,
} from "./oauth/cimd/constants";
import { findNonEmptyProxyEnv } from "./oauth/cimd/proxyEnv";

export type SimulateSandboxMode = "auto" | "off" | "unsafe";

/** How `/mcp` answers 2025-era (legacy) MCP clients (plans/024). */
export type McpLegacyClients = "stateless" | "reject";

/** Execution policy for `devicesdk_simulate` (see mcp/simulationPolicy.ts). */
export interface SimulateConfig {
	/** `auto` (bubblewrap if usable), `off` (tool disabled), `unsafe` (opt-in). */
	mode: SimulateSandboxMode;
	/** Accept a caller-supplied `script`; SIMULATE_INLINE=false keeps deployed-only. */
	inlineEnabled: boolean;
}

export interface OAuthCimdConfig {
	/** OAUTH_CIMD_ENABLED: accept https:// client_id metadata documents. */
	enabled: boolean;
	/** Parsed OAUTH_CIMD_ALLOWED_HOSTS entries (exact, *.suffix or *). */
	allowedHosts: string[];
	/** Default cache TTL when no max-age is present, and bounds for clamping. */
	cacheTtlSeconds: number;
	cacheMinTtlSeconds: number;
	cacheMaxTtlSeconds: number;
	cacheMaxEntries: number;
	timeoutMs: number;
	maxBytes: number;
	maxConcurrency: number;
	ratePerUrlPerMinute: number;
	ratePerHostPerMinute: number;
	rateGlobalPerMinute: number;
	ratePerIpPerMinute: number;
}

export interface McpRateLimits {
	/** Every POST /mcp request, including tools/list and initialize. */
	requestsPerMinute: number;
	/** Tool calls that only read (scope `read`). */
	readPerMinute: number;
	/** Tool calls that write server state (scope `write`). */
	writePerMinute: number;
	/** Tool calls that command the physical device (scope `hardware`). */
	hardwarePerMinute: number;
	/** Credential-lifecycle calls (scope `admin`, e.g. token rotation). */
	adminPerMinute: number;
}

export interface ServerConfig {
	/** HTTP port serving API + WebSockets + dashboard SPA. */
	port: number;
	/** Root for all persistent state (SQLite DB, scripts, firmwares). */
	dataDir: string;
	/** "local" enables dev-friendly behavior (CORS for quasar dev, etc.). */
	env: "local" | "production";
	/** Allow new account registration (first account is always allowed). */
	allowRegistration: boolean;
	/** Set Secure on session cookies (enable when serving behind TLS). */
	secureCookies: boolean;
	/** Directory with built dashboard SPA to serve at /; empty disables. */
	publicDir: string;
	/** GitHub repo publishing the firmware releases the server fetches at boot. */
	firmwareRepo: string;
	/** Serve TLS/WSS on the main listener (production default). */
	tlsEnabled: boolean;
	/** Development-only explicit permission for plaintext HTTP/WS. */
	tlsAllowPlaintext: boolean;
	/** Operator CA PEM for pinned-proxy/download/TOFU mode; empty uses the server CA. */
	tlsPinnedCaFile: string;
	/** Advertise this server over mDNS as `<mdnsHostname>.local` for device discovery. */
	mdnsEnabled: boolean;
	/** Short mDNS hostname (no `.local`); override to run multiple servers on one LAN. */
	mdnsHostname: string;
	/** Run the MQTT broker, so that boards can connect with MQTT (MQTT_ENABLED). */
	mqttEnabled: boolean;
	/** Port of the MQTT broker: 8883 with TLS and 1883 without, or MQTT_PORT. */
	mqttPort: number;
	/** Extra device transports: `*.js` files that run inside the server. */
	pluginsDir: string;
	/**
	 * Trust X-Forwarded-For / X-Real-IP headers. Enable only when the server is
	 * behind a reverse proxy; otherwise clients can spoof their IP and bypass
	 * the brute-force rate limiter.
	 */
	trustProxy: boolean;
	/** Absolute path to the server log file. */
	logFile: string;
	dbPath: string;
	scriptsDir: string;
	firmwaresDir: string;
	/** Root for `POST /v1/admin/backup` archives (never inside scripts/). */
	backupsDir: string;
	/** A script that blocks its thread for this long is stopped and restarted. */
	scriptBlockTimeoutMs: number;
	/** Keep at most this many normal archives (0 keeps everything). */
	backupKeep: number;
	/** Keep at most this many pre-restore snapshots (0 keeps everything). */
	backupKeepPreRestore: number;
	/** The backup that the server creates every day (BACKUP_* env vars). */
	dailyBackup: DailyBackupConfig;
	/** PID file written by the running server; the restore command checks it. */
	serverPidPath: string;
	/** Present while an offline restore owns DATA_DIR; the server refuses to boot. */
	restoreLockPath: string;
	migrationsDir: string;
	/**
	 * Path to the build-time SQLite FTS5 docs index queried by
	 * devicesdk_docs_search (see scripts/build-docs-index.ts). Missing file is
	 * tolerated (dev checkouts that haven't run the server build) - the tool
	 * reports it as a hint to run the build rather than throwing.
	 */
	docsIndexPath: string;
	/**
	 * Per-token MCP rate limits (plans/016 F2.3), fixed one-minute windows.
	 * `0` disables a bucket. Classes mirror the token scopes: read tools,
	 * write tools and hardware tools, plus one bucket for every /mcp request.
	 */
	mcpRateLimits: McpRateLimits;
	/**
	 * How `/mcp` treats 2025-era MCP clients: `stateless` (default) serves
	 * them per request from the same server factory as modern 2026-07-28
	 * clients; `reject` refuses them with the unsupported-protocol-version
	 * error. Configured by MCP_LEGACY_CLIENTS.
	 */
	mcpLegacyClients: McpLegacyClients;
	/**
	 * Optional externally visible base URL (PUBLIC_URL) used to admit the
	 * deployment's public hostname in the `/mcp` Host/Origin allowlist.
	 */
	publicUrl: string | null;
	/**
	 * Canonical https issuer derived from PUBLIC_URL (trailing slashes
	 * removed); null when PUBLIC_URL is absent or not https. When set, the
	 * server emits `iss` on authorization redirects and advertises
	 * authorization_response_iss_parameter_supported.
	 */
	httpsIssuer: string | null;
	/** OAuth Client ID Metadata Documents (CIMD) settings. */
	oauthCimd: OAuthCimdConfig;
	/**
	 * Hostnames accepted in the `Host` and `Origin` headers on `/mcp`
	 * (DNS-rebinding / cross-origin protection). Snapshot computed once at
	 * startup: loopback, the mDNS name, the OS hostname, local interface
	 * addresses, the PUBLIC_URL hostname and MCP_ALLOWED_HOSTS. Restart after
	 * network/DNS changes or list the hostname explicitly.
	 */
	mcpAllowedHosts: string[];
	/** devicesdk_simulate execution policy (see SIMULATE_SANDBOX). */
	simulate: SimulateConfig;
	/**
	 * Server-side secret used for HMAC-SHA-256 hashing of API/CLI tokens.
	 * Prefer the API_TOKEN_SECRET env var; when omitted a random secret is
	 * generated once and persisted under DATA_DIR so token hashes remain
	 * stable across restarts.
	 */
	apiTokenSecret: string;
	/**
	 * Dedicated bearer token for `GET /metrics` (plans/022 I12). Read from
	 * METRICS_TOKEN or METRICS_TOKEN_FILE; null disables the endpoint (404).
	 * Never logged.
	 */
	metricsToken: string | null;
	/** Opt-in webhook/ntfy alerts (ALERT_* env vars). */
	alerts: AlertsConfig;
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
	if (value === undefined || value === "") return fallback;
	return !["0", "false", "no", "off"].includes(value.toLowerCase());
}

/** Non-negative integer (0 disables the bucket); invalid values fail at boot. */
function parseCount(
	raw: string | undefined,
	fallback: number,
	name: string,
): number {
	if (raw === undefined || raw.trim() === "") return fallback;
	const value = Number(raw);
	if (!Number.isInteger(value) || value < 0) {
		throw new Error(
			`Invalid ${name} "${raw}": expected an integer >= 0 (0 disables the bucket)`,
		);
	}
	return value;
}

function parseSimulateMode(raw: string | undefined): SimulateSandboxMode {
	const value = (raw ?? "auto").trim().toLowerCase();
	if (value === "auto" || value === "off" || value === "unsafe") {
		return value;
	}
	throw new Error(
		`Invalid SIMULATE_SANDBOX "${raw}": expected auto, off or unsafe`,
	);
}

function parsePublicUrl(raw: string | undefined): {
	url: string | null;
	hostname: string | null;
} {
	const value = raw?.trim();
	if (!value) return { url: null, hostname: null };
	let parsed: URL;
	try {
		parsed = new URL(value);
	} catch {
		throw new Error(
			`Invalid PUBLIC_URL "${raw}": expected an absolute http(s) URL`,
		);
	}
	if (
		(parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
		!parsed.hostname ||
		parsed.username ||
		parsed.password
	) {
		throw new Error(
			`Invalid PUBLIC_URL "${raw}": expected an absolute http(s) URL without credentials`,
		);
	}
	return { url: value, hostname: parsed.hostname.toLowerCase() };
}

function parsePositiveCount(
	raw: string | undefined,
	fallback: number,
	name: string,
): number {
	const value = parseCount(raw, fallback, name);
	if (value < 1) {
		throw new Error(`Invalid ${name} "${raw}": expected an integer >= 1`);
	}
	return value;
}

function parseCimdCacheTtl(raw: string | undefined): number {
	if (raw === undefined || raw.trim() === "") {
		return CIMD_CACHE_DEFAULT_TTL_SECONDS;
	}
	const value = Number(raw);
	if (
		!Number.isInteger(value) ||
		value < CIMD_CACHE_MIN_TTL_SECONDS ||
		value > CIMD_CACHE_MAX_TTL_SECONDS
	) {
		throw new Error(
			`Invalid OAUTH_CIMD_CACHE_TTL_SECONDS "${raw}": expected an integer between ${CIMD_CACHE_MIN_TTL_SECONDS} and ${CIMD_CACHE_MAX_TTL_SECONDS}`,
		);
	}
	return value;
}

function parseOAuthCimdConfig(
	env: Record<string, string | undefined>,
	httpsIssuer: string | null,
): OAuthCimdConfig {
	const enabled = parseBool(env.OAUTH_CIMD_ENABLED, false);
	const allowedHosts = parseCimdAllowedHosts(env.OAUTH_CIMD_ALLOWED_HOSTS);
	if (enabled) {
		const proxyVariable = findNonEmptyProxyEnv(env);
		if (proxyVariable) {
			throw new Error(
				`OAUTH_CIMD_ENABLED is incompatible with proxy environment variable ${proxyVariable}: the CIMD fetcher must connect directly and never through a proxy. Unset ${proxyVariable}; NO_PROXY is not relied on.`,
			);
		}
		if (!httpsIssuer) {
			throw new Error(
				"OAUTH_CIMD_ENABLED requires PUBLIC_URL to be an absolute https URL (it becomes the canonical issuer)",
			);
		}
		if (allowedHosts.length === 0) {
			throw new Error(
				"OAUTH_CIMD_ENABLED requires OAUTH_CIMD_ALLOWED_HOSTS with at least one exact host, *.suffix or *",
			);
		}
	}
	return {
		enabled,
		allowedHosts,
		cacheTtlSeconds: parseCimdCacheTtl(env.OAUTH_CIMD_CACHE_TTL_SECONDS),
		cacheMinTtlSeconds: CIMD_CACHE_MIN_TTL_SECONDS,
		cacheMaxTtlSeconds: CIMD_CACHE_MAX_TTL_SECONDS,
		cacheMaxEntries: parsePositiveCount(
			env.OAUTH_CIMD_CACHE_MAX_ENTRIES,
			CIMD_DEFAULT_CACHE_MAX_ENTRIES,
			"OAUTH_CIMD_CACHE_MAX_ENTRIES",
		),
		timeoutMs: CIMD_TIMEOUT_MS,
		maxBytes: CIMD_MAX_BYTES,
		maxConcurrency: parsePositiveCount(
			env.OAUTH_CIMD_MAX_CONCURRENCY,
			CIMD_DEFAULT_MAX_CONCURRENCY,
			"OAUTH_CIMD_MAX_CONCURRENCY",
		),
		ratePerUrlPerMinute: parseCount(
			env.OAUTH_CIMD_RATE_PER_URL_PER_MIN,
			CIMD_DEFAULT_RATE_PER_URL_PER_MIN,
			"OAUTH_CIMD_RATE_PER_URL_PER_MIN",
		),
		ratePerHostPerMinute: parseCount(
			env.OAUTH_CIMD_RATE_PER_HOST_PER_MIN,
			CIMD_DEFAULT_RATE_PER_HOST_PER_MIN,
			"OAUTH_CIMD_RATE_PER_HOST_PER_MIN",
		),
		rateGlobalPerMinute: parseCount(
			env.OAUTH_CIMD_RATE_GLOBAL_PER_MIN,
			CIMD_DEFAULT_RATE_GLOBAL_PER_MIN,
			"OAUTH_CIMD_RATE_GLOBAL_PER_MIN",
		),
		ratePerIpPerMinute: parseCount(
			env.OAUTH_CIMD_RATE_PER_IP_PER_MIN,
			CIMD_DEFAULT_RATE_PER_IP_PER_MIN,
			"OAUTH_CIMD_RATE_PER_IP_PER_MIN",
		),
	};
}

function parseMcpLegacyClients(raw: string | undefined): McpLegacyClients {
	const value = (raw ?? "stateless").trim().toLowerCase();
	if (value === "stateless" || value === "reject") return value;
	throw new Error(
		`Invalid MCP_LEGACY_CLIENTS "${raw}": expected stateless or reject`,
	);
}

/**
 * Hostnames accepted by the `/mcp` Host/Origin guard. The SDK validators are
 * port-agnostic and expect hostnames (IPv6 in brackets), so every entry is
 * normalised to lowercase and bracketed before matching.
 */
export function parseMcpAllowedHosts(
	raw: string | undefined,
	mdnsHostname: string,
	publicHost?: string | null,
): string[] {
	// Computed once at startup; network interface changes need a restart or an
	// explicit MCP_ALLOWED_HOSTS entry. Literal IP Hosts are accepted by the
	// route independently (DNS rebinding needs a DNS name).
	const hosts = new Set<string>(["localhost", "127.0.0.1", "[::1]"]);
	hosts.add(`${mdnsHostname}.local`.toLowerCase());
	if (publicHost) hosts.add(publicHost.toLowerCase());
	const hostname = osHostname().trim().toLowerCase();
	if (hostname) {
		hosts.add(hostname);
		hosts.add(`${hostname}.local`);
	}
	for (const [name, addresses] of Object.entries(networkInterfaces())) {
		if (/^(lo|docker|br-|veth|virbr)/.test(name)) continue;
		for (const address of addresses ?? []) {
			if (address.internal) continue;
			if (address.family === "IPv4") {
				hosts.add(address.address.toLowerCase());
			} else if (
				address.family === "IPv6" &&
				!address.address.startsWith("fe80:")
			) {
				hosts.add(`[${address.address.toLowerCase()}]`);
			}
		}
	}
	for (const token of (raw ?? "").split(",")) {
		const trimmed = token.trim().toLowerCase();
		if (!trimmed) continue;
		if (
			trimmed.includes("://") ||
			trimmed.includes("/") ||
			/\s/.test(trimmed)
		) {
			throw new Error(
				`Invalid MCP_ALLOWED_HOSTS entry "${token.trim()}": expected comma-separated hostnames without scheme or path`,
			);
		}
		let entry = trimmed;
		if (trimmed.includes(":")) {
			if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
				// Already a bracketed IPv6 literal.
			} else if ((trimmed.match(/:/g)?.length ?? 0) >= 2) {
				entry = `[${trimmed}]`;
			} else {
				throw new Error(
					`Invalid MCP_ALLOWED_HOSTS entry "${token.trim()}": hostnames only, no port`,
				);
			}
		}
		hosts.add(entry);
	}
	return [...hosts];
}

function parsePort(
	raw: string | undefined,
	fallback: number,
	name: string,
): number {
	const value = raw?.trim() || String(fallback);
	const port = Number(value);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new Error(
			`Invalid ${name} "${value}": expected an integer between 1 and 65535`,
		);
	}
	return port;
}

function loadMetricsToken(
	env: Record<string, string | undefined>,
): string | null {
	const fromEnv = env.METRICS_TOKEN?.trim();
	if (fromEnv) {
		if (/\s/.test(fromEnv)) {
			throw new Error(
				"Invalid METRICS_TOKEN: the bearer token must not contain whitespace",
			);
		}
		return fromEnv;
	}
	const filePath = env.METRICS_TOKEN_FILE?.trim();
	if (!filePath) return null;
	let raw: string;
	try {
		raw = readFileSync(filePath, "utf-8");
	} catch (error) {
		throw new Error(
			`Invalid METRICS_TOKEN_FILE "${filePath}": ${(error as Error).message}`,
		);
	}
	const trimmed = raw.trim();
	if (trimmed.length === 0) return null;
	if (/\s/.test(trimmed)) {
		throw new Error(
			"Invalid METRICS_TOKEN_FILE: the bearer token must not contain whitespace",
		);
	}
	return trimmed;
}

function loadOrCreateApiTokenSecret(
	env: Record<string, string | undefined>,
	dataDir: string,
): string {
	const fromEnv = env.API_TOKEN_SECRET;
	if (fromEnv && fromEnv.length > 0) return fromEnv;

	mkdirSync(dataDir, { recursive: true });
	const secretPath = join(dataDir, ".api-token-secret");
	if (existsSync(secretPath)) {
		const persisted = readFileSync(secretPath, "utf-8").trim();
		if (persisted.length > 0) return persisted;
		// File exists but is empty/corrupt: regenerate below.
	}

	const secret = randomBytes(32).toString("hex");
	writeFileSync(secretPath, secret, { mode: 0o600 });
	return secret;
}

export function loadConfig(
	env: Record<string, string | undefined> = process.env,
): ServerConfig {
	const dataDir = env.DATA_DIR || "./data";
	const envName = env.ENV === "local" ? "local" : "production";
	const tlsEnabled =
		env.TLS_ENABLED === undefined
			? envName === "production"
			: parseBool(env.TLS_ENABLED, envName === "production");
	const tlsAllowPlaintext = parseBool(env.DEVICESDK_ALLOW_PLAINTEXT, false);
	if (envName === "production" && !tlsEnabled && !tlsAllowPlaintext) {
		throw new Error(
			"TLS_ENABLED=false is only allowed in development; set DEVICESDK_ALLOW_PLAINTEXT=1 explicitly for a lab server",
		);
	}
	const trustProxy = parseBool(env.TRUST_PROXY, false);
	const publicUrl = parsePublicUrl(env.PUBLIC_URL);
	const httpsIssuer =
		publicUrl.url && new URL(publicUrl.url).protocol === "https:"
			? publicUrl.url.replace(/\/+$/, "")
			: null;
	const oauthCimd = parseOAuthCimdConfig(env, httpsIssuer);
	return {
		port: parsePort(env.PORT, 8080, "PORT"),
		dataDir,
		env: envName,
		tlsEnabled,
		tlsAllowPlaintext,
		tlsPinnedCaFile: env.TLS_PINNED_CA_FILE || "",
		allowRegistration: parseBool(env.ALLOW_REGISTRATION, true),
		secureCookies: parseBool(
			env.SECURE_COOKIES,
			// Without TLS, only a proxy in front can give the browser HTTPS.
			tlsEnabled || (tlsAllowPlaintext && trustProxy),
		),
		publicDir: env.PUBLIC_DIR || "",
		firmwareRepo: env.FIRMWARE_REPO || "device-sdk/devicesdk",
		mdnsEnabled: parseBool(env.MDNS_ENABLED, true),
		mdnsHostname: env.MDNS_HOSTNAME || "devicesdk",
		mqttEnabled: parseBool(env.MQTT_ENABLED, false),
		mqttPort: parsePort(env.MQTT_PORT, tlsEnabled ? 8883 : 1883, "MQTT_PORT"),
		pluginsDir: env.PLUGINS_DIR || join(dataDir, "plugins"),
		trustProxy,
		logFile: env.LOG_FILE || join(dataDir, "server.log"),
		dbPath: join(dataDir, "devicesdk.sqlite"),
		scriptsDir: join(dataDir, "scripts"),
		firmwaresDir: join(dataDir, "firmwares"),
		backupsDir: join(dataDir, "backups"),
		scriptBlockTimeoutMs: Math.max(
			1_000,
			parseCount(
				env.SCRIPT_BLOCK_TIMEOUT_MS,
				DEFAULT_SCRIPT_BLOCK_TIMEOUT_MS,
				"SCRIPT_BLOCK_TIMEOUT_MS",
			),
		),
		backupKeep: parseCount(env.BACKUP_KEEP, 10, "BACKUP_KEEP"),
		backupKeepPreRestore: parseCount(
			env.BACKUP_KEEP_PRE_RESTORE,
			3,
			"BACKUP_KEEP_PRE_RESTORE",
		),
		dailyBackup: parseDailyBackupConfig(env),
		serverPidPath: join(dataDir, "server.pid"),
		restoreLockPath: join(dataDir, ".restore.lock"),
		// Overridable because the Docker image runs a bundled server.js whose
		// import.meta.url no longer sits next to the migrations directory.
		// fileURLToPath (not .pathname) so percent-encoded chars like spaces
		// in the install path decode correctly.
		migrationsDir:
			env.MIGRATIONS_DIR ||
			fileURLToPath(new URL("../migrations", import.meta.url)),
		docsIndexPath:
			env.DOCS_INDEX_PATH ||
			fileURLToPath(new URL("../dist/docs-index.sqlite", import.meta.url)),
		simulate: {
			mode: parseSimulateMode(env.SIMULATE_SANDBOX),
			inlineEnabled: parseBool(env.SIMULATE_INLINE, true),
		},
		mcpLegacyClients: parseMcpLegacyClients(env.MCP_LEGACY_CLIENTS),
		publicUrl: publicUrl.url,
		httpsIssuer,
		oauthCimd,
		mcpAllowedHosts: parseMcpAllowedHosts(
			env.MCP_ALLOWED_HOSTS,
			env.MDNS_HOSTNAME || "devicesdk",
			publicUrl.hostname,
		),
		mcpRateLimits: {
			requestsPerMinute: parseCount(
				env.MCP_RATE_LIMIT_REQUESTS_PER_MIN,
				240,
				"MCP_RATE_LIMIT_REQUESTS_PER_MIN",
			),
			readPerMinute: parseCount(
				env.MCP_RATE_LIMIT_READ_PER_MIN,
				120,
				"MCP_RATE_LIMIT_READ_PER_MIN",
			),
			writePerMinute: parseCount(
				env.MCP_RATE_LIMIT_WRITE_PER_MIN,
				30,
				"MCP_RATE_LIMIT_WRITE_PER_MIN",
			),
			hardwarePerMinute: parseCount(
				env.MCP_RATE_LIMIT_HARDWARE_PER_MIN,
				20,
				"MCP_RATE_LIMIT_HARDWARE_PER_MIN",
			),
			adminPerMinute: parseCount(
				env.MCP_RATE_LIMIT_ADMIN_PER_MIN,
				10,
				"MCP_RATE_LIMIT_ADMIN_PER_MIN",
			),
		},
		apiTokenSecret: loadOrCreateApiTokenSecret(env, dataDir),
		metricsToken: loadMetricsToken(env),
		alerts: parseAlertsConfig(env),
	};
}
