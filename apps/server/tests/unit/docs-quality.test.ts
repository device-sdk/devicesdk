import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
	resolveRoutePath,
	shouldSkipPage,
	splitFrontmatter,
} from "../../scripts/build-docs-index";
import { resetDocsSearchCache, searchDocs } from "../../src/mcp/docsSearch";

/**
 * Retrieval quality regression suite (plans/016 F2.5). It indexes the repo's
 * real apps/docs content and asserts that each realistic query puts the
 * section a docs maintainer would point an agent at in the top 3.
 *
 * Before section-based search (one row per page, no anchors) this suite could
 * not exist: the best it could do was page-level recall. Keep the expectations
 * honest - if a change moves the right section out of the top 3, that is a
 * regression, not a fixture to tweak.
 */

const SCRIPT_PATH = new URL(
	"../../scripts/build-docs-index.ts",
	import.meta.url,
).pathname;
const DOCS_DIR = fileURLToPath(
	new URL("../../../../apps/docs/src/content/docs", import.meta.url),
);

interface QualityQuery {
	query: string;
	path: string;
	anchor: string;
}

const QUALITY_QUERIES: QualityQuery[] = [
	{
		query: "set gpio pin high",
		path: "/hardware/pico-w/",
		anchor: "pin-mapping",
	},
	{
		query: "how to deploy a script",
		path: "/resources/faq/",
		anchor: "how-do-i-deploy-a-script",
	},
	{ query: "device_id", path: "/guides/real-time-watch/", anchor: "endpoint" },
	{ query: "i2c scan", path: "/guides/using-i2c/", anchor: "scan-for-devices" },
	{ query: "reboot command", path: "/concepts/device-api/", anchor: "reboot" },
	{
		query: "cron schedule",
		path: "/concepts/cron-scheduling/",
		anchor: "",
	},
	{
		query: "oauth https",
		path: "/concepts/auth/",
		anchor: "oauth-requires-https",
	},
	{
		query: "token scopes",
		path: "/concepts/auth/",
		anchor: "",
	},
	{
		query: "firmware too old",
		path: "/concepts/device-api/",
		anchor: "command-capabilities",
	},
	{
		query: "ESP32-C61 led",
		path: "/hardware/esp32-c61/",
		anchor: "pin-mapping",
	},
	{ query: "set_gpio_state", path: "/hardware/pico-w/", anchor: "pin-mapping" },
	{ query: "emitState", path: "/concepts/emit-state/", anchor: "overview" },
	{
		query: "this.env.DEVICE",
		path: "/concepts/entrypoints/",
		anchor: "thisenvdevice",
	},
	{
		query: "persist data across reboots",
		path: "/recipes/persist-counter-kv/",
		anchor: "what-this-demonstrates",
	},
	{
		query: "watch websocket endpoint",
		path: "/guides/real-time-watch/",
		anchor: "endpoint",
	},
	{
		query: "rate limit 429",
		path: "/concepts/rate-limits/",
		anchor: "handling-429-responses",
	},
	{ query: "flash pico bootsel", path: "/cli/flash/", anchor: "bootsel-mode" },
	{
		query: "mdns hostname",
		path: "/guides/self-hosting/",
		anchor: "mdns-hostnames",
	},
	{
		query: "docker compose",
		path: "/guides/self-hosting/",
		anchor: "docker-compose-recommended",
	},
	{
		query: "spi full duplex",
		path: "/guides/using-spi/",
		anchor: "full-duplex-transfer",
	},
	{
		query: "uart gps",
		path: "/guides/using-uart/",
		anchor: "example-reading-gps-data-over-uart",
	},
	{
		query: "dht11 sensor",
		path: "/concepts/device-api/",
		anchor: "dht11--dht22",
	},
	{
		query: "create api token",
		path: "/concepts/auth/",
		anchor: "creating-a-scoped-api-token",
	},
	{
		query: "rollback deployment",
		path: "/resources/faq/",
		anchor: "can-i-rollback-a-deployment",
	},
	{
		query: "insufficient scope error",
		path: "/errors/insufficient_scope/",
		anchor: "what-it-means",
	},
	{ query: "what is i2c", path: "/guides/using-i2c/", anchor: "" },
	{
		query: "what are environment variables",
		path: "/concepts/env-vars/",
		anchor: "",
	},
	{
		query: "what is a webhook",
		path: "/recipes/post-discord-webhook/",
		anchor: "",
	},
	{
		query: "what is a device id",
		path: "/resources/glossary/",
		anchor: "device-id",
	},
	// Agent-oriented tasks (plans/016): the actions an agent looks up while
	// driving a project end to end.
	{
		query: "simulate device script without hardware",
		path: "/mcp/",
		anchor: "simulating-without-hardware",
	},
	{
		query: "devicesdk test scenario mode",
		path: "/cli/test/",
		anchor: "scenario-mode",
	},
	{
		query: "devicesdk test headless harness",
		path: "/cli/test/",
		anchor: "",
	},
	{
		query: "create backup archive",
		path: "/cli/backup/",
		anchor: "backup-create",
	},
	{
		query: "download backup archive",
		path: "/cli/backup/",
		anchor: "backup-download",
	},
	{
		query: "verify backup archive",
		path: "/cli/backup/",
		anchor: "backup-verify",
	},
	{
		query: "restore backup server",
		path: "/cli/backup/",
		anchor: "restoring",
	},
	{
		query: "token scopes read write hardware admin",
		path: "/concepts/auth/",
		anchor: "scope-reference",
	},
	{
		query: "mcp error envelope retryable hint",
		path: "/mcp/",
		anchor: "errors",
	},
	{
		query: "claude code plugin install",
		path: "/claude-code-plugin/",
		anchor: "install",
	},
	{
		query: "init AGENTS.md agent guidance",
		path: "/cli/init/",
		anchor: "description",
	},
	{
		query: "rollback script version",
		path: "/concepts/versioning/",
		anchor: "rollback",
	},
	{
		query: "set project environment variables",
		path: "/concepts/env-vars/",
		anchor: "set-variables",
	},
	{
		query: "stream device logs tail",
		path: "/cli/logs/",
		anchor: "tail-mode",
	},
];

