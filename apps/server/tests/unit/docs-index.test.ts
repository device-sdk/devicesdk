import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { splitSections } from "../../scripts/build-docs-index";
import {
	getDocsIndexMap,
	MAX_QUERY_CHARS,
	MAX_READ_CHARS,
	normalizeQueryForLog,
	readDoc,
	recordZeroResultQuery,
	resetDocsSearchCache,
	resetZeroResultStats,
	searchDocs,
	ZERO_RESULT_MAX_LINES_PER_WINDOW,
} from "../../src/mcp/docsSearch";

const SCRIPT_PATH = new URL(
	"../../scripts/build-docs-index.ts",
	import.meta.url,
).pathname;

let fixtureDir: string;
let indexPath: string;

const LONG = "lorem ipsum ".repeat(4000);

beforeAll(() => {
	fixtureDir = mkdtempSync(join(tmpdir(), "dsdk-docs-fixture-"));
	mkdirSync(join(fixtureDir, "sub"), { recursive: true });

	writeFileSync(
		join(fixtureDir, "page-a.md"),
		`---
title: Banana Guide
description: Everything about bananas
---

Bananas are a tropical fruit. This intro mentions orchard but lives before any heading.

## Bananas

Bananas are a tropical fruit. This banana guide covers banana varieties,
banana nutrition, and banana recipes. Bananas are rich in potassium. Call
\`banana_id\` to identify a bunch.

### Varieties

Cavendish bananas are the most common variety sold worldwide.

## Setup

Use \`set_gpio_state(pin, "high")\` or \`setGpioState\` to drive a pin high.
`,
	);

	writeFileSync(
		join(fixtureDir, "sub", "page-b.md"),
		`---
title: Apple Guide
description: Everything about apples
---

Apples are a temperate fruit.

## Apples

This guide covers apple varieties and apple pie recipes. Have you ever seen a
banana growing on an apple tree? No - apples and bananas need different
climates entirely.

## Setup

A second, unrelated setup section (only one heading here).
`,
	);

	writeFileSync(
		join(fixtureDir, "_index.md"),
		`---
title: Fruit Docs
description: Fruit documentation index
---

Welcome to the fruit documentation. See the guides for apples and bananas.
`,
	);

	writeFileSync(
		join(fixtureDir, "unicode.md"),
		`---
title: Unicode Guide
---

This page documents the 温度 sensor and über calibration details.

## 温度 sensor

The 温度 sensor pairs with the über mode for warm rooms.
`,
	);

	writeFileSync(
		join(fixtureDir, "linkfarm.md"),
		`---
title: Link Farm
---

Body.

## Real content

The cantaloupe section has real, searchable prose.

## Related

- [banana guide](/page-a/)
- [unrelatedlinktarget](/nowhere/)
`,
	);

	writeFileSync(
		join(fixtureDir, "dupes.md"),
		`---
title: Duplicate headings
---

## Setup

First setup.

## Setup

Second setup.

## Setup

Third setup.
`,
	);

	writeFileSync(
		join(fixtureDir, "long.md"),
		`---
title: Long page
---

## Long section

${LONG}
`,
	);

	const outDir = mkdtempSync(join(tmpdir(), "dsdk-docs-index-"));
	indexPath = join(outDir, "docs-index.sqlite");

	const proc = Bun.spawnSync([
		"bun",
		"run",
		SCRIPT_PATH,
		fixtureDir,
		indexPath,
	]);
	if (proc.exitCode !== 0) {
		throw new Error(
			`indexer failed (exit ${proc.exitCode}): ${proc.stderr.toString()}`,
		);
	}
});

afterAll(() => {
	resetDocsSearchCache();
	rmSync(fixtureDir, { recursive: true, force: true });
	rmSync(join(indexPath, ".."), { recursive: true, force: true });
});

