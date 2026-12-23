import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeviceSDKNetworkError, getWatchUrl } from "../api.js";
import logs, { formatLogLine } from "./logs.js";

const classifyMock = vi.hoisted(() => ({
	impl: null as null | ((...args: unknown[]) => Promise<unknown>),
}));

vi.mock("../api.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../api.js")>();
	return {
		...actual,
		classifyTransportError: (
			...args: Parameters<typeof actual.classifyTransportError>
		) => {
			if (classifyMock.impl) {
				return classifyMock.impl(...args) as ReturnType<
					typeof actual.classifyTransportError
				>;
			}
			return actual.classifyTransportError(...args);
		},
	};
});

vi.mock("../credentials.js", () => ({
	requireAuth: vi.fn().mockResolvedValue("test-token"),
}));

const loadConfigMock = vi.fn();
vi.mock("../utils.js", () => ({
	loadConfig: (...args: unknown[]) => loadConfigMock(...args),
}));

// Capture every WebSocket the command opens so tests can drive frames
// through them. Each test resets the array via `beforeEach`.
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
		// Surface to the command on next tick so listeners are attached.
		setTimeout(() => this.emit("close"), 0);
	}
}

const wsInstances: FakeWebSocket[] = [];

// `vi.fn()` in vitest 4 rejects arrow-function implementations when invoked
// with `new`. The command does `new WebSocket(...)`, so the implementation
// has to be a real `function` declaration (constructable, with its own
// prototype). Biome only rewrites function *expressions* into arrows, not
// declarations, so the reference below is safe.
function trackedWebSocket(url: string, options?: unknown) {
	const ws = new FakeWebSocket(url, options);
	wsInstances.push(ws);
	return ws;
}

vi.mock("ws", () => ({
	default: vi.fn(trackedWebSocket),
}));

function makeEntry(
	overrides: Partial<{
		id: string;
		level: string;
		message: string;
		created_at: number;
	}> = {},
) {
	return {
		id: "abc123",
		level: "log",
		message: "hello",
		created_at: new Date("2024-01-01T12:00:00.123Z").getTime(),
		...overrides,
	};
}

describe("formatLogLine", () => {
	beforeEach(() => {
		Object.defineProperty(process.stdout, "isTTY", {
			value: true,
			configurable: true,
		});
	});

	afterEach(() => {
		Object.defineProperty(process.stdout, "isTTY", {
			value: undefined,
			configurable: true,
		});
	});

	it("formats a log entry with timestamp, level, and message", () => {
		const entry = makeEntry({ level: "info", message: "test message" });
		const line = formatLogLine(entry);
		expect(line).toContain("INFO ");
		expect(line).toContain("test message");
	});

	it("de-serializes JSON-array console messages for display", () => {
		const line = formatLogLine(
			makeEntry({ message: JSON.stringify(["hello", "world"]) }),
		);
		expect(line.endsWith("hello world")).toBe(true);
		expect(line).not.toContain('["hello"');
	});

	it("keeps non-string array items JSON-serialized", () => {
		const line = formatLogLine(
			makeEntry({ message: JSON.stringify(["temp", 42, { a: 1 }]) }),
		);
		expect(line).toContain('temp 42 {"a":1}');
	});

	it("passes through messages that are not JSON arrays", () => {
		const raw = "just a message";
		expect(formatLogLine(makeEntry({ message: raw }))).toContain(raw);
		const json = '{"a":1}';
		expect(formatLogLine(makeEntry({ message: json }))).toContain(json);
	});

	it("pads level to 5 characters", () => {
		expect(formatLogLine(makeEntry({ level: "log" }))).toContain("[LOG  ]");
		expect(formatLogLine(makeEntry({ level: "warn" }))).toContain("[WARN ]");
	});

	it("applies cyan color for log level", () => {
		expect(formatLogLine(makeEntry({ level: "log" }))).toContain("\x1b[36m");
	});

	it("applies cyan color for info level", () => {
		expect(formatLogLine(makeEntry({ level: "info" }))).toContain("\x1b[36m");
	});

	it("applies yellow color for warn level", () => {
		expect(formatLogLine(makeEntry({ level: "warn" }))).toContain("\x1b[33m");
	});

	it("applies red color for error level", () => {
		expect(formatLogLine(makeEntry({ level: "error" }))).toContain("\x1b[31m");
	});

	it("applies gray color for debug level", () => {
		expect(formatLogLine(makeEntry({ level: "debug" }))).toContain("\x1b[90m");
	});

	it("applies no color for unknown level", () => {
		expect(formatLogLine(makeEntry({ level: "unknown" }))).not.toContain(
			"\x1b[",
		);
	});

	it("suppresses color codes when stdout is not a TTY", () => {
		Object.defineProperty(process.stdout, "isTTY", {
			value: undefined,
			configurable: true,
		});
		const line = formatLogLine(makeEntry({ level: "error" }));
		expect(line).not.toContain("\x1b[");
		expect(line).toContain("ERROR");
	});
});

