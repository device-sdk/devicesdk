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

const cliIndexPath = path.join(repoRoot, "packages", "cli", "src", "index.ts");

/** Top-level `program.command("name")` commands from the CLI entrypoint. */
function topLevelCliCommands(): string[] {
	const source = fs.readFileSync(cliIndexPath, "utf8");
	const names = new Set<string>();
	for (const match of source.matchAll(
		/\bprogram\s*\.command\(\s*["']([a-z0-9-]+)/g,
	)) {
		names.add(match[1]);
	}
	return [...names].sort();
}

function catalogScopes(): Map<string, string> {
	const sources = ["catalog.ts", "docsTools.ts"].map((file) =>
		fs.readFileSync(path.join(catalogDir, file), "utf8"),
	);
	const scopes = new Map<string, string>();
	for (const match of sources
		.join("\n")
		.matchAll(
			/^\s*(devicesdk_[a-z0-9_]+):\s*"(read|write|hardware|admin)"/gm,
		)) {
		scopes.set(match[1], match[2]);
	}
	return scopes;
}

describe("Claude Code plugin skills", () => {
	it("cite only tools that exist in the server MCP catalogue", () => {
		const known = catalogTools();
		expect(known.size).toBeGreaterThan(20);

		const cited = new Set<string>();
		for (const file of markdownFiles(skillsRoot)) {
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

	it("keeps the device-doctor agent to read-only MCP tools", () => {
		const scopes = catalogScopes();
		const agent = fs.readFileSync(
			path.join(pluginRoot, "agents", "device-doctor.md"),
			"utf8",
		);
		const fm = frontmatter(agent);
		expect(fm.tools).toBeTruthy();

		const allowed = fm.tools
			.split(",")
			.map((entry) => entry.trim())
			.filter(Boolean);
		expect(allowed.length).toBeGreaterThan(0);

		for (const entry of allowed) {
			expect(entry.startsWith("mcp__plugin_devicesdk_")).toBe(true);
			const tool = entry.split("__").at(-1) ?? "";
			expect(tool).toMatch(/^devicesdk_[a-z0-9_]+$/);
			expect(scopes.get(tool), `${entry} is not in the catalog`).toBe("read");
		}
	});

	it("documents every top-level CLI command in the CLI skill", () => {
		const commands = topLevelCliCommands();
		expect(commands).toContain("backup");
		expect(commands.length).toBeGreaterThanOrEqual(15);

		const skill = fs.readFileSync(
			path.join(skillsRoot, "devicesdk-cli", "SKILL.md"),
			"utf8",
		);
		const missing = commands.filter(
			(command) => !new RegExp(`\\bdevicesdk ${command}\\b`).test(skill),
		);
		expect(missing).toEqual([]);
		for (const subcommand of ["create", "list", "download", "verify"]) {
			expect(skill).toMatch(
				new RegExp(`devicesdk backup[^\\n]*\\b${subcommand}\\b`),
			);
		}
	});

	it("keeps the LAN server as an unconfigured placeholder until both values are set", () => {
		const manifest = JSON.parse(
			fs.readFileSync(
				path.join(pluginRoot, ".claude-plugin", "plugin.json"),
				"utf8",
			),
		) as {
			userConfig: Record<
				string,
				{ required?: boolean; sensitive?: boolean; default?: unknown }
			>;
		};
		const mcp = JSON.parse(
			fs.readFileSync(path.join(pluginRoot, ".mcp.json"), "utf8"),
		) as {
			mcpServers: Record<
				string,
				{ url: string; headers?: Record<string, string> }
			>;
		};

		// OAuth-only entry: no default URL and no static credential.
		expect(manifest.userConfig.server_url.required).toBe(true);
		expect(manifest.userConfig.server_url.default).toBeUndefined();
		expect(mcp.mcpServers.devicesdk.url).toMatch(
			/^\$\{user_config\.server_url\}$/,
		);
		expect(mcp.mcpServers.devicesdk.headers).toBeUndefined();

		// LAN entry: empty URL is the documented "not configured" placeholder;
		// the token must never be baked in.
		expect(manifest.userConfig.lan_server_url.default).toBe("");
		expect(manifest.userConfig.api_token.sensitive).toBe(true);
		expect(mcp.mcpServers["devicesdk-lan"].url).toMatch(
			/^\$\{user_config\.lan_server_url\}$/,
		);
		expect(mcp.mcpServers["devicesdk-lan"].headers?.Authorization).toMatch(
			/^Bearer \$\{user_config\.api_token\}$/,
		);
	});

	it("mirrors only SKILL.md and references/ from each skill", () => {
		for (const dir of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
			if (!dir.isDirectory()) continue;
			for (const item of fs.readdirSync(path.join(skillsRoot, dir.name), {
				withFileTypes: true,
			})) {
				const allowed = item.isFile()
					? item.name === "SKILL.md"
					: item.isDirectory() && item.name === "references";
				expect(allowed, `${dir.name}/${item.name} would not be mirrored`).toBe(
					true,
				);
			}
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
