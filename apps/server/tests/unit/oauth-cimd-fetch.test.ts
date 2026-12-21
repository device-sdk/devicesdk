import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { ClientRequest, IncomingMessage, ServerResponse } from "node:http";
import {
	createServer,
	request as httpsRequest,
	type RequestOptions,
	type Server,
} from "node:https";
import type { AddressInfo } from "node:net";
import {
	type ParsedCimdClientId,
	parseCimdClientId,
} from "../../src/oauth/cimd/clientId";
import {
	type CimdConnector,
	CimdFetchError,
	type CimdFetchErrorCategory,
	type CimdResolver,
	fetchCimdDocument,
} from "../../src/oauth/cimd/fetch";
import { generateTestTlsCert, type TestTlsCert } from "../helpers/tlsCert";

let tls: TestTlsCert;
const HOST = "client.example.test";

beforeAll(() => {
	tls = generateTestTlsCert(HOST);
});

afterAll(() => {
	tls.cleanup();
});

function parse(raw: string): ParsedCimdClientId {
	const result = parseCimdClientId(raw);
	if (!result.ok) throw new Error(`invalid test client_id: ${result.code}`);
	return result.value;
}

interface LocalServer {
	server: Server;
	port: number;
	close(): Promise<void>;
}

async function startLocalHttps(
	handler: (req: IncomingMessage, res: ServerResponse) => void,
	cert: TestTlsCert = tls,
): Promise<LocalServer> {
	const server = createServer(
		{ cert: cert.certPem, key: cert.keyPem },
		handler,
	);
	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", resolve);
	});
	const { port } = server.address() as AddressInfo;
	return {
		server,
		port,
		async close() {
			server.closeAllConnections?.();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		},
	};
}

function localConnector(
	port: number,
	captured?: RequestOptions[],
	cert: TestTlsCert = tls,
): CimdConnector {
	return (options, callback) => {
		captured?.push(options);
		return httpsRequest({ ...options, port, ca: cert.certPem }, callback);
	};
}

async function expectFetchError(
	promise: Promise<unknown>,
	category: CimdFetchErrorCategory,
): Promise<void> {
	await expect(promise).rejects.toMatchObject({ category });
}

const PROXY_TEST_KEYS = [
	"HTTP_PROXY",
	"HTTPS_PROXY",
	"ALL_PROXY",
	"http_proxy",
	"https_proxy",
	"all_proxy",
	"Https_Proxy",
] as const;

function snapshotProxyEnv(): Map<string, string> {
	const saved = new Map<string, string>();
	for (const key of PROXY_TEST_KEYS) {
		const value = process.env[key];
		if (typeof value === "string") saved.set(key, value);
	}
	return saved;
}

function clearProxyEnv(): void {
	for (const key of PROXY_TEST_KEYS) delete process.env[key];
}

function restoreProxyEnv(saved: Map<string, string>): void {
	clearProxyEnv();
	for (const [key, value] of saved) process.env[key] = value;
}

async function withProxyEnv(
	name: string,
	value: string,
	fn: () => Promise<void>,
): Promise<void> {
	const saved = snapshotProxyEnv();
	try {
		clearProxyEnv();
		process.env[name] = value;
		await fn();
	} finally {
		restoreProxyEnv(saved);
	}
}

