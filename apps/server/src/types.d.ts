import type { Server } from "bun";
import type { Context } from "hono";
import type { DailyBackups } from "./backup/daily";
import type { ServerConfig } from "./config";
import type { BunSqliteQB } from "./db/bunSqliteQB";
import type { D1CompatDatabase } from "./db/d1Compat";
import type { RequestAuth } from "./foundation/scopes";
import type { AlertService } from "./alerts/service";
import type { CimdService } from "./oauth/cimd/service";
import type { DeviceHub } from "./runtime/deviceHub";
import type { FsBlobStore } from "./storage/fsBlobStore";

/**
 * Services constructed once at boot and passed to every request as `c.env`
 * (second argument of `app.fetch`). Property names intentionally match the
 * old Cloudflare binding names (SCRIPTS, FIRMWARES, DEVICE) so the endpoint
 * files ported from apps/api compile unchanged.
 */
export interface Env {
	SCRIPTS: FsBlobStore;
	FIRMWARES: FsBlobStore;
	DEVICE: DeviceHub;
	qb: BunSqliteQB;
	/** D1-compatible facade so ported `c.env.DB.prepare(...)` call sites work. */
	DB: D1CompatDatabase;
	ENV: "local" | "production";
	config: ServerConfig;
	/** OAuth CIMD resolver/cache/rate-limit service (always constructed). */
	cimd: CimdService;
	alerts: AlertService;
	dailyBackups: DailyBackups;
	/**
	 * The Bun server handle - hono's bun adapter resolves it from c.env.server
	 * to perform WebSocket upgrades. Assigned right after Bun.serve() returns.
	 */
	server: Server | undefined;
	/**
	 * Test-only seam: override the TCP peer address because in-process
	 * `app.request()` calls have no socket. Production leaves this undefined and
	 * `foundation/https.ts` uses `server.requestIP` instead.
	 */
	remoteIpResolver?: (request: Request) => string | null;
}

export type tableUser = {
	id: string;
	name?: string;
	picture?: string;
	email: string;
	verified_email: number;
	password_hash?: string;
	onboarding_completed: number;
	created_at: number;
};
export type tableUserSessions = {
	id?: number;
	user_id: string;
	token: string;
	created_at: number;
	expires_at: number;
};

export type tableProjects = {
	id: string;
	user_id: string;
	project_slug: string;
	name?: string;
	description?: string;
	/** JSON cards of the Panel page. */
	panel?: string | null;
	created_at: number;
	updated_at?: number;
};

/** What an account may do in a project. `owner` is the account that made it. */
export type ProjectRole = "owner" | "edit" | "view";

export type tableProjectVersions = {
	id: string;
	project_id: string;
	version_id: string;
	created_at: number;
};

export type tableDevices = {
	id: string;
	project_id: string;
	device_slug: string;
	name?: string;
	description?: string;
	current_version_id?: string;
	last_connected_at?: number;
	connected?: number;
	firmware_version?: string | null;
	device_type?: string | null;
	/** Handshake protocol version announced by the firmware. */
	protocol?: number | null;
	/** JSON array of command type names the firmware implements. */
	capabilities?: string | null;
	/** JSON object with the firmware limits (max frame/payload bytes). */
	limits?: string | null;
	/** Sanitized/truncated message of the last user-code error (F3.6). */
	last_error_message?: string | null;
	/** Where the last error happened: onMessage, onCron, load, rpc, ... */
	last_error_kind?: string | null;
	/** Epoch ms of the last recorded user-code error. */
	last_error_at?: number | null;
	/** 1 when offline/error alerts are silenced for this device. */
	alerts_muted?: number;
	/** 1 when a version that fails after its deploy is replaced. */
	auto_rollback?: number;
	/** 1 when the script cannot send the device to deep sleep. */
	keep_awake?: number;
	sleeping_until?: number | null;
	sleep_deadline?: number | null;
	rollback_from?: string | null;
	rollback_reason?: string | null;
	rollback_at?: number | null;
	/** Epoch ms when the current outage started (null while online). */
	offline_since?: number | null;
	/** Epoch ms when the current outage raised its alert. */
	offline_alerted_at?: number | null;
	/** Password of the Wi-Fi setup network (null = flashed before it existed). */
	wifi_setup_password?: string | null;
	created_at: number;
	updated_at: number;
};

export type tableDeviceEntityStates = {
	id: string;
	device_id: string;
	entity_id: string;
	value: string;
	source: string;
	created_at: number;
};

export type tableDeviceEntityStateLatest = {
	device_id: string;
	entity_id: string;
	value: string;
	source: string;
	updated_at: number;
};

export type tableDeviceScripts = {
	id: string;
	device_id: string;
	version_id: string;
	entrypoint: string;
	message?: string;
	created_at: number;
	/** JSON list of `AlertDeclaration`, applied when the version is deployed. */
	alerts?: string;
	/** When it last ran for a minute without failing (null = never). */
	verified_at?: number | null;
};

export type tableTokens = {
	id: string;
	user_id: string;
	created_at: number;
	description?: string;
	managed?: number;
	token_hash?: string;
	last_four?: string;
	/** NULL = never expires (all pre-existing and dashboard-created tokens). */
	expires_at?: number | null;
	/**
	 * Comma-separated scope set (see foundation/scopes.ts). NULL/empty rows are
	 * rejected with 401 `token_scope_missing` - there is no legacy default.
	 */
	scope?: string | null;
	/** F1.2: device tokens are bound to one (project, device) UUID pair. */
	project_id?: string | null;
	device_id?: string | null;
};

export type tableOauthClients = {
	id: string;
	client_name: string;
	/** JSON-encoded array of exact-match redirect URIs. */
	redirect_uris: string;
	created_at: number;
	/** Stamped on code issuance (CIMD) and every token exchange. */
	last_used_at: number | null;
	/** Registration mechanism: dynamic client registration or CIMD URL. */
	kind?: "dcr" | "cimd";
};

export type tableOauthAuthCodes = {
	id: string;
	code_hash: string;
	client_id: string;
	user_id: string;
	redirect_uri: string;
	code_challenge: string;
	created_at: number;
	expires_at: number;
	/** Comma-separated scopes granted on the consent screen. */
	scope?: string | null;
};

export type tableDeviceKv = {
	device_id: string;
	key: string;
	value: string | null;
	updated_at: number;
};

export type tableProjectEnvVars = {
	id: string;
	project_id: string;
	key: string;
	value: string;
	/** 1 when the value is encrypted at rest and never returned by the API. */
	secret: number;
	created_at: number;
	updated_at: number;
};

export type tableDeviceEntityConfigs = {
	id: string;
	device_id: string;
	entity_id: string;
	config: string;
	created_at: number;
	updated_at: number;
};

export interface Variables {
	user: tableUser;
	qb: BunSqliteQB;
	/** Credential kind + scopes resolved by authenticateUser (foundation/auth.ts). */
	auth: RequestAuth;
}

export type AppContext = Context<{ Bindings: Env; Variables: Variables }>;
export type HandleArgs = [AppContext];
