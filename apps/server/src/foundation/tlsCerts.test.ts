import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureTlsMaterial } from "./tlsCerts";

let dir = "";

beforeAll(async () => {
	dir = await mkdtemp(join(tmpdir(), "tls-certs-test-"));
});

afterAll(async () => {
	if (dir) await rm(dir, { recursive: true, force: true });
});

describe("TLS material", () => {
	test("generates a CA/leaf chain with SANs and cross-signed standby", async () => {
		const material = await ensureTlsMaterial(dir, {
			hostname: "test-host",
			mdnsHostname: "devicesdk",
		});
		expect(material.fingerprint).toMatch(/^[a-f0-9]{64}$/);
		expect(material.sans.dns).toContain("test-host");
		expect(material.sans.dns).toContain("devicesdk.local");
		expect(material.sans.ips.length).toBeGreaterThan(0);
		// Only leaf + active CA are sent to devices; standby/cross stay on disk.
		expect(material.chainPem.match(/BEGIN CERTIFICATE/g)).toHaveLength(2);
		expect(material.chainPem).toContain(material.caPem.trim());
		expect(material.chainPem).not.toContain(material.standbyCaPem.trim());

		const verify = spawnSync(
			"openssl",
			[
				"verify",
				"-CAfile",
				join(dir, "tls", "ca.pem"),
				join(dir, "tls", "server.pem"),
			],
			{ encoding: "utf-8" },
		);
		expect(verify.status).toBe(0);
		const wrongHost = spawnSync(
			"openssl",
			[
				"verify",
				"-verify_hostname",
				"wrong.example",
				"-CAfile",
				join(dir, "tls", "ca.pem"),
				join(dir, "tls", "server.pem"),
			],
			{ encoding: "utf-8" },
		);
		expect(wrongHost.status).not.toBe(0);
		const ip = material.sans.ips[0];
		const rightHost = spawnSync(
			"openssl",
			[
				"verify",
				"-verify_ip",
				ip,
				"-CAfile",
				join(dir, "tls", "ca.pem"),
				join(dir, "tls", "server.pem"),
			],
			{ encoding: "utf-8" },
		);
		expect(rightHost.status).toBe(0);
		const cross = spawnSync(
			"openssl",
			[
				"verify",
				"-CAfile",
				join(dir, "tls", "ca.pem"),
				join(dir, "tls", "ca-standby-cross.pem"),
			],
			{ encoding: "utf-8" },
		);
		expect(cross.status).toBe(0);
	});

	test("refuses a partial CA key/cert pair instead of generating a new CA", async () => {
		const partial = await mkdtemp(join(tmpdir(), "tls-partial-"));
		await import("node:fs/promises").then(({ mkdir, writeFile }) =>
			mkdir(join(partial, "tls"), { recursive: true }).then(() =>
				writeFile(join(partial, "tls", "ca.pem"), "not a pair"),
			),
		);
		await expect(
			ensureTlsMaterial(partial, {
				hostname: "test-host",
				mdnsHostname: "devicesdk",
			}),
		).rejects.toThrow(/incomplete/);
		await rm(partial, { recursive: true, force: true });
	});

	test("is idempotent and keeps the leaf while SANs do not change", async () => {
		const first = await ensureTlsMaterial(dir, {
			hostname: "test-host",
			mdnsHostname: "devicesdk",
		});
		const second = await ensureTlsMaterial(dir, {
			hostname: "test-host",
			mdnsHostname: "devicesdk",
		});
		expect(second.fingerprint).toBe(first.fingerprint);
		expect(await readFile(join(dir, "tls", "server.pem"), "utf-8")).toBe(
			second.leafPem,
		);
	});
});

async function servedLeafFingerprint(port: number): Promise<string> {
	const { connect } = await import("node:tls");
	const { createHash } = await import("node:crypto");
	return new Promise((resolve, reject) => {
		const socket = connect(
			{ host: "127.0.0.1", port, rejectUnauthorized: false },
			() => {
				const cert = socket.getPeerCertificate();
				socket.end();
				resolve(
					createHash("sha256")
						.update(cert.raw as Buffer)
						.digest("hex"),
				);
			},
		);
		socket.on("error", reject);
	});
}

test("listener restart serves the rotated leaf (Bun reload TLS is insufficient)", async () => {
	const one = await ensureTlsMaterial(
		await mkdtemp(join(tmpdir(), "tls-r1-")),
		{
			hostname: "one",
			mdnsHostname: "one",
		},
	);
	const two = await ensureTlsMaterial(
		await mkdtemp(join(tmpdir(), "tls-r2-")),
		{
			hostname: "two",
			mdnsHostname: "two",
		},
	);
	let server = Bun.serve({
		port: 0,
		tls: { cert: one.leafPem, key: one.leafKeyPem },
		fetch: () => new Response("ok"),
	});
	const port = server.port as number;
	const first = await servedLeafFingerprint(port);
	server.stop(false);
	server = Bun.serve({
		port,
		tls: { cert: two.leafPem, key: two.leafKeyPem },
		fetch: () => new Response("ok"),
	});
	const second = await servedLeafFingerprint(port);
	server.stop();
	expect(second).not.toBe(first);
});