describe("cimd transport over local HTTPS (pinned lookup)", () => {
	test("sends Accept/Accept-Encoding/Host, verifies the certificate and pins the lookup", async () => {
		let received: { url?: string; headers: Record<string, unknown> } | null =
			null;
		const local = await startLocalHttps((req, res) => {
			received = { url: req.url, headers: { ...req.headers } };
			res.writeHead(200, {
				"content-type": "application/json; charset=utf-8",
				"cache-control": "max-age=120",
			});
			res.end(JSON.stringify({ ok: true }));
		});
		try {
			const captured: RequestOptions[] = [];
			const result = await fetchCimdDocument(
				parse(`https://${HOST}/oauth/metadata.json`),
				{
					resolver: async () => [{ address: "127.0.0.1", family: 4 }],
					connector: localConnector(local.port, captured),
					allowLoopbackForTests: true,
				},
			);
			expect(JSON.parse(result.text)).toEqual({ ok: true });
			expect(result.cacheControl).toBe("max-age=120");
			expect(received?.url).toBe("/oauth/metadata.json");
			expect(received?.headers.host).toBe(HOST);
			expect(received?.headers.accept).toBe("application/json");
			expect(received?.headers["accept-encoding"]).toBe("identity");
			expect(captured[0]?.hostname).toBe(HOST);
			expect(captured[0]?.port).toBe(443);
			expect(captured[0]?.agent).toBe(false);
			expect(captured[0]?.servername).toBe(HOST);
			expect(captured[0]?.rejectUnauthorized).toBe(true);
		} finally {
			await local.close();
		}
	});

	test("uses only the pinned lookup for a real HTTPS request to a public hostname", async () => {
		const host = "pinned-only.invalid";
		const cert = generateTestTlsCert(host);
		const local = await startLocalHttps((req, res) => {
			expect(req.headers.host).toBe(host);
			res.writeHead(200, { "content-type": "application/json" });
			res.end('{"pinnedOnly":true}');
		}, cert);
		let resolverCalls = 0;
		try {
			// `.invalid` cannot resolve via the system resolver; success proves
			// node:https used only the injected pinned lookup.
			const result = await fetchCimdDocument(
				parse(`https://${host}/metadata.json`),
				{
					resolver: async (hostname) => {
						resolverCalls++;
						expect(hostname).toBe(host);
						return [{ address: "127.0.0.1", family: 4 }];
					},
					connector: localConnector(local.port, undefined, cert),
					allowLoopbackForTests: true,
				},
			);
			expect(JSON.parse(result.text)).toEqual({ pinnedOnly: true });
			expect(resolverCalls).toBe(1);
		} finally {
			await local.close();
			cert.cleanup();
		}
	});

	test("accepts application/*+json content types", async () => {
		const local = await startLocalHttps((_req, res) => {
			res.writeHead(200, { "content-type": "application/oauth+json" });
			res.end("{}");
		});
		try {
			const result = await fetchCimdDocument(
				parse(`https://${HOST}/meta.json`),
				{
					resolver: async () => [{ address: "127.0.0.1", family: 4 }],
					connector: localConnector(local.port),
					allowLoopbackForTests: true,
				},
			);
			expect(result.text).toBe("{}");
		} finally {
			await local.close();
		}
	});

	test("rejects loopback unless the harness explicitly allows it", async () => {
		const resolver: CimdResolver = async () => [
			{ address: "127.0.0.1", family: 4 },
		];
		let connectorCalled = false;
		const connector: CimdConnector = () => {
			connectorCalled = true;
			throw new Error("connector must not be called");
		};
		await expectFetchError(
			fetchCimdDocument(parse(`https://${HOST}/meta.json`), {
				resolver,
				connector,
			}),
			"forbidden_address",
		);
		expect(connectorCalled).toBe(false);
	});

	test("rejects a certificate whose hostname does not match", async () => {
		const local = await startLocalHttps((_req, res) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end("{}");
		});
		try {
			await expectFetchError(
				fetchCimdDocument(parse("https://wrong.example.test/meta.json"), {
					resolver: async () => [{ address: "127.0.0.1", family: 4 }],
					connector: localConnector(local.port),
					allowLoopbackForTests: true,
				}),
				"network",
			);
		} finally {
			await local.close();
		}
	});

	test("rejects requests when HTTP(S)_PROXY / ALL_PROXY environment variables are set", async () => {
		const keys = [
			"HTTPS_PROXY",
			"https_proxy",
			"HTTP_PROXY",
			"http_proxy",
			"ALL_PROXY",
			"all_proxy",
			"Https_Proxy",
		];
		for (const key of keys) {
			let resolverCalled = false;
			let connectorCalled = false;
			await withProxyEnv(key, "http://127.0.0.1:9", async () => {
				await expectFetchError(
					fetchCimdDocument(parse(`https://${HOST}/meta.json`), {
						resolver: async () => {
							resolverCalled = true;
							return [{ address: "127.0.0.1", family: 4 }];
						},
						connector: () => {
							connectorCalled = true;
							throw new Error("connector must not be called");
						},
						allowLoopbackForTests: true,
					}),
					"proxy_env",
				);
			});
			expect(resolverCalled).toBe(false);
			expect(connectorCalled).toBe(false);
		}
	});

	test("fails closed if a proxy variable appears after the request starts", async () => {
		const saved = snapshotProxyEnv();
		let connectorCalled = false;
		try {
			clearProxyEnv();
			await expectFetchError(
				fetchCimdDocument(parse(`https://${HOST}/meta.json`), {
					resolver: async () => {
						process.env.HTTPS_PROXY = "http://127.0.0.1:9";
						return [{ address: "127.0.0.1", family: 4 }];
					},
					connector: () => {
						connectorCalled = true;
						throw new Error("connector must not be called");
					},
					allowLoopbackForTests: true,
				}),
				"proxy_env",
			);
		} finally {
			restoreProxyEnv(saved);
		}
		expect(connectorCalled).toBe(false);
	});
});