describe("getWatchUrl", () => {
	const originalApiUrl = process.env.DEVICESDK_API_URL;

	afterEach(() => {
		if (originalApiUrl === undefined) {
			delete process.env.DEVICESDK_API_URL;
		} else {
			process.env.DEVICESDK_API_URL = originalApiUrl;
		}
	});

	it("derives wss:// from https:// API host", async () => {
		process.env.DEVICESDK_API_URL = "https://devicesdk.example.com";
		const url = await getWatchUrl("proj", "dev");
		expect(url).toMatch(/^wss:\/\/devicesdk\.example\.com\//);
		expect(url).toContain("/v1/projects/proj/devices/dev/watch");
	});

	it("derives ws:// from http:// API host (local dev)", async () => {
		process.env.DEVICESDK_API_URL = "http://localhost:8787";
		const url = await getWatchUrl("proj", "dev");
		expect(url).toMatch(/^ws:\/\/localhost:8787\//);
	});

	it("appends backfillLimit and backfillLevel as query params", async () => {
		process.env.DEVICESDK_API_URL = "http://localhost:8080";
		const url = await getWatchUrl("proj", "dev", {
			backfillLimit: 25,
			backfillLevel: "warn",
		});
		expect(url).toContain("backfillLimit=25");
		expect(url).toContain("backfillLevel=warn");
	});
});

describe("logs command (WS)", () => {
	const exitSpy = vi.spyOn(process, "exit").mockImplementation(((
		code?: number,
	) => {
		throw new Error(`exit:${code ?? 0}`);
	}) as unknown as typeof process.exit);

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

	it("non-tail: opens a single watcher WS, prints backfill on history_complete, exits 0", async () => {
		const captured = logs("proj", "dev", { tail: false, lines: 50 }).catch(
			(e: Error) => e,
		);
		// Let the command kick off and the FakeWebSocket be created.
		await new Promise((r) => setTimeout(r, 0));
		expect(wsInstances).toHaveLength(1);
		const ws = wsInstances[0];

		expect(ws.url).toContain("/v1/projects/proj/devices/dev/watch");
		expect(ws.url).toContain("backfillLimit=50");
		// Authorization header is attached via the `ws` library options.
		const opts = ws.options as { headers?: { Authorization?: string } };
		expect(opts?.headers?.Authorization).toBe("Bearer test-token");

		ws.emit("open");
		ws.emit(
			"message",
			Buffer.from(
				JSON.stringify({
					event: "log",
					data: makeEntry({ id: "1", message: "first" }),
					replay: true,
				}),
			),
		);
		ws.emit(
			"message",
			Buffer.from(
				JSON.stringify({
					event: "log",
					data: makeEntry({ id: "2", message: "second" }),
					replay: true,
				}),
			),
		);
		ws.emit(
			"message",
			Buffer.from(JSON.stringify({ event: "history_complete" })),
		);

		const err = (await captured) as Error;
		expect(err).toBeInstanceOf(Error);
		expect(err.message).toMatch(/exit:0/);
		expect(exitSpy).toHaveBeenCalledWith(0);
		expect(consoleSpy.mock.calls.flat().join("\n")).toContain("first");
		expect(consoleSpy.mock.calls.flat().join("\n")).toContain("second");
	});

	it("non-tail JSON emits the standard { ok, command, data } envelope", async () => {
		const { setCurrentCommand } = await import("../output.js");
		setCurrentCommand("logs");
		const writes: string[] = [];
		const writeSpy = vi
			.spyOn(process.stdout, "write")
			.mockImplementation((chunk) => {
				writes.push(String(chunk));
				return true;
			});
		try {
			const captured = logs("proj", "dev", {
				tail: false,
				lines: 50,
				json: true,
			}).catch((e: Error) => e);
			await new Promise((r) => setTimeout(r, 0));
			const ws = wsInstances[0];
			ws.emit("open");
			ws.emit(
				"message",
				Buffer.from(
					JSON.stringify({
						event: "log",
						data: makeEntry({ id: "json-1", message: "json-line" }),
						replay: true,
					}),
				),
			);
			ws.emit(
				"message",
				Buffer.from(JSON.stringify({ event: "history_complete" })),
			);

			const err = (await captured) as Error;
			expect(err.message).toMatch(/exit:0/);
			const parsed = JSON.parse(writes.join("").trim()) as {
				ok: boolean;
				command: string;
				data: { entries: { message: string }[] };
			};
			expect(parsed).toMatchObject({ ok: true, command: "logs" });
			expect(parsed.data.entries[0]?.message).toBe("json-line");
		} finally {
			writeSpy.mockRestore();
		}
	});

	it("non-tail: prints 'No logs found.' when backfill is empty", async () => {
		const captured = logs("proj", "dev", { tail: false, lines: 50 }).catch(
			(e: Error) => e,
		);
		await new Promise((r) => setTimeout(r, 0));
		const ws = wsInstances[0];
		ws.emit("open");
		ws.emit(
			"message",
			Buffer.from(JSON.stringify({ event: "history_complete" })),
		);

		const err = (await captured) as Error;
		expect(err.message).toMatch(/exit:0/);
		expect(consoleSpy).toHaveBeenCalledWith("No logs found.");
	});

	it("non-tail: bails non-zero if the connection closes before history_complete", async () => {
		const captured = logs("proj", "dev", { tail: false, lines: 50 }).catch(
			(e: Error) => e,
		);
		await new Promise((r) => setTimeout(r, 0));
		const ws = wsInstances[0];
		ws.emit("open");
		ws.emit("close");

		const err = (await captured) as Error;
		expect(err.message).toMatch(/exit:1/);
		expect(consoleErrorSpy.mock.calls.flat().join("\n")).toContain(
			"Connection closed",
		);
	});

	it("tail: bails non-zero after MAX_RECONNECT_ATTEMPTS consecutive closes", async () => {
		vi.useFakeTimers();
		// Capture the eventual rejection synchronously so it's never unhandled.
		const captured = logs("proj", "dev", { tail: true, lines: 10 }).catch(
			(e: Error) => e,
		);

		// Drive the close→reconnect loop. Each close schedules a setTimeout for
		// the next openSession; we advance past it and emit close again.
		for (let i = 0; i < 6; i++) {
			await vi.advanceTimersByTimeAsync(0);
			const ws = wsInstances[wsInstances.length - 1];
			expect(ws).toBeDefined();
			ws.emit("close");
			// 1s, 2s, 4s, 8s, 16s - cumulative; advance generously.
			await vi.advanceTimersByTimeAsync(35_000);
		}

		const err = await captured;
		expect(err).toBeInstanceOf(Error);
		expect((err as Error).message).toMatch(/exit:1/);
		expect(consoleErrorSpy.mock.calls.flat().join("\n")).toContain(
			"Failed to reconnect",
		);
		vi.useRealTimers();
	});

	it("tail: SIGINT exits cleanly with code 0", async () => {
		const captured = logs("proj", "dev", { tail: true, lines: 10 }).catch(
			(e: Error) => e,
		);
		await new Promise((r) => setTimeout(r, 0));

		try {
			process.emit("SIGINT");
		} catch {
			/* exitSpy throws */
		}

		const err = (await captured) as Error;
		expect(err.message).toMatch(/exit:0/);
	});

	it("tail: a server that opens and immediately closes exhausts the reconnect budget", async () => {
		vi.useFakeTimers();
		const captured = logs("proj", "dev", { tail: true, lines: 10 }).catch(
			(e: Error) => e,
		);

		for (let i = 0; i < 6; i++) {
			await vi.advanceTimersByTimeAsync(0);
			const ws = wsInstances[wsInstances.length - 1];
			ws.emit("open");
			// Close before the 5s minimum lifetime - counted as an attempt.
			ws.emit("close");
			await vi.advanceTimersByTimeAsync(35_000);
		}

		const err = await captured;
		expect(err).toBeInstanceOf(Error);
		expect((err as Error).message).toMatch(/exit:1/);
		expect(consoleErrorSpy.mock.calls.flat().join("\n")).toContain(
			"Failed to reconnect",
		);
		vi.useRealTimers();
	});

	it("tail: a connection surviving the minimum lifetime resets the attempt budget", async () => {
		vi.useFakeTimers();
		const captured = logs("proj", "dev", { tail: true, lines: 10 }).catch(
			(e: Error) => e,
		);

		// Two healthy cycles (6s each) - the budget must never accumulate.
		for (let cycle = 0; cycle < 2; cycle++) {
			await vi.advanceTimersByTimeAsync(0);
			const ws = wsInstances[wsInstances.length - 1];
			ws.emit("open");
			await vi.advanceTimersByTimeAsync(6_000);
			ws.emit("close");
			await vi.advanceTimersByTimeAsync(2_000);
			expect(exitSpy).not.toHaveBeenCalled();
			expect(wsInstances.length).toBe(cycle + 2);
		}

		// Tear down via SIGINT so the test exits cleanly.
		try {
			process.emit("SIGINT");
		} catch {
			/* exitSpy throws */
		}
		const err = (await captured) as Error;
		expect(err.message).toMatch(/exit:0/);
		vi.useRealTimers();
	});

	it("tail: a healthy connection does not reset the budget for later failed connects", async () => {
		vi.useFakeTimers();
		const captured = logs("proj", "dev", { tail: true, lines: 10 }).catch(
			(e: Error) => e,
		);

		// One healthy connection (>5s) resets the counter once.
		await vi.advanceTimersByTimeAsync(0);
		const healthy = wsInstances[0];
		healthy.emit("open");
		await vi.advanceTimersByTimeAsync(6_000);
		healthy.emit("close");
		await vi.advanceTimersByTimeAsync(1_000);
		expect(wsInstances.length).toBe(2);

		// The following connections fail WITHOUT ever opening. The consumed
		// openedAt must not keep resetting the budget (previously every close
		// saw the old timestamp and the --tail retried forever).
		for (let attempt = 0; attempt < 5; attempt++) {
			const ws = wsInstances[wsInstances.length - 1];
			ws.emit("close");
			await vi.advanceTimersByTimeAsync(20_000);
		}

		const err = (await captured) as Error;
		expect(err.message).toMatch(/exit:1/);
		expect(consoleErrorSpy.mock.calls.flat().join("\n")).toContain(
			"Failed to reconnect",
		);
		vi.useRealTimers();
	});

	it("tail: a stalled handshake does not end the session, it reconnects", async () => {
		vi.useFakeTimers();
		classifyMock.impl = async () => null;
		try {
			const captured = logs("proj", "dev", { tail: true, lines: 10 }).catch(
				(e: Error) => e,
			);
			await vi.advanceTimersByTimeAsync(0);
			const ws = wsInstances[0];

			// The handshake timed out, then the socket closed. In tail mode this
			// is a normal transient failure: the bounded reconnect path takes
			// over instead of finishing the command.
			ws.emit("error", new Error("Opening handshake has timed out"));
			expect(exitSpy).not.toHaveBeenCalled();
			ws.emit("close");
			await vi.advanceTimersByTimeAsync(1_000);

			expect(wsInstances.length).toBe(2);
			expect(exitSpy).not.toHaveBeenCalled();

			try {
				process.emit("SIGINT");
			} catch {
				/* exitSpy throws */
			}
			const err = (await captured) as Error;
			expect(err.message).toMatch(/exit:0/);
		} finally {
			vi.useRealTimers();
		}
	});

	it("non-tail: TLS failures surface the classified code and hint", async () => {
		const originalApiUrl = process.env.DEVICESDK_API_URL;
		process.env.DEVICESDK_API_URL = "https://127.0.0.1:28443";
		const captured = logs("proj", "dev", { tail: false, lines: 10 }).catch(
			(e: Error) => e,
		);
		await new Promise((r) => setTimeout(r, 0));
		const ws = wsInstances[0];
		const tlsError = Object.assign(new Error("self-signed certificate"), {
			code: "DEPTH_ZERO_SELF_SIGNED_CERT",
		});

		ws.emit("error", tlsError);
		ws.emit("close");

		const err = (await captured) as Error;
		expect(err.message).toMatch(/exit:1/);
		const printed = consoleErrorSpy.mock.calls.flat().join("\n");
		expect(printed).toContain("Could not verify the server's TLS certificate");
		expect(printed).toContain("DATA_DIR/tls/ca.pem");
		expect(printed).toContain("NODE_EXTRA_CA_CERTS");
		if (originalApiUrl === undefined) {
			delete process.env.DEVICESDK_API_URL;
		} else {
			process.env.DEVICESDK_API_URL = originalApiUrl;
		}
	});

	it("tail: a transient network error keeps reconnecting", async () => {
		const originalApiUrl = process.env.DEVICESDK_API_URL;
		process.env.DEVICESDK_API_URL = "https://127.0.0.1:28443";
		vi.useFakeTimers();
		classifyMock.impl = async () => null;
		try {
			const captured = logs("proj", "dev", {
				tail: true,
				lines: 10,
			}).catch((e: Error) => e);
			await vi.advanceTimersByTimeAsync(0);
			expect(wsInstances).toHaveLength(1);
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

			try {
				process.emit("SIGINT");
			} catch {
				/* exitSpy throws */
			}
			const err = (await captured) as Error;
			expect(err.message).toMatch(/exit:0/);
		} finally {
			vi.useRealTimers();
			if (originalApiUrl === undefined) {
				delete process.env.DEVICESDK_API_URL;
			} else {
				process.env.DEVICESDK_API_URL = originalApiUrl;
			}
		}
	});

	it("tail: waits for classification before reconnecting (fatal TLS, single socket)", async () => {
		vi.useFakeTimers();
		const originalApiUrl = process.env.DEVICESDK_API_URL;
		process.env.DEVICESDK_API_URL = "https://127.0.0.1:28443";
		let resolveClassification!: (value: unknown) => void;
		classifyMock.impl = () =>
			new Promise((resolve) => {
				resolveClassification = resolve;
			});
		const writes: string[] = [];
		const writeSpy = vi
			.spyOn(process.stdout, "write")
			.mockImplementation((chunk) => {
				writes.push(String(chunk));
				return true;
			});
		try {
			const captured = logs("proj", "dev", {
				tail: true,
				lines: 10,
				json: true,
			}).catch((e: Error) => e);
			await vi.advanceTimersByTimeAsync(0);
			expect(wsInstances).toHaveLength(1);
			const ws = wsInstances[0];
			ws.emit(
				"error",
				Object.assign(new Error("self-signed certificate"), {
					code: "DEPTH_ZERO_SELF_SIGNED_CERT",
				}),
			);
			ws.emit("close");
			await vi.advanceTimersByTimeAsync(1_500);
			expect(wsInstances).toHaveLength(1);

			resolveClassification(
				new DeviceSDKNetworkError(
					"Could not verify the server's TLS certificate",
					"tls_untrusted_ca",
					"install the server CA",
				),
			);
			const err = (await captured) as Error;
			expect(err.message).toMatch(/exit:1/);
			expect(wsInstances).toHaveLength(1);
			const events = writes
				.join("")
				.trim()
				.split("\n")
				.map(
					(line) =>
						JSON.parse(line) as {
							event?: string;
							error?: { code?: string; hint?: string };
						},
				);
			expect(
				events.find((event) => event.event === "error")?.error,
			).toMatchObject({
				code: "tls_untrusted_ca",
				hint: "install the server CA",
			});
		} finally {
			writeSpy.mockRestore();
			vi.useRealTimers();
			if (originalApiUrl === undefined) {
				delete process.env.DEVICESDK_API_URL;
			} else {
				process.env.DEVICESDK_API_URL = originalApiUrl;
			}
		}
	});

	it("tail: preserves fatal classification on the last reconnect attempt", async () => {
		vi.useFakeTimers();
		const originalApiUrl = process.env.DEVICESDK_API_URL;
		process.env.DEVICESDK_API_URL = "https://127.0.0.1:28443";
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
		const writeSpy = vi
			.spyOn(process.stdout, "write")
			.mockImplementation((chunk) => {
				writes.push(String(chunk));
				return true;
			});
		try {
			const captured = logs("proj", "dev", {
				tail: true,
				lines: 10,
				json: true,
			}).catch((e: Error) => e);
			await vi.advanceTimersByTimeAsync(0);
			for (const delay of [1_000, 2_000, 4_000, 8_000]) {
				const ws = wsInstances[wsInstances.length - 1];
				ws.emit("error", new Error("read ECONNRESET"));
				ws.emit("close");
				await vi.advanceTimersByTimeAsync(delay);
			}
			expect(wsInstances).toHaveLength(5);
			const last = wsInstances[4];
			last.emit(
				"error",
				Object.assign(new Error("self-signed certificate"), {
					code: "DEPTH_ZERO_SELF_SIGNED_CERT",
				}),
			);
			last.emit("close");
			resolveClassification(
				new DeviceSDKNetworkError(
					"Could not verify the server's TLS certificate",
					"tls_untrusted_ca",
					"install the server CA",
				),
			);
			const err = (await captured) as Error;
			expect(err.message).toMatch(/exit:1/);
			const events = writes
				.join("")
				.trim()
				.split("\n")
				.map(
					(line) =>
						JSON.parse(line) as {
							event?: string;
							error?: { code?: string; hint?: string };
						},
				);
			const errorEvent = events.find((event) => event.event === "error");
			expect(errorEvent?.error).toMatchObject({
				code: "tls_untrusted_ca",
				hint: "install the server CA",
			});
		} finally {
			writeSpy.mockRestore();
			vi.useRealTimers();
			if (originalApiUrl === undefined) {
				delete process.env.DEVICESDK_API_URL;
			} else {
				process.env.DEVICESDK_API_URL = originalApiUrl;
			}
		}
	});

	it("non-tail: a stalled handshake is still a clear fatal error", async () => {
		const captured = logs("proj", "dev", { tail: false, lines: 10 }).catch(
			(e: Error) => e,
		);
		await new Promise((r) => setTimeout(r, 0));
		const ws = wsInstances[0];

		ws.emit("error", new Error("Opening handshake has timed out"));

		const err = (await captured) as Error;
		expect(err).toBeInstanceOf(Error);
		expect(err.message).toMatch(/exit:1/);
		expect(consoleErrorSpy.mock.calls.flat().join("\n")).toContain(
			"timed out during the WebSocket handshake",
		);
		expect(wsInstances).toHaveLength(1);
	});

	it("defaults a NaN --lines to 50 in the watch URL", async () => {
		const captured = logs("proj", "dev", {
			tail: false,
			lines: Number.NaN,
		}).catch((e: Error) => e);
		await new Promise((r) => setTimeout(r, 0));

		expect(wsInstances[0].url).toContain("backfillLimit=50");
		expect(wsInstances[0].url).not.toContain("NaN");

		wsInstances[0].emit("open");
		wsInstances[0].emit(
			"message",
			Buffer.from(JSON.stringify({ event: "history_complete" })),
		);
		await captured;
	});

	it("rejects an unknown --level before connecting", async () => {
		const captured = logs("proj", "dev", {
			tail: false,
			lines: 50,
			level: "bogus",
		}).catch((e: Error) => e);

		const err = (await captured) as Error;
		expect(err.message).toMatch(/exit:2/);
		expect(wsInstances).toHaveLength(0);
		expect(consoleErrorSpy.mock.calls.flat().join("\n")).toContain(
			'Invalid log level "bogus"',
		);
	});

	it("tail: 429 upgrade rejection terminates immediately without reconnecting", async () => {
		const captured = logs("proj", "dev", { tail: true, lines: 10 }).catch(
			(e: Error) => e,
		);
		await new Promise((r) => setTimeout(r, 0));
		expect(wsInstances).toHaveLength(1);
		const ws = wsInstances[0];

		ws.emit(
			"unexpected-response",
			{},
			{
				statusCode: 429,
				statusMessage: "Too Many Requests",
				headers: { "retry-after": "60" },
			},
		);

		const err = (await captured) as Error;
		expect(err).toBeInstanceOf(Error);
		expect(err.message).toMatch(/exit:1/);
		expect(consoleErrorSpy.mock.calls.flat().join("\n")).toMatch(
			/Rate limited:.*429.*Retry-After: 60/s,
		);
		// Crucially, no reconnect attempt was made - retrying from the same
		// client is what the 429 is asking us NOT to do.
		expect(wsInstances).toHaveLength(1);
	});

	it("defaults projectId and deviceId from devicesdk.ts when both omitted", async () => {
		loadConfigMock.mockResolvedValue({
			projectId: "config-proj",
			devices: { "only-device": {} },
		});

		const captured = logs(undefined, undefined, {
			tail: false,
			lines: 50,
		}).catch((e: Error) => e);
		await new Promise((r) => setTimeout(r, 0));
		expect(wsInstances).toHaveLength(1);
		expect(wsInstances[0].url).toContain(
			"/v1/projects/config-proj/devices/only-device/watch",
		);

		// Tear down so the test exits cleanly.
		wsInstances[0].emit("open");
		wsInstances[0].emit(
			"message",
			Buffer.from(JSON.stringify({ event: "history_complete" })),
		);
		await captured;
	});

	it("errors when config has multiple devices and no positional is given", async () => {
		loadConfigMock.mockResolvedValue({
			projectId: "config-proj",
			devices: { "device-a": {}, "device-b": {} },
		});

		const captured = logs(undefined, undefined, {
			tail: false,
			lines: 50,
		}).catch((e: Error) => e);

		const err = (await captured) as Error;
		expect(err.message).toMatch(/exit:2/);
		const printed = consoleErrorSpy.mock.calls.flat().join("\n");
		expect(printed).toContain("Multiple devices");
		expect(printed).toContain("device-a");
		expect(printed).toContain("device-b");
	});

	it("non-tail: 429 upgrade rejection terminates immediately", async () => {
		const captured = logs("proj", "dev", { tail: false, lines: 50 }).catch(
			(e: Error) => e,
		);
		await new Promise((r) => setTimeout(r, 0));
		const ws = wsInstances[0];

		ws.emit(
			"unexpected-response",
			{},
			{
				statusCode: 429,
				statusMessage: "Too Many Requests",
				headers: { "retry-after": "30" },
			},
		);

		const err = (await captured) as Error;
		expect(err.message).toMatch(/exit:1/);
		expect(consoleErrorSpy.mock.calls.flat().join("\n")).toContain(
			"Rate limited",
		);
	});
});
