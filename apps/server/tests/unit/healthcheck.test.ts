import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureTlsMaterial } from "../../src/foundation/tlsCerts";
import {
	checkHealth,
	DEFAULT_HEALTHCHECK_TIMEOUT_MS,
} from "../../src/healthcheck";

const HEALTH_BODY = JSON.stringify({
	success: true,
	result: { status: "ok" },
});

let tempRoot = "";
let tlsMaterial: Awaited<ReturnType<typeof ensureTlsMaterial>>;

beforeAll(async () => {
	tempRoot = await mkdtemp(join(tmpdir(), "dsdk-healthcheck-"));
	tlsMaterial = await ensureTlsMaterial(tempRoot, {
		hostname: "health-test-host",
		mdnsHostname: "devicesdk",
	});
});

afterAll(async () => {
	if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
});

function serve(
	handler: (req: Request) => Response | Promise<Response>,
	tls?: { cert: string; key: string },
) {
	return Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		...(tls ? { tls } : {}),
		fetch: handler,
	});
}

function okHealth(): Response {
	return new Response(HEALTH_BODY, {
		headers: { "content-type": "application/json" },
	});
}

describe("Docker healthcheck probe", () => {
	test("default deadline leaves margin inside Docker's 3 s timeout", () => {
		expect(DEFAULT_HEALTHCHECK_TIMEOUT_MS).toBeLessThan(3000);
	});

	test("passes against HTTPS with the generated self-signed CA", async () => {
		const server = serve(okHealth, {
			cert: tlsMaterial.chainPem,
			key: tlsMaterial.leafKeyPem,
		});
		try {
			const result = await checkHealth({ port: server.port as number });
			expect(result).toEqual({
				ok: true,
				scheme: "https",
				status: 200,
			});
		} finally {
			server.stop(true);
		}
	});

	test("does not cut off a slow TLS response at half the budget", async () => {
		const server = serve(
			async () => {
				await Bun.sleep(1250);
				return okHealth();
			},
			{
				cert: tlsMaterial.chainPem,
				key: tlsMaterial.leafKeyPem,
			},
		);
		try {
			const result = await checkHealth({ port: server.port as number });
			expect(result).toEqual({
				ok: true,
				scheme: "https",
				status: 200,
			});
		} finally {
			server.stop(true);
		}
	});

	test("passes against HTTPS with an operator certificate not naming localhost", async () => {
		const dir = await mkdtemp(join(tempRoot, "operator-cert-"));
		const keyPath = join(dir, "key.pem");
		const certPath = join(dir, "cert.pem");
		const generated = spawnSync(
			"openssl",
			[
				"req",
				"-x509",
				"-newkey",
				"ec",
				"-pkeyopt",
				"ec_paramgen_curve:prime256v1",
				"-nodes",
				"-keyout",
				keyPath,
				"-out",
				certPath,
				"-days",
				"1",
				"-subj",
				"/CN=operator.example",
				"-addext",
				"subjectAltName=DNS:operator.example",
			],
			{ encoding: "utf-8" },
		);
		expect(generated.status).toBe(0);
		const server = serve(okHealth, {
			cert: await readFile(certPath, "utf-8"),
			key: await readFile(keyPath, "utf-8"),
		});
		try {
			const result = await checkHealth({ port: server.port as number });
			expect(result).toEqual({
				ok: true,
				scheme: "https",
				status: 200,
			});
		} finally {
			server.stop(true);
		}
	});

	test("passes against plaintext HTTP when TLS is disabled", async () => {
		const server = serve(okHealth);
		try {
			const result = await checkHealth({ port: server.port as number });
			expect(result).toEqual({
				ok: true,
				scheme: "http",
				status: 200,
			});
		} finally {
			server.stop(true);
		}
	});

	test("fails when the server is down", async () => {
		const server = serve(okHealth);
		const port = server.port as number;
		server.stop(true);
		const result = await checkHealth({ port, timeoutMs: 1000 });
		expect(result.ok).toBe(false);
	});

	test("fails when /health returns a non-ok status", async () => {
		const server = serve(
			() => new Response(JSON.stringify({ success: false }), { status: 503 }),
		);
		try {
			const result = await checkHealth({ port: server.port as number });
			expect(result.ok).toBe(false);
			expect(result.status).toBe(503);
		} finally {
			server.stop(true);
		}
	});

	test("fails when /health returns 200 with a non-ok payload", async () => {
		const server = serve(
			() =>
				new Response(
					JSON.stringify({ success: true, result: { status: "degraded" } }),
					{ headers: { "content-type": "application/json" } },
				),
		);
		try {
			const result = await checkHealth({ port: server.port as number });
			expect(result.ok).toBe(false);
			expect(result.error).toBe("health response not ok");
		} finally {
			server.stop(true);
		}
	});

	test("fails within the deadline when the server never responds", async () => {
		const server = serve(() => new Promise<Response>(() => {}));
		try {
			const started = performance.now();
			const result = await checkHealth({
				port: server.port as number,
				timeoutMs: 400,
			});
			const elapsed = performance.now() - started;
			expect(result.ok).toBe(false);
			expect(result.error).toBe("timeout");
			expect(elapsed).toBeLessThan(800);
		} finally {
			server.stop(true);
		}
	});

	test("reports timeout when HTTPS exhausts the budget instead of a fallback error", async () => {
		// First connection (HTTPS) hangs; a second connection (HTTP fallback)
		// would be destroyed immediately and return a different error.
		let connections = 0;
		const sockets: Socket[] = [];
		const server = createServer((socket) => {
			sockets.push(socket);
			socket.on("error", () => {});
			connections++;
			if (connections > 1) socket.destroy();
		});
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", () => resolve());
		});
		const address = server.address();
		if (!address || typeof address === "string") {
			throw new Error("expected a TCP address");
		}
		try {
			const started = performance.now();
			const result = await checkHealth({
				port: address.port,
				timeoutMs: 400,
			});
			const elapsed = performance.now() - started;
			expect(result.ok).toBe(false);
			expect(result.error).toBe("timeout");
			expect(elapsed).toBeLessThan(800);
		} finally {
			for (const socket of sockets) socket.destroy();
			server.close();
		}
	});
});
