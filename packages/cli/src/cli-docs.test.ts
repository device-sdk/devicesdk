import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../../..",
);
const cliIndexSource = path.join(
	repoRoot,
	"packages",
	"cli",
	"src",
	"index.ts",
);
const docsIndexPath = path.join(
	repoRoot,
	"apps",
	"docs",
	"src",
	"content",
	"docs",
	"cli",
	"index.md",
);

/**
 * Extracts every top-level command and subcommand defined in the CLI entrypoint.
 * Top-level commands come from `program.command("name")` (optionally assigned
 * to a variable for a subcommand group); subcommands come from
 * `<groupVar>.command("name")`.
 */
function extractCliCommands(source: string): string[] {
	const topLevel = new Map<string, string | undefined>();
	const topPattern =
		/(?:const\s+([A-Za-z_$][\w$]*)\s*=\s*)?program\s*\.\s*command\(\s*["']([a-z0-9-]+)/g;
	for (const match of source.matchAll(topPattern)) {
		topLevel.set(match[2], match[1]);
	}

	const commands = new Set<string>();
	for (const [name, variable] of topLevel) {
		commands.add(name);
		if (!variable) continue;
		const subPattern = new RegExp(
			`\\b${variable}\\s*\\.\\s*command\\(\\s*["']([a-z0-9-]+)`,
			"g",
		);
		for (const match of source.matchAll(subPattern)) {
			commands.add(`${name} ${match[1]}`);
		}
	}
	return [...commands].sort();
}

/** Reads the command path from a docs table row's first cell. */
function commandPathFromRow(row: string): string | null {
	const firstCell = row.split("|")[1]?.trim();
	if (!firstCell?.startsWith("`devicesdk ")) return null;
	const tokens = firstCell.replace(/`/g, "").trim().split(/\s+/);
	const pathTokens = [tokens[0]];
	for (const token of tokens.slice(1)) {
		if (
			token.startsWith("<") ||
			token.startsWith("[") ||
			token.startsWith("-")
		) {
			break;
		}
		pathTokens.push(token);
	}
	return pathTokens.join(" ");
}

describe("CLI docs command index", () => {
	it("lists every CLI top-level command and subcommand with --json and a link", () => {
		const commands = extractCliCommands(
			fs.readFileSync(cliIndexSource, "utf8"),
		);
		// Guard the parser against silently extracting nothing if index.ts changes style.
		expect(commands).toEqual(
			expect.arrayContaining([
				"login",
				"rollback",
				"env",
				"env set",
				"backup create",
				"ota sign",
				"ota plan",
				"tls status",
				"tls confirm-standby",
			]),
		);
		expect(commands.length).toBeGreaterThanOrEqual(37);

		const rows = fs
			.readFileSync(docsIndexPath, "utf8")
			.split("\n")
			.filter((line) => line.startsWith("| `devicesdk "));
		const rowsByPath = new Map<string, string>();
		for (const row of rows) {
			const commandPath = commandPathFromRow(row);
			if (commandPath) rowsByPath.set(commandPath, row);
		}

		const missing: string[] = [];
		const missingJson: string[] = [];
		const missingLink: string[] = [];
		for (const command of commands) {
			const row = rowsByPath.get(`devicesdk ${command}`);
			if (!row) {
				missing.push(command);
				continue;
			}
			if (!row.includes("--json")) missingJson.push(command);
			const cells = row.split("|");
			const referenceCell = cells[4] ?? "";
			if (!/\[[^\]]+\]\([^)]+\)/.test(referenceCell)) {
				missingLink.push(command);
			}
		}

		expect(missing).toEqual([]);
		expect(missingJson).toEqual([]);
		expect(missingLink).toEqual([]);
	});
});
