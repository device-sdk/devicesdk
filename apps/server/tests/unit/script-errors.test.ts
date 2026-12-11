import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { LogStreamState } from "../../src/runtime/logStore";
import {
	describeScriptError,
	emitSuppressionSummary,
	persistScriptError,
	type ScriptErrorSink,
	sanitizeStackLine,
} from "../../src/runtime/scriptErrors";
import type { RuntimeSocket } from "../../src/runtime/types";

function makeDb(): Database {
	const db = new Database(":memory:");
	db.exec(`
		CREATE TABLE devices (
			id TEXT PRIMARY KEY,
			last_error_message TEXT,
			last_error_kind TEXT,
			last_error_at INTEGER
		);
		CREATE TABLE device_logs (
			id TEXT PRIMARY KEY,
			device_id TEXT NOT NULL,
			level TEXT NOT NULL,
			message TEXT NOT NULL,
			created_at INTEGER NOT NULL
		);
		INSERT INTO devices (id) VALUES ('dev-1');
	`);
	return db;
}

function makeWatcher(sent: string[]): RuntimeSocket {
	return {
		send(message: string) {
			sent.push(message);
		},
	} as unknown as RuntimeSocket;
}

function makeSink(
	db: Database,
	sent: string[],
): { sink: ScriptErrorSink; logs: () => { level: string; message: string }[] } {
	const logStream: LogStreamState = { logWriteCount: 0, lastLogCleanupAt: 0 };
	const sink: ScriptErrorSink = {
		db,
		deviceId: "dev-1",
		watchers: new Set([makeWatcher(sent)]),
		logStream,
		window: { windowStart: 0, count: 0, suppressed: 0 },
	};
	return {
		sink,
		logs: () =>
			db
				.query(
					"SELECT level, message FROM device_logs WHERE device_id = 'dev-1' ORDER BY created_at ASC, rowid ASC",
				)
				.all() as { level: string; message: string }[],
	};
}

describe("sanitizeStackLine", () => {
	test("reduces absolute and file:// paths to basenames", () => {
		expect(
			sanitizeStackLine("    at onMessage (/srv/apps/p/d/bundle.js:10:5)"),
		).not.toContain("/srv");
		expect(
			sanitizeStackLine("    at onMessage (/srv/apps/p/d/bundle.js:10:5)"),
		).toContain("bundle.js:10:5");
		expect(
			sanitizeStackLine("    at async file:///home/apps/proj/dev/123.js:2:9"),
		).toBe("    at async 123.js:2:9");
	});

	test("keeps node: and bun: specifiers untouched (no install path)", () => {
		const line = "    at node:internal/process/task_queues:95:5";
		expect(sanitizeStackLine(line)).toBe(line);
	});

	test("catches paths after quotes, backticks, '=' and ':' but not URLs", () => {
		const cases = [
			"Cannot find module '/srv/apps/x/bundle.js'",
			'Cannot find module "/srv/apps/x/bundle.js"',
			"open `/srv/apps/x/a.ts`",
			"open=/srv/apps/x/a.ts",
			"ENOENT: /srv/apps/x/a.ts",
		];
		for (const input of cases) {
			const output = sanitizeStackLine(input);
			expect(output).not.toContain("/srv/apps");
			expect(output).toMatch(/a\.(ts|js)|bundle\.js/);
		}
		// A URL must survive untouched.
		expect(sanitizeStackLine("https://example.com/a/b")).toBe(
			"https://example.com/a/b",
		);
	});

	test("removes a known data/scripts prefix literally", () => {
		const prefix = "/srv/secret-data/scripts";
		const line = `at onMessage (${prefix}/u/p/d/1.js:3:9) and ${prefix}/u/p/d/2.js`;
		const output = sanitizeStackLine(line, [prefix]);
		expect(output).not.toContain(prefix);
		expect(output).toContain("1.js");
		expect(output).not.toContain("/u/p/d");
	});

	test("ignores short or relative redact prefixes", () => {
		// A data-dir-like value (".", "data") must not redact arbitrary text.
		expect(sanitizeStackLine("a.b.c", ["."])).toBe("a.b.c");
		expect(sanitizeStackLine("data/file.js", ["data"])).toBe("data/file.js");
	});

	test("does not throw on a malformed percent-escape in a file URL", () => {
		expect(() =>
			sanitizeStackLine("at file:///srv/a/%zz/b.js:1:2"),
		).not.toThrow();
	});
});

