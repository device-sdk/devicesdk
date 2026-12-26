#!/usr/bin/env node

import { createRequire } from "node:module";
import { Command } from "commander";

const require = createRequire(import.meta.url);
const pkg = require("../package.json") as { version: string };

import { DeviceSDKNetworkError, isVerboseLogging } from "./api/shared.js";
import {
	backupCreate,
	backupDownload,
	backupList,
	backupRun,
	backupVerify,
} from "./commands/backup.js";
import build from "./commands/build.js";
import {
	callCommand,
	webhookCreate,
	webhookDelete,
	webhookList,
} from "./commands/call.js";
import deploy from "./commands/deploy.js";
import dev from "./commands/dev.js";
import { envList, envSet, envUnset } from "./commands/env.js";
import flash from "./commands/flash.js";
import init from "./commands/init.js";
import inspect from "./commands/inspect.js";
import login from "./commands/login.js";
import logout from "./commands/logout.js";
import logs from "./commands/logs.js";
import {
	otaExportCommand,
	otaKeysCommand,
	otaPlanCommand,
	otaReleasesCommand,
	otaSignCommand,
	otaStatusCommand,
	otaTrustCommand,
	otaUpdateCommand,
} from "./commands/ota.js";
import rollback from "./commands/rollback.js";
import state from "./commands/state.js";
import status from "./commands/status.js";
import testCommand from "./commands/test.js";
import {
	tlsConfirmStandbyCommand,
	tlsExportStandbyCommand,
	tlsFingerprintCommand,
	tlsStatusCommand,
} from "./commands/tls.js";
import whoami from "./commands/whoami.js";
import { wifiCommand } from "./commands/wifi.js";
import { EXIT } from "./exitCodes.js";
import {
	emitJsonError,
	isJsonMode,
	setCurrentCommand,
	setJsonOutput,
} from "./output.js";

export { defineConfig } from "./config.js";

// Global error boundary: missed async rejections and uncaught exceptions
// surface raw stack traces with a bare exit(1) otherwise, and in
// DEVICESDK_OUTPUT=json mode they emit no JSON at all. Map both to the same
// shape commands use when they self-catch. Deliberate exits (process.exit in
// commands, SIGINT handling) do not pass through here.
function handleFatalError(error: unknown): void {
	const message = error instanceof Error ? error.message : String(error);
	if (error instanceof DeviceSDKNetworkError) {
		if (isJsonMode()) {
			emitJsonError(error.message, {
				code: error.code,
				hint: error.hint,
				docs: error.docs,
			});
		} else {
			console.error(`✗ Error: ${error.message}`);
			if (error.hint) console.error(`  ${error.hint}`);
		}
		process.exit(EXIT.GENERIC);
	}
	if (isJsonMode()) {
		emitJsonError(`Unexpected error: ${message}`, {
			code: "unexpected_error",
		});
	} else {
		console.error(`✗ Unexpected error: ${message}`);
		if (isVerboseLogging() && error instanceof Error && error.stack) {
			console.error(error.stack);
		}
		console.error(
			"This may be a bug - please open an issue at: https://github.com/device-sdk/devicesdk/issues",
		);
	}
	process.exit(EXIT.GENERIC);
}

process.on("unhandledRejection", (reason) => handleFatalError(reason));
process.on("uncaughtException", (error) => handleFatalError(error));

const TEST_DOCS = "https://docs.devicesdk.com/cli/test/";

const program = new Command();

/** "env set" for a subcommand, "deploy" for a top-level one. */
function commandPath(command: Command): string {
	const parts = [command.name()];
	let parent = command.parent;
	while (parent?.parent) {
		parts.unshift(parent.name());
		parent = parent.parent;
	}
	return parts.join(" ");
}

// Every command action runs after this hook, so the JSON envelope always
// names the command that produced it.
program.hook("preAction", (_thisCommand, actionCommand) => {
	setCurrentCommand(commandPath(actionCommand));
	const options = actionCommand.opts() as { json?: boolean };
	setJsonOutput(options.json === true);
});

program
	.name("devicesdk")
	.description(
		"CLI tool for developing and deploying DeviceSDK IoT applications",
	)
	.version(pkg.version)
	// Let subcommands own options that share a name with a root option
	// (`rollback --version <id>` vs the root `--version` flag).
	.enablePositionalOptions()
	.addHelpText(
		"after",
		`
Docs: https://docs.devicesdk.com/cli/
Set DEVICESDK_OUTPUT=json to make every command emit machine-readable JSON.`,
	);

