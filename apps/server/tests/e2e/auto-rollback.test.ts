import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type DeviceSim, TestServer, type TestUser } from "../harness";

/** A new script version that fails right away is replaced by the last good one. */
let srv: TestServer;
let owner: TestUser;
let hook: ReturnType<typeof Bun.serve>;
const alerts: Record<string, unknown>[] = [];
const TRIAL_MS = 300;

const script = (body: string) =>
	`export class Main {\n constructor(ctx, env) { this.env = env; }\n ${body}\n}`;
const GOOD = script(`async onDeviceConnect() { console.log("good"); }`);
const BAD = script(`async onDeviceConnect() { throw new Error("no sensor"); }`);

beforeAll(async () => {
	hook = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch: async (request) => {
			alerts.push((await request.json()) as Record<string, unknown>);
			return new Response();
		},
	});
	srv = await TestServer.start({
		SCRIPT_TRIAL_MS: String(TRIAL_MS),
		ALERT_WEBHOOK_URL: `http://127.0.0.1:${hook.port}/`,
	});
	owner = await srv.register({ email: "rollback@example.com" });
	await srv.post("/v1/projects", {
		token: owner.token,
		body: { project_slug: "home", name: "Home" },
	});
});
afterAll(async () => {
	await srv.stop();
	hook.stop(true);
});

async function until<T>(read: () => Promise<T | null | undefined | false>) {
	const deadline = Date.now() + 4000;
	for (;;) {
		const value = await read();
		if (value) return value as T;
		if (Date.now() > deadline) throw new Error("timed out");
		await Bun.sleep(20);
	}
}

interface Status {
	current_version_id: string;
	rollback: { reason: string } | null;
}

/** One device that reconnects on reboot, as a board does. */
class Board {
	readonly path: string;
	private sim: DeviceSim | null = null;
	reboots = 0;
	constructor(readonly slug: string) {
		this.path = `/v1/projects/home/devices/${slug}`;
	}
	async create() {
		await srv.post("/v1/projects/home/devices", {
			token: owner.token,
			body: { device_id: this.slug },
		});
		return this;
	}
	async deploy(source: string, limit = 30): Promise<string> {
		const response = await srv.put(`${this.path}/script`, {
			token: owner.token,
			body: {
				script: source,
				entrypoint: "Main",
				alerts: [{ entity_id: "temp", condition: "above", value: limit }],
			},
		});
		expect(response.status).toBe(201);
		return (response.body as { result: { version_id: string } }).result
			.version_id;
	}
	async connect() {
		const sim = await srv.connectDevice(owner.token, "home", this.slug);
		this.sim = sim;
		sim.sendConnected();
		void (async () => {
			for (;;) {
				const command = await sim.nextCommand(60_000).catch(() => null);
				if (!command || this.sim !== sim) return;
				sim.respond(String(command.id), "command_result", {});
				if (command.type !== "reboot") continue;
				this.reboots++;
				await sim.close();
				await this.connect();
				return;
			}
		})();
	}
	async disconnect() {
		const { sim } = this;
		this.sim = null;
		await sim?.close();
	}
	async status() {
		const response = await srv.get(`${this.path}/status`, {
			token: owner.token,
		});
		return (response.body as { result: Status }).result;
	}
	async verified(version: string): Promise<boolean> {
		const response = await srv.get(`${this.path}/script/versions`, {
			token: owner.token,
		});
		return (
			response.body as { result: { version_id: string; verified: boolean }[] }
		).result.some((v) => v.version_id === version && v.verified);
	}
	/** A board that runs a version that passed its trial. */
	async withGoodVersion() {
		await this.create();
		const good = await this.deploy(GOOD);
		await this.connect();
		await until(() => this.verified(good));
		return good;
	}
}

