import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type {
	HarnessLog,
	RecordedCommand,
	Scenario,
	ScenarioExpectation,
	ScenarioStep,
	StateEmission,
} from "@devicesdk/core/harness";
import { createHarness, type DeviceHarness } from "@devicesdk/core/harness";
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

interface TestOptions {
	config?: string;
	json?: boolean;
	skipTypecheck?: boolean;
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
	if (value.stepTimeoutMs !== undefined) {
		if (
			typeof value.stepTimeoutMs !== "number" ||
			!Number.isFinite(value.stepTimeoutMs) ||
			value.stepTimeoutMs <= 0
		) {
			failScenario(source, "`stepTimeoutMs` must be a positive number");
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

function deepEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a !== typeof b) return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
			return false;
		}
		return a.every((item, i) => deepEqual(item, b[i]));
	}
	if (isPlainObject(a) && isPlainObject(b)) {
		const aKeys = Object.keys(a).sort();
		const bKeys = Object.keys(b).sort();
		if (aKeys.length !== bKeys.length) return false;
		return aKeys.every(
			(key, i) => key === bKeys[i] && deepEqual(a[key], b[key]),
		);
	}
	return false;
}

function describe(value: unknown): string {
	try {
		const json = JSON.stringify(value);
		return json === undefined ? String(value) : json;
	} catch {
		return String(value);
	}
}

interface StepOutput {
	commands: RecordedCommand[];
	logs: HarnessLog[];
}

function evaluateExpectation(
	expect: ScenarioExpectation | undefined,
	h: DeviceHarness,
	output: StepOutput,
): string[] {
	if (!expect) return [];
	const failures: string[] = [];

	if (expect.commands) {
		const expected = expect.commands;
		const actual = output.commands;
		if (expected.length !== actual.length) {
			failures.push(
				`expected ${expected.length} command(s) [${expected.map((c) => c.type ?? "*").join(", ")}], got ${actual.length} [${actual.map((c) => c.type).join(", ")}]`,
			);
		} else {
			expected.forEach((want, i) => {
				const got = actual[i];
				if (want.type !== undefined && got.type !== want.type) {
					failures.push(
						`command[${i}]: expected type "${want.type}", got "${got.type}"`,
					);
					return;
				}
				if (
					want.payload !== undefined &&
					!deepEqual(want.payload, got.payload)
				) {
					failures.push(
						`command[${i}] (${got.type}): expected payload ${describe(want.payload)}, got ${describe(got.payload)}`,
					);
				}
			});
		}
	}

	if (expect.logs) {
		for (const want of expect.logs) {
			const match = output.logs.some(
				(line) =>
					(want.level === undefined || line.level === want.level) &&
					line.message.includes(want.contains),
			);
			if (!match) {
				failures.push(
					`expected a ${want.level ?? "*"} log containing ${describe(want.contains)}; got ${describe(output.logs.map((l) => `${l.level}: ${l.message}`))}`,
				);
			}
		}
	}

	if (expect.state) {
		const last = h.lastState;
		for (const [entity, value] of Object.entries(expect.state)) {
			if (!deepEqual(last[entity], value)) {
				failures.push(
					`state "${entity}": expected ${describe(value)}, got ${describe(last[entity])}`,
				);
			}
		}
	}

	if (expect.kv) {
		const kv = h.kv;
		for (const [key, value] of Object.entries(expect.kv)) {
			if (!deepEqual(kv[key], value)) {
				failures.push(
					`kv "${key}": expected ${describe(value)}, got ${describe(kv[key])}`,
				);
			}
		}
	}

	return failures;
}

async function executeStep(
	h: DeviceHarness,
	step: ScenarioStep,
): Promise<void> {
	if (step.connect) {
		await h.connect();
		return;
	}
	if (step.disconnect) {
		await h.disconnect();
		return;
	}
	if (step.message) {
		await h.message(step.message);
		return;
	}
	if (step.tick !== undefined) {
		await h.tick(step.tick);
		return;
	}
	if (step.call !== undefined) {
		const call =
			typeof step.call === "string"
				? { method: step.call, args: [] }
				: { method: step.call.method, args: step.call.args ?? [] };
		await h.call(call.method, call.args);
	}
	// A step with only `expect` is valid and does nothing here.
}

/** Runs a validated scenario against an already-created harness. */
export async function runScenario(
	h: DeviceHarness,
	scenario: Scenario,
): Promise<ScenarioResult> {
	const errors: ScenarioFailure[] = [];
	for (let i = 0; i < scenario.steps.length; i++) {
		const step = scenario.steps[i];
		const hasAction = ["connect", "disconnect", "message", "tick", "call"].some(
			(key) => (step as Record<string, unknown>)[key] !== undefined,
		);
		const commandStart = hasAction ? h.commands.length : 0;
		const logStart = hasAction ? h.logs.length : 0;

		let thrown: Error | undefined;
		try {
			await executeStep(h, step);
		} catch (error) {
			thrown = error instanceof Error ? error : new Error(String(error));
		}

		const failures: string[] = [];
		const expectError = step.expect?.error;
		if (expectError !== undefined) {
			if (!thrown) {
				failures.push("expected the step to fail, but it succeeded");
			} else {
				const want =
					typeof expectError === "string"
						? expectError
						: (expectError.contains ?? "");
				if (want && !thrown.message.includes(want)) {
					failures.push(
						`expected error containing ${describe(want)}, got ${describe(thrown.message)}`,
					);
				}
			}
		} else if (thrown) {
			failures.push(`step failed: ${thrown.message}`);
		}

		failures.push(
			...evaluateExpectation(step.expect, h, {
				commands: h.commands.slice(commandStart),
				logs: h.logs.slice(logStart),
			}),
		);

		if (failures.length > 0) {
			errors.push({
				step: i,
				description: step.description,
				message: failures.join("; "),
			});
			break;
		}
	}
	return { ok: errors.length === 0, steps: scenario.steps.length, errors };
}

