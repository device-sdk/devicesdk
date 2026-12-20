import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const dir = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
	test: {
		environment: "node",
		root: dir,
		include: ["tests/**/*.test.ts"],
		typecheck: {
			enabled: true,
			include: ["tests/**/*.test-d.ts"],
		},
		coverage: {
			provider: "istanbul",
			reporter: ["text-summary", "json-summary", "html", "lcov"],
			reportsDirectory: "./coverage",
			include: ["src/**/*.ts"],
			exclude: ["src/**/*.test.ts"],
			// Floors ~2 points below the measured baseline (rounded down) so
			// incidental coverage drift is fine but real regressions fail CI.
			thresholds: {
				statements: 71,
				branches: 61,
				functions: 71,
				lines: 72,
			},
		},
	},
});
