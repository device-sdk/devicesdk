import { afterAll, beforeAll, expect, test } from "bun:test";
import { ROUTE_SCOPES } from "../../src/foundation/routeScopes";
import { TestServer } from "../harness";

let srv: TestServer;
beforeAll(async () => {
	srv = await TestServer.start();
});
afterAll(() => srv.stop());

const SCRIPT = {
	script: "export class Lamp { async ping() { return 1; } }",
	entrypoint: "Lamp",
};
type Body = { code?: string; error?: string; result: Record<string, never> };

async function shared(slug: string, role: "view" | "edit") {
	const owner = await srv.scaffold({ projectSlug: slug });
	const member = await srv.register();
	const res = await srv.put(`/v1/projects/${slug}/members`, {
		token: owner.auth.token,
		body: { email: member.user.email.toUpperCase(), role },
	});
	expect(res.body).toMatchObject({
		result: { user_id: member.user.id, role },
	});
	return { owner: owner.auth, member, path: `/v1/projects/${slug}` };
}

test("the role decides every route of a shared project", async () => {
	for (const role of ["view", "edit"] as const) {
		const { member, path } = await shared(`roles-${role}`, role);
		for (const { method, path: route, policy } of ROUTE_SCOPES) {
			if (!route.startsWith("/v1/projects/:projectId")) continue;
			if (policy === "device") continue;
			const url = route
				.replace("/v1/projects/:projectId", path)
				.replace(":deviceId", "dev")
				.replace(":userId", "somebody")
				.replace(/:\w+/g, "x1");
			const res = await srv.request(method, url, {
				token: member.token,
				body: BODIES[`${method} ${route}`],
			});
			const allowed =
				policy === "read" ||
				(role === "edit" && (policy === "write" || policy === "hardware"));
			const code = (res.body as Body | null)?.code;
			expect({ method, route, denied: code === "insufficient_role" }).toEqual({
				method,
				route,
				denied: !allowed,
			});
			if (!allowed) expect(res.status).toBe(403);
		}
	}
});

/** Bodies that pass the validation, which comes before the role. */
const BODIES: Record<string, unknown> = {
	"PUT /v1/projects/:projectId": { name: "x" },
	"PUT /v1/projects/:projectId/members": { email: "a@b.co", role: "view" },
	"PUT /v1/projects/:projectId/env": { vars: { A: "1" } },
	"POST /v1/projects/:projectId/devices": { device_id: "other" },
	"PUT /v1/projects/:projectId/devices/:deviceId": { name: "x" },
	"PUT /v1/projects/:projectId/devices/:deviceId/kv/:key": { value: 1 },
	"PUT /v1/projects/:projectId/devices/:deviceId/entities": { entities: [] },
	"POST /v1/projects/:projectId/devices/:deviceId/firmware": {
		device_type: "esp32c61",
	},
	"POST /v1/projects/:projectId/devices/:deviceId/command": {
		type: "reboot",
		payload: {},
	},
	"POST /v1/projects/:projectId/devices/:deviceId/call/:method": { args: [] },
	"POST /v1/projects/:projectId/devices/:deviceId/alerts": {
		entity_id: "t",
		condition: "above",
		value: 3,
	},
	"POST /v1/projects/:projectId/devices/:deviceId/webhooks": { method: "ping" },
	"PUT /v1/projects/:projectId/panel": { cards: [] },
	"POST /v1/projects/:projectId/ota": { confirm: true },
	"POST /v1/projects/:projectId/devices/:deviceId/ota": {},
	"POST /v1/projects/:projectId/devices/:deviceId/script/check": SCRIPT,
	"PUT /v1/projects/:projectId/devices/:deviceId/script": SCRIPT,
	"PUT /v1/projects/:projectId/scripts": { devices: { dev: SCRIPT } },
};

