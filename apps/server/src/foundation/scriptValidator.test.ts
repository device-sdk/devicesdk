import { describe, expect, test } from "bun:test";
import {
	pickEntrypoint,
	scanScript,
	validateUserScript,
} from "./scriptValidator";

const TS = `import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";
export class Lamp extends DeviceEntrypoint {
	private on = false;
	async onMessage(message: DeviceResponse) {}
}`;

describe("validateUserScript", () => {
	test("accepts JavaScript and TypeScript", async () => {
		expect((await validateUserScript(TS, "Lamp")).valid).toBe(true);
		expect((await validateUserScript("export class A {}", "A")).valid).toBe(
			true,
		);
		expect(scanScript(TS)).toMatchObject({ language: "ts" });
		// Valid in both languages with different meanings: it stays JavaScript.
		expect(
			scanScript("const a = 1, b = 2, c = 3; export const x = a<b>(c);"),
		).toMatchObject({ language: "js" });
	});

	test("points at the first syntax error", async () => {
		const result = await validateUserScript(
			"export class A {\n\tx( { }\n}\nlet = 4;",
			"A",
		);
		expect(result.valid).toBe(false);
		expect(result.diagnostics[0]).toMatchObject({ line: 3, column: 1 });
		expect(result.diagnostics).toHaveLength(1);
		expect(result.errors[0]).toMatch(/^line 3: Script failed to parse: Exp/);
	});

	test("refuses imports the server cannot resolve", async () => {
		const result = await validateUserScript(
			`import { readFile } from "node:fs/promises";
import { BME280 } from "@devicesdk/core/i2c";
import dayjs from "dayjs";
export class A { x = [readFile, BME280, dayjs]; }`,
			"A",
		);
		expect(result.diagnostics).toHaveLength(1);
		expect(result.diagnostics[0]).toMatchObject({ line: 3, column: 19 });
		expect(result.errors[0]).toContain('Cannot import "dayjs"');
	});

	test("reports a missing class", async () => {
		const result = await validateUserScript("export class A {}", "B");
		expect(result.errors).toEqual([
			'Script does not export "B" (exports found: A)',
		]);
	});
});

test("pickEntrypoint prefers the deployed class, then default, then the only one", () => {
	expect(pickEntrypoint(["A", "B"], "B")).toBe("B");
	expect(pickEntrypoint(["default", "A"], "Gone")).toBe("default");
	expect(pickEntrypoint(["A"])).toBe("A");
	expect(pickEntrypoint(["A", "B"])).toBeNull();
	expect(pickEntrypoint([])).toBeNull();
});