// Auth commands
program
	.command("login")
	.description("Authenticate the CLI with your self-hosted DeviceSDK server")
	.option(
		"-H, --host <url>",
		"Server URL (e.g. https://raspberrypi.local:8080); stored for later commands",
	)
	.option("-v, --verbose", "Enable verbose output")
	.option("--json", "Emit NDJSON events and a final JSON document (no browser)")
	.addHelpText(
		"after",
		`
Examples:
  $ NODE_EXTRA_CA_CERTS=./data/tls/ca.pem devicesdk login --host https://raspberrypi.local:8080
  $ devicesdk login

Production servers serve TLS with a CA at DATA_DIR/tls/ca.pem; point
NODE_EXTRA_CA_CERTS at that file before starting Node. Use http:// only for an
explicit plaintext development server (TLS_ENABLED=0 + DEVICESDK_ALLOW_PLAINTEXT=1).
With no --host, the CLI will try to discover a server on the LAN via mDNS
(default: devicesdk.local on port 8080). Set DEVICESDK_MDNS_HOSTNAME and
DEVICESDK_MDNS_PORT to override the defaults.

More: https://docs.devicesdk.com/cli/login/`,
	)
	.action(login);

program
	.command("logout")
	.description("Remove stored credentials")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.addHelpText(
		"after",
		`
Examples:
  $ devicesdk logout

More: https://docs.devicesdk.com/cli/login/`,
	)
	.action(logout);

program
	.command("whoami")
	.description("Display current authenticated user")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.addHelpText(
		"after",
		`
Examples:
  $ devicesdk whoami
  $ devicesdk whoami --json

More: https://docs.devicesdk.com/cli/login/`,
	)
	.action((options) => whoami(options));

// Project commands
program
	.command("init [project-id]")
	.description("Initialize a new DeviceSDK project")
	.option(
		"--template <name>",
		"Use a starter template (basic, multi-device, empty)",
		"basic",
	)
	.option("--no-git", "Skip git initialization")
	.option(
		"--no-install",
		"Skip installing dependencies after scaffolding (offline/CI)",
	)
	.option("-y, --yes", "Run without further prompts (required with --json)")
	.option("--json", "Emit events and a final JSON document (requires --yes)")
	.addHelpText(
		"after",
		`
Generates AGENTS.md, .cursor/rules/devicesdk.mdc, and .mcp.json so AI
coding agents working in the new project have project-specific context.

Examples:
  $ devicesdk init my-iot-project
  $ devicesdk init --template multi-device my-farm
  $ devicesdk init --no-git empty-scaffold

More: https://docs.devicesdk.com/cli/init/`,
	)
	.action((projectId, options) => init(projectId, options));

// Development commands
program
	.command("dev")
	.description("Run the local development server")
	.option("-c, --config <path>", "Path to the devicesdk.ts config file")
	.option("-p, --port <port>", "Port for the dev server (default: 8181)")
	.option(
		"--block-timeout <ms>",
		"Kill/restart the dev worker if a script blocks it for this long (default: 10000)",
	)
	.option("--json", "Emit NDJSON events instead of human output")
	.addHelpText(
		"after",
		`
Examples:
  $ devicesdk dev
  $ devicesdk dev --port 3000
  $ devicesdk dev --config ./devicesdk.custom.ts`,
	)
	.action(dev);

program
	.command("build")
	.description("Compile TypeScript entrypoints to JavaScript")
	.option("-d, --device <id>", "Build only a specific device")
	.option("-o, --outdir <path>", "Output directory (default: .devicesdk/build)")
	.option("--minify", "Minify output")
	.option("--sourcemap", "Generate source maps")
	.option("-c, --config <path>", "Path to the devicesdk.ts config file")
	.option(
		"--skip-typecheck",
		"Skip the project typecheck (uses the project's own typescript)",
	)
	.option("--json", "Emit a machine-readable JSON document and exit")
	.addHelpText(
		"after",
		`
Examples:
  $ devicesdk build
  $ devicesdk build --device sensor-1 --minify
  $ devicesdk build --outdir dist/ --sourcemap`,
	)
	.action(build);

