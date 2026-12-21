import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { D1CompatDatabase } from "../../src/db/d1Compat";
import {
	compactOtaAttemptState,
	compactOtaReleaseState,
} from "../../src/mcp/planState";
import {
	canonicalJson,
	hashPlanValue,
	PlanTokenStore,
} from "../../src/mcp/planTokens";
import { createToolHelpers } from "../../src/mcp/toolHelpers";

const MIGRATION = readFileSync(
	new URL("../../migrations/0044_mcp_plan_tokens.sql", import.meta.url),
	"utf8",
);

function freshStore() {
	const db = new Database(":memory:");
	db.exec(MIGRATION);
	const store = new PlanTokenStore(new D1CompatDatabase(db), "test-secret");
	return { db, store };
}

describe("canonical plan hashing", () => {
	test("keeps all own keys, including __proto__ and constructor", () => {
		const value = JSON.parse(
			'{"__proto__":{"x":1},"constructor":{"y":2},"normal":3}',
		);
		const canonical = canonicalJson(value);
		expect(canonical).toContain('"__proto__":{"x":1}');
		expect(canonical).toContain('"constructor":{"y":2}');
		expect(canonical).toContain('"normal":3');
		const parsed = JSON.parse(canonical) as Record<string, unknown>;
		expect(Object.getOwnPropertyNames(parsed).sort()).toEqual([
			"__proto__",
			"constructor",
			"normal",
		]);
		expect(Object.getOwnPropertyDescriptor(parsed, "__proto__")?.value).toEqual(
			{
				x: 1,
			},
		);
		expect(parsed.constructor).toEqual({ y: 2 });
	});

	test("args differing only in __proto__ or constructor hash differently", () => {
		const base = JSON.parse('{"__proto__":{"x":1},"constructor":{"y":1}}');
		const protoChanged = JSON.parse(
			'{"__proto__":{"x":2},"constructor":{"y":1}}',
		);
		const ctorChanged = JSON.parse(
			'{"__proto__":{"x":1},"constructor":{"y":2}}',
		);
		const protoRemoved = JSON.parse('{"constructor":{"y":1}}');
		expect(hashPlanValue(base)).not.toBe(hashPlanValue(protoChanged));
		expect(hashPlanValue(base)).not.toBe(hashPlanValue(ctorChanged));
		expect(hashPlanValue(base)).not.toBe(hashPlanValue(protoRemoved));
	});

	test("PlanTokenStore refuses changed __proto__/constructor args as args_mismatch", async () => {
		const { store } = freshStore();
		const scope = { userId: "u1", credential: "user:u1" };
		const base = JSON.parse('{"__proto__":{"x":1},"constructor":{"y":1}}');
		const token = await store.issue(scope, {
			tool: "devicesdk_send_command",
			args: base,
			state: {},
		});

		const protoChanged = await store.consume(
			scope,
			{
				tool: "devicesdk_send_command",
				args: JSON.parse('{"__proto__":{"x":2},"constructor":{"y":1}}'),
				state: {},
			},
			token,
		);
		expect(protoChanged).toEqual({ ok: false, reason: "args_mismatch" });

		const ctorChanged = await store.consume(
			scope,
			{
				tool: "devicesdk_send_command",
				args: JSON.parse('{"__proto__":{"x":1},"constructor":{"y":2}}'),
				state: {},
			},
			token,
		);
		expect(ctorChanged).toEqual({ ok: false, reason: "args_mismatch" });

		// Mismatches did not burn the token; the exact args still consume once.
		await expect(
			store.consume(
				scope,
				{ tool: "devicesdk_send_command", args: base, state: {} },
				token,
			),
		).resolves.toEqual({ ok: true });
		await expect(
			store.consume(
				scope,
				{ tool: "devicesdk_send_command", args: base, state: {} },
				token,
			),
		).resolves.toEqual({ ok: false, reason: "used" });
	});

	test("tool helper maps changed __proto__/constructor args to plan_mismatch", async () => {
		const { store } = freshStore();
		const helpers = createToolHelpers({
			loopback: async () => ({ status: 500, body: null }),
			docsIndexPath: "",
			scopes: ["read", "write"],
			consumeRateLimit: () => ({ ok: true, remaining: 1 }),
			identity: "user:u1",
			userId: "u1",
			planTokens: store,
			simulate: {
				mode: "off",
				enabled: false,
				sandbox: false,
				inlineAllowed: false,
				bunPath: "",
			},
		});
		const base = JSON.parse('{"__proto__":{"x":1},"constructor":{"y":1}}');
		const token = await helpers.issuePlanToken(
			"devicesdk_send_command",
			base,
			{},
		);
		const protoChanged = await helpers.requirePlanToken(
			"devicesdk_send_command",
			JSON.parse('{"__proto__":{"x":2},"constructor":{"y":1}}'),
			{},
			token,
		);
		const ctorChanged = await helpers.requirePlanToken(
			"devicesdk_send_command",
			JSON.parse('{"__proto__":{"x":1},"constructor":{"y":2}}'),
			{},
			token,
		);
		for (const denied of [protoChanged, ctorChanged]) {
			expect(denied?.isError).toBe(true);
			expect(
				(
					denied?.structuredContent as {
						error?: { code?: string; details?: { reason?: string } };
					}
				)?.error,
			).toMatchObject({
				code: "plan_mismatch",
				details: { reason: "args_mismatch" },
			});
		}
		// The mismatches did not consume the token.
		expect(
			await helpers.requirePlanToken("devicesdk_send_command", base, {}, token),
		).toBeNull();
	});
});

