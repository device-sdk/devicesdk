import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:tls";
import mqtt from "mqtt";

const PORT = 28446;
const MQTT_PORT = 28447;
const API = `https://127.0.0.1:${PORT}`;

async function waitForHealth(timeoutMs = 20_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		try {
			const res = await fetch(`${API}/health`, {
				tls: { rejectUnauthorized: false },
			} as unknown as RequestInit);
			if (res.ok) return;
		} catch {
			// not up yet
		}
		await Bun.sleep(100);
	}
	throw new Error("server did not become healthy");
}

describe("TLS listener rotation with a real WebSocket client", () => {
	test("stop(true) closes the device socket and it reconnects to the rotated leaf", async () => {
		const dataDir = await mkdtemp(join(tmpdir(), "dsdk-tls-rot-e2e-"));
		const server = Bun.spawn([process.execPath, "run", "src/server.ts"], {
			cwd: join(import.meta.dir, "../.."),
			env: {
				...process.env,
				DATA_DIR: dataDir,
				PORT: String(PORT),
				ENV: "production",
				TLS_ENABLED: "1",
				MDNS_ENABLED: "0",
				MQTT_ENABLED: "1",
				MQTT_PORT: String(MQTT_PORT),
				TLS_ROTATION_INTERVAL_MS: "1500",
			},
			stdout: "ignore",
			stderr: "ignore",
		});
		try {
			await waitForHealth();
			const email = `rot-${Date.now()}@example.com`;
			const registered = await fetch(`${API}/v1/auth/register`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email, password: "password123", name: "Rot" }),
				tls: { rejectUnauthorized: false },
			} as unknown as RequestInit);
			expect(registered.status).toBe(200);
			const cookie = (registered.headers.get("set-cookie") ?? "")
				.split(";")[0]
				.slice("devicesdk-session=".length);
			const api = (path: string, method = "GET", body?: unknown) =>
				fetch(`${API}${path}`, {
					method,
					headers: {
						Authorization: `Bearer ${cookie}`,
						"Content-Type": "application/json",
					},
					...(body ? { body: JSON.stringify(body) } : {}),
					tls: { rejectUnauthorized: false },
				} as unknown as RequestInit);
			expect(
				(
					await api("/v1/projects", "POST", {
						project_slug: "rotproj",
						name: "Rot",
					})
				).status,
			).toBe(201);
			expect(
				(
					await api("/v1/projects/rotproj/devices", "POST", {
						device_id: "c61",
					})
				).status,
			).toBe(201);
			expect(
				(
					await api("/v1/projects/rotproj/devices/c61/script", "PUT", {
						script: "export class Entry { async onDeviceConnect() {} }",
						entrypoint: "Entry",
					})
				).status,
			).toBe(201);
			const tokenRes = await api(
				"/v1/projects/rotproj/devices/c61/token",
				"POST",
			);
			expect(tokenRes.status).toBe(200);
			const deviceToken = (
				(await tokenRes.json()) as { result: { token: string } }
			).result.token;

			const caPem = await readFile(join(dataDir, "tls", "ca.pem"), "utf-8");
			const openSocket = () =>
				new Promise<WebSocket>((resolve, reject) => {
					const ws = new WebSocket(
						`wss://127.0.0.1:${PORT}/v1/projects/rotproj/devices/c61/connect/websocket`,
						{
							headers: { Authorization: `Bearer ${deviceToken}` },
							tls: { ca: caPem },
						} as unknown as string[],
					);
					const timer = setTimeout(
						() => reject(new Error("ws open timeout")),
						5000,
					);
					ws.addEventListener("open", () => {
						clearTimeout(timer);
						resolve(ws);
					});
					ws.addEventListener("error", (event) => {
						clearTimeout(timer);
						reject(
							new Error(
								`ws error ${String((event as ErrorEvent).message ?? event)}`,
							),
						);
					});
				});

			const openMqtt = () =>
				mqtt.connectAsync(`mqtts://127.0.0.1:${MQTT_PORT}`, {
					clientId: "rotproj/c61",
					username: "rotproj/c61",
					password: deviceToken,
					ca: caPem,
					reconnectPeriod: 0,
				});
			/** The certificate that the MQTT port uses, or null while it is closed. */
			const mqttLeaf = () =>
				new Promise<string | null>((resolve) => {
					const socket = connect(
						{ host: "127.0.0.1", port: MQTT_PORT, ca: caPem },
						() => {
							resolve(socket.getPeerCertificate().fingerprint256);
							socket.destroy();
						},
					);
					socket.once("error", () => resolve(null));
				});
			const oldMqttLeaf = await mqttLeaf();
			expect(oldMqttLeaf).not.toBeNull();
			const overMqtt = await openMqtt();
			const mqttClosed = new Promise<void>((resolve) => {
				overMqtt.once("close", () => resolve());
			});
			const first = await openSocket();
			const closed = new Promise<void>((resolve) => {
				first.addEventListener("close", () => resolve());
			});
			const oldLeaf = await readFile(
				join(dataDir, "tls", "server.pem"),
				"utf-8",
			);
			for (const name of ["server.pem", "server-key.pem", "server.json"]) {
				await unlink(join(dataDir, "tls", name)).catch(() => undefined);
			}
			await Promise.race([
				closed,
				Bun.sleep(8000).then(() => {
					throw new Error(
						"listener rotation did not close the active WebSocket",
					);
				}),
			]);
			const newLeaf = await readFile(
				join(dataDir, "tls", "server.pem"),
				"utf-8",
			);
			expect(newLeaf).not.toBe(oldLeaf);
			await waitForHealth(5000);

			const second = await openSocket();
			expect(second.readyState).toBe(WebSocket.OPEN);
			second.close();

			await mqttClosed;
			let newMqttLeaf: string | null = null;
			for (let i = 0; i < 50 && !newMqttLeaf; i++) {
				await Bun.sleep(100);
				newMqttLeaf = await mqttLeaf();
			}
			expect(newMqttLeaf).not.toBeNull();
			expect(newMqttLeaf).not.toBe(oldMqttLeaf);
			const again = await openMqtt();
			await again.endAsync();
		} finally {
			server.kill();
			await server.exited;
			await rm(dataDir, { recursive: true, force: true });
		}
	}, 40_000);
});