program
	.command("test [device]")
	.description(
		"Run device scripts against the headless harness (no hardware needed)",
	)
	.option("-c, --config <path>", "Path to the devicesdk.ts config file")
	.option(
		"--skip-typecheck",
		"Skip the project typecheck (uses the project's own typescript)",
	)
	.option(
		"--timeout <ms>",
		"Hard timeout for each device's isolated test process (default 20000)",
		(value) => parseInt(value, 10),
	)
	.option("--json", "Emit a machine-readable JSON document and exit")
	.addHelpText(
		"after",
		`
Without a scenario file, runs a smoke pass: connect, onDeviceConnect and each
declared cron once. Add tests/<device>.scenario.ts or .json for assertions on
commands, logs, state and KV.

Examples:
  $ devicesdk test
  $ devicesdk test thermostat
  $ devicesdk test --json | jq '.data.devices[].ok'

More: https://docs.devicesdk.com/cli/test/`,
	)
	.action((device, options) => {
		if (
			options.timeout !== undefined &&
			(!Number.isInteger(options.timeout) || options.timeout < 100)
		) {
			const msg = "--timeout must be an integer >= 100 (ms)";
			if (isJsonMode(options))
				emitJsonError(msg, { code: "invalid_timeout", docs: TEST_DOCS });
			else console.error(`✗ Error: ${msg}`);
			process.exit(EXIT.CONFIG_INVALID);
		}
		return testCommand(device, { ...options, timeoutMs: options.timeout });
	});

program
	.command("deploy")
	.description("Deploy scripts to the DeviceSDK API")
	.option("-d, --device <id>", "Deploy only a specific device")
	.option("-m, --message <text>", "Deployment message (version note)")
	.option("--dry-run", "Validate without uploading")
	.option("-c, --config <path>", "Path to the devicesdk.ts config file")
	.option(
		"--skip-typecheck",
		"Skip the project typecheck (uses the project's own typescript)",
	)
	.option("--json", "Emit a machine-readable JSON document and exit")
	.addHelpText(
		"after",
		`
Examples:
  $ devicesdk deploy
  $ devicesdk deploy --device sensor-1 -m "Fix temperature drift"
  $ devicesdk deploy --dry-run
  $ devicesdk deploy --json | jq '.data.versions[].versionId'`,
	)
	.action(deploy);

program
	.command("rollback <device>")
	.description("Roll back a device script to a previous deployed version")
	.option(
		"--version <id>",
		"Version id to activate (default: the version before the currently deployed one)",
	)
	.option("-p, --project <id>", "Project ID (overrides devicesdk.ts)")
	.option("-c, --config <path>", "Path to the devicesdk.ts config file")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.addHelpText(
		"after",
		`
Without --version the command activates the version created immediately before
the one currently deployed on the device. Use --version <id> to activate any
version from the dashboard's Versions page.

Examples:
  $ devicesdk rollback sensor-1
  $ devicesdk rollback sensor-1 --version 2f4c9a1e-...
  $ devicesdk rollback sensor-1 --project my-project --json

More: https://docs.devicesdk.com/cli/deploy/#rollback`,
	)
	.action((device, options) => rollback(device, options));

program
	.command("logs [project-id] [device-id]")
	.description("View logs for a deployed device (defaults from devicesdk.ts)")
	.option("-f, --tail", "Continuously tail new log entries")
	.option("-n, --lines <number>", "Number of log lines to show", "50")
	.option(
		"--level <level>",
		"Filter by log level: log, info, warn, error, debug",
	)
	.option("-c, --config <path>", "Path to the devicesdk.ts config file")
	.option(
		"--json",
		"Emit JSON. Non-tail: single { ok, command, data } document. Tail: NDJSON, one event per line.",
	)
	.addHelpText(
		"after",
		`
Examples:
  $ devicesdk logs                                  # uses devicesdk.ts in current dir or any parent
  $ devicesdk logs sensor-1                         # multi-device project: pick one
  $ devicesdk logs my-project sensor-1 --tail
  $ devicesdk logs my-project sensor-1 --level error -n 200
  $ devicesdk logs --tail --json | jq             # NDJSON stream

More: https://docs.devicesdk.com/cli/logs/`,
	)
	.action((arg1, arg2, options) => {
		// One positional → treat as device-id (project from config).
		// Two positionals → [project-id, device-id].
		const projectId = arg2 !== undefined ? arg1 : undefined;
		const deviceId = arg2 !== undefined ? arg2 : arg1;
		return logs(projectId, deviceId, {
			tail: options.tail ?? false,
			lines: Number(options.lines),
			level: options.level,
			config: options.config,
			json: options.json,
		});
	});