describe("describeScriptError", () => {
	test("keeps the message and a bounded number of path-free frames", () => {
		const error = new Error("boom");
		error.stack = [
			"Error: boom",
			"    at onMessage (/srv/apps/p/d/bundle.js:10:5)",
			"    at async /srv/apps/server/src/runtime/deviceSession.ts:1:1",
			"    at one",
			"    at two",
			"    at three",
			"    at four",
			"    at five",
		].join("\n");
		const text = describeScriptError(error);
		expect(text.startsWith("Error: boom")).toBe(true);
		expect(text).toContain("bundle.js:10:5");
		expect(text).not.toContain("/srv/apps");
		// Header + 5 frames: the trailing frames are dropped.
		expect(text.split("\n").length).toBe(6);
	});

	test("truncates to the configured maximum", () => {
		const text = describeScriptError(new Error("x".repeat(500)), {
			maxLength: 100,
		});
		expect(text.length).toBe(100);
	});

	test("sanitizes the header line too (Cannot find module paths)", () => {
		const error = new Error(
			"Cannot find module '/srv/dev/devicesdk-work/state/scripts/u/p/d/v.js'",
		);
		const text = describeScriptError(error);
		expect(text).not.toContain("/srv/dev");
		expect(text).toContain("Cannot find module");
	});

	test("survives null-prototype thrown values", () => {
		const value = Object.create(null) as object;
		expect(describeScriptError(value)).toContain("Unknown error");
	});

	test("survives a hostile name/message getter and a Symbol value", () => {
		// An Error-like object whose getters throw: reading name/message must
		// fall back instead of rejecting the dispatch chain.
		const hostile = Object.create(Error.prototype) as object;
		Object.defineProperty(hostile, "name", {
			get() {
				throw new Error("name getter exploded");
			},
		});
		Object.defineProperty(hostile, "message", {
			get() {
				throw new Error("message getter exploded");
			},
		});
		expect(describeScriptError(hostile)).toBe("[unprintable error]");

		// String(Symbol) is legal but template interpolation is not: never throw.
		expect(describeScriptError(Symbol("boom"))).toContain("Symbol(boom)");

		// A thrown object whose toString throws still yields a description.
		const evilMessage = {
			toString() {
				throw new Error("toString exploded");
			},
		};
		expect(() => describeScriptError(evilMessage)).not.toThrow();
		expect(describeScriptError(evilMessage)).toContain("Unknown error");
	});
});

describe("persistScriptError", () => {
	let db: Database;
	let sent: string[];

	beforeEach(() => {
		db = makeDb();
		sent = [];
	});

	afterEach(() => db.close());

	test("persists an error line, broadcasts it and refreshes last_error", () => {
		const { sink, logs } = makeSink(db, sent);
		const result = persistScriptError(
			sink,
			"onMessage",
			new Error("boom"),
			1_000,
		);

		expect(result.persisted).toBe(true);
		const rows = logs();
		expect(rows).toHaveLength(1);
		expect(rows[0].level).toBe("error");
		expect(rows[0].message).toContain("[onMessage]");
		expect(rows[0].message).toContain("boom");

		const device = db
			.query(
				"SELECT last_error_message, last_error_kind, last_error_at FROM devices WHERE id = 'dev-1'",
			)
			.get() as {
			last_error_message: string;
			last_error_kind: string;
			last_error_at: number;
		};
		expect(device.last_error_kind).toBe("onMessage");
		expect(device.last_error_at).toBe(1_000);
		expect(device.last_error_message).toContain("boom");

		// One `state`-style fanout: the watcher received a log frame.
		expect(sent).toHaveLength(1);
		expect(JSON.parse(sent[0])).toMatchObject({ event: "log" });
	});

	test("rate limits to 10 lines per second and summarizes the rest", () => {
		const { sink, logs } = makeSink(db, sent);

		for (let i = 0; i < 12; i++) {
			persistScriptError(sink, "onMessage", new Error(`boom-${i}`), 1_000);
		}
		expect(logs()).toHaveLength(10);
		expect(sink.window.suppressed).toBe(2);

		// A new window opens: one summary line for the dropped errors.
		const result = persistScriptError(
			sink,
			"onMessage",
			new Error("later"),
			2_000,
		);
		expect(result.persisted).toBe(true);
		const messages = logs().map((row) => row.message);
		expect(
			messages.some((message) =>
				message.includes("suppressed 2 additional script error(s)"),
			),
		).toBe(true);
		expect(messages).toHaveLength(12);
	});

	test("suppressed errors do not overwrite the last_error timestamp", () => {
		const { sink } = makeSink(db, sent);
		// Fill the window (10 lines) at one instant, then flood at the same
		// instant: everything after the 10th is suppressed.
		for (let i = 0; i < 10; i++) {
			persistScriptError(sink, "onMessage", new Error(`first-${i}`), 1_000);
		}
		for (let i = 0; i < 20; i++) {
			persistScriptError(sink, "onMessage", new Error(`flood-${i}`), 1_000);
		}
		const device = db
			.query("SELECT last_error_at FROM devices WHERE id = 'dev-1'")
			.get() as { last_error_at: number };
		expect(device.last_error_at).toBe(1_000);
	});

	test("lastErrorStored is false when the device UPDATE fails", () => {
		const { sink } = makeSink(db, sent);
		db.exec("DROP TABLE devices");
		const result = persistScriptError(
			sink,
			"onMessage",
			new Error("boom"),
			1_000,
		);
		expect(result.persisted).toBe(true);
		expect(result.lastErrorStored).toBe(false);
	});

	test("the suppression summary is emitted without a new error", () => {
		const { sink, logs } = makeSink(db, sent);
		for (let i = 0; i < 12; i++) {
			persistScriptError(sink, "onMessage", new Error(`boom-${i}`), 1_000);
		}
		expect(sink.window.suppressed).toBe(2);
		expect(emitSuppressionSummary(sink, "onMessage", 1_100)).toBe(true);
		expect(
			logs().some((row) =>
				row.message.includes("suppressed 2 additional script error(s)"),
			),
		).toBe(true);
		expect(sink.window.suppressed).toBe(0);
		// Nothing left to summarize.
		expect(emitSuppressionSummary(sink, "onMessage", 1_200)).toBe(false);
	});

	test("a duplicate value still records the newest error kind", () => {
		const { sink } = makeSink(db, sent);
		persistScriptError(sink, "onMessage", new Error("one"), 1_000);
		persistScriptError(sink, "onCron", new Error("two"), 10_000);
		const device = db
			.query("SELECT last_error_kind FROM devices WHERE id = 'dev-1'")
			.get() as { last_error_kind: string };
		expect(device.last_error_kind).toBe("onCron");
	});
});
