import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type DeviceSim,
	deviceScriptSource,
	TestServer,
	type TestUser,
} from "../harness";

/**
 * Action control (plans/016 F2.3):
 * - per-token/per-class rate limits with Retry-After and the rate_limited
 *   envelope, on /mcp itself and on tool calls;
 * - send_command classifies commands, needs `confirm` for disruptive ones,
 *   and `dry_run` never reaches the device;
 * - upload_script/deploy_version need confirm when the device is connected.
 */
const MCP_HEADERS = {
	"content-type": "application/json",
	accept: "application/json, text/event-stream",
};

interface ToolCallResult {
	content: { type: string; text: string }[];
	structuredContent?: Record<string, unknown>;
	isError: boolean;
}

function rpc(method: string, params: unknown, id = 1) {
	return { jsonrpc: "2.0", id, method, params };
}

function toolCall(name: string, args: Record<string, unknown> = {}) {
	return rpc("tools/call", { name, arguments: args });
}

interface ToolOutcome {
	isError: boolean;
	result?: Record<string, unknown>;
	error?: {
		code: string;
		hint: string;
		retryable: boolean;
		details?: Record<string, unknown>;
	};
}

async function mcpCall(
	srv: TestServer,
	token: string,
	name: string,
	args: Record<string, unknown> = {},
): Promise<ToolOutcome> {
	const res = await srv.post("/mcp", {
		token,
		body: toolCall(name, args),
		headers: MCP_HEADERS,
	});
	const call = (res.body as { result?: ToolCallResult }).result;
	const structured = (call?.structuredContent ?? {}) as {
		success?: boolean;
		result?: Record<string, unknown>;
		error?: ToolOutcome["error"];
	};
	return {
		isError: call?.isError === true,
		result: structured.result,
		error: structured.error,
	};
}

/** Asserts no command frame reached the device within the window. */
async function expectNoCommand(device: DeviceSim): Promise<void> {
	let got: Record<string, unknown> | undefined;
	try {
		got = await device.nextCommand(300);
	} catch {
		return;
	}
	throw new Error(
		`device received an unexpected command: ${String(got?.type)}`,
	);
}

let srv: TestServer;
let owner: TestUser;
let device: DeviceSim | undefined;

beforeAll(async () => {
	srv = await TestServer.start();
	owner = await srv.register({
		email: `mcp-actions-${crypto.randomUUID()}@example.com`,
	});
	await srv.post("/v1/projects", {
		token: owner.token,
		body: { project_slug: "actions", name: "Actions" },
	});
	for (const slug of ["dev", "off"]) {
		await srv.post("/v1/projects/actions/devices", {
			token: owner.token,
			body: { device_id: slug, name: slug },
		});
	}
	await srv.put("/v1/projects/actions/devices/dev/script", {
		token: owner.token,
		body: { script: deviceScriptSource(), entrypoint: "Entry" },
	});
});

afterAll(async () => {
	await device?.close();
	await srv.stop();
});

async function versionCount(): Promise<number> {
	const res = await srv.get(
		"/v1/projects/actions/devices/dev/script/versions",
		{
			token: owner.token,
		},
	);
	return (res.body as { result: unknown[] }).result.length;
}

