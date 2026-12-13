import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import chokidar from "chokidar";
import * as esbuild from "esbuild";
import type { DeviceConfig } from "../config.js";
import { EXIT } from "../exitCodes.js";
import { emitEvent, isJsonMode } from "../output.js";
import { getConfigDir, loadConfig } from "../utils.js";
import { generateDeviceTypes } from "./build.js";
import { DevEngineServer } from "./devServer.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_PORT = 8181;

type PortProbeResult = "available" | "in_use" | "denied";

/**
 * Probes whether a port can be bound. Distinguishes EADDRINUSE (fall back to
 * the next free port) from every other bind failure (EACCES on privileged
 * ports, firewalls, etc.) which is reported and fatal.
 */
export const probePort = (port: number): Promise<PortProbeResult> =>
	new Promise((resolve) => {
		const server = net.createServer();
		server.once("error", (err: NodeJS.ErrnoException) => {
			resolve(err.code === "EADDRINUSE" ? "in_use" : "denied");
		});
		server.once("listening", () => {
			server.close();
			resolve("available");
		});
		server.listen(port);
	});

export const isPortAvailable = (port: number): Promise<boolean> =>
	probePort(port).then((result) => result === "available");

/** Parses --port; NaN when the value is not an integer in 1..65535. */
export const parseDevPort = (raw: string | undefined): number => {
	if (raw === undefined) return DEFAULT_PORT;
	const port = Number(raw);
	if (!Number.isInteger(port) || port < 1 || port > 65535) return Number.NaN;
	return port;
};

interface DeviceWithClass extends DeviceConfig {
	className: string;
	resolvedEntrypoint: string;
}

const MAX_SIMULATED_ENV_VARS = 100;
const VARS_KEYS_BINDING = "DEVICESDK_VARS_KEYS";
const DEV_VARS_FILE = ".dev.vars";

export interface ParsedDevVars {
	vars: Record<string, string>;
	/** Lines that looked like assignments but had an invalid key. */
	skipped: string[];
}

/**
 * Parses `.dev.vars` content: one `KEY=VALUE` per line, `#` comments and blank
 * lines ignored, surrounding single/double quotes stripped from the value.
 */
export function parseDevVars(content: string): ParsedDevVars {
	const vars: Record<string, string> = Object.create(null);
	const skipped: string[] = [];
	for (const rawLine of content.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (line === "" || line.startsWith("#")) continue;
		const eq = line.indexOf("=");
		if (eq === -1) continue;
		const key = line.slice(0, eq).trim();
		let value = line.slice(eq + 1).trim();
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
			skipped.push(key);
			continue;
		}
		if (
			value.length >= 2 &&
			((value.startsWith('"') && value.endsWith('"')) ||
				(value.startsWith("'") && value.endsWith("'")))
		) {
			value = value.slice(1, -1);
		}
		vars[key] = value;
	}
	return { vars, skipped };
}