program
	.command("flash <device-id>")
	.description("Download firmware and flash a device")
	.option("-c, --config <path>", "Path to the devicesdk.ts config file")
	.option("-t, --timeout <ms>", "Time to wait for device (ms)", (value) =>
		parseInt(value, 10),
	)
	.option(
		"-p, --port <port>",
		"Serial port for ESP32 devices (e.g., /dev/cu.usbserial-0001)",
	)
	.option(
		"-b, --baud <rate>",
		"Baud rate for ESP32 flashing (default: 460800)",
		(value) => parseInt(value, 10),
	)
	.option(
		"--host <url>",
		"Download firmware from a custom host (e.g., https://192.168.0.1:9000; http:// only for plaintext dev servers)",
	)
	.option(
		"--before <method>",
		"Reset method before flashing (default_reset or no_reset)",
	)
	.option(
		"--flash-size <mb>",
		"Board flash size in MB (4 = factory layout, 8 = A/B OTA layout; default: 8 for esp32c61, 4 otherwise)",
		(value) => parseInt(value, 10),
	)
	.option("--json", "Emit progress events and a final JSON document")
	.addHelpText(
		"after",
		`
Examples:
  $ devicesdk flash pico-w-device
  $ devicesdk flash esp32-device --port /dev/cu.usbserial-0001
  $ devicesdk flash pico-w-device --host https://192.168.1.50:9000`,
	)
	.action((deviceId, options) => {
		// parseInt coercion above turns garbage into NaN, which would flow
		// into waitForSerialPort(NaN) or `esptool --baud NaN`. Validate here.
		if (
			options.timeout !== undefined &&
			(!Number.isInteger(options.timeout) || options.timeout <= 0)
		) {
			const msg = "--timeout must be a positive integer (ms)";
			if (isJsonMode(options))
				emitJsonError(msg, {
					code: "invalid_timeout",
					docs: "https://docs.devicesdk.com/cli/flash/",
				});
			else console.error(`✗ Error: ${msg}`);
			process.exit(EXIT.CONFIG_INVALID);
		}
		if (
			options.baud !== undefined &&
			(!Number.isInteger(options.baud) || options.baud <= 0)
		) {
			const msg = "--baud must be a positive integer";
			if (isJsonMode(options))
				emitJsonError(msg, {
					code: "invalid_baud",
					docs: "https://docs.devicesdk.com/cli/flash/",
				});
			else console.error(`✗ Error: ${msg}`);
			process.exit(EXIT.CONFIG_INVALID);
		}
		return flash(deviceId, options);
	});

program
	.command("status")
	.description("Show live connection status for all devices in a project")
	.option("-p, --project <id>", "Project ID (overrides devicesdk.ts)")
	.option("-d, --device <id>", "Show status for a single device only")
	.option("-c, --config <path>", "Path to the devicesdk.ts config file")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.addHelpText(
		"after",
		`
Examples:
  $ devicesdk status
  $ devicesdk status --project my-project
  $ devicesdk status --device sensor-1
  $ devicesdk status --json | jq '.data.devices[].connected'

More: https://docs.devicesdk.com/cli/status/`,
	)
	.action(status);

