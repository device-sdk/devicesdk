import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	resolveRoutePath,
	splitFrontmatter,
	splitSections,
} from "../../scripts/build-docs-index";
import { TOOL_SCOPES } from "../../src/mcp/catalog";

// The docs link only to things that exist, and mention everything that a user
// can set or call. The examples are checked in packages/cli/src/docs-examples.test.ts.

const REPO = fileURLToPath(new URL("../../../../", import.meta.url));
const DOCS_DIR = join(REPO, "apps/docs/src/content/docs");
/** Routes that apps/docs builds from code. */
const GENERATED = ["/llms.txt", "/llms-full.txt"];
/** Settings of tests and of the image, not of users. */
const INTERNAL_ENV = ["MIGRATIONS_DIR", "PUBLIC_DIR", "DOCS_INDEX_PATH"];

interface Page {
	file: string;
	/** Markdown without code blocks. */
	prose: string;
	anchors: Set<string>;
	description: string | undefined;
}

function walk(dir: string, extension: RegExp): string[] {
	return readdirSync(dir, { recursive: true })
		.map(String)
		.filter((f) => extension.test(f) && !/node_modules|dist\//.test(f));
}

const pages = new Map<string, Page>();
let allText = "";
for (const file of walk(DOCS_DIR, /\.md$/)) {
	const raw = readFileSync(join(DOCS_DIR, file), "utf8");
	const { fm, body } = splitFrontmatter(raw);
	allText += raw;
	pages.set(resolveRoutePath(file, fm), {
		file,
		prose: body.replace(/^\s*```[\s\S]*?^\s*```/gm, ""),
		anchors: new Set(splitSections(body, "").map((s) => s.anchor)),
		description: /^description: *(.+)$/m.exec(raw)?.[1],
	});
}

/** The problem with a link into the docs, or null. */
function brokenLink(target: string): string | null {
	const [path, anchor] = target.split("#");
	if (GENERATED.includes(path)) return null;
	const page = pages.get(path);
	if (!page) return "no such page";
	return anchor && !page.anchors.has(anchor) ? "no such heading" : null;
}

describe("docs consistency", () => {
	test("links go to pages, headings and files that exist", () => {
		expect(pages.size).toBeGreaterThan(100);
		const problems: string[] = [];
		for (const [route, page] of pages) {
			for (const [, link] of page.prose.matchAll(/\]\(([^)\s]+)\)/g)) {
				const github =
					/^https:\/\/github\.com\/device-sdk\/devicesdk\/(?:blob|tree)\/main\/([^#]+)/.exec(
						link,
					);
				if (github && !existsSync(join(REPO, github[1]))) {
					problems.push(`${page.file}: ${link}: no such file`);
				}
				if (/^(https?|mailto):/.test(link)) continue;
				const target = link.startsWith("#") ? route + link : link;
				const problem = brokenLink(target);
				if (problem) problems.push(`${page.file}: ${link}: ${problem}`);
			}
		}
		expect(problems).toEqual([]);
	});

	test("links from the code to the docs work", () => {
		const problems: string[] = [];
		for (const dir of [
			"apps/server/src",
			"apps/dashboard/src",
			"apps/website/src",
			"packages/cli/src",
			"packages/core/src",
			"plugins",
			"integrations/home-assistant",
			"examples",
		]) {
			for (const file of walk(join(REPO, dir), /\.(ts|vue|md|json|py)$/)) {
				const text = readFileSync(join(REPO, dir, file), "utf8");
				for (const [, link] of text.matchAll(
					/https:\/\/docs\.devicesdk\.com(\/[\w/.#-]*)/g,
				)) {
					const [path, hash] = link.replace(/\.$/, "").split("#");
					const page = path.replace(/index\.md$/, "");
					const target = `${/(\/|\.txt)$/.test(page) ? page : `${page}/`}${hash ? `#${hash}` : ""}`;
					const problem = brokenLink(target);
					if (problem) problems.push(`${dir}/${file}: ${link}: ${problem}`);
				}
			}
		}
		expect([...new Set(problems)]).toEqual([]);
	});

	test("every page says in one line what it covers", () => {
		const problems = [...pages.values()]
			.filter((page) => (page.description ?? "").length < 40)
			.map((page) => page.file);
		expect(problems).toEqual([]);
	});

	test("section index pages list all their pages", () => {
		const problems: string[] = [];
		for (const route of pages.keys()) {
			const section = /^(\/[^/]+\/)[^/]+\/$/.exec(route)?.[1];
			const index = section && pages.get(section);
			if (index && !index.prose.includes(`](${route}`)) problems.push(route);
		}
		expect(problems).toEqual([]);
	});

	test("settings and MCP tools are documented", () => {
		const config = readFileSync(
			join(REPO, "apps/server/src/config.ts"),
			"utf8",
		);
		const env = [...config.matchAll(/\benv\.([A-Z][A-Z0-9_]{3,})/g)].map(
			(m) => m[1],
		);
		expect(env.length).toBeGreaterThan(30);
		const missing = [...new Set([...env, ...Object.keys(TOOL_SCOPES)])].filter(
			(name) => !INTERNAL_ENV.includes(name) && !allText.includes(name),
		);
		expect(missing).toEqual([]);
	});

	test("uses no syntax that the site does not render", () => {
		const problems = [...pages.values()]
			.filter((page) => /^:::|\u2014/m.test(page.prose))
			.map((page) => page.file);
		expect(problems).toEqual([]);
	});
});