describe("automatic rollback", () => {
	test("goes back when onDeviceConnect throws, and tells everywhere", async () => {
		const board = new Board("connect");
		const good = await board.withGoodVersion();
		const bad = await board.deploy(BAD, 99);
		const status = await until(async () => {
			const now = await board.status();
			return now.rollback && now;
		});
		expect(status).toMatchObject({
			current_version_id: good,
			rollback: {
				from_version_id: bad,
				to_version_id: good,
				reason: "[onDeviceConnect] Error: no sensor",
			},
		});
		// The alerts go back with the script.
		const rules = await srv.get(`${board.path}/alerts`, { token: owner.token });
		expect(rules.body).toMatchObject({ result: { rules: [{ value: 30 }] } });
		const logs = await until(async () => {
			const { text } = await srv.get(`${board.path}/logs`, {
				token: owner.token,
			});
			// The good version ran twice: before the deploy and after the rollback.
			return text.match(/\bgood\b/g)?.length === 2 && text;
		});
		expect(logs).toContain("failed right after its deploy");
		// One reboot for the deploy and one for the rollback.
		expect(board.reboots).toBe(2);
		const source = await srv.get(`${board.path}/script`, {
			token: owner.token,
		});
		expect(source.text).not.toContain("no sensor");
		await until(async () =>
			alerts.some((a) => a.event === "device.script_rolled_back"),
		);

		// The next deploy starts with a clean slate.
		await board.deploy(GOOD);
		expect((await board.status()).rollback).toBeNull();
		await board.disconnect();
	});

	test("goes back when the script does not load", async () => {
		const board = new Board("load");
		const good = await board.withGoodVersion();
		await board.deploy(`throw new Error("at import");\n${GOOD}`);
		const status = await until(async () => {
			const now = await board.status();
			return now.rollback && now;
		});
		expect(status.current_version_id).toBe(good);
		expect(status.rollback.reason).toContain("at import");
		await board.disconnect();
	});

	test("one error in another handler is not enough, three are", async () => {
		const board = new Board("handler");
		const good = await board.withGoodVersion();
		const flaky = script(
			`async onDeviceConnect() { let n = LIMIT; const t = setInterval(() => { if (n-- <= 0) return clearInterval(t); this.fail(); }, 5); }
			 fail() { throw new Error("later"); }`,
		);
		const once = await board.deploy(flaky.replace("LIMIT", "1"));
		await until(() => board.verified(once));
		expect((await board.status()).current_version_id).toBe(once);
		await board.deploy(flaky.replace("LIMIT", "3"));
		const status = await until(async () => {
			const now = await board.status();
			return now.rollback && now;
		});
		// The last one that worked, not the first.
		expect(status.current_version_id).toBe(once);
		expect(good).not.toBe(once);
		await board.disconnect();
	});

	test("stays when it is off, when nothing worked before, or after the trial", async () => {
		const off = new Board("off");
		await off.withGoodVersion();
		const changed = await srv.put(off.path, {
			token: owner.token,
			body: { auto_rollback: false },
		});
		expect(changed.body).toMatchObject({ result: { auto_rollback: false } });
		const bad = await off.deploy(BAD);

		const first = new Board("first");
		await first.create();
		const only = await first.deploy(BAD);
		await first.connect();

		const late = new Board("late");
		await late.withGoodVersion();
		const lateVersion = await late.deploy(
			script(
				`async onDeviceConnect() { for (let i = 0; i < 4; i++) setTimeout(() => { throw new Error("late"); }, ${TRIAL_MS * 2}); }`,
			),
		);
		await until(async () => {
			const logs = await srv.get(`${late.path}/logs`, { token: owner.token });
			return (logs.text.match(/Error: late/g)?.length ?? 0) >= 4;
		});
		await Bun.sleep(TRIAL_MS);
		for (const [board, version] of [
			[off, bad],
			[first, only],
			[late, lateVersion],
		] as const) {
			expect(await board.status()).toMatchObject({
				current_version_id: version,
				rollback: null,
			});
			await board.disconnect();
		}
	});
});