program
	.command("state [device-id] [entity]")
	.description(
		"Show persisted entity state for a device (latest values, history, or live tail)",
	)
	.option("-p, --project <id>", "Project ID (overrides devicesdk.ts)")
	.option(
		"-e, --entity <name>",
		"Entity id to read history for (e.g. temperature)",
	)
	.option(
		"-s, --since <when>",
		"Only history at or after this point: 30m, 24h, 7d, an ISO date, or epoch ms",
	)
	.option(
		"-n, --limit <number>",
		"Maximum history rows to fetch (default 100, max 2000)",
		(value) => parseInt(value, 10),
	)
	.option("-f, --tail", "Stream state values as the device emits them")
	.option("-c, --config <path>", "Path to the devicesdk.ts config file")
	.option(
		"--json",
		"Emit JSON. One-shot: single { ok, command, data } document. --tail: NDJSON, one event per line.",
	)
	.addHelpText(
		"after",
		`
Examples:
  $ devicesdk state                       # latest value per entity
  $ devicesdk state sensor-1              # latest values for one device
  $ devicesdk state sensor-1 temperature  # temperature history
  $ devicesdk state sensor-1 temperature --since 24h --limit 500
  $ devicesdk state sensor-1 --tail       # live state frames
  $ devicesdk state sensor-1 --tail --json | jq

Only DEVICE.emitState() calls persist; hardware auto-states (gpio_state_changed,
temperature_result) are live-only. More: https://docs.devicesdk.com/cli/state/`,
	)
	.action((deviceId, entity, options) =>
		state(deviceId, entity, {
			project: options.project,
			entity: options.entity,
			since: options.since,
			limit: options.limit === undefined ? undefined : Number(options.limit),
			tail: options.tail ?? false,
			config: options.config,
			json: options.json,
		}),
	);

program
	.command("inspect <device-id>")
	.description(
		"Interactive hardware inspection - send commands to a connected device",
	)
	.option("-c, --config <path>", "Path to the devicesdk.ts config file")
	.option("--project <id>", "Project ID (if no devicesdk.ts config)")
	.option("--json", "Non-interactive: read commands from --command or stdin")
	.option(
		"--command <command>",
		"Run one command non-interactively (repeatable; requires --json)",
		(value: string, previous: string[]) => [...previous, value],
		[],
	)
	.addHelpText(
		"after",
		`
Examples:
  $ devicesdk inspect sensor-1
  $ devicesdk inspect sensor-1 --project my-project
  $ devicesdk inspect sensor-1 --json --command "gpio read 15"
  $ echo '{"command":"temperature"}' | devicesdk inspect sensor-1 --json`,
	)
	.action((deviceId, options) => inspect(deviceId, options));

program
	.command("call <device> <method> [args...]")
	.description("Call a public method of a device's deployed script")
	.option("-p, --project <id>", "Project ID (overrides devicesdk.ts)")
	.option("-c, --config <path>", "Path to the devicesdk.ts config file")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.addHelpText(
		"after",
		`
Each argument is parsed as JSON; anything that is not valid JSON is passed as
a string. The device can be offline if the method does not use the hardware.

Examples:
  $ devicesdk call lamp turnOn
  $ devicesdk call thermostat setTarget 21.5
  $ devicesdk call lamp setColor '{"r":255,"g":0,"b":0}' --json

More: https://docs.devicesdk.com/guides/actions/`,
	)
	.action(callCommand);

program
	.command("wifi <device>")
	.description("Show the network a device opens to change its Wi-Fi settings")
	.option("-p, --project <id>", "Project ID (overrides devicesdk.ts)")
	.option("-c, --config <path>", "Path to the devicesdk.ts config file")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.addHelpText("after", "\nMore: https://docs.devicesdk.com/guides/wifi-setup/")
	.action(wifiCommand);

const webhookCmd = program
	.command("webhook")
	.description("Manage signed webhooks that call a device method");

webhookCmd
	.command("create <device> <method>")
	.description("Create a webhook and print its URL and secret")
	.option("-p, --project <id>", "Project ID (overrides devicesdk.ts)")
	.option("-c, --config <path>", "Path to the devicesdk.ts config file")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.addHelpText(
		"after",
		`
Examples:
  $ devicesdk webhook create doorbell ring
  $ devicesdk webhook create doorbell ring --json`,
	)
	.action(webhookCreate);

webhookCmd
	.command("list <device>")
	.description("List a device's webhooks (secrets are never shown)")
	.option("-p, --project <id>", "Project ID (overrides devicesdk.ts)")
	.option("-c, --config <path>", "Path to the devicesdk.ts config file")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.action(webhookList);

webhookCmd
	.command("delete <device> <webhook-id>")
	.description("Delete a webhook; its URL stops working immediately")
	.option("-p, --project <id>", "Project ID (overrides devicesdk.ts)")
	.option("-c, --config <path>", "Path to the devicesdk.ts config file")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.action(webhookDelete);

// Env var commands
const envCmd = program
	.command("env")
	.description("Manage project environment variables");

let envSecretSeen = false;
let envNoSecretSeen = false;