let outDir: string;
let indexPath: string;

beforeAll(() => {
	outDir = mkdtempSync(join(tmpdir(), "dsdk-docs-quality-"));
	indexPath = join(outDir, "docs-index.sqlite");
	const proc = Bun.spawnSync(["bun", "run", SCRIPT_PATH, DOCS_DIR, indexPath]);
	if (proc.exitCode !== 0) {
		throw new Error(
			`docs index build failed (exit ${proc.exitCode}): ${proc.stderr.toString()}`,
		);
	}
});

afterAll(() => {
	resetDocsSearchCache();
	rmSync(outDir, { recursive: true, force: true });
});

describe("docs search quality on the real docs", () => {
	test("the index has hundreds of sections and stays small", () => {
		const db = new Database(indexPath, { readonly: true });
		const meta = db
			.query("SELECT doc_count, section_count FROM meta")
			.get() as {
			doc_count: number;
			section_count: number;
		};
		expect(meta.doc_count).toBeGreaterThan(60);
		expect(meta.section_count).toBeGreaterThan(500);
		db.close();
		// A section index of ~250 KB of docs must not balloon into tens of MB.
		expect(statSync(indexPath).size).toBeLessThan(5 * 1024 * 1024);
	});

	test("every docs page (.md/.mdx) is indexed", () => {
		const expected = readdirSync(DOCS_DIR, {
			recursive: true,
			withFileTypes: true,
		})
			.filter((entry) => entry.isFile() && /\.mdx?$/.test(entry.name))
			.flatMap((entry) => {
				const abs = join(entry.parentPath, entry.name);
				const rel = relative(DOCS_DIR, abs).replace(/\\/g, "/");
				const raw = readFileSync(abs, "utf8");
				const { fm } = splitFrontmatter(raw);
				if (shouldSkipPage(fm)) return [];
				return [resolveRoutePath(rel, fm)];
			})
			.sort();

		const db = new Database(indexPath, { readonly: true });
		const indexed = (
			db.query("SELECT path FROM pages ORDER BY path").all() as {
				path: string;
			}[]
		).map((row) => row.path);
		db.close();

		expect(indexed).toEqual(expected);
	});

	test(`every one of the ${QUALITY_QUERIES.length} realistic queries puts its expected section in the top 3`, () => {
		const misses: string[] = [];
		for (const expected of QUALITY_QUERIES) {
			const result = searchDocs(expected.query, indexPath, { limit: 8 });
			if (!result.success) {
				misses.push(`${expected.query}: search failed (${result.error})`);
				continue;
			}
			const top3 = result.result.matches.slice(0, 3);
			const hit = top3.some(
				(m) => m.path === expected.path && m.anchor === expected.anchor,
			);
			if (!hit) {
				misses.push(
					`${expected.query}: expected ${expected.path}#${expected.anchor}, ` +
						`got ${top3.map((m) => `${m.path}#${m.anchor}`).join(", ") || "(no results)"}`,
				);
			}
		}
		expect(misses).toEqual([]);
	});
});
