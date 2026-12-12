import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../../..",
);
const pluginRoot = path.join(repoRoot, "plugins", "devicesdk");
const skillsRoot = path.join(pluginRoot, "skills");
const catalogDir = path.join(repoRoot, "apps", "server", "src", "mcp");

function markdownFiles(dir: string): string[] {
	return fs
		.readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
		.map((entry) => path.join(entry.parentPath, entry.name));
}

function frontmatter(text: string): Record<string, string> {
	const match = text.match(/^---\n([\s\S]*?)\n---/);
	if (!match) return {};
	return Object.fromEntries(
		match[1]
			.split("\n")
			.map((line) => line.match(/^(\w+):\s*(.*)$/))
			.filter((line): line is RegExpMatchArray => line !== null)
			.map((line) => [line[1], line[2].trim()]),
	);
}

function catalogTools(): Set<string> {
	const sources = ["catalog.ts", "docsTools.ts"].map((file) =>
		fs.readFileSync(path.join(catalogDir, file), "utf8"),
	);
	return new Set(
		sources
			.join("\n")
			.match(/devicesdk_[a-z0-9_]+/g)
			?.map((match) => match) ?? [],
	);
}

describe("Claude Code plugin skills", () => {
	it("cite only tools that exist in the server MCP catalogue", () => {
		const known = catalogTools();
		expect(known.size).toBeGreaterThan(20);

		const cited = new Set<string>();
		for (const file of markdownFiles(pluginRoot)) {
			const text = fs.readFileSync(file, "utf8");
			for (const match of text.matchAll(/devicesdk_[a-z0-9_]+/g)) {
				cited.add(match[0]);
			}
		}

		const missing = [...cited].filter((name) => !known.has(name)).sort();
		expect(missing).toEqual([]);
	});

	it("ships the expected skills with parseable single-line frontmatter", () => {
		const expected = [
			"devicesdk-api",
			"devicesdk-cli",
			"devicesdk-debug",
			"devicesdk-deploy",
			"devicesdk-firmware",
			"devicesdk-onboard",
			"devicesdk-overview",
		].sort();

		const dirs = fs
			.readdirSync(skillsRoot, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name)
			.sort();
		expect(dirs).toEqual(expected);

		for (const dir of dirs) {
			const file = path.join(skillsRoot, dir, "SKILL.md");
			const fm = frontmatter(fs.readFileSync(file, "utf8"));
			expect(fm.name).toBe(dir);
			expect(fm.description?.length ?? 0).toBeGreaterThan(20);
		}
	});

	it("keeps the plugin and marketplace manifests consistent", () => {
		const manifest = JSON.parse(
			fs.readFileSync(
				path.join(pluginRoot, ".claude-plugin", "plugin.json"),
				"utf8",
			),
		) as { name: string; userConfig: Record<string, unknown> };
		const marketplace = JSON.parse(
			fs.readFileSync(
				path.join(repoRoot, ".claude-plugin", "marketplace.json"),
				"utf8",
			),
		) as { plugins: Array<{ name: string; source: string }> };

		expect(manifest.name).toBe("devicesdk");
		expect(marketplace.plugins[0]).toMatchObject({
			name: manifest.name,
			source: "./plugins/devicesdk",
		});
		expect(Object.keys(manifest.userConfig).sort()).toEqual([
			"api_token",
			"lan_server_url",
			"server_url",
		]);
	});

	it("never ships a literal credential in the MCP configuration", () => {
		const mcp = fs.readFileSync(path.join(pluginRoot, ".mcp.json"), "utf8");
		expect(mcp).not.toMatch(/Bearer\s+[A-Za-z0-9._-]{8,}/);
		expect(mcp).toMatch(/\$\{user_config\.server_url\}/);
		expect(mcp).toMatch(/\$\{user_config\.api_token\}/);
	});
});
