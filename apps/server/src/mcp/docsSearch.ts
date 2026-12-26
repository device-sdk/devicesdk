import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { logger } from "../foundation/logger";

export interface DocsSearchRow {
	path: string;
	url: string;
	title: string;
	heading: string;
	anchor: string;
	level: number;
	snippet: string;
	/** Positive BM25 relevance (higher is better). */
	score: number;
}

export interface DocsSearchOptions {
	/** 1-20, default 8. */
	limit?: number;
	/** Rows to skip for simple pagination, default 0. */
	offset?: number;
}

export type DocsSearchResult =
	| {
			success: true;
			result: {
				query: string;
				limit: number;
				offset: number;
				total: number;
				matches: DocsSearchRow[];
			};
	  }
	| {
			success: false;
			error: string;
			/** Alias for `error`, matching the `{code,message,hint,...}` envelope. */
			message: string;
			code?: string;
			hint?: string;
			docs?: string;
	  };

export interface DocsSectionRef {
	heading: string;
	anchor: string;
	level: number;
}

export type DocsReadResult =
	| {
			success: true;
			result: {
				path: string;
				url: string;
				title: string;
				anchor: string | null;
				heading: string | null;
				markdown: string;
				characters: number;
				truncated: boolean;
				notice?: string;
			};
	  }
	| {
			success: false;
			error: string;
			message: string;
			code: string;
			hint: string;
			docs?: string;
			suggestions?: Array<{
				path?: string;
				title?: string;
				anchor?: string;
				heading?: string;
			}>;
	  };

export const SITE_URL = "https://docs.devicesdk.com";
export const DEFAULT_SEARCH_LIMIT = 8;
export const MAX_SEARCH_LIMIT = 20;
/** Full-page/section reads are capped so one tool call can't dump a huge doc. */
export const MAX_READ_CHARS = 32_000;
/** A giant free-text query would block the event loop in synchronous SQLite. */
export const MAX_QUERY_CHARS = 256;
/** Only the first N tokens of a query participate in MATCH. */
export const MAX_QUERY_TERMS = 16;
/** Simple pagination guard; offsets beyond this are clamped. */
export const MAX_SEARCH_OFFSET = 10_000;
/** Paths/anchors echoed in errors are client input - keep them short. */
export const MAX_DOC_PARAM_CHARS = 200;

let cachedPath: string | undefined;
let cachedDb: Database | null = null;

/**
 * Lazily opens the read-only docs index, caching the handle for as long as
 * `docsIndexPath` doesn't change. Keyed by path (rather than a bare boolean)
 * so multiple servers in one process - e.g. the e2e test harness, which boots
 * a fresh server with its own DOCS_INDEX_PATH per test file - each get their
 * own handle instead of racing over a single global cache.
 */
export function openDocsIndex(docsIndexPath: string): Database | null {
	if (cachedPath === docsIndexPath) return cachedDb;

	cachedDb?.close();
	cachedPath = docsIndexPath;
	if (!existsSync(docsIndexPath)) {
		cachedDb = null;
		return cachedDb;
	}
	try {
		cachedDb = new Database(docsIndexPath, { readonly: true });
	} catch {
		cachedDb = null;
	}
	return cachedDb;
}

/**
 * Test-only: drops the cached DB handle so a subsequent `searchDocs` call
 * reopens `docsIndexPath` instead of reusing whatever was cached by an
 * earlier call (mirrors foundation/logger.ts's `resetLogger`).
 */
export function resetDocsSearchCache(): void {
	cachedDb?.close();
	cachedDb = null;
	cachedPath = undefined;
}

/**
 * Stopwords are dropped from free-text queries before building the MATCH
 * expression. FTS5 has no stopword list of its own, so "how to deploy a
 * script" would otherwise require every word - including "how"/"to"/"a" - to
 * appear in the same section, which is both slow and needlessly strict. If a
 * query consists only of stopwords we keep the original tokens.
 */
