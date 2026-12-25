import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	type DeviceSim,
	deviceScriptSource,
	TestServer,
	type TestUser,
} from "../harness";

/**
 * plans/025: bind MCP confirm execution to the dry_run plan.
 *
 * A plan token returned with dry_run/plan is opaque, single-use, short-lived
 * and bound to user, credential, tool, canonical arguments and state. These
 * tests try to break that guarantee: changed arguments, concurrent state
 * changes, expiry, another user/credential/project, replay and two parallel
 * confirms.
 */
const MCP_HEADERS = {
	"content-type": "application/json",
	accept: "application/json, text/event-stream",
};

interface ToolError {
	code: string;
	message: string;
	hint: string;
	docs: string;
	retryable: boolean;
	details?: Record<string, unknown>;
}

interface ToolOutcome {
	isError: boolean;
	result?: Record<string, unknown>;
	error?: ToolError;
}

function rpc(method: string, params: unknown, id = 1) {
	return { jsonrpc: "2.0", id, method, params };
}

function toolCall(name: string, args: Record<string, unknown> = {}) {
	return rpc("tools/call", { name, arguments: args });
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
	const call = (
		res.body as {
			result?: {
				isError?: boolean;
				structuredContent?: {
					result?: Record<string, unknown>;
					error?: ToolError;
				};
			};
		}
	).result;
	return {
		isError: call?.isError === true,
		result: call?.structuredContent?.result,
		error: call?.structuredContent?.error,
	};
}

let srv: TestServer;
let owner: TestUser;
let outsider: TestUser;
let ownerApiToken: string;
let secondOwnerApiToken: string;
let noticesApiToken: string;
const connectedSims: DeviceSim[] = [];
const simByKey = new Map<string, DeviceSim>();

async function connectReady(
	token: string,
	project: string,
	device: string,
): Promise<DeviceSim> {
	const sim = await srv.connectDevice(token, project, device);
	sim.startAutoAck();
	sim.sendConnected();
	const deadline = Date.now() + 5000;
	while (Date.now() < deadline) {
		const status = await srv.get(
			`/v1/projects/${project}/devices/${device}/status`,
			{ token },
		);
		if (
			(status.body as { result?: { capabilities?: string[] | null } }).result
				?.capabilities?.length
		)
			break;
		await Bun.sleep(25);
	}
	connectedSims.push(sim);
	simByKey.set(`${project}/${device}`, sim);
	return sim;
}

async function versionCount(
	project: string,
	device: string,
	token = owner.token,
): Promise<number> {
	const res = await srv.get(
		`/v1/projects/${project}/devices/${device}/script/versions`,
		{
			token,
		},
	);
	return (res.body as { result: unknown[] }).result.length;
}

async function uploadViaRest(
	project: string,
	device: string,
	entrypoint: string,
): Promise<string> {
	const res = await srv.put(
		`/v1/projects/${project}/devices/${device}/script`,
		{
			token: owner.token,
			body: { script: deviceScriptSource(entrypoint), entrypoint },
		},
	);
	expect(res.status).toBe(201);
	return (res.body as { result: { version_id: string } }).result.version_id;
}

function uploadArgs(project: string, device: string, entrypoint: string) {
	return {
		projectId: project,
		deviceId: device,
		script: deviceScriptSource(entrypoint),
		entrypoint,
	};
}

function noticeCodes(result: Record<string, unknown> | undefined) {
	const notices = result?.notices as
		| { code: string; message: string }[]
		| undefined;
	return notices?.map((notice) => notice.code);
}

async function makeApiToken(scopes: string[]): Promise<string> {
	const created = await srv.post("/v1/tokens", {
		token: owner.token,
		body: { scopes, description: `plan-binding ${scopes.join("+")}` },
	});
	expect(created.status).toBe(201);
	return (created.body as { result: { token: string } }).result.token;
}

