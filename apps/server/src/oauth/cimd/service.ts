import type { OAuthCimdConfig } from "../../config";
import { logger } from "../../foundation/logger";
import { isHostAllowedByPolicy } from "./allowlist";
import {
	isCimdClientIdCandidate,
	type ParsedCimdClientId,
	parseCimdClientId,
} from "./clientId";
import { CIMD_MAX_RATE_WINDOWS, CIMD_RATE_WINDOW_MS } from "./constants";
import { type CimdClientMetadata, validateCimdDocument } from "./document";
import {
	type CimdConnector,
	CimdFetchError,
	type CimdResolver,
	defaultCimdResolver,
	fetchCimdDocument,
} from "./fetch";

export type CimdErrorStatus = 400 | 429 | 502 | 503;

export interface CimdServiceHooks {
	resolver?: CimdResolver;
	connector?: CimdConnector;
	allowLoopbackForTests?: boolean;
	now?: () => number;
	timeoutMs?: number;
	maxBytes?: number;
	/** Test-only override for the rate-window map cap. */
	maxRateWindows?: number;
}

export interface CimdLookupSuccess {
	ok: true;
	metadata: CimdClientMetadata;
	metadataHash: string;
	hostname: string;
}

export interface CimdLookupFailure {
	ok: false;
	category: string;
	status: CimdErrorStatus;
	hostname: string | null;
	retryAfterSeconds?: number;
}

export type CimdLookupResult = CimdLookupSuccess | CimdLookupFailure;

interface CacheEntry {
	metadata: CimdClientMetadata;
	metadataHash: string;
	hostname: string;
	expiresAt: number;
}

interface RateWindow {
	count: number;
	resetAt: number;
}

const FETCH_TRANSIENT_CATEGORIES = new Set<string>([
	"dns_error",
	"timeout",
	"network",
	"redirect",
	"http_status",
	"content_type",
	"encoding",
	"too_large",
	"bad_response",
	"invalid_address",
]);