const STOPWORDS = new Set([
	"a",
	"an",
	"and",
	"are",
	"as",
	"at",
	"be",
	"by",
	"can",
	"data",
	"do",
	"does",
	"for",
	"from",
	"how",
	"i",
	"in",
	"into",
	"is",
	"it",
	"of",
	"on",
	"or",
	"the",
	"to",
	"use",
	"using",
	"what",
	"when",
	"where",
	"which",
	"who",
	"why",
	"with",
	"you",
	"your",
]);

/**
 * Splits a query into tokens the same way the index tokenizer does, keeping
 * `_` inside identifiers (`device_id`, `set_gpio_state`) because the FTS table
 * is built with `tokenchars '_'`. Everything else is a separator, so stray
 * quotes/operators from FTS5 syntax never reach MATCH unquoted.
 */
function queryTokens(query: string): string[] {
	const tokens = query
		.split(/[^\p{L}\p{N}\p{M}_]+/u)
		.filter((t) => t.length > 0);
	const meaningful = tokens.filter((t) => !STOPWORDS.has(t.toLowerCase()));
	return (meaningful.length > 0 ? meaningful : tokens).slice(
		0,
		MAX_QUERY_TERMS,
	);
}

function toFtsQuery(query: string, joiner: "AND" | "OR"): string {
	return queryTokens(query)
		.map((t) => `"${t}"`)
		.join(` ${joiner} `);
}

const COUNT_SQL =
	"SELECT COUNT(*) AS total FROM docs_fts WHERE docs_fts MATCH ?1";

/** The best two sections of each page come first, so that one page cannot fill the results. */
const SEARCH_SQL = `WITH hits AS MATERIALIZED (
	SELECT d.path, d.title, d.heading, d.anchor, d.level, d.position,
		snippet(docs_fts, 2, '[', ']', ' … ', 16) AS snippet,
		bm25(docs_fts, 10, 5, 1, 2) AS rank
	FROM docs_fts JOIN docs d ON d.id = docs_fts.rowid
	WHERE docs_fts MATCH ?1
), placed AS (
	SELECT *, ROW_NUMBER() OVER (PARTITION BY path ORDER BY rank, position) AS place FROM hits
)
SELECT path, title, heading, anchor, level, snippet, rank FROM placed
ORDER BY place > 2, rank, path, position LIMIT ?2 OFFSET ?3`;

interface SearchRow {
	path: string;
	title: string;
	heading: string;
	anchor: string;
	level: number;
	snippet: string;
	rank: number;
}

function clampLimit(limit: number | undefined): number {
	if (!Number.isFinite(limit)) return DEFAULT_SEARCH_LIMIT;
	return Math.min(MAX_SEARCH_LIMIT, Math.max(1, Math.trunc(limit as number)));
}

function clampOffset(offset: number | undefined): number {
	if (!Number.isFinite(offset)) return 0;
	return Math.min(MAX_SEARCH_OFFSET, Math.max(0, Math.trunc(offset as number)));
}

/** Corrupt index / missing tables vs a genuinely unparseable query. */
function isIndexError(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);
	return /no such (table|column)|not a database|malformed|database disk image|file is encrypted/i.test(
		message,
	);
}

function searchFailure(
	indexError: boolean,
): Extract<DocsSearchResult, { success: false }> {
	if (indexError) {
		return {
			success: false,
			error: "Docs index is unreadable or corrupt.",
			message: "Docs index is unreadable or corrupt.",
			code: "docs_index_invalid",
			hint: "Rebuild the docs index (`pnpm --filter @devicesdk/server build`) or point DOCS_INDEX_PATH at a valid docs-index.sqlite.",
			docs: SITE_URL,
		};
	}
	return {
		success: false,
		error: "Invalid docs query.",
		message: "Invalid docs query.",
		code: "invalid_query",
		hint: "Use plain words or identifiers only; FTS5 operators and punctuation are not supported.",
		docs: `${SITE_URL}/`,
	};
}

/**
 * Full-text search over the local docs index. Never throws - a missing index
 * (dev checkout without a build) or an unparseable query both come back as a
 * structured `{ success: false }` result, matching the same convention every
 * other devicesdk_* tool uses.
 */
