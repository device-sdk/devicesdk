import { describe, expect, it } from "vitest";
import { buildEnvVarBindings, parseDevVars } from "./dev.js";

describe("parseDevVars", () => {
	it("parses KEY=VALUE lines, quotes and comments", () => {
		const parsed = parseDevVars(
			[
				"# project vars",
				"",
				"API_URL=https://example.test",
				'QUOTED="a value with spaces"',
				"SINGLE='x=y'",
				"  SPACED = value  ",
			].join("\n"),
		);

		expect(parsed.vars).toEqual({
			API_URL: "https://example.test",
			QUOTED: "a value with spaces",
			SINGLE: "x=y",
			SPACED: "value",
		});
		expect(parsed.skipped).toEqual([]);
	});

	it("rejects invalid keys instead of writing them as bindings", () => {
		const parsed = parseDevVars("bad-key=1\n1BAD=2\nGOOD=3\nnot-an-assignment");

		expect(parsed.vars).toEqual({ GOOD: "3" });
		expect(parsed.skipped).toEqual(["bad-key", "1BAD"]);
	});

	it("never inherits the shell environment", () => {
		// Only explicit .dev.vars keys are carried into the simulator config.
		expect(parseDevVars("EXPLICIT=1").vars).not.toHaveProperty("PATH");
	});
});

describe("buildEnvVarBindings", () => {
	it("emits a keys marker plus one text binding per var", () => {
		const bindings = buildEnvVarBindings({ FOO: "bar", CUSTOM: 'a"b\\c' });

		expect(bindings).toContain('(name = "DEVICESDK_VARS_KEYS"');
		expect(bindings).toContain('(name = "FOO", text = "bar")');
		// Cap'n Proto escapes must be applied to the value.
		expect(bindings).toContain('(name = "CUSTOM", text = "a\\"b\\\\c")');
	});

	it("excludes a user var that collides with the marker binding", () => {
		const bindings = buildEnvVarBindings({
			DEVICESDK_VARS_KEYS: "[]",
			FOO: "bar",
		});

		expect(bindings.match(/DEVICESDK_VARS_KEYS/g)).toHaveLength(1);
	});
});
