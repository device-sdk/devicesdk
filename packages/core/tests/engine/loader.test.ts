import { describe, expect, test } from "vitest";
import { loadEntrypoint } from "../../src/engine/script.js";

describe("engine loader", () => {
	test("rejects an invalid class name before importing", async () => {
		await expect(
			loadEntrypoint({ className: "bad-name", bundle: "memory:none" }),
		).rejects.toThrow(/Invalid entrypoint name/);
	});

	test("passes the specifier to the caller-provided loader", async () => {
		const seen: string[] = [];
		const cls = await loadEntrypoint({
			className: "Entry",
			bundle: "memory:test",
			loader: async (specifier) => {
				seen.push(specifier);
				return {
					Entry: class {
						env = undefined;
					},
				};
			},
		});
		expect(seen).toEqual(["memory:test"]);
		expect(typeof cls).toBe("function");
	});
});