export function searchDocs(
	query: string,
	docsIndexPath: string,
	options: DocsSearchOptions = {},
): DocsSearchResult {
	const db = openDocsIndex(docsIndexPath);
	if (!db) {
		return {
			success: false,
			error:
				"Docs search index not found. Run the server build " +
				"(`bun run scripts/build-docs-index.ts` in apps/server, or `pnpm build`) " +
				"to generate dist/docs-index.sqlite, or set DOCS_INDEX_PATH.",
			message:
				"Docs search index not found. Run the server build to generate " +
				"dist/docs-index.sqlite, or set DOCS_INDEX_PATH.",
			code: "docs_index_missing",
			hint: "Run `pnpm --filter @devicesdk/server build` or set DOCS_INDEX_PATH to an existing index file.",
		};
	}

	const trimmed = query.trim();
	if (!trimmed) {
		return {
			success: false,
			error: "query is required",
			message: "query is required",
			code: "missing_query",
			hint: 'Pass a short natural-language or identifier query, e.g. "set gpio pin high".',
		};
	}
	if (trimmed.length > MAX_QUERY_CHARS) {
		return {
			success: false,
			error: `query is too long (${trimmed.length} characters, max ${MAX_QUERY_CHARS})`,
			message: `query is too long (${trimmed.length} characters, max ${MAX_QUERY_CHARS})`,
			code: "query_too_long",
			hint: `Keep the query to a few keywords or one identifier (max ${MAX_QUERY_CHARS} characters, ${MAX_QUERY_TERMS} terms).`,
		};
	}
	if (queryTokens(trimmed).length === 0) {
		// Punctuation/symbols only: not a docs gap, just not a query.
		return searchFailure(false);
	}

	const limit = clampLimit(options.limit);
	const offset = clampOffset(options.offset);

	type SearchRun =
		| { ok: true; total: number; matches: DocsSearchRow[] }
		| { ok: false; indexError: boolean };

	const run = (ftsQuery: string): SearchRun => {
		if (!ftsQuery) return { ok: true, total: 0, matches: [] };
		try {
			const total = (
				db.query<{ total: number }, [string]>(COUNT_SQL).get(ftsQuery) ?? {
					total: 0,
				}
			).total;
			if (total === 0) return { ok: true, total: 0, matches: [] };
			const rows = db
				.query<SearchRow, [string, number, number]>(SEARCH_SQL)
				.all(ftsQuery, limit, offset);
			const seen = new Set<string>();
			const matches: DocsSearchRow[] = [];
			for (const row of rows) {
				// Sections are already one row each, but keep the explicit dedup
				// guard: an accidental duplicate anchor must not repeat a result.
				const key = `${row.path}#${row.anchor}`;
				if (seen.has(key)) continue;
				seen.add(key);
				matches.push({
					path: row.path,
					url: `${SITE_URL}${row.path}${row.anchor ? `#${row.anchor}` : ""}`,
					title: row.title,
					heading: row.heading,
					anchor: row.anchor,
					level: row.level,
					snippet: row.snippet,
					score: Math.round(-row.rank * 1000) / 1000,
				});
			}
			return { ok: true, total, matches };
		} catch (error) {
			// Distinguish a corrupt/missing-table index from a query FTS5 still
			// refused to parse: the former is actionable, the latter must not be
			// reported as "no results" (and therefore logged as a docs gap).
			return { ok: false, indexError: isIndexError(error) };
		}
	};

	const strict = toFtsQuery(trimmed, "AND");
	let attempt = run(strict);
	if (!attempt.ok) return searchFailure(attempt.indexError);
	if (attempt.total === 0) {
		const relaxed = toFtsQuery(trimmed, "OR");
		if (relaxed !== strict) {
			attempt = run(relaxed);
			if (!attempt.ok) return searchFailure(attempt.indexError);
		}
	}

	return {
		success: true,
		result: {
			query: trimmed,
			limit,
			offset,
			total: attempt.total,
			matches: attempt.matches,
		},
	};
}

/** Canonicalises a user-supplied docs path to the index's `/dir/page/` form. */
export function normalizeDocPath(input: string): string {
	let p = input.trim();
	p = p.replace(/\.(md|mdx)$/i, "");
	p = p.replace(/^\/+|\/+$/g, "");
	if (p === "") return "/";
	return `/${p}/`;
}

