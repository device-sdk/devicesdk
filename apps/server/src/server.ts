import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { hostname as osHostname } from "node:os";
import pkg from "../package.json" with { type: "json" };
import { AlertService } from "./alerts/service";
import { DailyBackups } from "./backup/daily";
import {
	createIdentityExclusiveSync,
	existingServerShouldBlockBoot,
	findInterruptedRestores,
	identityFileState,
	ownProcessIdentity,
	readIdentity,
	removeIdentityIfOwnedSync,
	restoreLockShouldBlockBoot,
} from "./backup/lock";
import { backupServiceFor } from "./backup/service";
import { loadConfig } from "./config";
import { BunSqliteQB } from "./db/bunSqliteQB";
import { D1CompatDatabase } from "./db/d1Compat";
import { applyMigrations } from "./db/migrate";
import { syncFirmware } from "./foundation/firmwareSync";
import { createLogger, type ServerLogger } from "./foundation/logger";
import { startMdnsResponder } from "./foundation/mdns/responder";
import { pruneOtaAudit } from "./foundation/otaAudit";
import { getOtaKeys } from "./foundation/otaKeys";
import { cleanupOtaTempDirs } from "./foundation/otaSigning";
import {
	otaUnavailableReason,
	safeEnsureTlsCasInTrust,
} from "./foundation/otaTrust";
import {
	ensureTlsMaterial,
	serverCaDers,
	trustCaDers,
} from "./foundation/tlsCerts";
import {
	rotateTlsListener,
	type TlsServeMaterial,
} from "./foundation/tlsRotation";
import { app } from "./index";
import { startJanitor } from "./janitor";
import { CimdService } from "./oauth/cimd/service";
import { installErrorHandlers } from "./runtime/crashIsolation";
import { DeviceHub } from "./runtime/deviceHub";
import { DeviceTransports } from "./runtime/transports";
import { FsBlobStore } from "./storage/fsBlobStore";
import type { Env } from "./types";
import { websocket } from "./ws";

const config = loadConfig();
const logger: ServerLogger = createLogger(config);
logger.info("MCP allowed hosts (startup snapshot)", {
	hosts: config.mcpAllowedHosts,
});

mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
try {
	chmodSync(config.dataDir, 0o700);
} catch {
	/* already private or read-only mount */
}

// --- offline restore guard -------------------------------------------------
// `bun run restore` owns DATA_DIR while it swaps files. The handshake is:
//   1. a live .restore.lock (or its helper process) blocks boot;
//   2. a leftover `.restore-undo-*` means a restore died mid-swap: booting now
//      would serve a mix of old and new state, so refuse until it is recovered;
//   3. a live server.pid means another server instance owns this DATA_DIR;
//   4. this process creates server.pid exclusively;
//   5. the lock is re-checked: a restore that started between 1 and 4 wins, and
//      this process backs off (it removes only its own pid file).
if (identityFileState(config.restoreLockPath) === "corrupt") {
	logger.error(
		null,
		`Refusing to start: ${config.restoreLockPath} is empty or unreadable, so it cannot ` +
			`prove that no restore is running. Confirm with \`ps -fp <pid>\`, delete ` +
			`${config.restoreLockPath}, and start again.`,
	);
	process.exit(1);
}
if (existsSync(config.restoreLockPath)) {
	const identity = readIdentity(config.restoreLockPath);
	if (identity && restoreLockShouldBlockBoot(identity)) {
		logger.error(
			null,
			`Refusing to start: a restore is in progress (pid ${identity.pid}). Wait for it to finish. ` +
				`If \`ps -fp ${identity.pid}\` shows it is not a restore, delete ${config.restoreLockPath} and start again.`,
		);
		process.exit(1);
	}
	logger.warn("Removing a stale restore lock (no live restore owns it).");
	rmSync(config.restoreLockPath, { force: true });
}

const interrupted = findInterruptedRestores(config.dataDir);
if (interrupted.length > 0) {
	logger.error(
		null,
		`Refusing to start: a restore was interrupted mid-swap (${interrupted
			.map((restore) => restore.undoDir)
			.join(
				", ",
			)}). Run \`DATA_DIR=${config.dataDir} bun run restore --recover\` to roll it back, ` +
			`then start the server again.`,
	);
	process.exit(1);
}

if (identityFileState(config.serverPidPath) === "corrupt") {
	logger.error(
		null,
		`Refusing to start: ${config.serverPidPath} is empty or unreadable (a crash while ` +
			`writing it?). Confirm with \`ps -fp <pid>\`/\`systemctl status devicesdk\` that no ` +
			`server is running, delete ${config.serverPidPath}, and start again.`,
	);
	process.exit(1);
}
const existingPid = readIdentity(config.serverPidPath);
if (existingPid && existingServerShouldBlockBoot(existingPid)) {
	logger.error(
		null,
		`Refusing to start: another server (pid ${existingPid.pid}) is already using ${config.dataDir}. ` +
			`Stop it (systemctl stop devicesdk / Ctrl-C). If \`ps -fp ${existingPid.pid}\` shows it is ` +
			`not the server, delete ${config.serverPidPath} and start again.`,
	);
	process.exit(1);
}
if (existingPid) rmSync(config.serverPidPath, { force: true });