describe("send_command confirmation and dry_run", () => {
	test("disruptive commands plan first, then execute with confirm", async () => {
		device = await srv.connectDevice(owner.token, "actions", "dev");
		device.sendConnected();
		const deadline = Date.now() + 5000;
		while (Date.now() < deadline) {
			const status = await srv.get("/v1/projects/actions/devices/dev/status", {
				token: owner.token,
			});
			const result = (
				status.body as { result?: { capabilities?: string[] | null } }
			).result;
			// Commands need the handshake, which comes after `connected`.
			if (result?.capabilities?.length) break;
			await Bun.sleep(25);
		}

		// reboot without confirm: a plan, not a command.
		const plan = await mcpCall(srv, owner.token, "devicesdk_send_command", {
			projectId: "actions",
			deviceId: "dev",
			type: "reboot",
		});
		expect(plan.isError).toBe(false);
		expect(plan.result?.requires_confirmation).toBe(true);
		expect(plan.result?.executed).toBe(false);
		expect(plan.result?.dry_run).toBe(false);
		const planBody = plan.result?.plan as Record<string, unknown>;
		expect(planBody.command).toBe("reboot");
		expect(planBody.command_class).toBe("disrupt");
		expect(plan.result?.how_to_confirm).toContain("confirm: true");
		expect(typeof plan.result?.plan_token).toBe("string");
		const validation = plan.result?.validation as Record<string, unknown>;
		expect(validation.device_connected).toBe(true);
		expect(validation.command_supported).toBe(true);
		expect(validation.would_succeed).toBe(true);
		await expectNoCommand(device);

		// dry_run with confirm: still a plan (dry_run always wins).
		const dry = await mcpCall(srv, owner.token, "devicesdk_send_command", {
			projectId: "actions",
			deviceId: "dev",
			type: "reboot",
			dry_run: true,
			confirm: true,
		});
		expect(dry.result?.dry_run).toBe(true);
		expect(dry.result?.requires_confirmation).toBe(false);
		expect(dry.result?.executed).toBe(false);
		await expectNoCommand(device);

		// confirm: the real command is forwarded and its response returned.
		const pending = device.nextCommand();
		const executedPromise = mcpCall(
			srv,
			owner.token,
			"devicesdk_send_command",
			{
				projectId: "actions",
				deviceId: "dev",
				type: "reboot",
				confirm: true,
				plan_token: plan.result?.plan_token,
			},
		);
		const frame = await pending;
		expect(frame.type).toBe("reboot");
		device.respond(String(frame.id), "command_result", { rebooted: true });
		const executed = await executedPromise;
		expect(executed.isError).toBe(false);
		expect(executed.result?.type).toBe("command_result");

		// Non-disruptive: no confirmation needed, the command goes straight out.
		const gpioPending = device.nextCommand();
		const gpioCall = mcpCall(srv, owner.token, "devicesdk_send_command", {
			projectId: "actions",
			deviceId: "dev",
			type: "set_gpio_state",
			payload: { pin: 5, state: "high" },
		});
		const gpioFrame = await gpioPending;
		expect(gpioFrame.type).toBe("set_gpio_state");
		device.respond(String(gpioFrame.id), "command_result", { ok: true });
		const gpioOutcome = await gpioCall;
		expect(gpioOutcome.isError).toBe(false);
		expect(gpioOutcome.result?.type).toBe("command_result");
	});

	test("dry_run validates the payload against the REST 4 KB limit", async () => {
		const tooBig = await mcpCall(srv, owner.token, "devicesdk_send_command", {
			projectId: "actions",
			deviceId: "dev",
			type: "set_gpio_state",
			payload: { pin: 5, state: "high", blob: "x".repeat(5000) },
			dry_run: true,
		});
		expect(tooBig.isError).toBe(false);
		const bigValidation = tooBig.result?.validation as Record<string, unknown>;
		expect(bigValidation.payload_valid).toBe(false);
		expect(bigValidation.would_succeed).toBe(false);
		expect(Number(bigValidation.payload_bytes)).toBeGreaterThan(4096);
		expect(String(tooBig.result?.how_to_confirm)).toContain("4096");
		await expectNoCommand(device as DeviceSim);

		const ok = await mcpCall(srv, owner.token, "devicesdk_send_command", {
			projectId: "actions",
			deviceId: "dev",
			type: "set_gpio_state",
			payload: { pin: 5, state: "high" },
			dry_run: true,
		});
		const okValidation = ok.result?.validation as Record<string, unknown>;
		expect(okValidation.payload_valid).toBe(true);
		expect(okValidation.would_succeed).toBe(true);
	});

	test("dry_run on a missing device is not_found, not a plan", async () => {
		const res = await mcpCall(srv, owner.token, "devicesdk_send_command", {
			projectId: "actions",
			deviceId: "ghost",
			type: "get_pin_state",
			payload: { pin: 1, mode: "digital" },
			dry_run: true,
		});
		expect(res.isError).toBe(true);
		expect(res.error?.code).toBe("not_found");
	});
});