function editDistance(a: string, b: string): number {
	// Bounded Levenshtein - inputs are short paths/anchors.
	const max = 64;
	const x = a.slice(0, max);
	const y = b.slice(0, max);
	let prev = Array.from({ length: y.length + 1 }, (_, i) => i);
	for (let i = 1; i <= x.length; i++) {
		const curr = [i];
		for (let j = 1; j <= y.length; j++) {
			const cost = x[i - 1] === y[j - 1] ? 0 : 1;
			curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
		}
		prev = curr;
	}
	return prev[y.length];
}

interface PageSuggestion {
	path: string;
	title: string;
}

function suggestPaths(input: string, candidates: PageSuggestion[]) {
	const normalized = normalizeDocPath(input);
	const inputBase = normalized.split("/").filter(Boolean).pop() ?? "";
	const scored = candidates
		.map((candidate) => {
			const candidateBase =
				candidate.path.split("/").filter(Boolean).pop() ?? "";
			// Prefer a close basename over distance across the whole path, so
			// "using-i2cc" still suggests "/guides/using-i2c/".
			const distance =
				editDistance(inputBase, candidateBase) +
				Math.min(4, editDistance(normalized, candidate.path) / 4);
			return { ...candidate, distance };
		})
		.filter((candidate) => candidate.distance <= Math.max(3, inputBase.length))
		.sort((a, b) => a.distance - b.distance)
		.slice(0, 5);
	return scored.map(({ path, title }) => ({ path, title }));
}

function truncateMarkdown(markdown: string): {
	markdown: string;
	truncated: boolean;
	notice?: string;
} {
	if (markdown.length <= MAX_READ_CHARS) {
		return { markdown, truncated: false };
	}
	const cut = markdown.slice(0, MAX_READ_CHARS);
	// Avoid ending mid-word; the notice tells the agent how to get the rest.
	const boundary = cut.lastIndexOf("\n");
	const body = (
		boundary > MAX_READ_CHARS * 0.8 ? cut.slice(0, boundary) : cut
	).trimEnd();
	return {
		markdown: `${body}\n\n…[truncated at ${MAX_READ_CHARS} characters]`,
		truncated: true,
		notice: `Output truncated at ${MAX_READ_CHARS} characters. Read the page section by section with an anchor (devicesdk://docs/index lists them), or open ${SITE_URL} for the full page.`,
	};
}

interface PageRow {
	title: string;
	body: string;
}

interface SectionRow {
	heading: string;
	anchor: string;
	level: number;
	raw: string;
}

/**
 * Reads one docs page or one section of it from the local index. The original
 * markdown is stored in the index (`pages.body` / `docs.raw`), so this never
 * touches the filesystem and works in the minimal Docker runtime image.
 */
