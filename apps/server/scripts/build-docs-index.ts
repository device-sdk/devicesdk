#!/usr/bin/env bun
import { Database } from "bun:sqlite";
import {
	type Dirent,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { dirname, extname, join, parse, resolve } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * Builds a SQLite FTS5 full-text index of apps/docs/src/content/docs/**\/*.{md,mdx}
 * at build time. The index is shipped inside the Docker image and queried
 * locally (BM25, no network call) by devicesdk_docs_search / devicesdk_docs_read -
 * so docs search works offline and always matches the docs the running server
 * version shipped with, even if the live docs.devicesdk.com site has since
 * moved on.
 *
 * The index is chunked by section (one row per page intro plus one row per h2
 * and h3 heading) instead of one row per page, so a search result points at the
 * exact heading that answers the question, not just the page. Each row stores
 * the original section markdown (`raw`) so devicesdk_docs_read can return it
 * without touching the filesystem at request time, and the anchor is generated
 * with github-slugger - the same library Astro's markdown pipeline uses - so
 * `path#anchor` links match the live site exactly.
 *
 * Path-to-URL mapping mirrors the new docs app (Astro/Nimbus) where the
 * filesystem under src/content/docs is mounted at the root of
 * https://docs.devicesdk.com/. Keep the two in sync if either changes -
 * a mismatch here means the index ships URLs that don't match the live site.
 *
 * Frontmatter parsing is a minimal hand-rolled YAML subset (no gray-matter/js-yaml
 * dependency in apps/server - Bun-only deps stay minimal here): simple
 * `key: value` scalars, optionally single/double-quoted, plus `>-` folded
 * multi-line scalars and a nested `build:` map for the `render: never` skip
 * flag. This covers every frontmatter shape actually used in the migrated
 * docs content as of this writing; anything fancier is intentionally ignored
 * rather than mis-parsed.
 */
import Slugger from "github-slugger";

/** apps/server/scripts/ -> apps/docs/src/content/docs (three levels up, then apps/docs/...). */
function defaultInputDir(): string {
	return fileURLToPath(
		new URL("../../../apps/docs/src/content/docs", import.meta.url),
	);
}

/** apps/server/scripts/ -> apps/server/dist/docs-index.sqlite (one level up). */
function defaultOutputPath(): string {
	return fileURLToPath(new URL("../dist/docs-index.sqlite", import.meta.url));
}

const inputDir = process.argv[2]
	? resolve(process.cwd(), process.argv[2])
	: defaultInputDir();
const outputPath = process.argv[3]
	? resolve(process.cwd(), process.argv[3])
	: defaultOutputPath();

/** Docs pages are `.md` today; `.mdx` is accepted so the index doesn't silently skip a page. */
const DOC_EXTENSIONS = new Set([".md", ".mdx"]);

function walkMarkdownFiles(dir: string): string[] {
	const results: string[] = [];
	let entries: Dirent[];
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch (err) {
		console.error(
			`Cannot read docs directory ${dir}: ${(err as Error).message}`,
		);
		return results;
	}
	for (const entry of entries) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
			results.push(...walkMarkdownFiles(full));
		} else if (entry.isFile() && DOC_EXTENSIONS.has(extname(entry.name))) {
			results.push(full);
		}
	}
	return results;
}

interface Frontmatter {
	title?: string;
	description?: string;
	url?: string;
	slug?: string;
	draft?: boolean;
	buildRenderNever?: boolean;
}