describe("upload_script / deploy_version plans", () => {
	test("upload validates locally and needs confirm while connected", async () => {
		const before = await versionCount();

		const invalid = await mcpCall(srv, owner.token, "devicesdk_upload_script", {
			projectId: "actions",
			deviceId: "dev",
			script: "export class Other {}",
			entrypoint: "Missing",
			dry_run: true,
		});
		expect(invalid.isError).toBe(true);
		expect(invalid.error?.code).toBe("invalid_request");
		expect(JSON.stringify(invalid.error?.details?.errors)).toContain(
			"Script does not export",
		);
		expect(await versionCount()).toBe(before);

		const dry = await mcpCall(srv, owner.token, "devicesdk_upload_script", {
			projectId: "actions",
			deviceId: "dev",
			script: deviceScriptSource("v2"),
			entrypoint: "v2",
			dry_run: true,
		});
		expect(dry.isError).toBe(false);
		expect(dry.result?.dry_run).toBe(true);
		expect(dry.result?.executed).toBe(false);
		expect(
			(dry.result?.validation as Record<string, unknown>).script_valid,
		).toBe(true);
		expect(await versionCount()).toBe(before);

		const unconfirmed = await mcpCall(
			srv,
			owner.token,
			"devicesdk_upload_script",
			{
				projectId: "actions",
				deviceId: "dev",
				script: deviceScriptSource("v2"),
				entrypoint: "v2",
			},
		);
		expect(unconfirmed.isError).toBe(false);
		expect(unconfirmed.result?.requires_confirmation).toBe(true);
		expect(unconfirmed.result?.executed).toBe(false);
		expect(typeof unconfirmed.result?.plan_token).toBe("string");
		expect(await versionCount()).toBe(before);

		// Confirmed upload stores a version and restarts the connected device.
		const rebootFrame = device?.nextCommand();
		const confirmed = await mcpCall(
			srv,
			owner.token,
			"devicesdk_upload_script",
			{
				projectId: "actions",
				deviceId: "dev",
				script: deviceScriptSource("v2"),
				entrypoint: "v2",
				confirm: true,
				plan_token: unconfirmed.result?.plan_token,
			},
		);
		expect(confirmed.isError).toBe(false);
		expect(typeof confirmed.result?.version_id).toBe("string");
		expect(await versionCount()).toBe(before + 1);
		const reboot = await rebootFrame;
		expect(reboot?.type).toBe("reboot");
	});

	test("deploy plans current -> target and needs confirm while connected", async () => {
		const versions = await srv.get(
			"/v1/projects/actions/devices/dev/script/versions",
			{ token: owner.token },
		);
		const target = (
			versions.body as { result: { version_id: string; is_current: boolean }[] }
		).result.find((v) => !v.is_current);
		expect(target).toBeDefined();
		if (!target) return;

		const dry = await mcpCall(srv, owner.token, "devicesdk_deploy_version", {
			projectId: "actions",
			deviceId: "dev",
			versionId: target.version_id,
			dry_run: true,
		});
		expect(dry.isError).toBe(false);
		const plan = dry.result?.plan as Record<string, unknown>;
		expect(plan.to_version_id).toBe(target.version_id);
		expect(plan.restarts_device).toBe(true);
		expect(
			(dry.result?.validation as Record<string, unknown>).version_exists,
		).toBe(true);

		const unconfirmed = await mcpCall(
			srv,
			owner.token,
			"devicesdk_deploy_version",
			{
				projectId: "actions",
				deviceId: "dev",
				versionId: target.version_id,
			},
		);
		expect(unconfirmed.result?.requires_confirmation).toBe(true);
		expect(typeof unconfirmed.result?.plan_token).toBe("string");
		await expectNoCommand(device as DeviceSim);

		const rebootFrame = device?.nextCommand();
		const confirmed = await mcpCall(
			srv,
			owner.token,
			"devicesdk_deploy_version",
			{
				projectId: "actions",
				deviceId: "dev",
				versionId: target.version_id,
				confirm: true,
				plan_token: unconfirmed.result?.plan_token,
			},
		);
		expect(confirmed.isError).toBe(false);
		expect(confirmed.result?.version_id).toBe(target.version_id);
		const reboot = await rebootFrame;
		expect(reboot?.type).toBe("reboot");
	});

	test("uploading to an offline device needs no confirmation", async () => {
		const res = await mcpCall(srv, owner.token, "devicesdk_upload_script", {
			projectId: "actions",
			deviceId: "off",
			script: deviceScriptSource("Offline"),
			entrypoint: "Offline",
		});
		expect(res.isError).toBe(false);
		expect(typeof res.result?.version_id).toBe("string");
		expect(res.result?.device_rebooted).toBe(false);
	});
});