export function readDoc(
	inputPath: string,
	docsIndexPath: string,
	anchor?: string,
): DocsReadResult {
	const db = openDocsIndex(docsIndexPath);
	if (!db) {
		return {
			success: false,
			error: "Docs index not found.",
			message: "Docs index not found.",
			code: "docs_index_missing",
			hint: "Run the server build (`pnpm --filter @devicesdk/server build`) or set DOCS_INDEX_PATH.",
		};
	}

	const safePathInput = inputPath.slice(0, MAX_DOC_PARAM_CHARS);
	const path = normalizeDocPath(safePathInput);
	try {
		const page = db
			.query<PageRow, [string]>("SELECT title, body FROM pages WHERE path = ?1")
			.get(path);

		if (!page) {
			const candidates = db
				.query<PageSuggestion, []>(
					"SELECT path, title FROM pages ORDER BY path",
				)
				.all();
			const suggestions = suggestPaths(safePathInput, candidates);
			return {
				success: false,
				error: `No docs page at ${path}`,
				message: `No docs page at ${path}`,
				code: "not_found",
				hint:
					suggestions.length > 0
						? "Use one of the suggested paths, or call devicesdk_docs_search to find the right page."
						: "Call devicesdk_docs_search with a few keywords to find the right page.",
				docs: `${SITE_URL}/`,
				suggestions,
			};
		}

		const wantedAnchor = anchor?.trim().slice(0, MAX_DOC_PARAM_CHARS);
		if (wantedAnchor) {
			const section = db
				.query<SectionRow, [string, string]>(
					"SELECT heading, anchor, level, raw FROM docs WHERE path = ?1 AND anchor = ?2 ORDER BY position LIMIT 1",
				)
				.get(path, wantedAnchor);
			if (!section) {
				const sections = db
					.query<{ heading: string; anchor: string }, [string]>(
						"SELECT heading, anchor FROM docs WHERE path = ?1 AND anchor != '' ORDER BY position",
					)
					.all(path);
				const suggestions = sections
					.map((s) => ({
						...s,
						distance: editDistance(wantedAnchor, s.anchor),
					}))
					.filter((s) => s.distance <= Math.max(3, wantedAnchor.length))
					.sort((a, b) => a.distance - b.distance)
					.slice(0, 5)
					.map(({ heading, anchor }) => ({ heading, anchor }));
				return {
					success: false,
					error: `No section "${wantedAnchor}" in ${path}`,
					message: `No section "${wantedAnchor}" in ${path}`,
					code: "anchor_not_found",
					hint:
						suggestions.length > 0
							? "Pick one of the suggested anchors, or read the whole page by omitting anchor."
							: "Read the whole page by omitting anchor, or use devicesdk://docs/index to list sections.",
					docs: `${SITE_URL}${path}`,
					suggestions,
				};
			}
			const truncated = truncateMarkdown(section.raw.trim());
			return {
				success: true,
				result: {
					path,
					url: `${SITE_URL}${path}#${section.anchor}`,
					title: page.title,
					anchor: section.anchor,
					heading: section.heading,
					markdown: truncated.markdown,
					characters: section.raw.length,
					truncated: truncated.truncated,
					...(truncated.notice ? { notice: truncated.notice } : {}),
				},
			};
		}

		const truncated = truncateMarkdown(page.body.trim());
		return {
			success: true,
			result: {
				path,
				url: `${SITE_URL}${path}`,
				title: page.title,
				anchor: null,
				heading: null,
				markdown: truncated.markdown,
				characters: page.body.length,
				truncated: truncated.truncated,
				...(truncated.notice ? { notice: truncated.notice } : {}),
			},
		};
	} catch {
		// Corrupt file / missing tables: stay actionable and never leak a stack.
		return {
			success: false,
			error: "Docs index is unreadable or corrupt.",
			message: "Docs index is unreadable or corrupt.",
			code: "docs_index_invalid",
			hint: "Rebuild the docs index (`pnpm --filter @devicesdk/server build`) or point DOCS_INDEX_PATH at a valid docs-index.sqlite.",
			docs: SITE_URL,
		};
	}
}

export interface DocsIndexMap {
	pages: Record<string, { title: string; sections: DocsSectionRef[] }>;
}

/**
 * Builds the `devicesdk://docs/index` map: every page path -> title -> its
 * sections (heading, anchor, level). Served from the index, so it always
 * matches the docs bundled with this server version.
 */
export function getDocsIndexMap(docsIndexPath: string): DocsIndexMap | null {
	const db = openDocsIndex(docsIndexPath);
	if (!db) return null;
	try {
		// Start from every page, so pages that only have intro prose still appear
		// (with an empty section list) in the resource map.
		const pageRows = db
			.query<{ path: string; title: string }, []>(
				"SELECT path, title FROM pages ORDER BY path",
			)
			.all();
		const pages: DocsIndexMap["pages"] = {};
		for (const page of pageRows) {
			pages[page.path] = { title: page.title, sections: [] };
		}

		const rows = db
			.query<
				{
					path: string;
					title: string;
					heading: string;
					anchor: string;
					level: number;
				},
				[]
			>(
				"SELECT path, title, heading, anchor, level FROM docs WHERE anchor != '' ORDER BY path, position",
			)
			.all();
		for (const row of rows) {
			pages[row.path] ??= { title: row.title, sections: [] };
			pages[row.path].sections.push({
				heading: row.heading,
				anchor: row.anchor,
				level: row.level,
			});
		}
		return { pages };
	} catch {
		// Corrupt index / missing tables: callers turn null into an actionable
		// internal error instead of leaking a stack trace.
		return null;
	}
}

