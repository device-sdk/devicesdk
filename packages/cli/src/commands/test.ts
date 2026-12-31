import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type {
	HarnessLog,
	RecordedCall,
	RecordedCommand,
	Scenario,
	StateEmission,
} from "@devicesdk/core/harness";
import * as esbuild from "esbuild";
import { EXIT } from "../exitCodes.js";
import { emitJsonError, emitJsonSuccess, isJsonMode } from "../output.js";
import {
	formatTypecheckDiagnostics,
	runProjectTypecheck,
	typecheckSkipMessage,
} from "../typecheck.js";
import { getConfigDir, loadConfig } from "../utils.js";
import { buildDevice } from "./build.js";
import { loadDevVars } from "./dev.js";
import { harnessModuleUrl, runDeviceIsolated } from "./testRunner.js";

interface TestOptions {
	config?: string;
	json?: boolean;
	skipTypecheck?: boolean;
	/** Hard per-device timeout for the isolated child (default 20000 ms). */
	timeoutMs?: number;
}

const TEST_DOCS = "https://docs.devicesdk.com/cli/test/";

export interface ScenarioFailure {
	step: number;
	description?: string;
	message: string;
}

export interface ScenarioResult {
	ok: boolean;
	steps: number;
	errors: ScenarioFailure[];
}

export interface TestDeviceReport {
	device: string;
	mode: "smoke" | "scenario";
	ok: boolean;
	scenarioPath?: string;
	errors: ScenarioFailure[];
	connect?: { ok: boolean; error?: string };
	crons: Array<{ name: string; ok: boolean; error?: string }>;
	logs: HarnessLog[];
	commands: RecordedCommand[];
	/** Calls to other devices. */
	calls: RecordedCall[];
	state: StateEmission[];
	kv: Record<string, unknown>;
	durationMs: number;
}

// ------------------------------------------------------------------ scenario

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function failScenario(source: string, message: string): never {
	throw new Error(`Invalid scenario ${source}: ${message}`);
}

/** Validates the JSON/TS scenario shape before anything is executed. */
export function validateScenario(
	value: unknown,
	source = "scenario",
): Scenario {
	if (!isPlainObject(value)) failScenario(source, "expected an object");
	const steps = value.steps;
	if (!Array.isArray(steps)) failScenario(source, "`steps` must be an array");

	if (value.vars !== undefined) {
		if (!isPlainObject(value.vars))
			failScenario(source, "`vars` must be an object");
		for (const [key, val] of Object.entries(value.vars)) {
			if (typeof val !== "string") {
				failScenario(source, `vars.${key} must be a string`);
			}
		}
	}
	if (value.capabilities !== undefined) {
		if (
			!Array.isArray(value.capabilities) ||
			value.capabilities.some((c) => typeof c !== "string")
		) {
			failScenario(
				source,
				"`capabilities` must be an array of command type strings",
			);
		}
	}
	if (
		value.commandResponses !== undefined &&
		!isPlainObject(value.commandResponses)
	) {
		failScenario(
			source,
			"`commandResponses` must be an object keyed by command type",
		);
	}
	if (
		value.devices !== undefined &&
		(!isPlainObject(value.devices) ||
			!Object.values(value.devices).every(isPlainObject))
	) {
		failScenario(
			source,
			"`devices` must be an object with, for each device, what its methods return",
		);
	}
	for (const key of ["stepTimeoutMs", "commandTimeoutMs"]) {
		const timeout = (value as Record<string, unknown>)[key];
		if (
			timeout !== undefined &&
			(typeof timeout !== "number" || !Number.isFinite(timeout) || timeout <= 0)
		) {
			failScenario(source, `\`${key}\` must be a positive number`);
		}
	}

	steps.forEach((raw, index) => {
		const where = `steps[${index}]`;
		if (!isPlainObject(raw)) failScenario(source, `${where} must be an object`);
		const actions = ["connect", "disconnect", "message", "tick", "call"].filter(
			(key) => raw[key] !== undefined,
		);
		if (actions.length > 1) {
			failScenario(
				source,
				`${where} has more than one action (${actions.join(", ")}); use one per step`,
			);
		}
		if (actions.length === 0 && raw.expect === undefined) {
			failScenario(
				source,
				`${where} has no action and no \`expect\`; use connect/message/tick/call/disconnect`,
			);
		}
		if (raw.connect !== undefined && raw.connect !== true) {
			failScenario(source, `${where}.connect must be true`);
		}
		if (raw.disconnect !== undefined && raw.disconnect !== true) {
			failScenario(source, `${where}.disconnect must be true`);
		}
		if (raw.message !== undefined) {
			if (!isPlainObject(raw.message) || typeof raw.message.type !== "string") {
				failScenario(source, `${where}.message needs a string \`type\``);
			}
		}
		if (raw.tick !== undefined) {
			const tick = raw.tick;
			const validTick =
				typeof tick === "string" ||
				(typeof tick === "number" && Number.isFinite(tick));
			if (!validTick) {
				failScenario(
					source,
					`${where}.tick must be a cron string or epoch-ms number`,
				);
			}
		}
		if (raw.call !== undefined) {
			const call = raw.call;
			const validCall =
				typeof call === "string" ||
				(isPlainObject(call) && typeof call.method === "string");
			if (!validCall) {
				failScenario(
					source,
					`${where}.call must be a method name or {method, args?}`,
				);
			}
			if (
				isPlainObject(call) &&
				call.args !== undefined &&
				!Array.isArray(call.args)
			) {
				failScenario(source, `${where}.call.args must be an array`);
			}
		}
		if (raw.expect !== undefined && !isPlainObject(raw.expect)) {
			failScenario(source, `${where}.expect must be an object`);
		}
	});

	return value as unknown as Scenario;
}

