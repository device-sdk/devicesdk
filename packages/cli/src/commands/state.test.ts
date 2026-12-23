import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeviceSDKNetworkError } from "../api.js";
import state, { formatStateValue, parseSince, sanitizeText } from "./state.js";

vi.mock("../credentials.js", () => ({
	requireAuth: vi.fn().mockResolvedValue("test-token"),
}));

vi.mock("../utils.js", () => ({
	loadConfig: vi.fn().mockResolvedValue({
		projectId: "test-project",
		devices: { "sensor-1": {} },
	}),
}));

const apiMocks = vi.hoisted(() => ({
	getDeviceState: vi.fn(),
	getDeviceStateHistory: vi.fn(),
	getWatchUrl: vi.fn(
		async (projectId: string, deviceId: string) =>
			`ws://test/v1/projects/${projectId}/devices/${deviceId}/watch`,
	),
}));

const classifyMock = vi.hoisted(() => ({
	impl: null as null | ((...args: unknown[]) => Promise<unknown>),
}));

vi.mock("../api.js", async (importOriginal) => {
	const original = await importOriginal<typeof import("../api.js")>();
	return {
		...original,
		getDeviceState: apiMocks.getDeviceState,
		getDeviceStateHistory: apiMocks.getDeviceStateHistory,
		getWatchUrl: apiMocks.getWatchUrl,
		classifyTransportError: (
			...args: Parameters<typeof original.classifyTransportError>
		) => {
			if (classifyMock.impl) {
				return classifyMock.impl(...args) as ReturnType<
					typeof original.classifyTransportError
				>;
			}
			return original.classifyTransportError(...args);
		},
	};
});

class FakeWebSocket extends EventEmitter {
	url: string;
	options: unknown;
	closed = false;
	constructor(url: string, options?: unknown) {
		super();
		this.url = url;
		this.options = options;
	}
	close(): void {
		if (this.closed) return;
		this.closed = true;
		setTimeout(() => this.emit("close"), 0);
	}
}

const wsInstances: FakeWebSocket[] = [];

function trackedWebSocket(url: string, options?: unknown) {
	const ws = new FakeWebSocket(url, options);
	wsInstances.push(ws);
	return ws;
}

vi.mock("ws", () => ({
	default: vi.fn(trackedWebSocket),
}));

describe("parseSince", () => {
	it("parses relative windows, epoch ms and ISO dates", () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-12-11T12:00:00Z"));
		expect(parseSince("30m")).toBe(Date.now() - 30 * 60_000);
		expect(parseSince("7d")).toBe(Date.now() - 7 * 86_400_000);
		expect(parseSince("1700000000000")).toBe(1_700_000_000_000);
		expect(parseSince("2026-01-01T00:00:00Z")).toBe(
			Date.parse("2026-01-01T00:00:00Z"),
		);
		expect(parseSince(undefined)).toBeUndefined();
		vi.useRealTimers();
	});

	it("rejects garbage", () => {
		expect(() => parseSince("last tuesday")).toThrow(/Invalid --since/);
	});
});

describe("sanitizeText / formatStateValue", () => {
	it("strips ANSI escapes and control characters from device strings", () => {
		expect(sanitizeText("\u001b[31mred\u001b[0m")).toBe("red");
		expect(sanitizeText("a\u0000b\u0007c\u007fd")).toBe("a b c d");
		expect(sanitizeText("line1\nline2")).toBe("line1 line2");
		expect(formatStateValue("\u001b[2Jhello")).toBe("hello");
	});

	it("renders scalars, JSON objects and truncates long text", () => {
		expect(formatStateValue(21.5)).toBe("21.5");
		expect(formatStateValue(true)).toBe("true");
		expect(formatStateValue("dry")).toBe("dry");
		expect(formatStateValue(null)).toBe("null");
		expect(formatStateValue({ mode: "auto" })).toBe('{"mode":"auto"}');
		expect(formatStateValue("x".repeat(500)).length).toBe(120);
	});
});