describe("compact OTA plan state", () => {
	test("device_ota hashes attempt identity/terminal state, not download progress", () => {
		const activeA = compactOtaAttemptState({
			attempt: {
				id: 7,
				target: "esp32c61-8mb",
				build: 42,
				status: "offered",
				bytes_served: 0,
				requests: 0,
				updated_at: 100,
			},
		});
		const activeB = compactOtaAttemptState({
			attempt: {
				id: 7,
				target: "esp32c61-8mb",
				build: 42,
				status: "downloading",
				bytes_served: 4096,
				requests: 3,
				updated_at: 250,
			},
		});
		expect(activeA).toEqual(activeB);
		expect(activeA.attempt).toMatchObject({
			id: 7,
			target: "esp32c61-8mb",
			build: 42,
			state: "in_progress",
		});

		const terminal = compactOtaAttemptState({
			attempt: {
				id: 7,
				target: "esp32c61-8mb",
				build: 42,
				status: "committed",
				bytes_served: 8192,
				requests: 4,
				updated_at: 300,
			},
		});
		expect(terminal).not.toEqual(activeA);
		expect(terminal.attempt).toMatchObject({ state: "committed" });
		expect(compactOtaAttemptState({ attempt: null })).toEqual({
			attempt: null,
		});
	});

	test("ota_sign ignores unrelated releases but catches same-target/build changes", () => {
		const baseItems = [
			{ id: 1, target: "esp32-8mb", build: 10, sha256: "a", size: 1 },
			{ id: 2, target: "esp32c3-8mb", build: 99, sha256: "b", size: 2 },
		];
		const base = compactOtaReleaseState({ items: baseItems }, "esp32-8mb", 10);
		// A new release for another target, or for another build of the same
		// target below the max, does not change the relevant state.
		const unrelated = compactOtaReleaseState(
			{
				items: [
					{ id: 3, target: "pico", build: 500, sha256: "c", size: 3 },
					{ id: 4, target: "esp32-8mb", build: 5, sha256: "d", size: 4 },
					...baseItems,
				],
			},
			"esp32-8mb",
			10,
		);
		expect(unrelated).toEqual(base);

		// A higher build for the same target changes the downgrade ceiling.
		const higher = compactOtaReleaseState(
			{
				items: [
					{ id: 5, target: "esp32-8mb", build: 11, sha256: "e", size: 5 },
					...baseItems,
				],
			},
			"esp32-8mb",
			10,
		);
		expect(higher).not.toEqual(base);
		expect(higher.max_build_for_target).toBe(11);

		// Changing the existing manifest for the requested target+build matters.
		const sameBuildChanged = compactOtaReleaseState(
			{
				items: [
					{ id: 6, target: "esp32-8mb", build: 10, sha256: "f", size: 1 },
					...baseItems.slice(1),
				],
			},
			"esp32-8mb",
			10,
		);
		expect(sameBuildChanged).not.toEqual(base);
	});
});