describe("instructions promise implemented behaviour", () => {
	test("confirm/dry_run are real arguments of the tools the instructions name", async () => {
		const user = await srv.register({
			email: `mcp-promises-${crypto.randomUUID()}@example.com`,
		});
		const res = await srv.post("/mcp", {
			token: user.token,
			body: rpc("tools/list", {}),
			headers: MCP_HEADERS,
		});
		const tools = (
			res.body as {
				result: {
					tools: { name: string; inputSchema?: { properties?: object } }[];
				};
			}
		).result.tools;
		for (const name of [
			"devicesdk_send_command",
			"devicesdk_upload_script",
			"devicesdk_deploy_version",
		]) {
			const tool = tools.find((t) => t.name === name);
			const properties = (tool?.inputSchema?.properties ?? {}) as Record<
				string,
				unknown
			>;
			expect({ name, confirm: "confirm" in properties }).toEqual({
				name,
				confirm: true,
			});
			expect({ name, dryRun: "dry_run" in properties }).toEqual({
				name,
				dryRun: true,
			});
			expect({ name, planToken: "plan_token" in properties }).toEqual({
				name,
				planToken: true,
			});
		}
	});
});

describe("rate limits", () => {
	let limited: TestServer;
	let limitedUser: TestUser;

	beforeAll(async () => {
		limited = await TestServer.start({
			MCP_RATE_LIMIT_READ_PER_MIN: "2",
			MCP_RATE_LIMIT_WRITE_PER_MIN: "1",
			MCP_RATE_LIMIT_HARDWARE_PER_MIN: "1",
			MCP_RATE_LIMIT_REQUESTS_PER_MIN: "100",
			// A nonexistent path keeps this test independent of dist/docs-index.sqlite.
			DOCS_INDEX_PATH: join(
				tmpdir(),
				`dsdk-mcp-missing-docs-${crypto.randomUUID()}.sqlite`,
			),
		});
		limitedUser = await limited.register({
			email: `mcp-limited-${crypto.randomUUID()}@example.com`,
		});
		await limited.post("/v1/projects", {
			token: limitedUser.token,
			body: { project_slug: "limited", name: "Limited" },
		});
	});

	afterAll(async () => {
		await limited.stop();
	});

	test("a read tool over budget answers rate_limited with Retry-After seconds", async () => {
		for (let i = 0; i < 2; i++) {
			const ok = await mcpCall(limited, limitedUser.token, "devicesdk_whoami");
			expect(ok.isError).toBe(false);
		}
		const refused = await mcpCall(
			limited,
			limitedUser.token,
			"devicesdk_whoami",
		);
		expect(refused.isError).toBe(true);
		expect(refused.error?.code).toBe("rate_limited");
		expect(refused.error?.retryable).toBe(true);
		expect(refused.error?.details?.bucket).toBe("read");
		expect(
			Number(refused.error?.details?.retry_after_seconds),
		).toBeGreaterThanOrEqual(1);
		expect(refused.error?.hint).toContain("retry_after_seconds");
	});

	test("classes have separate budgets", async () => {
		// read bucket is exhausted above; a write still works once.
		const write = await mcpCall(
			limited,
			limitedUser.token,
			"devicesdk_env_set",
			{
				projectId: "limited",
				vars: { A: "1" },
			},
		);
		expect(write.isError).toBe(false);

		const secondWrite = await mcpCall(
			limited,
			limitedUser.token,
			"devicesdk_env_set",
			{ projectId: "limited", vars: { B: "2" } },
		);
		expect(secondWrite.error?.code).toBe("rate_limited");
		expect(secondWrite.error?.details?.bucket).toBe("write");

		// hardware bucket is still untouched: the first call reaches the handler
		// (device_offline), the second is refused by the limiter.
		const first = await mcpCall(
			limited,
			limitedUser.token,
			"devicesdk_send_command",
			{
				projectId: "limited",
				deviceId: "nope",
				type: "get_pin_state",
				payload: { pin: 1, mode: "digital" },
			},
		);
		expect(first.error?.code).toBe("not_found");
		const second = await mcpCall(
			limited,
			limitedUser.token,
			"devicesdk_send_command",
			{
				projectId: "limited",
				deviceId: "nope",
				type: "get_pin_state",
				payload: { pin: 1, mode: "digital" },
			},
		);
		expect(second.error?.code).toBe("rate_limited");
		expect(second.error?.details?.bucket).toBe("hardware");
	});

	test("docs tools spend the shared read bucket", async () => {
		const docsUser = await limited.register({
			email: `mcp-limited-docs-${crypto.randomUUID()}@example.com`,
		});
		// The server here has no docs index, but the limiter runs before the
		// index lookup: the first two calls are answered (with docs_index_missing)
		// and the third by the read bucket.
		for (let i = 0; i < 2; i++) {
			const res = await mcpCall(
				limited,
				docsUser.token,
				"devicesdk_docs_search",
				{ query: "gpio" },
			);
			expect(res.isError).toBe(true);
			expect(res.error?.code).toBe("docs_index_missing");
		}
		const refused = await mcpCall(
			limited,
			docsUser.token,
			"devicesdk_docs_search",
			{ query: "gpio" },
		);
		expect(refused.error?.code).toBe("rate_limited");
		expect(refused.error?.details?.bucket).toBe("read");

		const readRefused = await mcpCall(
			limited,
			docsUser.token,
			"devicesdk_docs_read",
			{ path: "/mcp/" },
		);
		expect(readRefused.error?.code).toBe("rate_limited");
	});

	test("one token's budget does not affect another token", async () => {
		const other = await limited.register({
			email: `mcp-limited-other-${crypto.randomUUID()}@example.com`,
		});
		const ok = await mcpCall(limited, other.token, "devicesdk_whoami");
		expect(ok.isError).toBe(false);
	});
});