export async function findScenarioFile(
	configDir: string,
	deviceId: string,
): Promise<string | null> {
	for (const ext of ["ts", "json"]) {
		const candidate = path.join(
			configDir,
			"tests",
			`${deviceId}.scenario.${ext}`,
		);
		try {
			await fs.access(candidate);
			return candidate;
		} catch {
			// try the next extension
		}
	}
	return null;
}

/** Loads and validates a scenario file; TS files are bundled with esbuild. */
export interface LoadedScenario {
	/** Parsed and validated JSON scenario (safe to hand to the child). */
	scenario?: Scenario;
	/** Bundled .ts scenario module URL (executed only inside the child). */
	scenarioUrl?: string;
	filePath: string;
}

/**
 * Loads a scenario for the isolated runner. JSON is parsed/validated in the
 * CLI (no code execution); TypeScript is bundled with esbuild (still no
 * execution) and imported by the child process, so a loop in a scenario module
 * cannot hang the CLI.
 */
export async function loadScenarioFile(
	filePath: string,
	buildDir: string,
): Promise<LoadedScenario> {
	if (filePath.endsWith(".json")) {
		let raw: string;
		try {
			raw = await fs.readFile(filePath, "utf-8");
		} catch (error) {
			throw new Error(
				`Could not read scenario ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch (error) {
			throw new Error(
				`Invalid JSON in ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		return { scenario: validateScenario(parsed, filePath), filePath };
	}

	const result = await esbuild.build({
		entryPoints: [filePath],
		bundle: true,
		format: "esm",
		platform: "node",
		target: "es2022",
		write: false,
		external: ["@devicesdk/core", "@devicesdk/core/harness"],
	});
	await fs.mkdir(path.join(buildDir, "scenarios"), { recursive: true });
	const outfile = path.join(
		buildDir,
		"scenarios",
		`${path.basename(filePath).replace(/\.ts$/, "")}.mjs`,
	);
	await fs.writeFile(outfile, result.outputFiles[0].text);
	return { scenarioUrl: pathToFileURL(outfile).href, filePath };
}

// ----------------------------------------------------------------------- main

function selectDevices(
	config: Awaited<ReturnType<typeof loadConfig>>,
	deviceId: string | undefined,
	json: boolean,
): Array<[string, (typeof config.devices)[string]]> | null {
	const all = Object.entries(config.devices);
	if (!deviceId) return all;
	if (!config.devices[deviceId]) {
		const msg = `Device "${deviceId}" not found in config`;
		const hint = `Available devices: ${Object.keys(config.devices).join(", ") || "none"}`;
		if (json)
			emitJsonError(msg, {
				code: "device_not_in_config",
				hint,
				docs: TEST_DOCS,
			});
		else {
			console.error(`✗ Error: ${msg}\n`);
			console.error(`  ${hint}`);
		}
		process.exit(EXIT.CONFIG_INVALID);
		return null;
	}
	return [[deviceId, config.devices[deviceId]]];
}

function describe(value: unknown): string {
	try {
		const json = JSON.stringify(value);
		return json === undefined ? String(value) : json;
	} catch {
		return String(value);
	}
}

function printReport(report: TestDeviceReport): void {
	const mark = report.ok ? "✔" : "✗";
	const kind =
		report.mode === "scenario"
			? `scenario (${path.basename(report.scenarioPath ?? "")})`
			: "smoke";
	console.log(`${mark} ${report.device} - ${kind} (${report.durationMs}ms)`);

	if (report.connect && !report.connect.ok) {
		console.log(`  connect: ${report.connect.error}`);
	}
	for (const cron of report.crons) {
		console.log(`  cron ${cron.name}: ${cron.ok ? "ok" : cron.error}`);
	}
	if (report.commands.length > 0) {
		console.log("  commands:");
		for (const command of report.commands) {
			console.log(`    ${command.type} ${describe(command.payload)}`);
		}
	}
	if (report.calls.length > 0) {
		console.log("  calls:");
		for (const { device, method, args } of report.calls) {
			console.log(`    ${device}.${method}(${args.map(describe).join(", ")})`);
		}
	}
	if (report.logs.length > 0) {
		console.log("  logs:");
		for (const line of report.logs) {
			console.log(`    [${line.level}] ${line.message}`);
		}
	}
	if (Object.keys(report.kv).length > 0) {
		console.log(`  kv: ${describe(report.kv)}`);
	}
	const state = Object.fromEntries(
		report.state.map((entry) => [entry.entityId, entry.value]),
	);
	if (Object.keys(state).length > 0) {
		console.log(`  state: ${describe(state)}`);
	}
	for (const error of report.errors) {
		const where =
			error.description ??
			(report.mode === "scenario" ? `step ${error.step}` : "error");
		console.log(`  ${where}: ${error.message}`);
	}
}

export default async function testCommand(
	deviceId?: string,
	options: TestOptions = {},
): Promise<void> {
	const json = isJsonMode(options);
	const startedAt = Date.now();

	let config: Awaited<ReturnType<typeof loadConfig>>;
	try {
		config = await loadConfig(options.config, { allowScaffoldWifi: true });
	} catch {
		// loadConfig already emitted the error and exited.
		return;
	}
	const configDir = getConfigDir(options.config);
	const buildDir = path.join(configDir, ".devicesdk", "build");

	const typecheck = await runProjectTypecheck({
		configDir,
		skip: options.skipTypecheck,
	});
	if (typecheck.errorCount > 0) {
		const count = typecheck.errorCount;
		const msg = `Typecheck failed with ${count} error${count === 1 ? "" : "s"}`;
		const hint =
			"Fix the reported type errors, or pass --skip-typecheck to run the tests anyway.";
		if (json) {
			emitJsonError(msg, {
				code: "typecheck_failed",
				hint,
				docs: TEST_DOCS,
				details: { diagnostics: typecheck.diagnostics },
			});
		} else {
			console.error(`✗ ${msg}\n`);
			for (const line of formatTypecheckDiagnostics(typecheck.diagnostics)) {
				console.error(`  ${line}`);
			}
			console.error(`\n  ${hint}`);
		}
		process.exit(EXIT.BUILD_ERROR);
		return;
	}
	const skipMessage = typecheckSkipMessage(typecheck);
	if (skipMessage && !json) console.warn(`⚠ ${skipMessage}`);

	const selected = selectDevices(config, deviceId, json);
	if (!selected) return;
	if (selected.length === 0) {
		const msg = "No devices configured";
		const hint =
			"Add devices under `devices` in devicesdk.ts (or run `devicesdk init`).";
		if (json)
			emitJsonError(msg, {
				code: "no_devices_configured",
				hint,
				docs: TEST_DOCS,
			});
		else {
			console.error(`✗ Error: ${msg}\n`);
			console.error(`  ${hint}`);
		}
		process.exit(EXIT.CONFIG_INVALID);
		return;
	}

	const devVars = (await loadDevVars(configDir))?.vars ?? {};

	// Build everything first so a sibling device is available for RPC.
	const built = new Map<
		string,
		{ size: number; outfile: string; className: string }
	>();
	const buildErrors: Array<{ device: string; error: string }> = [];
	for (const [id, device] of selected) {
		const mainFile = path.resolve(configDir, device.main);
		try {
			const { size, outfile } = await buildDevice(
				id,
				mainFile,
				device.className,
				buildDir,
				{},
			);
			built.set(id, { size, outfile, className: device.className });
		} catch (error) {
			buildErrors.push({
				device: id,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}
	if (buildErrors.length > 0) {
		for (const failure of buildErrors) {
			if (!json)
				console.error(`✗ ${failure.device}: build failed - ${failure.error}`);
		}
		if (json) {
			emitJsonError(
				`${buildErrors.length} device(s) failed to build: ${buildErrors.map((b) => b.device).join(", ")}`,
				{
					code: "build_failed",
					hint: "Run `devicesdk build --device <id>` for the full esbuild error.",
					docs: TEST_DOCS,
					details: { devices: buildErrors },
				},
			);
		}
		process.exit(EXIT.BUILD_ERROR);
		return;
	}

	// Load scenarios before creating harnesses so vars/capabilities apply.
	const scenarios = new Map<string, LoadedScenario>();
	for (const [id] of selected) {
		const filePath = await findScenarioFile(configDir, id);
		if (!filePath) continue;
		try {
			scenarios.set(id, await loadScenarioFile(filePath, buildDir));
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			if (json)
				emitJsonError(msg, {
					code: "scenario_invalid",
					hint: "Fix the scenario file shape (see the docs) and re-run `devicesdk test`.",
					docs: TEST_DOCS,
				});
			else console.error(`✗ ${msg}`);
			process.exit(EXIT.CONFIG_INVALID);
			return;
		}
	}

	const harnessUrl = harnessModuleUrl();
	const reports: TestDeviceReport[] = [];
	let invalidScenario: string | null = null;

	for (const [id] of selected) {
		const entry = built.get(id);
		const scenarioEntry = scenarios.get(id);
		const mode: "smoke" | "scenario" = scenarioEntry ? "scenario" : "smoke";
		const report: TestDeviceReport = {
			device: id,
			mode,
			ok: false,
			scenarioPath: scenarioEntry?.filePath,
			errors: [],
			crons: [],
			logs: [],
			commands: [],
			calls: [],
			state: [],
			kv: {},
			durationMs: 0,
		};
		const deviceStart = Date.now();
		if (!entry) {
			report.errors.push({
				step: 0,
				description: "build",
				message: `Device "${id}" was not built`,
			});
			report.durationMs = Date.now() - deviceStart;
			reports.push(report);
			continue;
		}

		const outcome = await runDeviceIsolated({
			harnessUrl,
			bundleUrl: pathToFileURL(entry.outfile).href,
			className: entry.className,
			vars: devVars,
			scenario: scenarioEntry?.scenario,
			scenarioUrl: scenarioEntry?.scenarioUrl,
			timeoutMs: options.timeoutMs,
		});

		if (!outcome.ok) {
			if (outcome.kind === "invalid_scenario") {
				invalidScenario = outcome.message;
			} else {
				report.errors.push({
					step: 0,
					description: mode === "scenario" ? "run" : "smoke",
					message: outcome.message,
				});
			}
		} else {
			const child = outcome.report;
			report.connect = child.connect ?? report.connect;
			report.crons = child.crons ?? [];
			report.errors = child.errors ?? [];
			report.logs = child.logs ?? [];
			report.commands = (child.commands ?? []) as RecordedCommand[];
			report.calls = child.calls ?? [];
			report.state = child.state ?? [];
			report.kv = child.kv ?? {};
		}
		report.durationMs = Date.now() - deviceStart;
		report.ok = report.errors.length === 0 && invalidScenario === null;
		reports.push(report);
		if (invalidScenario !== null) break;
	}

	if (invalidScenario !== null) {
		const msg = `Invalid scenario: ${invalidScenario}`;
		if (json)
			emitJsonError(msg, {
				code: "scenario_invalid",
				hint: "Fix the scenario file shape (see the docs) and re-run `devicesdk test`.",
				docs: TEST_DOCS,
			});
		else console.error(`✗ ${msg}`);
		process.exit(EXIT.CONFIG_INVALID);
		return;
	}

	const passed = reports.filter((r) => r.ok).length;
	const failed = reports.length - passed;
	const data = {
		projectId: config.projectId,
		typecheck: {
			skipped: typecheck.skipped,
			reason: typecheck.reason,
			errorCount: typecheck.errorCount,
		},
		devices: reports,
		passed,
		failed,
		total: reports.length,
		durationMs: Date.now() - startedAt,
	};

	if (json) {
		if (failed > 0) {
			emitJsonError(
				`${failed} device${failed === 1 ? "" : "s"} failed: ${reports
					.filter((r) => !r.ok)
					.map((r) => r.device)
					.join(", ")}`,
				{
					code: "test_failed",
					hint: "Inspect data.devices[].errors; fix the script or the scenario and re-run `devicesdk test`.",
					docs: TEST_DOCS,
					data,
				},
			);
			process.exit(EXIT.TEST_FAILED);
			return;
		}
		emitJsonSuccess(data);
		return;
	}

	console.log(
		`Testing ${reports.length} device${reports.length === 1 ? "" : "s"}${deviceId ? ` (${deviceId})` : ""}\n`,
	);
	for (const report of reports) printReport(report);
	console.log(`\n${passed} passed, ${failed} failed, ${reports.length} total`);
	if (failed > 0) process.exit(EXIT.TEST_FAILED);
}