/** Locates `tests/<device>.scenario.ts` (preferred) or `.json`. */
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
export async function loadScenarioFile(
	filePath: string,
	buildDir: string,
): Promise<Scenario> {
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
		return validateScenario(parsed, filePath);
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
	const mod = (await import(
		`${pathToFileURL(outfile).href}?v=${Date.now()}`
	)) as Record<string, unknown>;
	const scenario = mod.default ?? mod.scenario;
	if (scenario === undefined) {
		throw new Error(
			`Scenario ${filePath} must export default (or a named \`scenario\`) value`,
		);
	}
	return validateScenario(scenario, filePath);
}

// ---------------------------------------------------------------------- smoke

interface SmokeResult {
	connect: { ok: boolean; error?: string };
	crons: Array<{ name: string; ok: boolean; error?: string }>;
	errors: ScenarioFailure[];
}

async function runSmoke(h: DeviceHarness): Promise<SmokeResult> {
	const result: SmokeResult = {
		connect: { ok: false },
		crons: [],
		errors: [],
	};
	try {
		await h.connect();
		result.connect = { ok: true };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		result.connect = { ok: false, error: message };
		result.errors.push({ step: 0, description: "connect", message });
		return result;
	}

	const names = Object.keys(h.crons);
	for (const name of names) {
		try {
			await h.runCron(name);
			result.crons.push({ name, ok: true });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			result.crons.push({ name, ok: false, error: message });
			result.errors.push({ step: 0, description: `cron ${name}`, message });
		}
	}
	return result;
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
		config = await loadConfig(options.config);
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
	const scenarios = new Map<string, { scenario: Scenario; filePath: string }>();
	for (const [id] of selected) {
		const filePath = await findScenarioFile(configDir, id);
		if (!filePath) continue;
		try {
			scenarios.set(id, {
				scenario: await loadScenarioFile(filePath, buildDir),
				filePath,
			});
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

	// One shared registry so `this.env.DEVICES[...]` resolves across selected devices.
	const registry: Record<string, DeviceHarness> = {};
	const harnesses = new Map<string, DeviceHarness>();
	const instantiationErrors = new Map<string, string>();
	for (const [id, device] of selected) {
		const entry = built.get(id);
		if (!entry) continue;
		const scenario = scenarios.get(id)?.scenario;
		try {
			const harness = await createHarness({
				bundle: pathToFileURL(entry.outfile).href,
				className: entry.className,
				name: id,
				vars: { ...devVars, ...(scenario?.vars ?? {}) },
				capabilities: scenario?.capabilities,
				commandResponses: scenario?.commandResponses,
				stepTimeoutMs: scenario?.stepTimeoutMs,
				devices: registry,
			});
			harnesses.set(id, harness);
			registry[id] = harness;
		} catch (error) {
			instantiationErrors.set(
				id,
				error instanceof Error ? error.message : String(error),
			);
		}
	}

	const reports: TestDeviceReport[] = [];
	for (const [id] of selected) {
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
			state: [],
			kv: {},
			durationMs: 0,
		};
		const deviceStart = Date.now();
		const harness = harnesses.get(id);
		const instantiationError = instantiationErrors.get(id);

		try {
			if (!harness) {
				throw new Error(
					instantiationError ?? `Could not instantiate device "${id}"`,
				);
			}
			if (scenarioEntry) {
				const result = await runScenario(harness, scenarioEntry.scenario);
				report.errors = result.errors;
			} else {
				const smoke = await runSmoke(harness);
				report.connect = smoke.connect;
				report.crons = smoke.crons;
				report.errors.push(...smoke.errors);
			}
			if (harness.connected) {
				try {
					await harness.disconnect();
				} catch (error) {
					report.errors.push({
						step: 0,
						description: "disconnect",
						message: error instanceof Error ? error.message : String(error),
					});
				}
			}
		} catch (error) {
			report.errors.push({
				step: 0,
				description: mode === "scenario" ? "run" : "smoke",
				message: error instanceof Error ? error.message : String(error),
			});
		} finally {
			if (harness) {
				report.logs = harness.logs;
				report.commands = harness.commands;
				report.state = harness.state;
				report.kv = harness.kv;
			}
			report.durationMs = Date.now() - deviceStart;
			report.ok = report.errors.length === 0;
			reports.push(report);
		}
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
