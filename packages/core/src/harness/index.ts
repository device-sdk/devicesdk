/**
 * `@devicesdk/core/harness` - headless device-script harness.
 *
 * Runs a `devicesdk build` bundle with fake DEVICE / DEVICES / VARS bindings,
 * an in-memory KV, a controllable clock and console capture. Designed for unit
 * tests, `devicesdk test`, and the `devicesdk_simulate` MCP tool.
 * No Bun/Node-specific APIs beyond the dynamic `import()` used to load the
 * bundle, so it works in both runtimes.
 */
export { isValidCronExpression, nextCronTime } from "./cron.js";
export {
	ALL_HARNESS_COMMANDS,
	defaultResponse,
} from "./fakeDevice.js";
export {
	BLOCKED_METHODS,
	createHarness,
	DeviceHarness,
	HarnessLoadError,
	HarnessTimeoutError,
	loadEntrypoint,
	MAX_CALL_DEPTH,
} from "./harness.js";
export {
	INTERNAL_KEY_PREFIX,
	MAX_KV_KEY_LENGTH,
	MAX_KV_VALUE_BYTES,
	MemoryKv,
} from "./kv.js";
export {
	executeHarnessStep,
	runHarnessScenario,
	type ScenarioRunFailure,
	type ScenarioRunResult,
} from "./steps.js";
export {
	type CommandResponseSource,
	type CommandResponseSpec,
	defineScenario,
	type ExpectedCall,
	type ExpectedCommand,
	type ExpectedLog,
	type FakeDevice,
	type HarnessEntrypoint,
	type HarnessError,
	type HarnessLog,
	type HarnessOptions,
	type RecordedCall,
	type RecordedCommand,
	type Scenario,
	type ScenarioExpectation,
	type ScenarioStep,
	type StateEmission,
} from "./types.js";