beforeAll(async () => {
	srv = await TestServer.start();
	owner = await srv.register({
		email: `mcp-plan-binding-${crypto.randomUUID()}@example.com`,
	});
	for (const slug of [
		"plans",
		"plans2",
		"rename-state",
		"deploy-state",
		"offline",
	]) {
		await srv.post("/v1/projects", {
			token: owner.token,
			body: { project_slug: slug, name: slug },
		});
	}
	for (const [project, device] of [
		["plans", "off"],
		["plans2", "off"],
		["rename-state", "d"],
		["deploy-state", "d"],
		["offline", "off"],
	]) {
		await srv.post(`/v1/projects/${project}/devices`, {
			token: owner.token,
			body: { device_id: device, name: device },
		});
		await uploadViaRest(project, device, "Entry");
	}
	// Two versions on deploy-state so a deploy target and a later change exist.
	await uploadViaRest("deploy-state", "d", "Second");

	outsider = await srv.register({
		email: `mcp-plan-outsider-${crypto.randomUUID()}@example.com`,
	});
	await srv.post("/v1/projects", {
		token: outsider.token,
		body: { project_slug: "outsider", name: "Outsider" },
	});
	await srv.post("/v1/projects/outsider/devices", {
		token: outsider.token,
		body: { device_id: "off", name: "Off" },
	});
	await srv.put("/v1/projects/outsider/devices/off/script", {
		token: outsider.token,
		body: { script: deviceScriptSource("Entry"), entrypoint: "Entry" },
	});

	ownerApiToken = await makeApiToken(["read", "write"]);
	secondOwnerApiToken = await makeApiToken(["read", "write"]);
	// Dedicated credential for the ignored-control notice test so its extra
	// writes do not consume the shared token's per-class rate budget.
	noticesApiToken = await makeApiToken(["read", "write", "hardware"]);

	// Connect the devices used by token-binding tests: upload/deploy only
	// require confirm + plan_token while the device is connected (or unknown).
	// The `offline` project stays offline for the no-gate confirm test.
	await connectReady(owner.token, "plans", "off");
	await connectReady(owner.token, "plans2", "off");
	await connectReady(owner.token, "deploy-state", "d");
	await connectReady(outsider.token, "outsider", "off");
});

afterAll(async () => {
	for (const sim of connectedSims) await sim.close();
	await srv.stop();
});

