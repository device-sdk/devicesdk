import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Every in-repo emitter of `device_connected` must send the capabilities
 * payload (or use `buildDeviceConnectedFrame`, which does). Emitting the bare
 * `{type:"device_connected"}` frame makes the server close the connection
 * with 4400, so this guards against a new simulator/harness regressing.
 *
 * Scope: TypeScript/JavaScript/Vue sources in apps/, packages/ and examples/.
 * Firmware frames are covered by the ESP32 host tests; markdown examples are
 * not executable.
 */
const ROOT = new URL("../../../..", import.meta.url).pathname;
const IGNORED =
	/(^|\/)(node_modules|dist|build|\.wrangler|coverage|\.turbo)(\/|$)/;
const EMITTER = /type\s*:\s*["']device_connected["']/;

function scan(dir: string): string[] {
	const out: string[] = [];
	const glob = new Bun.Glob("**/*.{ts,js,vue,mjs}");
	for (const rel of glob.scanSync({ cwd: dir, onlyFiles: true })) {
		const path = join(dir, rel);
		if (IGNORED.test(path.replace(ROOT, ""))) continue;
		out.push(path);
	}
	return out;
}

describe("device_connected emitters", () => {
	test("every emitter includes the capabilities payload", () => {
		const offenders: string[] = [];
		for (const root of ["apps", "packages", "examples"]) {
			for (const file of scan(join(ROOT, root))) {
				// This test names the frame shape in its own comments.
				if (file.endsWith("device-connected-emitters.test.ts")) continue;
				let source: string;
				try {
					source = readFileSync(file, "utf8");
				} catch {
					continue;
				}
				if (!EMITTER.test(source)) continue;
				// Ignore the helper definition itself and frame comparisons.
				const lines = source.split("\n");
				lines.forEach((line, index) => {
					if (!EMITTER.test(line)) return;
					// The payload may be on the same line or the next few
					// (multi-line object literals), or built by the helper.
					const window = lines.slice(index, index + 20).join("\n");
					if (
						window.includes("payload") ||
						window.includes("buildDeviceConnectedFrame")
					)
						return;
					offenders.push(`${file}:${index + 1}`);
				});
			}
		}
		expect(offenders).toEqual([]);
	});
});