const createdPid = createIdentityExclusiveSync(
	config.serverPidPath,
	ownProcessIdentity(pkg.version),
);
const lockAppeared = existsSync(config.restoreLockPath);
if (!createdPid || lockAppeared) {
	// Lost a race with a restore or another boot: leave no pid behind.
	removeIdentityIfOwnedSync(config.serverPidPath, process.pid);
	logger.error(
		null,
		lockAppeared
			? "Refusing to start: a restore started while this server was booting."
			: `Refusing to start: could not claim ${config.serverPidPath}.`,
	);
	process.exit(1);
}

// --- database ---
const db = new Database(config.dbPath, { create: true });
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");
// Default busy_timeout is 0: a concurrent writer (janitor sweep, another
// instance) would make a colliding write throw SQLITE_BUSY immediately.
db.exec("PRAGMA busy_timeout = 5000;");
const applied = applyMigrations(db, config.migrationsDir);
if (applied.length > 0) {
	logger.info(`Applied ${applied.length} database migration(s)`, {
		migrations: applied,
	});
}

// TLS identity (plans/017 P4): CA active+standby + rotatable leaf. Generated
// before the OTA trust document so the initial/updated trust_update carries the
// CA slots used by USB provisioning.
const tlsMaterial = await ensureTlsMaterial(config.dataDir, {
	hostname: osHostname(),
	mdnsHostname: config.mdnsHostname,
});
const tlsCAs = await trustCaDers(config, tlsMaterial);
const tlsServerCAs = serverCaDers(tlsMaterial);

// OTA signing identity (plans/017 P2): generate the active + standby ECDSA
// P-256 pair on first boot and persist the signed initial trust document. The
// standby private key remains in DATA_DIR only until the admin exports it.
await cleanupOtaTempDirs();
pruneOtaAudit(db);
const otaKeys = await getOtaKeys(config.dataDir);
const trustWithCas = await safeEnsureTlsCasInTrust(
	db,
	otaKeys,
	tlsCAs,
	tlsServerCAs,
	(error) =>
		logger.error(
			error,
			"TLS CA trust update failed; OTA routes will answer 503",
		),
);
let otaProblem: string | null;
try {
	otaProblem = await otaUnavailableReason(db, config.dataDir);
} catch (error) {
	// A corrupt trust document must not abort the server either; OTA routes
	// answer 503 via otaUnavailableResponse.
	logger.error(error, "OTA trust state cannot be read; OTA routes answer 503");
	otaProblem = "OTA trust state cannot be read; restore it from the backup.";
}
if (otaProblem || !trustWithCas) {
	// Do not abort the whole server: devices/scripts keep working. OTA routes
	// return 503 ota_unavailable with this recovery message.
	logger.error(null, `OTA disabled: ${otaProblem ?? "trust update failed"}`);
} else {
	logger.info("OTA signing keys ready", {
		active_key_id: otaKeys.activeKeyId,
		standby_key_id: otaKeys.standbyKeyId,
		trust_seq: trustWithCas.trust_seq,
	});
}
const qb = new BunSqliteQB(db);

// --- blob stores ---
const scripts = new FsBlobStore(config.scriptsDir);
const firmwares = new FsBlobStore(config.firmwaresDir);
// Best-effort cleanup of atomic-write temp files left by a previous crash.
void scripts.pruneTempFiles();
void firmwares.pruneTempFiles();

// Fetch the exact firmware release this server build pins (see firmwareSync).
// Best-effort and never blocks boot; existing binaries are kept on failure.
void syncFirmware(
	firmwares,
	(message) => logger.info(message),
	config.firmwareRepo,
).catch((err) => logger.error(err, "Firmware sync failed"));

// --- device runtime ---
const alerts = new AlertService({ db, config: config.alerts, logger });
// Before resetConnectionState: it needs to know which devices were online.
alerts.start();
const hub = new DeviceHub({
	db,
	scripts,
	logger,
	apiTokenSecret: config.apiTokenSecret,
	alerts,
	scriptBlockTimeoutMs: config.scriptBlockTimeoutMs,
});
hub.resetConnectionState();

const dailyBackups = new DailyBackups({
	service: backupServiceFor(config, db),
	config: config.dailyBackup,
	alerts,
	logger,
});
dailyBackups.start();

const cimd = new CimdService(config.oauthCimd);

const services: Env = {
	SCRIPTS: scripts,
	FIRMWARES: firmwares,
	DEVICE: hub,
	qb,
	DB: new D1CompatDatabase(db),
	ENV: config.env,
	config,
	cimd,
	alerts,
	dailyBackups,
	server: undefined,
};