test("a person sees the shared project and its people", async () => {
	const { owner, member, path } = await shared("seen", "view");
	const list = await srv.get("/v1/projects", { token: member.token });
	expect((list.body as Body).result.items).toMatchObject([
		{
			project_slug: "seen",
			role: "view",
			owner_email: owner.user.email,
			device_count: 1,
		},
	]);
	const one = { role: "view", owner_email: owner.user.email };
	const project = await srv.get(path, { token: member.token });
	expect(project.body).toMatchObject({ result: one });
	const device = await srv.get(`${path}/devices/dev`, { token: member.token });
	expect(device.body).toMatchObject({ result: { role: "view" } });

	const people = await srv.get(`${path}/members`, { token: member.token });
	expect((people.body as Body).result.members).toMatchObject([
		{ email: owner.user.email, role: "owner" },
		{ email: member.user.email, role: "view" },
	]);

	const stranger = await srv.register();
	for (const url of [path, `${path}/members`, `${path}/devices/dev`]) {
		expect((await srv.get(url, { token: stranger.token })).status).toBe(404);
	}
});

test("a script that an editor deploys runs on the device", async () => {
	const { owner, member, path } = await shared("team", "edit");
	const deploy = await srv.put(`${path}/devices/dev/script`, {
		token: member.token,
		body: SCRIPT,
	});
	expect(deploy.status).toBe(201);
	// Both read the same file, and the same code runs.
	for (const { token } of [owner, member]) {
		const script = await srv.get(`${path}/devices/dev/script`, { token });
		expect(script.body).toMatchObject({ result: { script: SCRIPT.script } });
		const call = await srv.post(`${path}/devices/dev/call/ping`, {
			token,
			body: { args: [] },
		});
		expect(call.body).toMatchObject({ result: { value: 1 } });
	}
	const device = await srv.connectDevice(owner.token, "team", "dev");
	await device.close();
});

test("sharing refuses unknown people, the owner and a slug they already have", async () => {
	const { owner, member, path } = await shared("limits", "view");
	const share = (email: string) =>
		srv.put(`${path}/members`, {
			token: owner.token,
			body: { email, role: "view" },
		});
	expect((await share("nobody@example.com")).status).toBe(404);
	expect((await share(owner.user.email)).status).toBe(409);

	const other = await srv.scaffold({ projectSlug: "limits" });
	const taken = await share(other.auth.user.email);
	expect(taken.status).toBe(409);
	expect((taken.body as Body).error).toContain("already has a project");

	// The other way around: the shared slug is taken for the person too.
	const create = await srv.post("/v1/projects", {
		token: member.token,
		body: { project_slug: "limits" },
	});
	expect(create.status).toBe(409);
	expect((create.body as Body).error).toContain("shared with you");
});

test("a removed person loses the access and the live view at once", async () => {
	const { owner, member, path } = await shared("gone", "edit");
	const watcher = await srv.connectWatcher(member.token, "gone", "dev");
	const own = await srv.connectWatcher(owner.token, "gone", "dev");
	const removed = await srv.delete(`${path}/members/${member.user.id}`, {
		token: owner.token,
	});
	expect(removed.body).toMatchObject({ result: { deleted: true } });
	expect(await watcher.closed).toBe(1008);
	expect(own.isOpen()).toBe(true);
	expect((await srv.get(path, { token: member.token })).status).toBe(404);
	const again = await srv.delete(`${path}/members/${member.user.id}`, {
		token: owner.token,
	});
	expect(again.status).toBe(404);
	own.close();
});

test("a person can leave, and cannot remove others", async () => {
	const { owner, member, path } = await shared("leave", "view");
	const other = await srv.delete(`${path}/members/${owner.user.id}`, {
		token: member.token,
	});
	expect((other.body as Body).code).toBe("insufficient_role");
	const leave = await srv.delete(`${path}/members/${member.user.id}`, {
		token: member.token,
	});
	expect(leave.status).toBe(200);
	expect((await srv.get(path, { token: member.token })).status).toBe(404);
});

test("the project stays when the person deletes the account", async () => {
	const { owner, member, path } = await shared("stay", "edit");
	const deleted = await srv.delete("/v1/user/me", {
		token: member.token,
		body: { password: "password123" },
	});
	expect(deleted.status).toBe(200);
	const people = await srv.get(`${path}/members`, { token: owner.token });
	expect((people.body as Body).result.members).toHaveLength(1);
});