envCmd
	.command("set <pairs...>")
	.description("Set one or more env vars (KEY=VALUE format)")
	.option("-p, --project <id>", "Project ID (overrides devicesdk.ts)")
	.option("-c, --config <path>", "Path to the devicesdk.ts config file")
	.option("--secret", "Mark all vars in this call as secret")
	.option(
		"--no-secret",
		"Mark all vars in this call as non-secret (omit both flags to keep the existing state)",
	)
	.on("option:secret", () => {
		envSecretSeen = true;
	})
	.on("option:no-secret", () => {
		envNoSecretSeen = true;
	})
	.option("--json", "Emit a machine-readable JSON document and exit")
	.addHelpText(
		"after",
		`
Without --secret or --no-secret, new keys are non-secret and existing keys
keep their current secret flag. The two flags are mutually exclusive.

Examples:
  $ devicesdk env set DISCORD_WEBHOOK=https://discord.com/api/webhooks/...
  $ devicesdk env set API_KEY=abc123 --secret
  $ devicesdk env set API_KEY=abc123 --no-secret
  $ devicesdk env set API_KEY=abc123 DEBUG=true
  $ devicesdk env set API_KEY=abc123 --json`,
	)
	.action((pairs, options) =>
		envSet(pairs, {
			...options,
			secretConflict: envSecretSeen && envNoSecretSeen,
		}),
	);

envCmd
	.command("list")
	.description(
		"List env var keys and secret flags for the project (values are never shown)",
	)
	.option("-p, --project <id>", "Project ID (overrides devicesdk.ts)")
	.option("-c, --config <path>", "Path to the devicesdk.ts config file")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.addHelpText(
		"after",
		`
Note: env var *values* are never returned by the API. Read them inside your
device script with \`await this.env.VARS.get("KEY")\`.

Examples:
  $ devicesdk env list
  $ devicesdk env list --project my-project
  $ devicesdk env list --json

More: https://docs.devicesdk.com/concepts/env-vars/`,
	)
	.action((options) => envList(options));

envCmd
	.command("unset <key>")
	.description("Remove an env var")
	.option("-p, --project <id>", "Project ID (overrides devicesdk.ts)")
	.option("-c, --config <path>", "Path to the devicesdk.ts config file")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.addHelpText(
		"after",
		`
Examples:
  $ devicesdk env unset DISCORD_WEBHOOK
  $ devicesdk env unset DISCORD_WEBHOOK --json`,
	)
	.action((key, options) => envUnset(key, options));

// Backup commands (plans/016 F6.1). Restore is intentionally not here: it is
// an offline command on the server host (`bun run restore`).
const backupCmd = program
	.command("backup")
	.description("Create, run, list, download and verify server backups");

backupCmd
	.command("create")
	.description("Create a full server backup archive")
	.option(
		"--passphrase-file <path>",
		"Encrypt the archive with this passphrase (mode 600 file)",
	)
	.option("--note <text>", "Label stored in the archive manifest")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.addHelpText(
		"after",
		`
The archive contains a consistent SQLite snapshot, every deployed script and
the server's token secret. Servers with OTA signing keys require encryption:
pass --passphrase-file (at least 12 characters); an unencrypted request is
refused with code passphrase_required. On servers without OTA keys the archive
is written mode 0600 on the server. One backup runs at a time.

Examples:
  $ devicesdk backup create
  $ devicesdk backup create --passphrase-file ~/.config/devicesdk-backup.pass
  $ devicesdk backup create --json

More: https://docs.devicesdk.com/guides/self-hosting/#backup-and-restore`,
	)
	.action((options) => backupCreate(options));

backupCmd
	.command("run")
	.description("Run the server's daily backup now, with its copies")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.action((options) => backupRun(options));

backupCmd
	.command("list")
	.description("List the backups stored on the server")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.action((options) => backupList(options));

backupCmd
	.command("download <id>")
	.description("Download a backup archive (streamed)")
	.option(
		"-o, --out <path>",
		"Destination file (default: <id>.tar.gz; - for stdout)",
	)
	.option("--json", "Emit a machine-readable JSON document and exit")
	.addHelpText(
		"after",
		`
The download is streamed and verified against the server's SHA-256 header;
the file is written mode 0600.

Examples:
  $ devicesdk backup download backup-20261213T120000Z-0123456789ab
  $ devicesdk backup download backup-... --out /mnt/usb/devicesdk.tar.gz`,
	)
	.action((id, options) => backupDownload(id, options));