describe("MCP plan_token binding", () => {
	test("every confirm-capable tool exposes plan_token in its input schema", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			body: rpc("tools/list", {}),
			headers: MCP_HEADERS,
		});
		const tools = (
			res.body as {
				result: {
					tools: {
						name: string;
						inputSchema?: { properties?: Record<string, unknown> };
					}[];
				};
			}
		).result.tools;
		for (const name of [
			"devicesdk_send_command",
			"devicesdk_upload_script",
			"devicesdk_deploy_version",
			"devicesdk_deploy_batch",
			"devicesdk_update_project",
			"devicesdk_update_device",
			"devicesdk_device_token_rotate",
			"devicesdk_backup_create",
			"devicesdk_ota_sign",
			"devicesdk_device_ota",
		]) {
			const tool = tools.find((t) => t.name === name);
			expect({
				name,
				planToken: "plan_token" in (tool?.inputSchema?.properties ?? {}),
			}).toEqual({ name, planToken: true });
		}
	});

	test("confirm without plan_token is refused and executes nothing", async () => {
		const before = await versionCount("plans", "off");
		const res = await mcpCall(srv, owner.token, "devicesdk_upload_script", {
			...uploadArgs("plans", "off", "NoToken"),
			confirm: true,
		});
		expect(res.isError).toBe(true);
		expect(res.error?.code).toBe("plan_token_required");
		expect(res.error?.details).toMatchObject({
			tool: "devicesdk_upload_script",
			reason: "missing",
		});
		expect(res.error?.hint).toContain("dry_run");
		expect(await versionCount("plans", "off")).toBe(before);
	});

	test("confirm without plan_token is ignored where confirm is not a gate", async () => {
		const beforeOffline = await versionCount("offline", "off");

		// Non-disruptive send_command: confirm was never a gate, so confirm:true
		// without a token executes as before.
		const command = await mcpCall(srv, owner.token, "devicesdk_send_command", {
			projectId: "plans",
			deviceId: "off",
			type: "set_gpio_state",
			payload: { pin: 5, state: "high" },
			confirm: true,
		});
		expect(command.isError).toBe(false);
		expect(command.result?.type).toBe("command_result");
		expect(command.result?.notices).toEqual([
			{ code: "confirm_ignored", message: expect.any(String) },
		]);

		// Known-offline upload: nothing restarts, so confirm:true without a
		// plan_token stores the version directly.
		const upload = await mcpCall(srv, owner.token, "devicesdk_upload_script", {
			...uploadArgs("offline", "off", "OfflineNoGate"),
			confirm: true,
		});
		expect(upload.isError).toBe(false);
		expect(typeof upload.result?.version_id).toBe("string");
		expect(upload.result?.device_rebooted).toBe(false);
		expect(upload.result?.notices).toEqual([
			{ code: "confirm_ignored", message: expect.any(String) },
		]);
		expect(await versionCount("offline", "off")).toBe(beforeOffline + 1);

		// Known-offline deploy: same rule.
		const versions = await srv.get(
			"/v1/projects/offline/devices/off/script/versions",
			{ token: owner.token },
		);
		const target = (
			versions.body as {
				result: { version_id: string; is_current: boolean }[];
			}
		).result.find((v) => !v.is_current);
		expect(target).toBeDefined();
		if (!target) return;
		const deploy = await mcpCall(srv, owner.token, "devicesdk_deploy_version", {
			projectId: "offline",
			deviceId: "off",
			versionId: target.version_id,
			confirm: true,
		});
		expect(deploy.isError).toBe(false);
		expect(deploy.result?.version_id).toBe(target.version_id);
		expect(deploy.result?.device_rebooted).toBe(false);
		expect(deploy.result?.notices).toEqual([
			{ code: "confirm_ignored", message: expect.any(String) },
		]);
	});

	test("ignored plan_token and confirm add notices without echoing the token", async () => {
		const fakeToken = "ignored-plan-token-value-9f3a";

		// Non-disruptive command with both confirm and an ignored plan_token.
		const command = await mcpCall(
			srv,
			noticesApiToken,
			"devicesdk_send_command",
			{
				projectId: "plans",
				deviceId: "off",
				type: "set_gpio_state",
				payload: { pin: 6, state: "low" },
				confirm: true,
				plan_token: fakeToken,
			},
		);
		expect(command.isError).toBe(false);
		expect(noticeCodes(command.result)).toEqual([
			"confirm_ignored",
			"plan_token_ignored",
		]);
		expect(command.result?.notices).toContainEqual({
			code: "plan_token_ignored",
			message:
				"plan_token was ignored: this call does not require one, so it was neither checked nor consumed.",
		});
		expect(JSON.stringify(command.result)).not.toContain(fakeToken);

		// Known-offline upload with both controls.
		const upload = await mcpCall(
			srv,
			noticesApiToken,
			"devicesdk_upload_script",
			{
				...uploadArgs("offline", "off", "IgnoredToken"),
				confirm: true,
				plan_token: fakeToken,
			},
		);
		expect(upload.isError).toBe(false);
		expect(noticeCodes(upload.result)).toEqual([
			"confirm_ignored",
			"plan_token_ignored",
		]);
		expect(JSON.stringify(upload.result)).not.toContain(fakeToken);

		// Known-offline upload with only an ignored plan_token.
		const uploadTokenOnly = await mcpCall(
			srv,
			noticesApiToken,
			"devicesdk_upload_script",
			{
				...uploadArgs("offline", "off", "TokenOnly"),
				plan_token: fakeToken,
			},
		);
		expect(uploadTokenOnly.isError).toBe(false);
		expect(noticeCodes(uploadTokenOnly.result)).toEqual(["plan_token_ignored"]);
		expect(JSON.stringify(uploadTokenOnly.result)).not.toContain(fakeToken);

		// Known-offline deploy with both controls.
		const versions = await srv.get(
			"/v1/projects/offline/devices/off/script/versions",
			{ token: noticesApiToken },
		);
		const target = (versions.body as { result: { version_id: string }[] })
			.result[0];
		expect(target).toBeDefined();
		if (!target) return;
		const deploy = await mcpCall(
			srv,
			noticesApiToken,
			"devicesdk_deploy_version",
			{
				projectId: "offline",
				deviceId: "off",
				versionId: target.version_id,
				confirm: true,
				plan_token: fakeToken,
			},
		);
		expect(deploy.isError).toBe(false);
		expect(noticeCodes(deploy.result)).toEqual([
			"confirm_ignored",
			"plan_token_ignored",
		]);
		expect(JSON.stringify(deploy.result)).not.toContain(fakeToken);

		// Calls without ignored controls do not carry the field.
		const normalCommand = await mcpCall(
			srv,
			noticesApiToken,
			"devicesdk_send_command",
			{
				projectId: "plans",
				deviceId: "off",
				type: "set_gpio_state",
				payload: { pin: 6, state: "high" },
			},
		);
		expect(normalCommand.isError).toBe(false);
		expect(normalCommand.result).not.toHaveProperty("notices");

		const normalUpload = await mcpCall(
			srv,
			noticesApiToken,
			"devicesdk_upload_script",
			uploadArgs("offline", "off", "NoControls"),
		);
		expect(normalUpload.isError).toBe(false);
		expect(normalUpload.result).not.toHaveProperty("notices");
	});

	test("notices are absent on dry_run, gated executions and errors, and ignored real tokens stay consumable", async () => {
		const fakeToken = "ignored-control-token-4c2e";

		// dry_run returns a plan, not an execution: no notices even with controls.
		const dry = await mcpCall(srv, noticesApiToken, "devicesdk_upload_script", {
			...uploadArgs("plans", "off", "DryRunControls"),
			dry_run: true,
			confirm: true,
			plan_token: fakeToken,
		});
		expect(dry.isError).toBe(false);
		expect(dry.result?.executed).toBe(false);
		expect(dry.result).not.toHaveProperty("notices");

		// A real gated execution consumes its token: no notices.
		const gatedArgs = uploadArgs("plans", "off", "GatedNoNotices");
		const gatedPlan = await mcpCall(
			srv,
			noticesApiToken,
			"devicesdk_upload_script",
			{ ...gatedArgs, dry_run: true },
		);
		expect(gatedPlan.isError).toBe(false);
		const gated = await mcpCall(
			srv,
			noticesApiToken,
			"devicesdk_upload_script",
			{
				...gatedArgs,
				confirm: true,
				plan_token: String(gatedPlan.result?.plan_token),
			},
		);
		expect(gated.isError).toBe(false);
		expect(typeof gated.result?.version_id).toBe("string");
		expect(gated.result).not.toHaveProperty("notices");

		// An error response with those controls is an error envelope, no notices.
		const offline = await mcpCall(
			srv,
			noticesApiToken,
			"devicesdk_send_command",
			{
				projectId: "offline",
				deviceId: "off",
				type: "set_gpio_state",
				payload: { pin: 1, state: "high" },
				confirm: true,
				plan_token: fakeToken,
			},
		);
		expect(offline.isError).toBe(true);
		expect(offline.error?.code).toBe("device_offline");
		expect(offline.result).toBeUndefined();
		expect(JSON.stringify(offline)).not.toContain('"notices"');

		// A real plan token ignored by a non-gate call was neither checked nor
		// consumed: its gated confirm still succeeds.
		const realArgs = uploadArgs("plans", "off", "RealIgnored");
		const realPlan = await mcpCall(
			srv,
			noticesApiToken,
			"devicesdk_upload_script",
			{ ...realArgs, dry_run: true },
		);
		expect(realPlan.isError).toBe(false);
		const realToken = String(realPlan.result?.plan_token);
		expect(realToken.length).toBeGreaterThanOrEqual(32);
		const ignored = await mcpCall(
			srv,
			noticesApiToken,
			"devicesdk_send_command",
			{
				projectId: "plans",
				deviceId: "off",
				type: "set_gpio_state",
				payload: { pin: 7, state: "high" },
				confirm: true,
				plan_token: realToken,
			},
		);
		expect(ignored.isError).toBe(false);
		expect(noticeCodes(ignored.result)).toEqual([
			"confirm_ignored",
			"plan_token_ignored",
		]);
		expect(JSON.stringify(ignored.result)).not.toContain(realToken);
		const confirmed = await mcpCall(
			srv,
			noticesApiToken,
			"devicesdk_upload_script",
			{ ...realArgs, confirm: true, plan_token: realToken },
		);
		expect(confirmed.isError).toBe(false);
		expect(typeof confirmed.result?.version_id).toBe("string");
		expect(confirmed.result).not.toHaveProperty("notices");
	});

	test("plans return distinct opaque tokens with a 5 minute expiry", async () => {
		const args = uploadArgs("plans", "off", "Opaque");
		const first = await mcpCall(srv, owner.token, "devicesdk_upload_script", {
			...args,
			dry_run: true,
		});
		const second = await mcpCall(srv, owner.token, "devicesdk_upload_script", {
			...args,
			dry_run: true,
		});
		expect(first.isError).toBe(false);
		expect(second.isError).toBe(false);
		const tokenA = String(first.result?.plan_token);
		const tokenB = String(second.result?.plan_token);
		expect(tokenA.length).toBeGreaterThanOrEqual(32);
		expect(tokenA).not.toBe(tokenB);
		expect(tokenA).not.toContain("Opaque");
		const row = srv.db
			.query(
				"SELECT created_at, expires_at FROM mcp_plan_tokens ORDER BY created_at DESC LIMIT 1",
			)
			.get() as { created_at: number; expires_at: number };
		expect(row.expires_at - row.created_at).toBe(5 * 60 * 1000);
	});

	test("confirm with different arguments than dry_run is plan_mismatch", async () => {
		const before = await versionCount("plans", "off");
		const dry = await mcpCall(srv, owner.token, "devicesdk_upload_script", {
			...uploadArgs("plans", "off", "Approved"),
			dry_run: true,
		});
		expect(dry.isError).toBe(false);
		const token = String(dry.result?.plan_token);

		// Different script/entrypoint with the approved token.
		const changed = await mcpCall(srv, owner.token, "devicesdk_upload_script", {
			...uploadArgs("plans", "off", "Changed"),
			confirm: true,
			plan_token: token,
		});
		expect(changed.isError).toBe(true);
		expect(changed.error?.code).toBe("plan_mismatch");
		expect(changed.error?.details).toMatchObject({
			reason: "args_mismatch",
		});
		expect(await versionCount("plans", "off")).toBe(before);

		// Changed target that does not exist still reports the plan mismatch.
		const changedMissing = await mcpCall(
			srv,
			owner.token,
			"devicesdk_upload_script",
			{
				...uploadArgs("plans", "ghost", "Approved"),
				confirm: true,
				plan_token: token,
			},
		);
		expect(changedMissing.isError).toBe(true);
		expect(changedMissing.error?.code).toBe("plan_mismatch");
		expect(await versionCount("plans", "off")).toBe(before);

		// Same token used with a different tool.
		const versions = await srv.get(
			"/v1/projects/plans/devices/off/script/versions",
			{ token: owner.token },
		);
		const anyVersion = (versions.body as { result: { version_id: string }[] })
			.result[0];
		const wrongTool = await mcpCall(
			srv,
			owner.token,
			"devicesdk_deploy_version",
			{
				projectId: "plans",
				deviceId: "off",
				versionId: anyVersion?.version_id,
				confirm: true,
				plan_token: token,
			},
		);
		expect(wrongTool.isError).toBe(true);
		expect(wrongTool.error?.code).toBe("plan_mismatch");
		expect(wrongTool.error?.details).toMatchObject({ reason: "tool_mismatch" });
		expect(await versionCount("plans", "off")).toBe(before);

		// The mismatches did not consume the token: the exact approved call works.
		const exact = await mcpCall(srv, owner.token, "devicesdk_upload_script", {
			...uploadArgs("plans", "off", "Approved"),
			confirm: true,
			plan_token: token,
		});
		expect(exact.isError).toBe(false);
		expect(typeof exact.result?.version_id).toBe("string");
		expect(await versionCount("plans", "off")).toBe(before + 1);
	});

	test("constructor-only payload difference is plan_mismatch", async () => {
		const dry = await mcpCall(srv, owner.token, "devicesdk_send_command", {
			projectId: "plans",
			deviceId: "off",
			type: "reboot",
			payload: JSON.parse('{"constructor":{"y":1}}'),
			dry_run: true,
		});
		expect(dry.isError).toBe(false);
		const changed = await mcpCall(srv, owner.token, "devicesdk_send_command", {
			projectId: "plans",
			deviceId: "off",
			type: "reboot",
			payload: JSON.parse('{"constructor":{"y":2}}'),
			confirm: true,
			plan_token: String(dry.result?.plan_token),
		});
		expect(changed.isError).toBe(true);
		expect(changed.error?.code).toBe("plan_mismatch");
		expect(changed.error?.details).toMatchObject({ reason: "args_mismatch" });
	});

	test("token from another project is plan_mismatch", async () => {
		const before = await versionCount("plans2", "off");
		const dry = await mcpCall(srv, owner.token, "devicesdk_upload_script", {
			...uploadArgs("plans", "off", "ProjectBound"),
			dry_run: true,
		});
		expect(dry.isError).toBe(false);
		const res = await mcpCall(srv, owner.token, "devicesdk_upload_script", {
			...uploadArgs("plans2", "off", "ProjectBound"),
			confirm: true,
			plan_token: String(dry.result?.plan_token),
		});
		expect(res.isError).toBe(true);
		expect(res.error?.code).toBe("plan_mismatch");
		expect(res.error?.details).toMatchObject({ reason: "args_mismatch" });
		expect(await versionCount("plans2", "off")).toBe(before);
	});

	test("state change between dry_run and confirm (CLI upload) is plan_state_changed", async () => {
		const before = await versionCount("plans", "off");
		const dry = await mcpCall(srv, owner.token, "devicesdk_upload_script", {
			...uploadArgs("plans", "off", "StatePlan"),
			dry_run: true,
		});
		expect(dry.isError).toBe(false);

		// Another session/CLI changes the device's current version.
		await uploadViaRest("plans", "off", "ConcurrentCli");
		const afterCli = await versionCount("plans", "off");
		expect(afterCli).toBe(before + 1);

		const res = await mcpCall(srv, owner.token, "devicesdk_upload_script", {
			...uploadArgs("plans", "off", "StatePlan"),
			confirm: true,
			plan_token: String(dry.result?.plan_token),
		});
		expect(res.isError).toBe(true);
		expect(res.error?.code).toBe("plan_state_changed");
		expect(res.error?.details).toMatchObject({
			tool: "devicesdk_upload_script",
			reason: "state_changed",
		});
		expect(await versionCount("plans", "off")).toBe(afterCli);
	});

	test("state change between deploy plan and confirm (another deploy) is plan_state_changed", async () => {
		const versionsRes = await srv.get(
			"/v1/projects/deploy-state/devices/d/script/versions",
			{ token: owner.token },
		);
		const versions = (
			versionsRes.body as {
				result: { version_id: string; is_current: boolean }[];
			}
		).result;
		const target = versions.find((v) => !v.is_current);
		expect(target).toBeDefined();
		if (!target) return;

		const dry = await mcpCall(srv, owner.token, "devicesdk_deploy_version", {
			projectId: "deploy-state",
			deviceId: "d",
			versionId: target.version_id,
			dry_run: true,
		});
		expect(dry.isError).toBe(false);

		// Concurrent deploy changes current_version_id and the version list.
		const concurrent = await srv.post(
			`/v1/projects/deploy-state/devices/d/script/versions/${target.version_id}/deploy`,
			{ token: owner.token },
		);
		expect(concurrent.status).toBe(200);

		const res = await mcpCall(srv, owner.token, "devicesdk_deploy_version", {
			projectId: "deploy-state",
			deviceId: "d",
			versionId: target.version_id,
			confirm: true,
			plan_token: String(dry.result?.plan_token),
		});
		expect(res.isError).toBe(true);
		expect(res.error?.code).toBe("plan_state_changed");
	});

	test("state change between delete plan and confirm (rename) is plan_state_changed", async () => {
		const dry = await mcpCall(srv, owner.token, "devicesdk_update_project", {
			projectId: "rename-state",
			action: "delete",
		});
		expect(dry.isError).toBe(false);
		const renamed = await srv.put("/v1/projects/rename-state", {
			token: owner.token,
			body: { name: "Renamed after plan" },
		});
		expect(renamed.status).toBe(200);

		const res = await mcpCall(srv, owner.token, "devicesdk_update_project", {
			projectId: "rename-state",
			action: "delete",
			confirm: true,
			plan_token: String(dry.result?.plan_token),
		});
		expect(res.isError).toBe(true);
		expect(res.error?.code).toBe("plan_state_changed");
		const project = await srv.get("/v1/projects/rename-state", {
			token: owner.token,
		});
		expect(project.status).toBe(200);
	});

	test("expired plan_token is plan_token_expired", async () => {
		const before = await versionCount("plans", "off");
		const dry = await mcpCall(srv, owner.token, "devicesdk_upload_script", {
			...uploadArgs("plans", "off", "Expired"),
			dry_run: true,
		});
		expect(dry.isError).toBe(false);
		srv.db.query("UPDATE mcp_plan_tokens SET expires_at = 1").run();

		const res = await mcpCall(srv, owner.token, "devicesdk_upload_script", {
			...uploadArgs("plans", "off", "Expired"),
			confirm: true,
			plan_token: String(dry.result?.plan_token),
		});
		expect(res.isError).toBe(true);
		expect(res.error?.code).toBe("plan_token_expired");
		expect(await versionCount("plans", "off")).toBe(before);
	});

	test("token from another user or credential is plan_token_invalid", async () => {
		const dry = await mcpCall(srv, owner.token, "devicesdk_upload_script", {
			...uploadArgs("plans", "off", "OwnerPlan"),
			dry_run: true,
		});
		expect(dry.isError).toBe(false);
		const token = String(dry.result?.plan_token);

		// Another user with their own existing project/device: the binding
		// check rejects the token before any REST change.
		const other = await mcpCall(
			srv,
			outsider.token,
			"devicesdk_upload_script",
			{
				...uploadArgs("outsider", "off", "OwnerPlan"),
				confirm: true,
				plan_token: token,
			},
		);
		expect(other.isError).toBe(true);
		expect(other.error?.code).toBe("plan_token_invalid");
		expect(other.error?.details).toMatchObject({ reason: "binding_mismatch" });

		// Another user naming the owner's project (invisible to them) still gets
		// the token binding error rather than a 404 about the project.
		const otherSameArgs = await mcpCall(
			srv,
			outsider.token,
			"devicesdk_upload_script",
			{
				...uploadArgs("plans", "off", "OwnerPlan"),
				confirm: true,
				plan_token: token,
			},
		);
		expect(otherSameArgs.isError).toBe(true);
		expect(otherSameArgs.error?.code).toBe("plan_token_invalid");
		expect(otherSameArgs.error?.details).toMatchObject({
			reason: "binding_mismatch",
		});

		// Same user, different API token (different credential identity).
		const apiDry = await mcpCall(
			srv,
			ownerApiToken,
			"devicesdk_upload_script",
			{
				...uploadArgs("plans", "off", "OwnerPlan"),
				dry_run: true,
			},
		);
		expect(apiDry.isError).toBe(false);
		const wrongCredential = await mcpCall(
			srv,
			secondOwnerApiToken,
			"devicesdk_upload_script",
			{
				...uploadArgs("plans", "off", "OwnerPlan"),
				confirm: true,
				plan_token: String(apiDry.result?.plan_token),
			},
		);
		expect(wrongCredential.isError).toBe(true);
		expect(wrongCredential.error?.code).toBe("plan_token_invalid");
		expect(wrongCredential.error?.details).toMatchObject({
			reason: "binding_mismatch",
		});
	});

	test("replay of an executed plan_token is plan_token_used", async () => {
		const before = await versionCount("plans", "off");
		const args = uploadArgs("plans", "off", "Replay");
		const dry = await mcpCall(srv, owner.token, "devicesdk_upload_script", {
			...args,
			dry_run: true,
		});
		const token = String(dry.result?.plan_token);
		const first = await mcpCall(srv, owner.token, "devicesdk_upload_script", {
			...args,
			confirm: true,
			plan_token: token,
		});
		expect(first.isError).toBe(false);
		const afterFirst = await versionCount("plans", "off");
		expect(afterFirst).toBe(before + 1);

		const replay = await mcpCall(srv, owner.token, "devicesdk_upload_script", {
			...args,
			confirm: true,
			plan_token: token,
		});
		expect(replay.isError).toBe(true);
		expect(replay.error?.code).toBe("plan_token_used");
		expect(await versionCount("plans", "off")).toBe(afterFirst);
	});

	test("two parallel confirms with one token execute exactly once", async () => {
		const before = await versionCount("plans", "off");
		const args = uploadArgs("plans", "off", "Parallel");
		const dry = await mcpCall(srv, owner.token, "devicesdk_upload_script", {
			...args,
			dry_run: true,
		});
		const token = String(dry.result?.plan_token);
		const [a, b] = await Promise.all([
			mcpCall(srv, owner.token, "devicesdk_upload_script", {
				...args,
				confirm: true,
				plan_token: token,
			}),
			mcpCall(srv, owner.token, "devicesdk_upload_script", {
				...args,
				confirm: true,
				plan_token: token,
			}),
		]);
		const successes = [a, b].filter((r) => !r.isError);
		const failures = [a, b].filter((r) => r.isError);
		expect(successes).toHaveLength(1);
		expect(failures).toHaveLength(1);
		expect(failures[0]?.error?.code).toBe("plan_token_used");
		expect(await versionCount("plans", "off")).toBe(before + 1);
	});
});