function unquote(value: string): string {
	const trimmed = value.trim();
	if (
		trimmed.length >= 2 &&
		((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
			(trimmed.startsWith("'") && trimmed.endsWith("'")))
	) {
		return trimmed.slice(1, -1);
	}
	return trimmed;
}

/**
 * Splits `raw` into { frontmatter, body }. Returns body === raw unchanged if
 * there is no well-formed leading `---` frontmatter block.
 */
function splitFrontmatter(raw: string): { fm: Frontmatter; body: string } {
	const fm: Frontmatter = {};
	if (!raw.startsWith("---")) return { fm, body: raw };

	const lines = raw.split("\n");
	if (lines[0].trim() !== "---") return { fm, body: raw };

	let end = -1;
	for (let i = 1; i < lines.length; i++) {
		if (lines[i].trim() === "---") {
			end = i;
			break;
		}
	}
	if (end === -1) return { fm, body: raw };

	const fmLines = lines.slice(1, end);
	const body = lines.slice(end + 1).join("\n");

	let i = 0;
	let inBuildBlock = false;
	while (i < fmLines.length) {
		const line = fmLines[i];
		const topLevelMatch = /^([A-Za-z_][A-Za-z0-9_]*):(.*)$/.exec(line);

		if (!topLevelMatch) {
			// Indented line: either a `build:` submap entry or a list item under a
			// key we don't care about (e.g. `aliases:`) - only act on it while
			// inside a recognized submap.
			if (inBuildBlock) {
				const nested = /^\s+([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
				if (
					nested &&
					nested[1] === "render" &&
					unquote(nested[2]) === "never"
				) {
					fm.buildRenderNever = true;
				}
			}
			i++;
			continue;
		}

		inBuildBlock = false;
		const key = topLevelMatch[1];
		const rest = topLevelMatch[2].trim();

		if (key === "build" && rest === "") {
			inBuildBlock = true;
			i++;
			continue;
		}

		if (
			(key === "description" || key === "title") &&
			(rest === ">-" || rest === ">")
		) {
			// Folded block scalar: consecutive indented lines join with spaces,
			// trailing blank line (chomped by `-`) is dropped.
			const parts: string[] = [];
			let j = i + 1;
			while (j < fmLines.length && /^\s+\S/.test(fmLines[j])) {
				parts.push(fmLines[j].trim());
				j++;
			}
			const value = parts.join(" ");
			if (key === "description") fm.description = value;
			else fm.title = value;
			i = j;
			continue;
		}

		if (key === "draft") {
			fm.draft = unquote(rest) === "true";
		} else if (key === "title") {
			fm.title = unquote(rest);
		} else if (key === "description") {
			fm.description = unquote(rest);
		} else if (key === "url") {
			fm.url = unquote(rest);
		} else if (key === "slug") {
			fm.slug = unquote(rest);
		}
		i++;
	}

	return { fm, body };
}

/** Mirrors build-content.ts's shouldSkipPage (draft + build.render==="never"). */
function shouldSkipPage(fm: Frontmatter): boolean {
	return fm.draft === true || fm.buildRenderNever === true;
}

/** Mirrors the new docs app: src/content/docs/* maps to the root of docs.devicesdk.com. */
function routePathFromRel(relPath: string): string {
	const parsed = parse(relPath);
	const dir = parsed.dir ? parsed.dir.replace(/\\/g, "/") : "";
	const name = parsed.name;
	if (name === "_index" || name === "index") {
		if (!dir) return "/";
		return `/${dir}/`.replace(/\/+/g, "/");
	}
	if (!dir) return `/${name}/`.replace(/\/+/g, "/");
	return `/${dir}/${name}/`.replace(/\/+/g, "/");
}

function normalizeRoutePath(value: string): string {
	let p = value.trim();
	if (!p.startsWith("/")) p = `/${p}`;
	if (!p.endsWith("/")) p = `${p}/`;
	return p.replace(/\/+/g, "/");
}

/**
 * Mirrors build-content.ts's resolveRoutePath: url > slug > filename. The
 * frontmatter here is build-time, repo-trusted content, so `url:` values are
 * not sanitized against path traversal ("../"); the docs repo itself is
 * reviewed like any other source. Keep that property in mind if this script
 * ever starts consuming untrusted input.
 */
function resolveRoutePath(relPath: string, fm: Frontmatter): string {
	if (fm.url) return normalizeRoutePath(fm.url);
	if (fm.slug) {
		const parsed = parse(relPath);
		const dir = parsed.dir ? parsed.dir.replace(/\\/g, "/") : "";
		const safeSlug = fm.slug.replace(/^\/+|\/+$/g, "").replace(/\/+/g, "-");
		const sluggedRel = dir ? `${dir}/${safeSlug}.md` : `${safeSlug}.md`;
		return routePathFromRel(sluggedRel);
	}
	return routePathFromRel(relPath);
}

/**
 * Strips markdown syntax down to plain text for FTS indexing: fenced code
 * markers (keeping the code itself), inline code backticks, links/images
 * (keeping the visible text), heading hashes, emphasis markers, blockquote
 * markers, and horizontal rules.
 *
 * Emphasis underscores are only removed at word boundaries (`_like this_`)
 * so identifiers such as `device_id` or `set_gpio_state` survive untouched -
 * the FTS tokenizer treats `_` as a token character, and mangling snake_case
 * here would make those identifiers unsearchable.
 */
function stripMarkdown(content: string): string {
	return content
		.replace(/^```[^\n]*\n/gm, "")
		.replace(/^```$/gm, "")
		.replace(/`([^`]+)`/g, "$1")
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/^#{1,6}\s+/gm, "")
		.replace(/\*\*([^*]+)\*\*/g, "$1")
		.replace(/__([^_]+)__/g, "$1")
		.replace(/\*([^*]+)\*/g, "$1")
		.replace(/(^|\s)_([^_\n]+)_(?=\s|$)/gm, "$1$2")
		.replace(/^>\s?/gm, "")
		.replace(/^(?:---+|\*\*\*+)$/gm, "")
		.replace(/[ \t]+/g, " ")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

/** Plain-text display form of a heading's inline markdown (links, code, emphasis). */
function headingText(rawHeading: string): string {
	return rawHeading
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/`([^`]+)`/g, "$1")
		.replace(/\*\*([^*]+)\*\*/g, "$1")
		.replace(/__([^_]+)__/g, "$1")
		.replace(/\*([^*]+)\*/g, "$1")
		.replace(/(^|\s)_([^_\n]+)_(?=\s|$)/gm, "$1$2")
		.replace(/<[^>]+>/g, "")
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/\s+/g, " ")
		.trim();
}

function capFirst(value: string): string {
	return value.length === 0 ? value : value[0].toUpperCase() + value.slice(1);
}

/**
 * Identifiers worth indexing separately from prose: snake_case (device_id,
 * set_gpio_state), camelCase (setGpioState, emitState), dotted paths
 * (this.env.DEVICE, device.kv) and ALL_CAPS constants from code spans and
 * inline text. Each identifier is indexed whole (the unicode61 `_` tokenchar
 * keeps snake_case intact) plus as space-separated lowercase parts, so a
 * natural-language query like "set gpio state" still finds the section that
 * only contains `set_gpio_state`.
 */
function extractIdentifiers(raw: string): string {
	const identifiers = new Set<string>();
	const MAX_IDENTIFIERS = 400;

	const add = (value: string) => {
		const trimmed = value.trim();
		if (!trimmed) return;
		// Bound the column: sections are small, but a pathological section must
		// not bloat the index.
		if (identifiers.size >= MAX_IDENTIFIERS) return;
		identifiers.add(trimmed);
		const parts = trimmed
			.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
			.replace(/[._]/g, " ")
			.split(/\s+/)
			.filter(Boolean)
			.map((p) => p.toLowerCase());
		if (parts.length > 1) {
			// Cross-normalise so an identifier is reachable in every form an
			// agent might type it: `set_gpio_state`, `setGpioState`, "set gpio
			// state". The same token is indexed whole by the `_` tokenchar.
			const camel = parts[0] + parts.slice(1).map(capFirst).join("");
			for (const variant of [parts.join(" "), parts.join("_"), camel]) {
				if (identifiers.size >= MAX_IDENTIFIERS) break;
				identifiers.add(variant);
			}
		}
	};

	// Inline code spans are the highest-signal source.
	for (const match of raw.matchAll(/`([^`\n]+)`/g)) {
		for (const token of match[1].split(/[^A-Za-z0-9_.]+/)) add(token);
	}

	// Fenced code blocks: index command/method names used in examples.
	for (const match of raw.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) {
		for (const token of match[1].split(/[^A-Za-z0-9_.]+/)) add(token);
	}

	// Identifiers in prose (not just code spans).
	for (const match of raw.matchAll(
		/\b[A-Za-z][A-Za-z0-9]*(?:(?:_[A-Za-z0-9]+)+|(?:\.[A-Za-z_][A-Za-z0-9_]*)+|[A-Z][A-Za-z0-9]*)\b/g,
	)) {
		const token = match[0];
		if (
			token.includes("_") ||
			token.includes(".") ||
			/[a-z][A-Z]/.test(token)
		) {
			add(token);
		}
	}

	return [...identifiers].join(" ");
}

const LOW_VALUE_HEADINGS = new Set([
	"related",
	"see also",
	"related resources",
	"related commands",
]);

/** Navigation/link-farm sections: stored for docs_read, kept out of search. */
function isLowValueSection(heading: string): boolean {
	return LOW_VALUE_HEADINGS.has(
		heading.toLowerCase().replace(/\s+/g, " ").trim(),
	);
}

interface Section {
	heading: string;
	anchor: string;
	level: number;
	/** Original markdown for this chunk (heading line included, intro excluded). */
	raw: string;
}

interface HeadingLine {
	lineIndex: number;
	level: number;
	text: string;
	anchor: string;
}

const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE_RE = /^\s*(```|~~~)/;

/**
 * Splits a page body into non-overlapping sections:
 *  - one chunk per h2/h3, running until the next h1/h2/h3. h4-h6 stay inside
 *    the enclosing chunk;
 *  - the intro text before the first h1/h2/h3 is an anchorless chunk with the
 *    page title as its heading, so definitions in the opening paragraphs stay
 *    searchable even when the page has sections.
 *
 * Anchors are generated for *every* heading in document order with a single
 * github-slugger instance, exactly like Astro's rehype heading-id pass - so a
 * duplicate "## Setup" gets `setup-1` and an h4 heading can consume a slug
 * that would otherwise belong to a later h2. A heading whose slug is empty
 * (symbols/emoji only) gets a stable `section-N` fallback instead of sharing
 * the intro's empty anchor.
 */
function splitSections(body: string, pageTitle: string): Section[] {
	const lines = body.split("\n");
	const slugger = new Slugger();
	const headings: HeadingLine[] = [];
	let inFence = false;
	let fenceMarker = "";

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const fence = FENCE_RE.exec(line);
		if (fence) {
			if (!inFence) {
				inFence = true;
				fenceMarker = fence[1];
			} else if (fence[1] === fenceMarker) {
				inFence = false;
			}
			continue;
		}
		if (inFence) continue;

		const match = HEADING_RE.exec(line);
		if (!match) continue;
		const level = match[1].length;
		const text = headingText(match[2]);
		// Generate slugs for every level so duplicate-numbering matches Astro,
		// but only h2/h3 become chunks.
		let anchor = slugger.slug(text);
		if (level >= 1 && level <= 3) {
			// Anchor "" is reserved for the page intro; an empty slug would make
			// docs_read's anchor lookup ambiguous and produce a useless URL.
			if (anchor.trim() === "") anchor = `section-${headings.length + 1}`;
			headings.push({ lineIndex: i, level, text, anchor });
		}
	}

	const sections: Section[] = [];
	const firstBoundary =
		headings.length > 0 ? headings[0].lineIndex : lines.length;
	const introRaw = lines.slice(0, firstBoundary).join("\n").trim();
	if (
		stripMarkdown(introRaw).length > 0 ||
		extractIdentifiers(introRaw).length > 0
	) {
		sections.push({
			heading: pageTitle,
			anchor: "",
			level: 1,
			raw: introRaw,
		});
	}

	for (let h = 0; h < headings.length; h++) {
		const current = headings[h];
		const nextIndex =
			h + 1 < headings.length ? headings[h + 1].lineIndex : lines.length;
		const raw = lines.slice(current.lineIndex, nextIndex).join("\n").trim();
		sections.push({
			heading: current.text,
			anchor: current.anchor,
			level: current.level,
			raw,
		});
	}

	return sections;
}

function main(): void {
	if (!existsSync(inputDir)) {
		console.error(`Docs directory not found: ${inputDir}`);
		process.exit(1);
	}

	if (existsSync(outputPath)) rmSync(outputPath);
	mkdirSync(dirname(outputPath), { recursive: true });

	const db = new Database(outputPath, { create: true });
	// `tokenchars '_'` keeps snake_case identifiers as single tokens instead of
	// splitting `device_id` into `device` + `id`; porter still stems prose.
	db.exec(
		"CREATE VIRTUAL TABLE docs_fts USING fts5(title, heading, content, identifiers, tokenize='porter unicode61 tokenchars ''_''')",
	);
	db.exec(`
		CREATE TABLE docs (
			id INTEGER PRIMARY KEY,
			path TEXT NOT NULL,
			title TEXT NOT NULL,
			heading TEXT NOT NULL,
			anchor TEXT NOT NULL,
			level INTEGER NOT NULL,
			position INTEGER NOT NULL,
			raw TEXT NOT NULL
		)
	`);
	db.exec("CREATE INDEX docs_path_idx ON docs(path, position)");
	db.exec(
		"CREATE TABLE pages (path TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL)",
	);
	db.exec(
		"CREATE TABLE meta (built_at INTEGER NOT NULL, doc_count INTEGER NOT NULL, section_count INTEGER NOT NULL)",
	);

	const insertDoc = db.prepare(
		"INSERT INTO docs (id, path, title, heading, anchor, level, position, raw) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
	);
	const insertFts = db.prepare(
		"INSERT INTO docs_fts (rowid, title, heading, content, identifiers) VALUES (?1, ?2, ?3, ?4, ?5)",
	);
	const insertPage = db.prepare(
		"INSERT INTO pages (path, title, body) VALUES (?1, ?2, ?3)",
	);

	const files = walkMarkdownFiles(inputDir).sort();
	let docCount = 0;
	let sectionCount = 0;

	const insertAll = db.transaction(() => {
		for (const abs of files) {
			const relPath = abs.slice(inputDir.length).replace(/^[/\\]/, "");
			const raw = readFileSync(abs, "utf-8");
			const { fm, body } = splitFrontmatter(raw);
			if (shouldSkipPage(fm)) continue;

			const title = fm.title || parse(relPath).name;
			const path = resolveRoutePath(relPath, fm);
			insertPage.run(path, title, body);
			docCount++;

			const sections = splitSections(body, title);
			for (let position = 0; position < sections.length; position++) {
				const section = sections[position];
				const content = stripMarkdown(section.raw);
				const identifiers = extractIdentifiers(section.raw);
				// Skip a heading with no body at all - an empty chunk would only add
				// a heading to the index with nothing to read.
				if (content.length === 0 && identifiers.length === 0) continue;
				sectionCount++;
				const id = insertDoc.run(
					sectionCount,
					path,
					title,
					section.heading,
					section.anchor,
					section.level,
					position,
					section.raw,
				).lastInsertRowid as number;
				// Link-farm sections ("Related", "See also") stay readable but do
				// not pollute search results.
				if (!isLowValueSection(section.heading)) {
					insertFts.run(
						id,
						title,
						section.anchor
							? section.heading
							: `${title} ${fm.description ?? ""}`,
						content,
						identifiers,
					);
				}
			}
		}
	});
	insertAll();

	db.prepare(
		"INSERT INTO meta (built_at, doc_count, section_count) VALUES (?1, ?2, ?3)",
	).run(Date.now(), docCount, sectionCount);
	db.close();

	console.log(
		`indexed ${docCount} pages / ${sectionCount} sections -> ${outputPath}`,
	);
	if (docCount === 0 || sectionCount === 0) {
		console.error(
			"No pages were indexed - refusing to ship an empty docs index.",
		);
		process.exit(1);
	}
}

// Only run as a side effect when executed directly (`bun run scripts/build-docs-index.ts`),
// never when a test imports this module for its exported helpers below - a
// bare import must not rebuild the production index or process.exit().
if (import.meta.main) {
	main();
}

export {
	extractIdentifiers,
	headingText,
	resolveRoutePath,
	shouldSkipPage,
	splitFrontmatter,
	splitSections,
	stripMarkdown,
};
