import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { ClientRequest, IncomingMessage } from "node:http";
import type { RequestOptions } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config";
import { createLogger, resetLogger } from "../../src/foundation/logger";
import { validateCimdDocument } from "../../src/oauth/cimd/document";
import type { CimdConnector, CimdResolver } from "../../src/oauth/cimd/fetch";
import { CimdService } from "../../src/oauth/cimd/service";

const BASE_URL = "https://client.example.test/metadata.json";

let logDir = "";

beforeAll(() => {
	logDir = mkdtempSync(join(tmpdir(), "dsdk-cimd-service-log-"));
	createLogger(
		loadConfig({ DATA_DIR: logDir, API_TOKEN_SECRET: "test-secret" }),
	);
});

afterAll(() => {
	resetLogger();
	if (logDir) rmSync(logDir, { recursive: true, force: true });
});

interface FakeResponse {
	status?: number;
	headers?: Record<string, string>;
	body?: string;
}

function documentFor(clientId: string, clientName = "CIMD Client"): string {
	return JSON.stringify({
		client_id: clientId,
		client_name: clientName,
		redirect_uris: ["http://127.0.0.1:9999/cb"],
	});
}

function createHarness(
	envOverrides: Record<string, string> = {},
	hooks: {
		resolver?: CimdResolver;
		connector?: CimdConnector;
		maxRateWindows?: number;
	} = {},
) {
	let now = 1_000_000;
	let requests = 0;
	let customNext: FakeResponse | null = null;
	const capturedOptions: RequestOptions[] = [];
	const connector: CimdConnector = (options, callback) => {
		requests++;
		capturedOptions.push(options);
		const response: FakeResponse = customNext ?? {
			body: documentFor(
				`https://${String(options.hostname)}${String(options.path)}`,
			),
		};
		const req = new EventEmitter() as EventEmitter & {
			end: () => void;
			destroy: () => void;
		};
		req.destroy = () => {};
		req.end = () => {
			const res = new EventEmitter() as EventEmitter & {
				statusCode?: number;
				headers: Record<string, string>;
				resume: () => void;
				destroy: () => void;
			};
			res.statusCode = response.status ?? 200;
			res.headers = response.headers ?? { "content-type": "application/json" };
			res.resume = () => {};
			res.destroy = () => {};
			callback(res as unknown as IncomingMessage);
			queueMicrotask(() => {
				res.emit(
					"data",
					Buffer.from(response.body ?? documentFor(BASE_URL), "utf8"),
				);
				res.emit("end");
			});
		};
		return req as unknown as ClientRequest;
	};
	const config = loadConfig({
		API_TOKEN_SECRET: "test-secret",
		OAUTH_CIMD_ENABLED: "true",
		OAUTH_CIMD_ALLOWED_HOSTS:
			"client.example.test,other.example.test,*.example.test",
		PUBLIC_URL: "https://issuer.example.test",
		OAUTH_CIMD_CACHE_TTL_SECONDS: "120",
		...envOverrides,
	});
	const service = new CimdService(config.oauthCimd, {
		resolver:
			hooks.resolver ?? (async () => [{ address: "93.184.216.34", family: 4 }]),
		connector: hooks.connector ?? connector,
		now: () => now,
		...(hooks.maxRateWindows !== undefined
			? { maxRateWindows: hooks.maxRateWindows }
			: {}),
	});
	return {
		config,
		service,
		getRequests: () => requests,
		setNext(response: FakeResponse | null) {
			customNext = response;
		},
		now: () => now,
		advance(ms: number) {
			now += ms;
		},
		capturedOptions,
	};
}

