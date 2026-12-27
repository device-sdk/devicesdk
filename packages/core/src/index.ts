// Public API barrel. The actual definitions live in focused modules:
// - commands.ts: Command<>, all *Command types, DeviceCommand union
// - responses.ts: All response types, DeviceResponse union, CommandResponseTypeMap
// - runtime.ts: KVInterface, EnvVarsInterface, UserWorkerEnv, DeviceSenderInterface, Content
// - identity.ts: ENV_VAR_KEY_REGEX, branded ID types, asXxx, OnboardLED
// - bytes.ts: hex byte helpers for I2C/SPI/UART payloads
// - alerts.ts: alerts by value of `devicesdk.ts`
// - ha.ts: Home Assistant entity types
// - transport.ts: the contract of the device transports of the server
// - entrypoint.ts: DeviceEntrypoint base class + deprecated RemoteDevice/GetEnv

export * from "./alerts.js";
export * from "./bytes.js";
export * from "./commandDefaults.js";
export * from "./commands.js";
export * from "./entrypoint.js";
export * from "./ha.js";
export * from "./handshake.js";
export * from "./identity.js";
export * from "./logFormat.js";
export * from "./responses.js";
export * from "./runtime.js";
export * from "./transport.js";
export * from "./validation.js";

/**
 * Maximum uploaded device-script size, in bytes (1 MiB). Canonical platform
 * limit shared by the API (upload validation) and the CLI (pre-deploy check).
 */
export const MAX_SCRIPT_SIZE_BYTES = 1024 * 1024;