/** Loads `.dev.vars` from the config directory; a missing file yields no vars. */
export async function loadDevVars(
	configDir: string,
): Promise<ParsedDevVars | null> {
	let content: string;
	try {
		content = await fs.readFile(path.join(configDir, DEV_VARS_FILE), "utf-8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
	return parseDevVars(content);
}

/**
 * Legacy capnp binding builder retained for the old `.dev.vars` tests. The
 * engine dev path passes a plain vars map to the worker instead.
 */
function escapeCapnpText(value: string): string {
	let out = "";
	for (const ch of value) {
		if (ch === "\\") out += "\\\\";
		else if (ch === '"') out += '\\"';
		else if (ch === "\n") out += "\\n";
		else if (ch === "\r") out += "\\r";
		else if (ch === "\t") out += "\\t";
		else if (ch.charCodeAt(0) < 0x20) {
			out += `\\x${ch.charCodeAt(0).toString(16).padStart(2, "0")}`;
		} else {
			out += ch;
		}
	}
	return out;
}

export function buildEnvVarBindings(
	envVars: Record<string, string>,
	opts: { silent?: boolean } = {},
): string {
	const entries = Object.entries(envVars).filter(
		(entry): entry is [string, string] => entry[0] !== VARS_KEYS_BINDING,
	);
	if (entries.length > MAX_SIMULATED_ENV_VARS && !opts.silent) {
		console.warn(
			`⚠ ${DEV_VARS_FILE} has ${entries.length} vars; only the first ${MAX_SIMULATED_ENV_VARS} are passed to the simulator.`,
		);
	}
	const keys = entries.slice(0, MAX_SIMULATED_ENV_VARS).map(([key]) => key);
	const bindings = [
		`(name = "${VARS_KEYS_BINDING}", text = "${escapeCapnpText(JSON.stringify(keys))}")`,
		...entries
			.slice(0, MAX_SIMULATED_ENV_VARS)
			.map(
				([key, value]) =>
					`(name = "${escapeCapnpText(key)}", text = "${escapeCapnpText(value)}")`,
			),
	];
	return bindings.join(",");
}

// Files `dev` writes into the shared .devicesdk dir. build/deploy own
// .devicesdk/build/ and flash owns .devicesdk/firmware/ - Ctrl-C on dev must
// never delete those.
const DEV_TMP_FILES = [
	"dev-worker.mjs",
	"_dev_worker_entry.ts",
	// Legacy workerd artefacts: still removed if a previous version left them.
	"bundle.js",
	"config.capnp",
	"simulator.js",
	"_workerd_entry.ts",
];

export const removeDevFiles = async (tmpDir: string): Promise<void> => {
	await Promise.all(
		DEV_TMP_FILES.map((file) =>
			fs.rm(path.join(tmpDir, file), { force: true }).catch(() => {}),
		),
	);
};

function sanitizeIdentifier(value: string): string {
	return value.replace(/[^A-Za-z0-9_$]/g, "_");
}

/** Absolute path to the worker runtime, source or compiled. */
async function resolveWorkerRuntime(): Promise<string> {
	const compiled = path.resolve(__dirname, "devWorker.js");
	try {
		await fs.access(compiled);
		return compiled;
	} catch {
		return path.resolve(__dirname, "devWorker.ts");
	}
}

async function writeWorkerEntry(
	devices: Record<string, DeviceWithClass>,
	tmpDir: string,
): Promise<string> {
	const entryPath = path.join(tmpDir, "_dev_worker_entry.ts");
	const runtime = await resolveWorkerRuntime();
	const imports = Object.entries(devices)
		.map(
			([_slug, device], index) =>
				`import { ${device.className} as Device${index} } from ${JSON.stringify(device.resolvedEntrypoint)};`,
		)
		.join("\n");
	const registry = Object.entries(devices)
		.map(
			([_slug, device], index) =>
				`${JSON.stringify(_slug)}: Device${index}, // ${device.className}`,
		)
		.join("\n\t\t");
	const content = `import { startDevWorker } from ${JSON.stringify(runtime)};
${imports}

startDevWorker({
	devices: {
		${registry}
	},
});
`;
	// The entry carries no secrets (vars are sent to the worker at runtime).
	await fs.writeFile(entryPath, content);
	return entryPath;
}

export interface BuildDevWorkerOptions {
	devices: Record<string, DeviceWithClass>;
	tmpDir: string;
}

/** Builds the worker bundle that hosts every dev device on the engine. */
export async function buildDevWorkerBundle(
	options: BuildDevWorkerOptions,
): Promise<string> {
	const entry = await writeWorkerEntry(options.devices, options.tmpDir);
	const outfile = path.join(options.tmpDir, "dev-worker.mjs");
	await esbuild.build({
		entryPoints: [entry],
		outfile,
		bundle: true,
		format: "esm",
		platform: "node",
		target: "node22",
		logLevel: "silent",
		sourcemap: "inline",
	});
	return outfile;
}

const dev = async (options: {
	config?: string;
	port?: string;
	json?: boolean;
}) => {
	const json = isJsonMode(options);
	const log = (message: string): void => {
		if (!json) console.log(message);
	};
	const warn = (message: string): void => {
		if (json) emitEvent("warning", { message });
		else console.warn(message);
	};
	let configDir: string;
	if (options.config) {
		let configPath = path.resolve(process.cwd(), options.config);
		try {
			const stats = await fs.stat(configPath);
			if (stats.isDirectory()) {
				configPath = path.join(configPath, "devicesdk.ts");
			}
		} catch {
			const message = `Could not find ${configPath}. Make sure the file or directory exists.`;
			if (json) emitEvent("error", { code: "config_not_found", message });
			else console.error(`Error: ${message}`);
			process.exit(EXIT.CONFIG_LOAD_FAILED);
		}
		configDir = path.dirname(configPath);
	} else {
		configDir = getConfigDir();
	}
	const tmpDir = path.join(configDir, ".devicesdk");

	const parsedDevVars = await loadDevVars(configDir);
	if (parsedDevVars) {
		if (parsedDevVars.skipped.length > 0) {
			warn(
				`${DEV_VARS_FILE}: ignoring invalid key(s): ${parsedDevVars.skipped.join(", ")}`,
			);
		}
		if (Object.keys(parsedDevVars.vars).length > 0) {
			log(
				`Loaded ${Object.keys(parsedDevVars.vars).length} var(s) from ${DEV_VARS_FILE}.`,
			);
		}
	}
	const devVars: Record<string, string> = parsedDevVars?.vars ?? {};

	let server: DevEngineServer | null = null;
	let watcher: ReturnType<typeof chokidar.watch> | null = null;
	let isExiting = false;
	let rebuilt = false;

	const cleanup = async () => {
		isExiting = true;
		await watcher?.close();
		watcher = null;
		await server?.close();
		server = null;
		await removeDevFiles(tmpDir);
	};

	const shutdown = async () => {
		log("\nShutting down devicesdk...");
		if (json) emitEvent("stopped", { exitCode: EXIT.SUCCESS });
		await cleanup();
		process.exit(EXIT.SUCCESS);
	};
	process.on("SIGINT", () => void shutdown());
	process.on("SIGTERM", () => void shutdown());

	try {
		const config = await loadConfig(options.config);
		await generateDeviceTypes(config, configDir, { silent: json });

		const devicesWithClass: Record<string, DeviceWithClass> = {};
		for (const [deviceId, device] of Object.entries(config.devices)) {
			devicesWithClass[deviceId] = {
				...device,
				className: device.className,
				resolvedEntrypoint: path.resolve(configDir, device.main),
			};
		}

		log("Loaded devices:");
		for (const deviceName of Object.keys(devicesWithClass)) {
			log(`  - ${deviceName}`);
		}
		if (json) {
			emitEvent("devices_loaded", { devices: Object.keys(devicesWithClass) });
		}

		await fs.mkdir(tmpDir, { recursive: true });

		let simulatorAssetsPath: string;
		const envOverride = process.env.DEVICESDK_SIMULATOR_ASSETS_PATH;
		if (envOverride) {
			simulatorAssetsPath = path.resolve(envOverride);
			try {
				await fs.access(simulatorAssetsPath);
			} catch {
				const message = `DEVICESDK_SIMULATOR_ASSETS_PATH points to a missing directory: ${simulatorAssetsPath}`;
				if (json)
					emitEvent("error", { code: "simulator_assets_missing", message });
				else console.error(`Error: ${message}`);
				process.exit(EXIT.GENERIC);
			}
		} else {
			simulatorAssetsPath = path.resolve(__dirname, "../simulator/assets");
			try {
				await fs.access(simulatorAssetsPath);
			} catch {
				simulatorAssetsPath = path.resolve(
					__dirname,
					"../../../../apps/simulation/dist",
				);
				try {
					await fs.access(simulatorAssetsPath);
				} catch {
					const message =
						"Simulator assets not found. Run `pnpm build --filter @devicesdk/simulation` first, or set DEVICESDK_SIMULATOR_ASSETS_PATH to a built assets directory.";
					if (json) {
						emitEvent("error", { code: "simulator_assets_missing", message });
					} else {
						console.error(`Error: ${message}`);
					}
					process.exit(EXIT.GENERIC);
				}
			}
		}

		const port = parseDevPort(options.port);
		if (Number.isNaN(port)) {
			const message = `--port must be an integer between 1 and 65535 (got "${options.port}").`;
			if (json) emitEvent("error", { code: "invalid_port", message });
			else console.error(`Error: ${message}`);
			process.exit(EXIT.CONFIG_INVALID);
		}

		const initialProbe = await probePort(port);
		if (initialProbe === "denied") {
			const message = `Cannot bind to port ${port} - permission denied. Privileged ports (below 1024) need root; check firewall rules.`;
			if (json) emitEvent("error", { code: "port_denied", message });
			else console.error(`Error: ${message}`);
			process.exit(EXIT.GENERIC);
		}
		let resolvedPort = port;
		if (initialProbe === "in_use") {
			const original = port;
			let candidate = -1;
			for (let p = original + 1; p <= 65535; p++) {
				const result = await probePort(p);
				if (result === "available") {
					candidate = p;
					break;
				}
				if (result === "denied") {
					const message = `Cannot bind to port ${p} - permission denied. Privileged ports (below 1024) need root; check firewall rules.`;
					if (json) emitEvent("error", { code: "port_denied", message });
					else console.error(`Error: ${message}`);
					process.exit(EXIT.GENERIC);
				}
			}
			if (candidate === -1) {
				const message = `No free port available above ${original}.`;
				if (json) emitEvent("error", { code: "no_free_port", message });
				else console.error(`Error: ${message}`);
				process.exit(EXIT.GENERIC);
			}
			resolvedPort = candidate;
			log(`Port ${original} is in use, using ${resolvedPort} instead.`);
			if (json) {
				emitEvent("port_changed", { requested: original, using: resolvedPort });
			}
		}

		const startOrReload = async (): Promise<void> => {
			if (isExiting) return;
			let bundle: string;
			try {
				bundle = await buildDevWorkerBundle({
					devices: devicesWithClass,
					tmpDir,
				});
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				if (json) emitEvent("error", { code: "build_failed", message });
				else console.error("Build failed:", message);
				return;
			}

			if (!server) {
				const nextServer = new DevEngineServer({
					port: resolvedPort,
					assetsDir: simulatorAssetsPath,
					devices: Object.keys(devicesWithClass),
					workerBundle: bundle,
					devVars,
					json,
					logger: {
						log,
						warn,
						emit: (event, data) => {
							if (json) emitEvent(event, data);
						},
					},
				});
				const actualPort = await nextServer.start();
				server = nextServer;
				resolvedPort = actualPort;
				log(`\nStarting devicesdk on http://localhost:${resolvedPort}...\n`);
				if (json) {
					emitEvent("dev_started", {
						url: `http://localhost:${resolvedPort}`,
						port: resolvedPort,
						devices: Object.keys(devicesWithClass),
					});
				}
			} else {
				await server.reloadWorker();
			}
			rebuilt = false;
		};

		await startOrReload();

		const watchPaths = Object.values(devicesWithClass).map(
			(device) => device.resolvedEntrypoint,
		);
		const watchDirs = [
			...new Set(watchPaths.map((entry) => path.dirname(entry))),
		];
		watcher = chokidar.watch(watchDirs, {
			ignored: /(^|[/\\])\.|node_modules|\.devicesdk|devicesdk-env\.d\.ts/,
			ignoreInitial: true,
		});
		watcher.on("change", async (changedPath) => {
			if (isExiting) return;
			const relative = path.relative(configDir, changedPath);
			log(`\nFile changed: ${relative}`);
			if (json) emitEvent("file_changed", { path: relative });
			if (rebuilt) return;
			rebuilt = true;
			log("Rebuilding...\n");
			if (json) emitEvent("rebuilding", {});
			await startOrReload();
		});

		await new Promise(() => {});
	} catch (error) {
		const execaError = error as { signal?: string };
		if (execaError.signal === "SIGINT") {
			log("\nShutting down devicesdk...");
		} else {
			const message = error instanceof Error ? error.message : String(error);
			if (json) emitEvent("error", { code: "dev_failed", message });
			else {
				console.error("\nAn unexpected error occurred.");
				if (error instanceof Error) console.error(`\nError: ${message}`);
				else console.error(error);
				console.error(
					"\nThis may be a bug. Please open an issue at: https://github.com/device-sdk/devicesdk/issues/new",
				);
			}
			process.exitCode = 1;
		}
		await cleanup();
	}
};

export default dev;