function statusForCategory(category: string): CimdErrorStatus {
	if (category === "rate_limited") return 429;
	if (category === "concurrency_limited" || category === "proxy_env") {
		return 503;
	}
	if (FETCH_TRANSIENT_CATEGORIES.has(category)) return 502;
	return 400;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

function parseCacheControl(header: string | null): {
	noStore: boolean;
	noCache: boolean;
	maxAgeSeconds: number | null;
} {
	let noStore = false;
	let noCache = false;
	let maxAgeSeconds: number | null = null;
	if (!header) return { noStore, noCache, maxAgeSeconds };
	for (const part of header.split(",")) {
		const trimmed = part.trim();
		if (!trimmed) continue;
		const eq = trimmed.indexOf("=");
		const name = (eq === -1 ? trimmed : trimmed.slice(0, eq))
			.trim()
			.toLowerCase();
		if (name === "no-store") {
			noStore = true;
			continue;
		}
		if (name === "no-cache") {
			noCache = true;
			continue;
		}
		if (name === "max-age" && eq !== -1) {
			const rawValue = trimmed
				.slice(eq + 1)
				.trim()
				.replace(/^"|"$/g, "");
			if (/^\d+$/.test(rawValue) && maxAgeSeconds === null) {
				maxAgeSeconds = Number(rawValue);
			}
		}
	}
	return { noStore, noCache, maxAgeSeconds };
}

export class CimdService {
	private readonly cache = new Map<string, CacheEntry>();
	private readonly inflight = new Map<string, Promise<CimdLookupResult>>();
	private readonly rateWindows = new Map<string, RateWindow>();
	private readonly maxRateWindows: number;
	private rateWindowSweepAt = 0;
	private activeFetches = 0;
	private readonly nowFn: () => number;

	constructor(
		private readonly config: OAuthCimdConfig,
		private readonly hooks: CimdServiceHooks = {},
	) {
		this.nowFn = hooks.now ?? Date.now;
		this.maxRateWindows = Math.max(
			1,
			Math.floor(hooks.maxRateWindows ?? CIMD_MAX_RATE_WINDOWS),
		);
	}

	private now(): number {
		return this.nowFn();
	}

	private logFailure(
		category: string,
		hostname: string | null,
		requestId: string,
	): void {
		// Deliberately only category, hostname and an opaque id: never the full
		// client_id URL, query, document, codes or tokens.
		logger.warn("OAuth CIMD request failed", {
			category,
			hostname,
			requestId,
		});
	}

	private failure(
		category: string,
		hostname: string | null,
		retryAfterSeconds?: number,
	): CimdLookupFailure {
		return {
			ok: false,
			category,
			status: statusForCategory(category),
			hostname,
			...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
		};
	}

	isEnabled(): boolean {
		return this.config.enabled;
	}

	isHostAllowed(hostname: string): boolean {
		return isHostAllowedByPolicy(this.config.allowedHosts, hostname);
	}

	private checkPolicy(rawClientId: string):
		| { ok: true; parsed: ParsedCimdClientId }
		| {
				ok: false;
				category: string;
				hostname: string | null;
				parsed?: ParsedCimdClientId;
		  } {
		if (!isCimdClientIdCandidate(rawClientId)) {
			return {
				ok: false,
				category: "invalid_client_id",
				hostname: null,
			};
		}
		const parsed = parseCimdClientId(rawClientId);
		if (!parsed.ok) {
			return {
				ok: false,
				category: parsed.code,
				hostname: parsed.hostname,
			};
		}
		if (!this.config.enabled) {
			return {
				ok: false,
				category: "disabled",
				hostname: parsed.value.hostnameAscii,
			};
		}
		if (!this.isHostAllowed(parsed.value.hostnameAscii)) {
			return {
				ok: false,
				category: "host_not_allowed",
				hostname: parsed.value.hostnameAscii,
			};
		}
		return { ok: true, parsed: parsed.value };
	}

	/**
	 * Policy-only check used by the token endpoint (no document fetch) and by
	 * authorize before any network work. Always re-checks the allowlist.
	 */
	checkClientIdForUse(
		rawClientId: string,
	): { ok: true; hostname: string } | CimdLookupFailure {
		const requestId = crypto.randomUUID();
		const policy = this.checkPolicy(rawClientId);
		if (!policy.ok) {
			this.logFailure(policy.category, policy.hostname, requestId);
			return this.failure(policy.category, policy.hostname);
		}
		return { ok: true, hostname: policy.parsed.hostnameAscii };
	}

	private ensureRateWindowCapacity(now: number): void {
		if (this.rateWindows.size >= this.maxRateWindows) {
			// Hard cap: evict the oldest entries (Map insertion order) in O(1)
			// per eviction. Expired-entry sweeps stay amortized.
			while (this.rateWindows.size >= this.maxRateWindows) {
				const oldest = this.rateWindows.keys().next().value;
				if (oldest === undefined) break;
				this.rateWindows.delete(oldest);
			}
			return;
		}
		if (now < this.rateWindowSweepAt) return;
		this.rateWindowSweepAt = now + CIMD_RATE_WINDOW_MS;
		for (const [key, entry] of this.rateWindows) {
			if (entry.resetAt <= now) this.rateWindows.delete(key);
		}
	}

	private consumeRate(
		key: string,
		limit: number,
		now: number,
	): { ok: true } | { ok: false; retryAfterSeconds: number } {
		if (limit === 0) return { ok: true };
		const entry = this.rateWindows.get(key);
		if (!entry || entry.resetAt <= now) {
			if (entry) this.rateWindows.delete(key);
			this.ensureRateWindowCapacity(now);
			this.rateWindows.set(key, {
				count: 1,
				resetAt: now + CIMD_RATE_WINDOW_MS,
			});
			return { ok: true };
		}
		entry.count++;
		if (entry.count > limit) {
			return {
				ok: false,
				retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
			};
		}
		return { ok: true };
	}

	private checkRateLimits(
		rawClientId: string,
		hostname: string,
		sourceIp: string,
		now: number,
	): { ok: true } | { ok: false; retryAfterSeconds: number } {
		// Global first: when it refuses, do not create url/host/ip keys.
		const globalDecision = this.consumeRate(
			"global",
			this.config.rateGlobalPerMinute,
			now,
		);
		if (!globalDecision.ok) return globalDecision;
		const buckets: Array<{ key: string; limit: number }> = [
			{ key: `url:${rawClientId}`, limit: this.config.ratePerUrlPerMinute },
			{ key: `host:${hostname}`, limit: this.config.ratePerHostPerMinute },
			{ key: `ip:${sourceIp}`, limit: this.config.ratePerIpPerMinute },
		];
		for (const bucket of buckets) {
			const decision = this.consumeRate(bucket.key, bucket.limit, now);
			if (!decision.ok) return decision;
		}
		return { ok: true };
	}

	private cacheGet(rawClientId: string, now: number): CacheEntry | null {
		const entry = this.cache.get(rawClientId);
		if (!entry) return null;
		if (entry.expiresAt <= now) {
			this.cache.delete(rawClientId);
			return null;
		}
		// Refresh LRU position.
		this.cache.delete(rawClientId);
		this.cache.set(rawClientId, entry);
		return entry;
	}

	private cacheSet(rawClientId: string, entry: CacheEntry): void {
		if (this.cache.has(rawClientId)) this.cache.delete(rawClientId);
		this.cache.set(rawClientId, entry);
		while (this.cache.size > this.config.cacheMaxEntries) {
			const oldest = this.cache.keys().next().value;
			if (oldest === undefined) break;
			this.cache.delete(oldest);
		}
	}

	private async performFetch(
		parsed: ParsedCimdClientId,
		rawClientId: string,
		requestId: string,
	): Promise<CimdLookupResult> {
		const resolver: CimdResolver = this.hooks.resolver ?? defaultCimdResolver;
		try {
			const fetched = await fetchCimdDocument(parsed, {
				timeoutMs: this.hooks.timeoutMs ?? this.config.timeoutMs,
				maxBytes: this.hooks.maxBytes ?? this.config.maxBytes,
				resolver,
				connector: this.hooks.connector,
				allowLoopbackForTests: this.hooks.allowLoopbackForTests,
				now: () => this.now(),
			});
			let document: unknown;
			try {
				document = JSON.parse(fetched.text);
			} catch {
				const result = this.failure("invalid_json", parsed.hostnameAscii);
				this.logFailure(result.category, parsed.hostnameAscii, requestId);
				return result;
			}
			const validated = validateCimdDocument(rawClientId, document);
			if (!validated.ok) {
				const result = this.failure(validated.reason, parsed.hostnameAscii);
				this.logFailure(result.category, parsed.hostnameAscii, requestId);
				return result;
			}
			const cacheControl = parseCacheControl(fetched.cacheControl);
			if (cacheControl.noStore || cacheControl.noCache) {
				this.cache.delete(rawClientId);
			} else {
				const ttlSeconds = clamp(
					cacheControl.maxAgeSeconds ?? this.config.cacheTtlSeconds,
					this.config.cacheMinTtlSeconds,
					this.config.cacheMaxTtlSeconds,
				);
				this.cacheSet(rawClientId, {
					metadata: validated.metadata,
					metadataHash: validated.hash,
					hostname: parsed.hostnameAscii,
					expiresAt: this.now() + ttlSeconds * 1000,
				});
			}
			return {
				ok: true,
				metadata: validated.metadata,
				metadataHash: validated.hash,
				hostname: parsed.hostnameAscii,
			};
		} catch (error) {
			const category =
				error instanceof CimdFetchError ? error.category : "network";
			const result = this.failure(category, parsed.hostnameAscii);
			this.logFailure(result.category, parsed.hostnameAscii, requestId);
			return result;
		}
	}

	/**
	 * Resolves a CIMD client_id to validated metadata: policy allowlist, rate
	 * limits, cache (respecting no-store/no-cache), in-flight dedup, bounded
	 * concurrency, SSRF-safe fetch and document validation.
	 */
	async lookup(
		rawClientId: string,
		sourceIp: string,
	): Promise<CimdLookupResult> {
		const requestId = crypto.randomUUID();
		const policy = this.checkPolicy(rawClientId);
		if (!policy.ok) {
			this.logFailure(policy.category, policy.hostname, requestId);
			return this.failure(policy.category, policy.hostname);
		}
		const parsed = policy.parsed;
		const now = this.now();
		const rate = this.checkRateLimits(
			rawClientId,
			parsed.hostnameAscii,
			sourceIp,
			now,
		);
		if (!rate.ok) {
			this.logFailure("rate_limited", parsed.hostnameAscii, requestId);
			return this.failure(
				"rate_limited",
				parsed.hostnameAscii,
				rate.retryAfterSeconds,
			);
		}

		// The allowlist was checked above on every use, so a cached entry is
		// automatically ineligible when policy changes.
		const cached = this.cacheGet(rawClientId, now);
		if (cached) {
			return {
				ok: true,
				metadata: cached.metadata,
				metadataHash: cached.metadataHash,
				hostname: cached.hostname,
			};
		}

		const existing = this.inflight.get(rawClientId);
		if (existing) return existing;

		if (this.activeFetches >= this.config.maxConcurrency) {
			this.logFailure("concurrency_limited", parsed.hostnameAscii, requestId);
			return this.failure("concurrency_limited", parsed.hostnameAscii);
		}

		// activeFetches is held for the whole fetch including DNS resolution, so
		// the concurrency limit bounds both pending resolutions and HTTP requests.
		this.activeFetches++;
		const promise = this.performFetch(parsed, rawClientId, requestId)
			.catch((error: unknown) => {
				const category =
					error instanceof CimdFetchError ? error.category : "network";
				this.logFailure(category, parsed.hostnameAscii, requestId);
				return this.failure(category, parsed.hostnameAscii);
			})
			.finally(() => {
				this.activeFetches--;
				this.inflight.delete(rawClientId);
			});
		this.inflight.set(rawClientId, promise);
		return promise;
	}

	/** Test helpers. */
	clearCache(): void {
		this.cache.clear();
	}

	resetRateLimits(): void {
		this.rateWindows.clear();
		this.rateWindowSweepAt = 0;
	}

	rateWindowCount(): number {
		return this.rateWindows.size;
	}

	rateWindowKeys(): string[] {
		return [...this.rateWindows.keys()];
	}
}
