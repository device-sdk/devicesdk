import type { DeviceResponse } from "./responses.js";
import type { Content, UserWorkerEnv } from "./runtime.js";

// Backward-compat type aliases - deprecated, use UserWorkerEnv instead

// Lifecycle methods and internal properties excluded from the remote interface.
// `onAlarm` MUST stay here: the server blocks that call from RPC
// (BLOCKED_METHODS in runtime/rpcConstants.ts), so exposing it on the remote
// type would advertise a method that always fails at runtime.
type LifecycleMethods =
	| "onDeviceConnect"
	| "onDeviceDisconnect"
	| "onMessage"
	| "onAlarm"
	| "onCron";
type InternalProps = "env" | "ctx";

/** @deprecated Use UserWorkerEnv instead */
export type RemoteDevice<T> = {
	[K in keyof T as K extends LifecycleMethods | InternalProps
		? never
		: T[K] extends (...args: infer _A) => infer _R
			? K
			: never]: T[K] extends (...args: infer A) => infer R
		? (...args: A) => Promise<Awaited<R>>
		: never;
};

/** @deprecated Use UserWorkerEnv instead */
export type RemoteDevices<T> = {
	[K in keyof T]: T[K] extends object ? RemoteDevice<T[K]> : never;
};

/** @deprecated Use UserWorkerEnv instead */
export type GetEnv<ProjectDevices = Record<string, never>> =
	UserWorkerEnv<ProjectDevices>;

/**
 * Base class for a DeviceSDK device script. Extend it and export a named class
 * matching the `className` in your `devicesdk.ts`. The runtime calls your
 * lifecycle hooks when the device connects, sends events, or a cron fires.
 *
 * Public methods you define on the subclass (other than the lifecycle hooks)
 * are callable from other devices in the same project as RPC via
 * `this.env.DEVICES["other-slug"].method()`.
 *
 * Your script runs **in-process on your self-hosted DeviceSDK server** -
 * **not on the microcontroller and not in Node.js**. Avoid `node:*` imports,
 * filesystem access, and long-running loops; each event is handled serially
 * (one at a time, per device). Exception: a public method invoked remotely by
 * another device via `this.env.DEVICES[...].method()` runs outside that
 * serialization, so it may overlap an in-flight event handler.
 *
 * @example
 * import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";
 *
 * export class Thermostat extends DeviceEntrypoint {
 *   crons = { read: "0 8 * * *" }; // daily at 08:00 UTC
 *
 *   async onCron() {
 *     await this.env.DEVICE.getTemperature();
 *   }
 *
 *   async onMessage(message: DeviceResponse) {
 *     if (message.type === "temperature_result") {
 *       await this.env.DEVICE.kv.put("last_temp", message.payload.celsius);
 *     }
 *   }
 * }
 *
 * @see https://docs.devicesdk.com/concepts/entrypoints/
 */
export class DeviceEntrypoint<Env = UserWorkerEnv> {
	ctx: Content;
	env: Env;

	/**
	 * Named cron schedules for this device script.
	 *
	 * Keys are arbitrary schedule names; values are standard 5-field cron expressions
	 * (minute hour dom month dow). When a cron fires, `onCron` is called with the
	 * matching name. Times are UTC; prefix the expression with
	 * `CRON_TZ=<IANA zone>` to use local time, including daylight saving.
	 *
	 * Example: `"0 8 * * *"` runs daily at 08:00 UTC; `"0 * * * *"` runs every hour;
	 * `"CRON_TZ=Europe/Lisbon 0 8 * * *"` runs daily at 08:00 in Lisbon.
	 */
	crons?: Record<string, string>;

	constructor(ctx: Content, env: Env) {
		this.ctx = ctx;
		this.env = env;
	}

	/**
	 * Called when the physical device opens its WebSocket connection to the runtime.
	 * Use this to push initial configuration (set pin modes, configure I2C buses,
	 * subscribe to inputs). Avoid heavy work - keep each event handler bounded.
	 *
	 * Override on your subclass; the default is a no-op.
	 */
	onDeviceConnect() {
		return;
	}

	/**
	 * Called when the device's WebSocket connection drops (clean close, network
	 * loss, or device reboot). Override on your subclass to react; the default
	 * is a no-op. The device will reconnect automatically.
	 */
	onDeviceDisconnect() {
		return;
	}

	/**
	 * Called for every event the device emits over WebSocket - sensor reads,
	 * GPIO transitions, command acks/errors, temperature readings, I2C results.
	 *
	 * `message` is a discriminated union; narrow on `message.type` before
	 * accessing `message.payload`.
	 *
	 * @example
	 * onMessage(message: DeviceResponse) {
	 *   if (message.type === "pin_state_update" && message.payload.mode === "digital") {
	 *     console.log(`pin ${message.payload.pin} = ${message.payload.value}`);
	 *   } else if (message.type === "command_error") {
	 *     console.error(`command ${message.payload.command_type} failed: ${message.payload.error}`);
	 *   }
	 * }
	 */
	onMessage(_message: DeviceResponse) {
		return;
	}

	/**
	 * Called when a named cron defined in `crons` fires.
	 * Override this method to handle scheduled work.
	 *
	 * @param name - The key from the `crons` object that triggered this call.
	 */
	onCron(_name: string) {
		return;
	}
}