describe("request-level rate limit", () => {
	let strict: TestServer;
	let user: TestUser;

	beforeAll(async () => {
		strict = await TestServer.start({ MCP_RATE_LIMIT_REQUESTS_PER_MIN: "1" });
		user = await strict.register({
			email: `mcp-strict-${crypto.randomUUID()}@example.com`,
		});
	});

	afterAll(async () => {
		await strict.stop();
	});

	test("over budget POST /mcp -> 429 with Retry-After and a JSON-RPC error envelope", async () => {
		const first = await strict.post("/mcp", {
			token: user.token,
			body: rpc("tools/list", {}),
			headers: MCP_HEADERS,
		});
		expect(first.status).toBe(200);

		const refused = await strict.post("/mcp", {
			token: user.token,
			body: rpc("tools/list", {}),
			headers: MCP_HEADERS,
		});
		expect(refused.status).toBe(429);
		const retryAfter = Number(refused.headers.get("retry-after"));
		expect(retryAfter).toBeGreaterThanOrEqual(1);

		const body = refused.body as {
			jsonrpc: string;
			id: null;
			error: { data: { code: string; retryable: boolean; details: object } };
		};
		expect(body.jsonrpc).toBe("2.0");
		expect(body.id).toBeNull();
		expect(body.error.data.code).toBe("rate_limited");
		expect(body.error.data.retryable).toBe(true);
		expect(body.error.data.details).toMatchObject({ bucket: "requests" });
	});
});