describe("build-docs-index: page and section indexing", () => {
	test("intro keeps the page title; punctuation-only headings get a stable fallback anchor", () => {
		const sections = splitSections(
			"Intro paragraph.\n\n## !!!\n\nSymbols heading body.\n",
			"Test Page",
		);
		expect(sections[0]).toMatchObject({
			heading: "Test Page",
			anchor: "",
			level: 1,
		});
		expect(sections[1]).toMatchObject({
			heading: "!!!",
			anchor: "section-1",
			level: 2,
		});
	});

	test("indexes every page and counts sections", () => {
		const db = new Database(indexPath, { readonly: true });
		const meta = db
			.query("SELECT doc_count, section_count FROM meta")
			.get() as {
			doc_count: number;
			section_count: number;
		};
		expect(meta.doc_count).toBe(7);
		// Every page contributes its intro chunk (except when the page opens
		// directly with a heading) plus one chunk per h2/h3:
		// page-a 4 + page-b 3 + index 1 + unicode 2 + linkfarm 3 + dupes 3 +
		// long 1.
		expect(meta.section_count).toBe(17);
		db.close();
	});

	test("path mapping: dir/page.md -> /dir/page/, _index.md -> /", () => {
		const db = new Database(indexPath, { readonly: true });
		const paths = (
			db.query("SELECT path FROM pages ORDER BY path").all() as {
				path: string;
			}[]
		).map((r) => r.path);
		expect(paths).toEqual([
			"/",
			"/dupes/",
			"/linkfarm/",
			"/long/",
			"/page-a/",
			"/sub/page-b/",
			"/unicode/",
		]);
		db.close();
	});

	test("chunks a page into its intro plus one chunk per h2/h3 with github-slugger anchors", () => {
		const db = new Database(indexPath, { readonly: true });
		const rows = db
			.query(
				"SELECT heading, anchor, level FROM docs WHERE path = ?1 ORDER BY position",
			)
			.all("/page-a/") as { heading: string; anchor: string; level: number }[];
		expect(rows).toEqual([
			{ heading: "Banana Guide", anchor: "", level: 1 },
			{ heading: "Bananas", anchor: "bananas", level: 2 },
			{ heading: "Varieties", anchor: "varieties", level: 3 },
			{ heading: "Setup", anchor: "setup", level: 2 },
		]);
		db.close();
	});

	test("duplicate headings get github-slugger -1/-2 suffixes", () => {
		const db = new Database(indexPath, { readonly: true });
		const anchors = (
			db
				.query("SELECT anchor FROM docs WHERE path = ?1 ORDER BY position")
				.all("/dupes/") as { anchor: string }[]
		).map((r) => r.anchor);
		expect(anchors).toEqual(["setup", "setup-1", "setup-2"]);
		db.close();
	});

	test("intro chunks use the page title as heading and an empty anchor", () => {
		const db = new Database(indexPath, { readonly: true });
		const rows = db
			.query("SELECT heading, anchor FROM docs WHERE path = ?1")
			.all("/") as { heading: string; anchor: string }[];
		expect(rows).toEqual([{ heading: "Fruit Docs", anchor: "" }]);
		const pageA = db
			.query(
				"SELECT heading, anchor FROM docs WHERE path = ?1 ORDER BY position",
			)
			.all("/page-a/") as { heading: string; anchor: string }[];
		expect(pageA[0]).toEqual({ heading: "Banana Guide", anchor: "" });
		db.close();
	});

	test("title is carried through from frontmatter", () => {
		const db = new Database(indexPath, { readonly: true });
		const row = db
			.query("SELECT title FROM pages WHERE path = ?1")
			.get("/page-a/") as { title: string };
		expect(row.title).toBe("Banana Guide");
		db.close();
	});

	test("link-farm sections stay readable but are not searchable", () => {
		const db = new Database(indexPath, { readonly: true });
		const stored = db
			.query("SELECT anchor FROM docs WHERE path = ?1 ORDER BY position")
			.all("/linkfarm/") as { anchor: string }[];
		expect(stored).toEqual([
			{ anchor: "" },
			{ anchor: "real-content" },
			{ anchor: "related" },
		]);

		const hits = searchDocs("unrelatedlinktarget", indexPath);
		expect(hits.success).toBe(true);
		if (hits.success) {
			expect(hits.result.matches.some((m) => m.path === "/linkfarm/")).toBe(
				false,
			);
		}
		db.close();
	});
});