describe("state command", () => {
	const exitSpy = vi
		.spyOn(process, "exit")
		.mockImplementation((code?: number | string | null): never => {
			throw new Error(`exit:${code ?? 0}`);
		});
	const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
	const consoleErrorSpy = vi
		.spyOn(console, "error")
		.mockImplementation(() => {});

	beforeEach(() => {
		vi.clearAllMocks();
		classifyMock.impl = null;
		wsInstances.length = 0;
	});

	afterEach(() => {
		process.removeAllListeners("SIGINT");
	});

	it("prints the latest value table", async () => {
		apiMocks.getDeviceState.mockResolvedValue({
			states: [
				{
					entity_id: "temperature",
					value: 21.5,
					source: "user",
					updated_at: Date.now() - 60_000,
				},
				{
					entity_id: "config",
					value: { mode: "auto" },
					source: "user",
					updated_at: Date.now(),
				},
			],
		});

		await state("sensor-1", undefined, {});

		const output = consoleSpy.mock.calls.flat().join("\n");
		expect(output).toContain("ENTITY");
		expect(output).toContain("temperature");
		expect(output).toContain("21.5");
		expect(output).toContain('{"mode":"auto"}');
	});

	it("prints the empty-state hint", async () => {
		apiMocks.getDeviceState.mockResolvedValue({ states: [] });
		await state("sensor-1", undefined, {});
		expect(consoleSpy.mock.calls.flat().join("\n")).toContain(
			"No state emitted yet",
		);
	});

	it("reads history for the positional entity and clamps --limit", async () => {
		apiMocks.getDeviceStateHistory.mockResolvedValue({
			states: [
				{
					entity_id: "temperature",
					value: 20,
					source: "user",
					created_at: Date.now() - 120_000,
				},
				{
					entity_id: "temperature",
					value: 21,
					source: "user",
					created_at: Date.now() - 60_000,
				},
			],
			next_cursor: null,
		});

		await state("sensor-1", "temperature", { limit: 99_999 });

		expect(apiMocks.getDeviceStateHistory).toHaveBeenCalledWith(
			"test-token",
			"test-project",
			"sensor-1",
			"temperature",
			expect.objectContaining({ limit: 2000 }),
		);
		const output = consoleSpy.mock.calls.flat().join("\n");
		expect(output).toContain("TIME");
		expect(output).toContain("VALUE");
		expect(output).toContain("user");
	});

	it("emits the JSON envelope for latest and history modes", async () => {
		const stdoutSpy = vi
			.spyOn(process.stdout, "write")
			.mockImplementation(() => true);
		apiMocks.getDeviceState.mockResolvedValue({
			states: [{ entity_id: "temperature", value: 21.5, source: "user" }],
		});
		apiMocks.getDeviceStateHistory.mockResolvedValue({
			states: [
				{
					entity_id: "temperature",
					value: 21.5,
					source: "user",
					created_at: 1,
				},
			],
			next_cursor: "1_abc",
		});

		try {
			await state("sensor-1", undefined, { json: true });
			await state("sensor-1", "temperature", { json: true });

			const lines = stdoutSpy.mock.calls
				.map((call) => JSON.parse(String(call[0])))
				.filter((line) => line.ok === true);
			expect(lines).toHaveLength(2);
			expect(lines[0].data.states[0].entity_id).toBe("temperature");
			expect(lines[1].data.entity).toBe("temperature");
			expect(lines[1].data.nextCursor).toBe("1_abc");
		} finally {
			stdoutSpy.mockRestore();
		}
	});

	it("exits 2 on an invalid --since", async () => {
		await expect(
			state("sensor-1", undefined, { since: "whenever" }),
		).rejects.toThrowError(/exit:2/);
		expect(exitSpy).toHaveBeenCalledWith(2);
		expect(consoleErrorSpy.mock.calls.flat().join("\n")).toContain(
			"Invalid --since",
		);
	});

	it("exits 2 on a non-numeric --limit", async () => {
		await expect(
			state("sensor-1", "temperature", { limit: Number("abc") }),
		).rejects.toThrowError(/exit:2/);
		expect(exitSpy).toHaveBeenCalledWith(2);
		expect(consoleErrorSpy.mock.calls.flat().join("\n")).toContain(
			"Invalid --limit",
		);
	});

	it("maps 401 to EXIT.NOT_AUTHENTICATED (3)", async () => {
		apiMocks.getDeviceState.mockRejectedValue(
			new (await import("../api.js")).DeviceSDKApiError(
				"Session expired - run `devicesdk login`.",
				401,
				"invalid_token",
			),
		);
		await expect(state("sensor-1", undefined, {})).rejects.toThrowError(
			/exit:3/,
		);
		expect(exitSpy).toHaveBeenCalledWith(3);
	});

	it("warns that --since/--limit are ignored with --tail", async () => {
		const captured = state("sensor-1", "temperature", {
			tail: true,
			since: "1h",
			limit: 10,
		}).catch((error: Error) => error);
		await new Promise((resolve) => setTimeout(resolve, 0));
		process.emit("SIGINT");
		await captured;
		expect(consoleErrorSpy.mock.calls.flat().join("\n")).toContain(
			"--since and --limit only apply to history",
		);
	});

	it("tail: TLS failures surface the classified code and hint without reconnecting", async () => {
		const originalApiUrl = process.env.DEVICESDK_API_URL;
		const originalExitCode = process.exitCode;
		process.env.DEVICESDK_API_URL = "https://127.0.0.1:28443";
		try {
			const captured = state("sensor-1", "temperature", {
				tail: true,
			}).catch((error: Error) => error);
			await new Promise((resolve) => setTimeout(resolve, 0));
			const ws = wsInstances[0];
			ws.emit(
				"error",
				Object.assign(new Error("self-signed certificate"), {
					code: "DEPTH_ZERO_SELF_SIGNED_CERT",
				}),
			);
			ws.emit("close");

			await captured;
			const printed = consoleErrorSpy.mock.calls.flat().join("\n");
			expect(printed).toContain(
				"Could not verify the server's TLS certificate",
			);
			expect(printed).toContain("DATA_DIR/tls/ca.pem");
			expect(printed).toContain("NODE_EXTRA_CA_CERTS");
			expect(printed).not.toContain("Reconnecting");
			expect(wsInstances).toHaveLength(1);
			expect(process.exitCode).toBe(1);
		} finally {
			process.exitCode = originalExitCode;
			if (originalApiUrl === undefined) {
				delete process.env.DEVICESDK_API_URL;
			} else {
				process.env.DEVICESDK_API_URL = originalApiUrl;
			}
		}
	});

	it("tail: a transient network error keeps reconnecting", async () => {
		const originalApiUrl = process.env.DEVICESDK_API_URL;
		const originalExitCode = process.exitCode;
		process.env.DEVICESDK_API_URL = "https://127.0.0.1:28443";
		vi.useFakeTimers();
		classifyMock.impl = async () => null;
		try {
			apiMocks.getWatchUrl.mockResolvedValueOnce(
				"wss://127.0.0.1:28443/v1/projects/test-project/devices/sensor-1/watch",
			);
			const captured = state("sensor-1", "temperature", {
				tail: true,
			}).catch((error: Error) => error);
			await vi.advanceTimersByTimeAsync(0);
			const ws = wsInstances[0];
			ws.emit(
				"error",
				Object.assign(new Error("read ECONNRESET"), {
					code: "ECONNRESET",
				}),
			);
			ws.emit("close");
			await vi.advanceTimersByTimeAsync(1_500);
			expect(wsInstances.length).toBe(2);

			process.emit("SIGINT");
			await captured;
			expect(consoleErrorSpy.mock.calls.flat().join("\n")).toContain(
				"Reconnecting",
			);
		} finally {
			vi.useRealTimers();
			process.exitCode = originalExitCode;
			if (originalApiUrl === undefined) {
				delete process.env.DEVICESDK_API_URL;
			} else {
				process.env.DEVICESDK_API_URL = originalApiUrl;
			}
		}
	});

	it("tail: waits for classification before reconnecting (fatal TLS, single socket)", async () => {
		const originalApiUrl = process.env.DEVICESDK_API_URL;
		const originalExitCode = process.exitCode;
		process.env.DEVICESDK_API_URL = "https://127.0.0.1:28443";
		vi.useFakeTimers();
		let resolveClassification!: (value: unknown) => void;
		classifyMock.impl = () =>
			new Promise((resolve) => {
				resolveClassification = resolve;
			});
		const writes: string[] = [];
		const stdoutSpy = vi
			.spyOn(process.stdout, "write")
			.mockImplementation((chunk) => {
				writes.push(String(chunk));
				return true;
			});
		try {
			const captured = state("sensor-1", "temperature", {
				tail: true,
				json: true,
			}).catch((error: Error) => error);
			await vi.advanceTimersByTimeAsync(0);
			expect(wsInstances).toHaveLength(1);
			const ws = wsInstances[0];
			ws.emit("error", new Error("socket hang up"));
			ws.emit("close");
			await vi.advanceTimersByTimeAsync(3_000);
			expect(wsInstances).toHaveLength(1);
			expect(consoleErrorSpy.mock.calls.flat().join("\n")).not.toContain(
				"Reconnecting",
			);

			resolveClassification(
				new DeviceSDKNetworkError(
					"Could not verify the server's TLS certificate",
					"tls_untrusted_ca",
					"install the server CA",
				),
			);
			await captured;
			expect(wsInstances).toHaveLength(1);
			const events = writes
				.join("")
				.trim()
				.split("\n")
				.map(
					(line) =>
						JSON.parse(line) as {
							event?: string;
							code?: string;
							hint?: string;
						},
				);
			const errorEvent = events.find(
				(event) => event.event === "state_session_error",
			);
			expect(errorEvent).toMatchObject({
				code: "tls_untrusted_ca",
				hint: "install the server CA",
			});
			expect(process.exitCode).toBe(1);
		} finally {
			stdoutSpy.mockRestore();
			vi.useRealTimers();
			process.exitCode = originalExitCode;
			if (originalApiUrl === undefined) {
				delete process.env.DEVICESDK_API_URL;
			} else {
				process.env.DEVICESDK_API_URL = originalApiUrl;
			}
		}
	});

	it("tail: preserves fatal classification on the last reconnect attempt", async () => {
		const originalApiUrl = process.env.DEVICESDK_API_URL;
		const originalExitCode = process.exitCode;
		process.env.DEVICESDK_API_URL = "https://127.0.0.1:28443";
		vi.useFakeTimers();
		let resolveClassification!: (value: unknown) => void;
		let calls = 0;
		classifyMock.impl = () => {
			calls++;
			if (calls <= 4) return Promise.resolve(null);
			return new Promise((resolve) => {
				resolveClassification = resolve;
			});
		};
		const writes: string[] = [];
		const stdoutSpy = vi
			.spyOn(process.stdout, "write")
			.mockImplementation((chunk) => {
				writes.push(String(chunk));
				return true;
			});
		try {
			const captured = state("sensor-1", "temperature", {
				tail: true,
				json: true,
			}).catch((error: Error) => error);
			await vi.advanceTimersByTimeAsync(0);
			for (const delay of [1_000, 2_000, 4_000, 8_000]) {
				const ws = wsInstances[wsInstances.length - 1];
				ws.emit("error", new Error("read ECONNRESET"));
				ws.emit("close");
				await vi.advanceTimersByTimeAsync(delay);
			}
			expect(wsInstances).toHaveLength(5);
			const last = wsInstances[4];
			last.emit("error", new Error("socket hang up"));
			last.emit("close");
			resolveClassification(
				new DeviceSDKNetworkError(
					"Could not verify the server's TLS certificate",
					"tls_untrusted_ca",
					"install the server CA",
				),
			);
			await captured;
			expect(consoleErrorSpy.mock.calls.flat().join("\n")).not.toContain(
				"Failed to reconnect",
			);
			const events = writes
				.join("")
				.trim()
				.split("\n")
				.map(
					(line) =>
						JSON.parse(line) as {
							event?: string;
							code?: string;
							hint?: string;
						},
				);
			expect(
				events.find((event) => event.event === "state_session_error"),
			).toMatchObject({
				code: "tls_untrusted_ca",
				hint: "install the server CA",
			});
		} finally {
			stdoutSpy.mockRestore();
			vi.useRealTimers();
			process.exitCode = originalExitCode;
			if (originalApiUrl === undefined) {
				delete process.env.DEVICESDK_API_URL;
			} else {
				process.env.DEVICESDK_API_URL = originalApiUrl;
			}
		}
	});

	it("tail prints replayed and live frames, filtered by entity", async () => {
		const captured = state("sensor-1", "temperature", {
			tail: true,
		}).catch((error: Error) => error);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(wsInstances).toHaveLength(1);
		const ws = wsInstances[0];
		expect(ws.url).toContain(
			"/v1/projects/test-project/devices/sensor-1/watch",
		);
		const opts = ws.options as { headers?: { Authorization?: string } };
		expect(opts.headers?.Authorization).toBe("Bearer test-token");

		ws.emit("open");
		ws.emit(
			"message",
			Buffer.from(
				JSON.stringify({
					event: "state",
					data: { entity_id: "temperature", value: 21.5, source: "user" },
					replay: true,
				}),
			),
		);
		ws.emit(
			"message",
			Buffer.from(
				JSON.stringify({
					event: "state",
					data: { entity_id: "humidity", value: 40, source: "user" },
				}),
			),
		);
		ws.emit(
			"message",
			Buffer.from(
				JSON.stringify({
					event: "state",
					data: { entity_id: "temperature", value: 22.5, source: "user" },
				}),
			),
		);
		process.emit("SIGINT");

		const result = await captured;
		expect(result).toBeUndefined();
		const output = consoleSpy.mock.calls.flat().join("\n");
		expect(output).toContain("temperature = 21.5 (user) (replayed)");
		expect(output).toContain("temperature = 22.5 (user)");
		expect(output).not.toContain("humidity");
	});
});