startJanitor(qb);

// Scripts run in their own threads (runtime/scriptRunner.ts), so an error that
// nothing caught here is a server bug: exit instead of running on a corrupted
// state.
installErrorHandlers({ logger });

if (config.tlsEnabled) {
	logger.info("TLS enabled", {
		fingerprint: tlsMaterial.fingerprint,
		sans: tlsMaterial.sans,
		not_after: tlsMaterial.leafNotAfter.toISOString(),
	});
} else if (!config.tlsAllowPlaintext) {
	throw new Error(
		"Plaintext server requires DEVICESDK_ALLOW_PLAINTEXT=1 in development",
	);
}

function serve(tls: { cert: string; key: string } | null) {
	return Bun.serve({
		port: config.port,
		...(tls ? { tls } : {}),
		fetch: (req) => app.fetch(req, services),
		websocket,
	});
}

let servedTls: TlsServeMaterial = {
	leafPem: tlsMaterial.leafPem,
	keyPem: tlsMaterial.leafKeyPem,
	chainPem: tlsMaterial.chainPem,
};
let server = serve(
	config.tlsEnabled
		? { cert: servedTls.chainPem, key: servedTls.keyPem }
		: null,
);
// hono's bun adapter resolves the server from c.env.server for WS upgrades.
services.server = server;

const transports = new DeviceTransports(services, logger);
const transportTls = () =>
	config.tlsEnabled
		? { cert: servedTls.chainPem, key: servedTls.keyPem }
		: null;
void transports.start(transportTls());

if (config.tlsEnabled) {
	// Rotate the 90-day leaf / pick up SAN changes without a full restart.
	// Compare against the leaf this listener serves, not the disk copy: another
	// process writing files must not make us restart for nothing.
	// Active WebSockets are dropped by the listener restart; firmware reconnects
	// with its backoff ladder (same path as a server restart).
	const configuredInterval = Number(process.env.TLS_ROTATION_INTERVAL_MS);
	const rotationIntervalMs =
		Number.isFinite(configuredInterval) && configuredInterval > 0
			? configuredInterval
			: 12 * 60 * 60 * 1000;
	const timer = setInterval(async () => {
		try {
			const next = await ensureTlsMaterial(config.dataDir, {
				hostname: osHostname(),
				mdnsHostname: config.mdnsHostname,
			});
			const nextMaterial: TlsServeMaterial = {
				leafPem: next.leafPem,
				keyPem: next.leafKeyPem,
				chainPem: next.chainPem,
			};
			const previous = servedTls;
			const result = rotateTlsListener({
				server,
				current: servedTls,
				next: nextMaterial,
				serve: (material) =>
					serve({ cert: material.chainPem, key: material.keyPem }),
				// true closes active WebSockets: they must reconnect and
				// complete a handshake with the new leaf. Bun's stop(false)
				// leaves old sockets on the previous TLS session.
				stop: (current) => current.stop(true),
				onRotated: () => {
					logger.info("TLS leaf rotated (listener restarted)", {
						not_after: next.leafNotAfter.toISOString(),
					});
				},
				onFallback: (error) => {
					logger.error(
						error,
						"TLS rotation failed to bind; resumed the previous leaf",
					);
				},
			});
			server = result.server;
			servedTls = result.active;
			services.server = server;
			if (servedTls !== previous) await transports.restart(transportTls());
		} catch (error) {
			logger.error(error, "TLS rotation check failed");
		}
	}, rotationIntervalMs);
	timer.unref?.();
}

logger.info(`DeviceSDK server listening on http://localhost:${server.port}`, {
	dataDir: config.dataDir,
	env: config.env,
});

// Advertise `<mdnsHostname>.local` so LAN devices can resolve this server
// without a static IP. Devices flashed with e.g. `devicesdk.local:8080` find us
// over mDNS, and the CLI browses for the service `_devicesdk._tcp`. Disable with MDNS_ENABLED=0; rename with MDNS_HOSTNAME=… to run
// several servers on one network.
const mdns = config.mdnsEnabled
	? startMdnsResponder({
			hostname: config.mdnsHostname,
			servicePort: config.port,
			tls: config.tlsEnabled,
		})
	: undefined;

// Graceful shutdown - send the mDNS goodbye so caches evict us promptly.
let shuttingDown = false;
function shutdown(signal: string) {
	if (shuttingDown) return;
	shuttingDown = true;
	logger.info("Shutting down", { signal });
	// Never leave a pid file behind: the offline restore trusts its absence.
	removeIdentityIfOwnedSync(config.serverPidPath, process.pid);
	mdns?.stop();
	alerts.stop();
	dailyBackups.stop();
	void transports.stop();
	server.stop();
	process.exit(0);
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
// A crash must not leave a pid file that permanently blocks restore; only this
// process may remove it (a newer instance may have claimed it meanwhile).
process.on("exit", () => {
	removeIdentityIfOwnedSync(config.serverPidPath, process.pid);
});