describe("devicesdk_docs_search (searchDocs) against the fixture index", () => {
	test("BM25 ranks the banana-focused section first for a banana query", () => {
		const result = searchDocs("banana", indexPath);
		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.result.matches.length).toBeGreaterThan(0);
		expect(result.result.matches[0].path).toBe("/page-a/");
		expect(result.result.matches[0].anchor).toBe("bananas");
	});

	test("returns path, anchor, section heading, URL, snippet and score", () => {
		const result = searchDocs("cavendish", indexPath);
		expect(result.success).toBe(true);
		if (!result.success) return;
		const first = result.result.matches[0];
		expect(first.path).toBe("/page-a/");
		expect(first.anchor).toBe("varieties");
		expect(first.heading).toBe("Varieties");
		expect(first.url).toBe("https://docs.devicesdk.com/page-a/#varieties");
		expect(typeof first.snippet).toBe("string");
		expect(first.snippet.length).toBeGreaterThan(0);
		expect(typeof first.score).toBe("number");
	});

	test("identifier forms are interchangeable: snake_case and camelCase", () => {
		for (const query of ["set_gpio_state", "setGpioState", "set gpio state"]) {
			const result = searchDocs(query, indexPath);
			expect(result.success).toBe(true);
			if (!result.success) continue;
			expect({
				query,
				paths: result.result.matches.map((m) => `${m.path}#${m.anchor}`),
			}).toEqual({
				query,
				paths: expect.arrayContaining(["/page-a/#setup"]),
			});
		}
	});

	test("limit defaults to 8 and is clamped to 1-20; offset paginates", () => {
		const all = searchDocs("banana", indexPath);
		expect(all.success).toBe(true);
		if (!all.success) return;
		expect(all.result.limit).toBe(8);

		const one = searchDocs("banana", indexPath, { limit: 1 });
		expect(one.success).toBe(true);
		if (!one.success) return;
		expect(one.result.matches).toHaveLength(1);
		expect(one.result.total).toBeGreaterThan(1);

		const page2 = searchDocs("banana", indexPath, { limit: 1, offset: 1 });
		expect(page2.success).toBe(true);
		if (!page2.success) return;
		expect(page2.result.matches).toHaveLength(1);
		expect(page2.result.matches[0].url).not.toBe(one.result.matches[0].url);

		const clamped = searchDocs("banana", indexPath, { limit: 999 });
		expect(clamped.success).toBe(true);
		if (clamped.success) expect(clamped.result.limit).toBe(20);
	});

	test("Unicode terms (CJK and accented) are tokenized and find matches", () => {
		const cjk = searchDocs("温度", indexPath);
		expect(cjk.success).toBe(true);
		if (!cjk.success) return;
		expect(cjk.result.matches.some((m) => m.path === "/unicode/")).toBe(true);

		const accented = searchDocs("über", indexPath);
		expect(accented.success).toBe(true);
		if (!accented.success) return;
		expect(accented.result.matches.some((m) => m.path === "/unicode/")).toBe(
			true,
		);
	});

	test("a query full of FTS5 operator syntax never throws - result set or empty", () => {
		expect(() =>
			searchDocs('AND ( * NEAR "unterminated', indexPath),
		).not.toThrow();
		const result = searchDocs('AND ( * NEAR "unterminated', indexPath);
		expect(result.success).toBe(true);
		if (result.success) {
			expect(Array.isArray(result.result.matches)).toBe(true);
		}
	});

	test("empty query is a structured failure, not a throw", () => {
		const result = searchDocs("   ", indexPath);
		expect(result.success).toBe(false);
		if (!result.success) expect(result.code).toBe("missing_query");
	});

	test("oversized query is rejected as invalid, not as zero results", () => {
		const result = searchDocs("x".repeat(MAX_QUERY_CHARS + 1), indexPath);
		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.code).toBe("query_too_long");
			expect(result.hint).toContain(String(MAX_QUERY_CHARS));
		}
	});

	test("a query with many boundable terms still succeeds", () => {
		// MAX_QUERY_TERMS bounds the MATCH expression; extra terms are dropped
		// rather than turning into a syntax/size failure.
		const query = Array.from({ length: 20 }, (_, i) => `term${i}`).join(" ");
		const result = searchDocs(query, indexPath);
		expect(result.success).toBe(true);
	});

	test("punctuation-only query is invalid, not a docs gap", () => {
		const result = searchDocs("!!! ??? ...", indexPath);
		expect(result.success).toBe(false);
		if (!result.success) expect(result.code).toBe("invalid_query");
	});
});

