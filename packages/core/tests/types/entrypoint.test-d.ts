import { describe, expectTypeOf, it } from "vitest";
import type { RemoteDevice } from "../../src/index.js";

class SampleDevice {
	env = {};
	ctx = {};
	async onDeviceConnect(): Promise<void> {}
	async onDeviceDisconnect(): Promise<void> {}
	async onMessage(_message: unknown): Promise<void> {}
	async onCron(_name: string): Promise<void> {}
	// The server blocks onAlarm from RPC (BLOCKED_METHODS), so it must never
	// be advertised on the remote interface.
	async onAlarm(): Promise<void> {}
	getTemperature(): Promise<number> {
		return Promise.resolve(21);
	}
}

describe("RemoteDevice excludes lifecycle methods", () => {
	it("keeps onAlarm, onCron and the other lifecycle hooks off the remote type", () => {
		expectTypeOf<
			keyof RemoteDevice<SampleDevice>
		>().toEqualTypeOf<"getTemperature">();
	});
});