// --- Zero-result query accounting -----------------------------------------

const ZERO_RESULT_LOG_INTERVAL_MS = 5 * 60 * 1000;
const ZERO_RESULT_MAX_QUERIES = 500;
/** Hard ceiling across all queries per 5-minute window (log flood guard). */
export const ZERO_RESULT_MAX_LINES_PER_WINDOW = 30;

interface ZeroResultEntry {
	count: number;
	lastLoggedAt: number;
	logged: boolean;
}

const zeroResultCounts = new Map<string, ZeroResultEntry>();
const zeroResultLogTimes: number[] = [];

function allowGlobalLogLine(now: number): boolean {
	while (
		zeroResultLogTimes.length > 0 &&
		now - zeroResultLogTimes[0] >= ZERO_RESULT_LOG_INTERVAL_MS
	) {
		zeroResultLogTimes.shift();
	}
	if (zeroResultLogTimes.length >= ZERO_RESULT_MAX_LINES_PER_WINDOW) {
		return false;
	}
	zeroResultLogTimes.push(now);
	return true;
}

export type ZeroResultSink = (
	message: string,
	context: Record<string, unknown>,
) => void;

const defaultSink: ZeroResultSink = (message, context) =>
	logger.info(message, context);

/**
 * Normalises a query for the structured zero-result log: control characters
 * and newlines collapse to a single space, case is folded, and the value is
 * truncated to 80 chars. Queries are free text typed by the caller, so they
 * must never carry document contents, tokens or personal data into the log.
 */
export function normalizeQueryForLog(query: string): string {
	return query
		.replace(/[\p{Cc}]+/gu, " ")
		.replace(/\s+/g, " ")
		.trim()
		.toLowerCase()
		.slice(0, 80);
}

/**
 * Records a query that returned no sections, for docs planning. The counter is
 * always incremented; the structured log line is rate-limited per normalised
 * query (once every 5 minutes) *and* globally (at most 30 lines per 5-minute
 * window) so a retrying agent or a burst of distinct queries cannot flood the
 * log. The normalised query text (up to 80 chars, lowercased, whitespace
 * collapsed) is written in clear - never paste tokens or personal data into a
 * docs query. Callers can pass a sink (tests) or leave it to the server logger.
 */
export function recordZeroResultQuery(
	query: string,
	sink: ZeroResultSink = defaultSink,
	now: number = Date.now(),
): string {
	const normalized = normalizeQueryForLog(query);
	if (!normalized) return normalized;

	let entry = zeroResultCounts.get(normalized);
	if (!entry) {
		if (zeroResultCounts.size >= ZERO_RESULT_MAX_QUERIES) {
			const oldest = zeroResultCounts.keys().next().value;
			if (oldest !== undefined) zeroResultCounts.delete(oldest);
		}
		entry = { count: 0, lastLoggedAt: 0, logged: false };
		zeroResultCounts.set(normalized, entry);
	}
	entry.count++;
	if (
		(!entry.logged ||
			now - entry.lastLoggedAt >= ZERO_RESULT_LOG_INTERVAL_MS) &&
		allowGlobalLogLine(now)
	) {
		entry.logged = true;
		entry.lastLoggedAt = now;
		sink("docs_search_zero_results", {
			query: normalized,
			count: entry.count,
		});
	}
	return normalized;
}

/** Test/introspection view of zero-result queries, most frequent first. */
export function getZeroResultStats(): Array<{ query: string; count: number }> {
	return [...zeroResultCounts.entries()]
		.map(([query, entry]) => ({ query, count: entry.count }))
		.sort((a, b) => b.count - a.count);
}

/** Test-only: clears zero-result counters and rate-limit state. */
export function resetZeroResultStats(): void {
	zeroResultCounts.clear();
	zeroResultLogTimes.length = 0;
}