describe("devicesdk_docs_read against the fixture index", () => {
	test("reads a whole page as original markdown", () => {
		const result = readDoc("/page-a/", indexPath);
		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.result.title).toBe("Banana Guide");
		expect(result.result.anchor).toBeNull();
		expect(result.result.markdown).toContain("Bananas are a tropical fruit.");
		expect(result.result.markdown).not.toContain("title: Banana Guide");
		expect(result.result.truncated).toBe(false);
	});

	test("reads one section by anchor, with a #anchor URL", () => {
		const result = readDoc("page-a", indexPath, "setup");
		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.result.anchor).toBe("setup");
		expect(result.result.heading).toBe("Setup");
		expect(result.result.url).toBe("https://docs.devicesdk.com/page-a/#setup");
		expect(result.result.markdown.startsWith("## Setup")).toBe(true);
		expect(result.result.markdown).toContain("set_gpio_state");
	});

	test("truncates oversized output with a notice", () => {
		const result = readDoc("/long/", indexPath, "long-section");
		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.result.truncated).toBe(true);
		expect(result.result.characters).toBeGreaterThan(MAX_READ_CHARS);
		expect(result.result.markdown.length).toBeLessThanOrEqual(
			MAX_READ_CHARS + 200,
		);
		expect(result.result.notice).toContain("truncated");
	});

	test("unknown path -> not_found with actionable suggestions", () => {
		const result = readDoc("/pag-a/", indexPath);
		expect(result.success).toBe(false);
		if (result.success) return;
		expect(result.code).toBe("not_found");
		expect(result.hint.length).toBeGreaterThan(0);
		expect(result.suggestions?.some((s) => s.path === "/page-a/")).toBe(true);
	});

	test("unknown anchor -> anchor_not_found with section suggestions", () => {
		const result = readDoc("/page-a/", indexPath, "set-up");
		expect(result.success).toBe(false);
		if (result.success) return;
		expect(result.code).toBe("anchor_not_found");
		expect(result.suggestions?.some((s) => s.anchor === "setup")).toBe(true);
	});

	test("missing index -> docs_index_missing (both tools)", () => {
		const missing = join(fixtureDir, "does-not-exist.sqlite");
		const search = searchDocs("banana", missing);
		expect(search.success).toBe(false);
		if (!search.success) expect(search.code).toBe("docs_index_missing");

		const read = readDoc("/page-a/", missing);
		expect(read.success).toBe(false);
		if (!read.success) expect(read.code).toBe("docs_index_missing");
	});

	test("corrupt/incomplete index -> actionable error, never a throw or stack", () => {
		const corrupt = join(fixtureDir, "corrupt.sqlite");
		const empty = new Database(corrupt, { create: true });
		empty.exec("CREATE TABLE unrelated (x TEXT)");
		empty.close();
		resetDocsSearchCache();

		const search = searchDocs("banana", corrupt);
		expect(search.success).toBe(false);
		if (!search.success) {
			expect(search.code).toBe("docs_index_invalid");
			expect(search.hint.length).toBeGreaterThan(0);
			expect(search.error).not.toContain("SQLite");
		}

		const read = readDoc("/page-a/", corrupt);
		expect(read.success).toBe(false);
		if (!read.success) {
			expect(read.code).toBe("docs_index_invalid");
			expect(read.hint.length).toBeGreaterThan(0);
		}

		expect(getDocsIndexMap(corrupt)).toBeNull();
		resetDocsSearchCache();
	});
});

describe("devicesdk://docs/index map", () => {
	test("lists every page (even intro-only ones) with its anchored sections", () => {
		const map = getDocsIndexMap(indexPath);
		expect(map).not.toBeNull();
		if (!map) return;
		expect(map.pages["/"]).toEqual({ title: "Fruit Docs", sections: [] });
		expect(map.pages["/page-a/"]?.title).toBe("Banana Guide");
		expect(map.pages["/page-a/"]?.sections.map((s) => s.anchor)).toEqual([
			"bananas",
			"varieties",
			"setup",
		]);
	});

	test("missing index -> null", () => {
		expect(getDocsIndexMap(join(fixtureDir, "nope.sqlite"))).toBeNull();
	});
});

describe("zero-result query accounting", () => {
	test("normalizes control characters, whitespace, case and truncates to 80", () => {
		expect(normalizeQueryForLog("  How\tto\nDeploy   a Script ")).toBe(
			"how to deploy a script",
		);
		expect(normalizeQueryForLog("x".repeat(120))).toHaveLength(80);
	});

	test("counts every zero-result query but rate-limits the log line", () => {
		resetZeroResultStats();
		const lines: Array<{ message: string; context: Record<string, unknown> }> =
			[];
		const sink = (message: string, context: Record<string, unknown>) => {
			lines.push({ message, context });
		};
		recordZeroResultQuery("No Such Thing", sink, 1_000);
		recordZeroResultQuery("no   such thing", sink, 2_000);

		expect(lines).toHaveLength(1);
		expect(lines[0].message).toBe("docs_search_zero_results");
		expect(lines[0].context).toEqual({ query: "no such thing", count: 1 });

		// After the 5 minute window another line is allowed, with the total count.
		recordZeroResultQuery("no such thing", sink, 1_000 + 5 * 60 * 1000);
		expect(lines).toHaveLength(2);
		expect(lines[1].context).toEqual({ query: "no such thing", count: 3 });
		resetZeroResultStats();
	});

	test("enforces a global log-line ceiling per window", () => {
		resetZeroResultStats();
		const lines: string[] = [];
		const sink = (message: string) => {
			lines.push(message);
		};
		for (let i = 0; i < ZERO_RESULT_MAX_LINES_PER_WINDOW + 5; i++) {
			recordZeroResultQuery(`missing topic ${i}`, sink, 1_000);
		}
		expect(lines).toHaveLength(ZERO_RESULT_MAX_LINES_PER_WINDOW);

		// The window rolls over, so logging resumes but is still capped.
		recordZeroResultQuery("missing topic later", sink, 1_000 + 5 * 60 * 1000);
		expect(lines).toHaveLength(ZERO_RESULT_MAX_LINES_PER_WINDOW + 1);
		resetZeroResultStats();
	});
});