backupCmd
	.command("verify <file>")
	.description("Verify an archive locally (manifest, checksums, passphrase)")
	.option(
		"--passphrase-file <path>",
		"Passphrase file for an encrypted archive",
	)
	.option("--json", "Emit a machine-readable JSON document and exit")
	.addHelpText(
		"after",
		`
Checks the container, the manifest checksum and the SHA-256 of every file
without touching a server.

Examples:
  $ devicesdk backup verify backup-20261213T120000Z-0123456789ab.tar.gz
  $ devicesdk backup verify backup.tar.gz --passphrase-file ~/.backup.pass

Restore is offline: on the server host, with the server stopped,
\`bun run restore -- <archive> --force\`.`,
	)
	.action((file, options) => backupVerify(file, options));

const otaCmd = program
	.command("ota")
	.description("Manage signed OTA releases and offers (ESP32 8 MB)");

otaCmd
	.command("keys")
	.description("List the server's OTA public keys")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.action((options) => otaKeysCommand(options));

otaCmd
	.command("trust")
	.description("List signed trust_update history")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.action((options) => otaTrustCommand(options));

otaCmd
	.command("releases")
	.description("List signed OTA manifests")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.action((options) => otaReleasesCommand(options));

otaCmd
	.command("sign <target>")
	.description("Sign a cached app image (admin)")
	.option("--build <n>", "build_seq to sign (default: the cached image's)")
	.option("--file <path>", "Local copy of the image, to pin its exact bytes")
	.option("--min-build <n>", "Minimum build accepted by the device")
	.option("--version <version>", "MAJOR.MINOR.PATCH+SSSSSSSSSS")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.action((target, options) => otaSignCommand(target, options));

otaCmd
	.command("export-standby")
	.description("Export the standby private key once, encrypted")
	.requiredOption("--passphrase-file <path>", "Passphrase file (mode 600)")
	.requiredOption("--out <path>", "Encrypted key output (written mode 600)")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.action((options) => otaExportCommand(options));

otaCmd
	.command("update <project> [device]")
	.description(
		"Update a device, or every device of the project, to the newest signed release (dry run unless --yes)",
	)
	.option("--build <n>", "Explicit build (admin)")
	.option("--dry-run", "Only show the plan")
	.option("--yes", "Send the OTA offer (required)")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.action((project, device, options) =>
		otaUpdateCommand(project, device, options),
	);

otaCmd
	.command("status <project> [device]")
	.description(
		"Show the firmware state of a project, or the latest OTA attempt of a device",
	)
	.option("--json", "Emit a machine-readable JSON document and exit")
	.action((project, device, options) =>
		otaStatusCommand(project, device, options),
	);

otaCmd
	.command("plan <project> <device>")
	.description(
		"Validate and prepare an OTA install; --confirm sends the signed offer",
	)
	.option("--build <n>", "Explicit build (admin)")
	.option("--confirm", "Send the signed offer; without it this is a dry run")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.action((project, device, options) =>
		otaPlanCommand(project, device, options),
	);

const tlsCmd = program
	.command("tls")
	.description(
		"Inspect the server TLS identity, pin its CA (TOFU) and export the standby CA",
	);

tlsCmd
	.command("status")
	.description("Show TLS status, SANs and fingerprint; pin/verify known_hosts")
	.option("--insecure", "Do not compare/pin the CA fingerprint")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.action((options) => tlsStatusCommand(options));

tlsCmd
	.command("export-standby")
	.description("Export the standby CA private key once (encrypted)")
	.requiredOption("--passphrase-file <path>", "Passphrase file (mode 600)")
	.requiredOption("--out <path>", "Encrypted key output")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.action((options) => tlsExportStandbyCommand(options));

tlsCmd
	.command("confirm-standby")
	.description("Confirm a previously written standby CA export")
	.requiredOption("--file <path>", "Encrypted key file")
	.requiredOption("--passphrase-file <path>", "Passphrase file")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.action((options) => tlsConfirmStandbyCommand(options));

tlsCmd
	.command("fingerprint")
	.description("Print the server CA fingerprint")
	.option("--json", "Emit a machine-readable JSON document and exit")
	.action((options) => tlsFingerprintCommand(options));

program.parse(process.argv);