describe("cimd service cache", () => {
	test("honours Cache-Control max-age", async () => {
		const h = createHarness();
		h.setNext({
			headers: {
				"content-type": "application/json",
				"cache-control": "max-age=60",
			},
			body: documentFor(BASE_URL, "One"),
		});
		const first = await h.service.lookup(BASE_URL, "203.0.113.1");
		expect(first.ok).toBe(true);
		expect(h.getRequests()).toBe(1);
		await h.service.lookup(BASE_URL, "203.0.113.1");
		expect(h.getRequests()).toBe(1);
		h.advance(59_000);
		await h.service.lookup(BASE_URL, "203.0.113.1");
		expect(h.getRequests()).toBe(1);
		h.advance(2_000);
		await h.service.lookup(BASE_URL, "203.0.113.1");
		expect(h.getRequests()).toBe(2);
	});

	test("clamps TTL to [60s, 24h] and uses the configured default when absent", async () => {
		const huge = createHarness();
		huge.setNext({
			headers: {
				"content-type": "application/json",
				"cache-control": "max-age=999999",
			},
			body: documentFor(BASE_URL),
		});
		await huge.service.lookup(BASE_URL, "203.0.113.1");
		huge.advance(23 * 60 * 60 * 1000);
		await huge.service.lookup(BASE_URL, "203.0.113.1");
		expect(huge.getRequests()).toBe(1);
		huge.advance(2 * 60 * 60 * 1000);
		await huge.service.lookup(BASE_URL, "203.0.113.1");
		expect(huge.getRequests()).toBe(2);

		const zero = createHarness();
		zero.setNext({
			headers: {
				"content-type": "application/json",
				"cache-control": "max-age=0",
			},
			body: documentFor(BASE_URL),
		});
		await zero.service.lookup(BASE_URL, "203.0.113.1");
		zero.advance(59_000);
		await zero.service.lookup(BASE_URL, "203.0.113.1");
		expect(zero.getRequests()).toBe(1);
		zero.advance(2_000);
		await zero.service.lookup(BASE_URL, "203.0.113.1");
		expect(zero.getRequests()).toBe(2);

		const fallback = createHarness();
		await fallback.service.lookup(BASE_URL, "203.0.113.1");
		fallback.advance(119_000);
		await fallback.service.lookup(BASE_URL, "203.0.113.1");
		expect(fallback.getRequests()).toBe(1);
		fallback.advance(2_000);
		await fallback.service.lookup(BASE_URL, "203.0.113.1");
		expect(fallback.getRequests()).toBe(2);
	});

	test("respects no-store and no-cache without keeping stale data", async () => {
		for (const directive of ["no-store", "no-cache"]) {
			const h = createHarness();
			h.setNext({
				headers: {
					"content-type": "application/json",
					"cache-control": directive,
				},
				body: documentFor(BASE_URL, "One"),
			});
			const first = await h.service.lookup(BASE_URL, "203.0.113.1");
			expect(first.ok && first.metadata.client_name).toBe("One");
			h.setNext({
				headers: {
					"content-type": "application/json",
					"cache-control": directive,
				},
				body: documentFor(BASE_URL, "Two"),
			});
			const second = await h.service.lookup(BASE_URL, "203.0.113.1");
			expect(second.ok && second.metadata.client_name).toBe("Two");
			expect(h.getRequests()).toBe(2);
		}
	});

	test("never caches errors or serves stale entries after a failure", async () => {
		const h = createHarness();
		h.setNext({ status: 500, body: "error" });
		const failed = await h.service.lookup(BASE_URL, "203.0.113.1");
		expect(failed.ok).toBe(false);
		expect(!failed.ok && failed.category).toBe("http_status");
		expect(h.getRequests()).toBe(1);

		h.setNext({
			headers: {
				"content-type": "application/json",
				"cache-control": "max-age=60",
			},
			body: documentFor(BASE_URL, "Cached"),
		});
		const ok = await h.service.lookup(BASE_URL, "203.0.113.1");
		expect(ok.ok && ok.metadata.client_name).toBe("Cached");
		expect(h.getRequests()).toBe(2);

		h.advance(61_000);
		h.setNext({ status: 500, body: "error" });
		const staleFailure = await h.service.lookup(BASE_URL, "203.0.113.1");
		expect(staleFailure.ok).toBe(false);
		expect(h.getRequests()).toBe(3);

		h.setNext({
			headers: {
				"content-type": "application/json",
				"cache-control": "max-age=60",
			},
			body: documentFor(BASE_URL, "Fresh"),
		});
		const recovered = await h.service.lookup(BASE_URL, "203.0.113.1");
		expect(recovered.ok && recovered.metadata.client_name).toBe("Fresh");
		expect(h.getRequests()).toBe(4);
	});

	test("does not cache invalid documents", async () => {
		const h = createHarness();
		h.setNext({
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				client_id: BASE_URL,
				client_name: "Bad",
				redirect_uris: ["http://127.0.0.1/cb"],
				client_secret: "leaked",
			}),
		});
		const bad = await h.service.lookup(BASE_URL, "203.0.113.1");
		expect(!bad.ok && bad.category).toBe("forbidden_secret");
		h.setNext(null);
		const good = await h.service.lookup(BASE_URL, "203.0.113.1");
		expect(good.ok).toBe(true);
		expect(h.getRequests()).toBe(2);
	});

	test("policy changes invalidate eligibility even for cached entries", async () => {
		const h = createHarness();
		const first = await h.service.lookup(BASE_URL, "203.0.113.1");
		expect(first.ok).toBe(true);
		h.config.oauthCimd.allowedHosts = [];
		const blocked = await h.service.lookup(BASE_URL, "203.0.113.1");
		expect(!blocked.ok && blocked.category).toBe("host_not_allowed");
		expect(h.getRequests()).toBe(1);
		h.config.oauthCimd.allowedHosts = ["client.example.test"];
		h.config.oauthCimd.enabled = false;
		const disabled = await h.service.lookup(BASE_URL, "203.0.113.1");
		expect(!disabled.ok && disabled.category).toBe("disabled");
		expect(h.getRequests()).toBe(1);
	});

	test("LRU cache evicts the least recently used entry", async () => {
		const h = createHarness({
			OAUTH_CIMD_CACHE_MAX_ENTRIES: "2",
			OAUTH_CIMD_RATE_PER_URL_PER_MIN: "100",
			OAUTH_CIMD_RATE_PER_HOST_PER_MIN: "100",
			OAUTH_CIMD_RATE_GLOBAL_PER_MIN: "100",
			OAUTH_CIMD_RATE_PER_IP_PER_MIN: "100",
		});
		const urls = [
			"https://client.example.test/one",
			"https://client.example.test/two",
			"https://client.example.test/three",
		];
		await h.service.lookup(urls[0], "203.0.113.1");
		await h.service.lookup(urls[1], "203.0.113.1");
		await h.service.lookup(urls[0], "203.0.113.1"); // touches one
		expect(h.getRequests()).toBe(2);
		await h.service.lookup(urls[2], "203.0.113.1"); // evicts two
		await h.service.lookup(urls[1], "203.0.113.1");
		expect(h.getRequests()).toBe(4);
	});
});

