import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { AgentSurface } from "./agent.ts";
import { SimulatedDevice } from "./device.ts";
import { cliEntryPath, type RunningServer, resolveNode } from "./server.ts";
import type { Precondition } from "./types.ts";
import { asRecord, waitFor } from "./util.ts";

export interface ScenarioContextOptions {
	scenarioId: string;
	runDir: string;
	workspace: string;
	home: string;
	tmp: string;
	server: RunningServer;
	token: string;
	bunBinary: string;
	nodeBinary?: string;
	cliEntry?: string;
}

export class ScenarioContext {
	readonly scenarioId: string;
	readonly workspace: string;
	readonly home: string;
	readonly tmp: string;
	readonly server: RunningServer;
	readonly token: string;
	readonly agent: AgentSurface;
	readonly fixturePreconditions: Precondition[] = [];
	private readonly devices: SimulatedDevice[] = [];

	constructor(options: ScenarioContextOptions) {
		this.scenarioId = options.scenarioId;
		this.workspace = options.workspace;
		this.home = options.home;
		this.tmp = options.tmp;
		this.server = options.server;
		this.token = options.token;
		this.fixturePreconditions.push(
			{
				step: "server",
				reason:
					"Harness booted apps/server/src/server.ts on loopback with a fresh disposable DATA_DIR, mDNS disabled and firmware version markers pre-seeded from firmware/*/package.json.",
				realAgentEquivalent:
					"A real agent runs against a DeviceSDK server that an operator or user already started and configured; it does not boot or seed the server.",
				performedBy: "fixture",
				countedInCalls: false,
			},
			{
				step: "docs-index",
				reason:
					"Harness built a local SQLite docs index from apps/docs/src/content/docs and passed DOCS_INDEX_PATH to the server.",
				realAgentEquivalent:
					"A deployed server ships with its docs index already built; the agent does not build or point the server at a local index.",
				performedBy: "fixture",
				countedInCalls: false,
			},
			{
				step: "admin-token",
				reason:
					"Harness registered a throwaway user over REST and minted an admin API token before the scripted agent started.",
				realAgentEquivalent:
					"A real agent needs a human to create an account, log in and mint an API token in the dashboard, or an operator to pre-provision DEVICESDK_TOKEN. This is a human prerequisite, not something the agent can do alone.",
				performedBy: "fixture",
				countedInCalls: false,
			},
			{
				step: "offline-node-modules",
				reason:
					"Harness symlinked @devicesdk/core, @devicesdk/cli, typescript and @types into a shared node_modules above scenario workspaces so scaffolded projects resolve modules without registry access.",
				realAgentEquivalent:
					"A real agent either has network access for package installation or starts in a workspace whose dependencies are already installed.",
				performedBy: "fixture",
				countedInCalls: false,
			},
		);
		mkdirSync(this.home, { recursive: true });
		mkdirSync(this.tmp, { recursive: true });
		const nodeBinary = options.nodeBinary ?? resolveNode();
		const cliEntry = options.cliEntry ?? cliEntryPath();
		this.agent = new AgentSurface({
			baseUrl: options.server.baseUrl,
			token: options.token,
			cliEntry,
			nodeBinary,
			workspace: this.workspace,
			env: {
				PATH: process.env.PATH ?? "/usr/bin:/bin",
				HOME: this.home,
				TMPDIR: this.tmp,
				DEVICESDK_API_URL: options.server.baseUrl,
				DEVICESDK_TOKEN: options.token,
				NO_COLOR: "1",
				CI: "1",
				// Defense in depth for offline runs: if any command unexpectedly
				// tries to install dependencies, fail fast instead of hitting a
				// registry.
				npm_config_offline: "true",
				npm_config_audit: "false",
				npm_config_fund: "false",
				npm_config_cache: join(this.home, ".npm-cache"),
			},
		});
	}

	async startDevice(
		projectId: string,
		deviceId: string,
	): Promise<SimulatedDevice> {
		if (
			!this.fixturePreconditions.some(
				(item) => item.step === "simulated-device",
			)
		) {
			this.fixturePreconditions.push({
				step: "simulated-device",
				reason:
					"Harness connected a simulated device speaking the public device WebSocket protocol (command acks, reboot and reconnect) and waits on REST status/log endpoints to synchronize deterministic steps.",
				realAgentEquivalent:
					"A real agent needs a physical or virtual device already flashed and connected; the fixture stands in for that hardware and its REST waits are test synchronization, not agent actions.",
				performedBy: "fixture",
				countedInCalls: false,
			});
		}
		const url = `${this.server.wsBase}/v1/projects/${projectId}/devices/${deviceId}/connect/websocket?versionId=latest`;
		const device = new SimulatedDevice(url, this.token);
		await device.start();
		this.devices.push(device);
		return device;
	}

	private async restGet(path: string): Promise<Record<string, unknown>> {
		const res = await fetch(`${this.server.baseUrl}${path}`, {
			headers: { authorization: `Bearer ${this.token}` },
		});
		const text = await res.text();
		let parsed: unknown = null;
		try {
			parsed = text ? JSON.parse(text) : null;
		} catch {
			parsed = null;
		}
		if (!res.ok) {
			throw new Error(
				`Fixture REST GET ${path} failed (${res.status}): ${text}`,
			);
		}
		const result = asRecord(parsed)?.result;
		return asRecord(result) ?? {};
	}

	/**
	 * Fixture synchronization (not an agent action): waits for the server to
	 * reflect a device status predicate so the decided next agent call is
	 * deterministic instead of racing the runtime.
	 */
	async waitForDeviceStatus(
		projectId: string,
		deviceId: string,
		predicate: (status: Record<string, unknown>) => boolean,
		description: string,
		timeoutMs = 5_000,
	): Promise<Record<string, unknown>> {
		let last: Record<string, unknown> = {};
		await waitFor(
			async () => {
				last = await this.restGet(
					`/v1/projects/${projectId}/devices/${deviceId}/status`,
				);
				return predicate(last);
			},
			{
				timeoutMs,
				description: `${description} (last: ${JSON.stringify(last).slice(0, 400)})`,
			},
		);
		return last;
	}

	async waitForDeviceLog(
		projectId: string,
		deviceId: string,
		contains: string,
		timeoutMs = 5_000,
	): Promise<void> {
		await waitFor(
			async () => {
				const page = await this.restGet(
					`/v1/projects/${projectId}/devices/${deviceId}/logs?limit=100`,
				);
				const logs = Array.isArray(page.logs) ? page.logs : [];
				return logs.some((entry) => {
					const rec = asRecord(entry);
					return (
						typeof rec?.message === "string" && rec.message.includes(contains)
					);
				});
			},
			{
				timeoutMs,
				description: `a device log containing ${JSON.stringify(contains)}`,
			},
		);
	}

	async cleanup(): Promise<void> {
		await Promise.allSettled(this.devices.map((device) => device.stop()));
		await this.server.stop();
		rmSync(this.workspace, { recursive: true, force: true });
	}
}