describe("cimd transport SSRF and DNS pinning", () => {
	test("rejects mixed public + private DNS answers before connecting", async () => {
		for (const mixed of [
			[
				{ address: "93.184.216.34", family: 4 as const },
				{ address: "10.0.0.1", family: 4 as const },
			],
			[
				{ address: "93.184.216.34", family: 4 as const },
				{ address: "fd00::1", family: 6 as const },
			],
			[
				{ address: "2606:4700:4700::1111", family: 6 as const },
				{ address: "127.0.0.1", family: 4 as const },
			],
		]) {
			let connectorCalled = false;
			const connector: CimdConnector = () => {
				connectorCalled = true;
				throw new Error("connector must not be called");
			};
			await expectFetchError(
				fetchCimdDocument(parse(`https://${HOST}/meta.json`), {
					resolver: async () => mixed,
					connector,
				}),
				"forbidden_address",
			);
			expect(connectorCalled).toBe(false);
		}
	});

	test("pins the first resolved address: a rebinding resolver is never called twice", async () => {
		let resolverCalls = 0;
		const resolver: CimdResolver = async () => {
			resolverCalls++;
			if (resolverCalls === 1) {
				return [{ address: "93.184.216.34", family: 4 }];
			}
			return [{ address: "127.0.0.1", family: 4 }];
		};
		let capturedAll: unknown;
		let capturedSingle: unknown;
		const connector: CimdConnector = (options, callback) => {
			const req = new EventEmitter() as EventEmitter & {
				end: () => void;
				destroy: () => void;
			};
			req.destroy = () => {};
			req.end = () => {
				const lookup = options.lookup as unknown as (
					hostname: string,
					opts: unknown,
					cb: (err: unknown, ...args: unknown[]) => void,
				) => void;
				lookup(HOST, { all: true }, (_err, addresses) => {
					capturedAll = addresses;
				});
				lookup(HOST, {}, (_err, address, family) => {
					capturedSingle = { address, family };
				});
				const res = new EventEmitter() as EventEmitter & {
					statusCode?: number;
					headers: Record<string, string>;
					resume: () => void;
					destroy: () => void;
				};
				res.statusCode = 200;
				res.headers = { "content-type": "application/json" };
				res.resume = () => {};
				res.destroy = () => {};
				callback(res as unknown as IncomingMessage);
				queueMicrotask(() => {
					res.emit("data", Buffer.from('{"pinned":true}'));
					res.emit("end");
				});
			};
			return req as unknown as ClientRequest;
		};
		const result = await fetchCimdDocument(parse(`https://${HOST}/meta.json`), {
			resolver,
			connector,
		});
		expect(result.text).toBe('{"pinned":true}');
		expect(resolverCalls).toBe(1);
		expect(capturedAll).toEqual([{ address: "93.184.216.34", family: 4 }]);
		expect(capturedSingle).toEqual({ address: "93.184.216.34", family: 4 });
	});
});