describe("cimd service in-flight dedup and limits", () => {
	test("deduplicates concurrent requests for the same client_id", async () => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let resolverCalls = 0;
		const resolver: CimdResolver = async () => {
			resolverCalls++;
			await gate;
			return [{ address: "93.184.216.34", family: 4 }];
		};
		const h = createHarness({}, { resolver });
		const first = h.service.lookup(BASE_URL, "203.0.113.1");
		await new Promise((resolve) => setTimeout(resolve, 10));
		const second = h.service.lookup(BASE_URL, "203.0.113.2");
		release();
		const [r1, r2] = await Promise.all([first, second]);
		expect(r1.ok && r2.ok).toBe(true);
		expect(resolverCalls).toBe(1);
		expect(h.getRequests()).toBe(1);
	});

	test("rejects above the concurrency limit", async () => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const resolver: CimdResolver = async () => {
			await gate;
			return [{ address: "93.184.216.34", family: 4 }];
		};
		const h = createHarness({ OAUTH_CIMD_MAX_CONCURRENCY: "1" }, { resolver });
		const clientA = "https://a.example.test/meta.json";
		const clientB = "https://b.example.test/meta.json";
		const first = h.service.lookup(clientA, "203.0.113.1");
		await new Promise((resolve) => setTimeout(resolve, 10));
		const second = await h.service.lookup(clientB, "203.0.113.1");
		expect(!second.ok && second.category).toBe("concurrency_limited");
		expect(!second.ok && second.status).toBe(503);
		release();
		const firstResult = await first;
		expect(firstResult.ok).toBe(true);
	});

	test("enforces per-URL, per-host, global and per-IP rate limits", async () => {
		// per-URL
		const perUrl = createHarness({ OAUTH_CIMD_RATE_PER_URL_PER_MIN: "1" });
		expect((await perUrl.service.lookup(BASE_URL, "203.0.113.1")).ok).toBe(
			true,
		);
		const urlLimited = await perUrl.service.lookup(BASE_URL, "203.0.113.2");
		expect(!urlLimited.ok && urlLimited.category).toBe("rate_limited");
		expect(!urlLimited.ok && urlLimited.status).toBe(429);
		expect(
			!urlLimited.ok && (urlLimited.retryAfterSeconds ?? 0),
		).toBeGreaterThan(0);

		// per-host
		const perHost = createHarness({ OAUTH_CIMD_RATE_PER_HOST_PER_MIN: "1" });
		const urlA = "https://client.example.test/a";
		const urlB = "https://client.example.test/b";
		expect((await perHost.service.lookup(urlA, "203.0.113.1")).ok).toBe(true);
		const hostLimited = await perHost.service.lookup(urlB, "203.0.113.2");
		expect(!hostLimited.ok && hostLimited.category).toBe("rate_limited");

		// global
		const global = createHarness({
			OAUTH_CIMD_RATE_GLOBAL_PER_MIN: "1",
		});
		expect(
			(
				await global.service.lookup(
					"https://client.example.test/a",
					"203.0.113.1",
				)
			).ok,
		).toBe(true);
		const globalLimited = await global.service.lookup(
			"https://other.example.test/b",
			"203.0.113.2",
		);
		expect(!globalLimited.ok && globalLimited.category).toBe("rate_limited");

		// per-IP
		const perIp = createHarness({ OAUTH_CIMD_RATE_PER_IP_PER_MIN: "1" });
		expect(
			(
				await perIp.service.lookup(
					"https://client.example.test/a",
					"203.0.113.1",
				)
			).ok,
		).toBe(true);
		const ipLimited = await perIp.service.lookup(
			"https://other.example.test/b",
			"203.0.113.1",
		);
		expect(!ipLimited.ok && ipLimited.category).toBe("rate_limited");
		const otherIp = await perIp.service.lookup(
			"https://other.example.test/b",
			"203.0.113.2",
		);
		expect(otherIp.ok).toBe(true);
	});

	test("global refusal exits early without creating url/host/ip keys", async () => {
		const h = createHarness({
			OAUTH_CIMD_RATE_GLOBAL_PER_MIN: "1",
			OAUTH_CIMD_RATE_PER_URL_PER_MIN: "100",
			OAUTH_CIMD_RATE_PER_HOST_PER_MIN: "100",
			OAUTH_CIMD_RATE_PER_IP_PER_MIN: "100",
		});
		expect(
			(
				await h.service.lookup(
					"https://client.example.test/first",
					"203.0.113.1",
				)
			).ok,
		).toBe(true);
		const secondUrl = "https://other.example.test/second";
		const second = await h.service.lookup(secondUrl, "203.0.113.2");
		expect(!second.ok && second.category).toBe("rate_limited");
		const keys = h.service.rateWindowKeys();
		expect(keys).toContain("global");
		expect(keys).not.toContain(`url:${secondUrl}`);
		expect(keys).not.toContain("host:other.example.test");
		expect(keys).not.toContain("ip:203.0.113.2");
	});

	test("rate window map has a hard cap with oldest eviction and amortized cleanup", async () => {
		const h = createHarness(
			{
				OAUTH_CIMD_RATE_PER_URL_PER_MIN: "100",
				OAUTH_CIMD_RATE_PER_HOST_PER_MIN: "100",
				OAUTH_CIMD_RATE_GLOBAL_PER_MIN: "100",
				OAUTH_CIMD_RATE_PER_IP_PER_MIN: "100",
			},
			{ maxRateWindows: 5 },
		);
		for (let i = 0; i < 12; i++) {
			const result = await h.service.lookup(
				`https://client.example.test/u${i}`,
				`203.0.113.${i + 1}`,
			);
			expect(result.ok).toBe(true);
		}
		expect(h.service.rateWindowCount()).toBeLessThanOrEqual(5);
		const keys = h.service.rateWindowKeys();
		expect(keys).toContain("url:https://client.example.test/u11");
		expect(keys).toContain("ip:203.0.113.12");
		expect(keys).not.toContain("url:https://client.example.test/u0");
		expect(keys).not.toContain("ip:203.0.113.1");

		const swept = createHarness(
			{
				OAUTH_CIMD_RATE_PER_URL_PER_MIN: "100",
				OAUTH_CIMD_RATE_PER_HOST_PER_MIN: "100",
				OAUTH_CIMD_RATE_GLOBAL_PER_MIN: "100",
				OAUTH_CIMD_RATE_PER_IP_PER_MIN: "100",
			},
			{ maxRateWindows: 100 },
		);
		await swept.service.lookup(
			"https://client.example.test/old",
			"203.0.113.1",
		);
		expect(swept.service.rateWindowCount()).toBeGreaterThan(0);
		swept.advance(61_000);
		await swept.service.lookup(
			"https://client.example.test/new",
			"203.0.113.2",
		);
		const sweptKeys = swept.service.rateWindowKeys();
		expect(sweptKeys).not.toContain("url:https://client.example.test/old");
		expect(sweptKeys).not.toContain("ip:203.0.113.1");
		expect(swept.service.rateWindowCount()).toBeLessThanOrEqual(4);
	});

	test("validator helper used by tests matches metadata hash", () => {
		const doc = JSON.parse(documentFor(BASE_URL));
		const validated = validateCimdDocument(BASE_URL, doc);
		expect(validated.ok).toBe(true);
	});
});