describe("cimd transport HTTP restrictions", () => {
	test("rejects 3xx redirects without following them", async () => {
		for (const status of [301, 302, 303, 307, 308]) {
			const local = await startLocalHttps((_req, res) => {
				res.writeHead(status, { Location: `https://other.example.test/meta` });
				res.end();
			});
			try {
				await expectFetchError(
					fetchCimdDocument(parse(`https://${HOST}/meta.json`), {
						resolver: async () => [{ address: "127.0.0.1", family: 4 }],
						connector: localConnector(local.port),
						allowLoopbackForTests: true,
					}),
					"redirect",
				);
			} finally {
				await local.close();
			}
		}
	});

	test("rejects non-200 status codes", async () => {
		for (const status of [201, 204, 400, 404, 500]) {
			const local = await startLocalHttps((_req, res) => {
				res.writeHead(status, { "content-type": "application/json" });
				res.end("{}");
			});
			try {
				await expectFetchError(
					fetchCimdDocument(parse(`https://${HOST}/meta.json`), {
						resolver: async () => [{ address: "127.0.0.1", family: 4 }],
						connector: localConnector(local.port),
						allowLoopbackForTests: true,
					}),
					"http_status",
				);
			} finally {
				await local.close();
			}
		}
	});

	test("rejects bodies larger than 5120 bytes with Content-Length", async () => {
		const local = await startLocalHttps((_req, res) => {
			res.writeHead(200, {
				"content-type": "application/json",
				"content-length": "6000",
			});
			res.end("x".repeat(6000));
		});
		try {
			await expectFetchError(
				fetchCimdDocument(parse(`https://${HOST}/meta.json`), {
					resolver: async () => [{ address: "127.0.0.1", family: 4 }],
					connector: localConnector(local.port),
					allowLoopbackForTests: true,
				}),
				"too_large",
			);
		} finally {
			await local.close();
		}
	});

	test("rejects streamed bodies larger than 5120 bytes without Content-Length", async () => {
		const local = await startLocalHttps((_req, res) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.write("x".repeat(3000));
			res.write("y".repeat(3000));
			res.end();
		});
		try {
			await expectFetchError(
				fetchCimdDocument(parse(`https://${HOST}/meta.json`), {
					resolver: async () => [{ address: "127.0.0.1", family: 4 }],
					connector: localConnector(local.port),
					allowLoopbackForTests: true,
				}),
				"too_large",
			);
		} finally {
			await local.close();
		}
	});

	test("rejects wrong content types", async () => {
		for (const contentType of [
			"text/html",
			"text/plain",
			"application/json5",
			"application/octet-stream",
			"",
		]) {
			const local = await startLocalHttps((_req, res) => {
				res.writeHead(200, contentType ? { "content-type": contentType } : {});
				res.end("{}");
			});
			try {
				await expectFetchError(
					fetchCimdDocument(parse(`https://${HOST}/meta.json`), {
						resolver: async () => [{ address: "127.0.0.1", family: 4 }],
						connector: localConnector(local.port),
						allowLoopbackForTests: true,
					}),
					"content_type",
				);
			} finally {
				await local.close();
			}
		}
	});

	test("rejects compressed responses", async () => {
		for (const encoding of ["gzip", "br", "deflate"]) {
			const local = await startLocalHttps((_req, res) => {
				res.writeHead(200, {
					"content-type": "application/json",
					"content-encoding": encoding,
				});
				res.end("{}");
			});
			try {
				await expectFetchError(
					fetchCimdDocument(parse(`https://${HOST}/meta.json`), {
						resolver: async () => [{ address: "127.0.0.1", family: 4 }],
						connector: localConnector(local.port),
						allowLoopbackForTests: true,
					}),
					"encoding",
				);
			} finally {
				await local.close();
			}
		}
	});

	test("times out a slow server within the total deadline", async () => {
		const local = await startLocalHttps(() => {
			// Intentionally never answer.
		});
		try {
			await expectFetchError(
				fetchCimdDocument(parse(`https://${HOST}/meta.json`), {
					timeoutMs: 120,
					resolver: async () => [{ address: "127.0.0.1", family: 4 }],
					connector: localConnector(local.port),
					allowLoopbackForTests: true,
				}),
				"timeout",
			);
		} finally {
			await local.close();
		}
	});

	test("times out when DNS resolution hangs", async () => {
		const resolver: CimdResolver = () => new Promise(() => {});
		await expectFetchError(
			fetchCimdDocument(parse(`https://${HOST}/meta.json`), {
				timeoutMs: 120,
				resolver,
			}),
			"timeout",
		);
	});

	test("CimdFetchError never exposes the URL in its message", () => {
		const error = new CimdFetchError("redirect");
		expect(error.message).toBe("redirect");
	});
});
