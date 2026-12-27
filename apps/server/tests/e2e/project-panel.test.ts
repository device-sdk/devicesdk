import { afterAll, beforeAll, expect, test } from "bun:test";
import { TestServer } from "../harness";

let srv: TestServer;
beforeAll(async () => {
	srv = await TestServer.start();
});
afterAll(() => srv.stop());

test("a panel keeps its cards, with the defaults filled in", async () => {
	const { auth } = await srv.scaffold({
		projectSlug: "home",
		deviceSlug: "lamp",
	});
	const token = auth.token;
	const path = "/v1/projects/home/panel";
	expect((await srv.get(path, { token })).body).toMatchObject({
		result: { cards: [] },
	});

	const cards = [
		{ type: "value", device: "lamp", entity: "temperature", unit: "°C" },
		{ type: "chart", series: [{ device: "lamp", entity: "temperature" }] },
		{ type: "button", device: "lamp", method: "blink" },
		{ type: "switch", device: "lamp", entity: "on", method: "setOn" },
		{ type: "slider", device: "lamp", entity: "level", method: "setLevel" },
	];
	const saved = await srv.put(path, { token, body: { cards } });
	expect(saved.status).toBe(200);
	const body = (await srv.get(path, { token })).body as {
		result: { cards: Record<string, unknown>[] };
	};
	expect(body.result.cards).toMatchObject(cards);
	expect(body.result.cards[1]?.hours).toBe(24);
	expect(body.result.cards[2]?.args).toEqual([]);
	expect(body.result.cards[4]).toMatchObject({ min: 0, max: 100, step: 1 });

	for (const card of [
		{ type: "gauge", device: "lamp", entity: "a" },
		{ type: "value", device: "lamp" },
		{ type: "chart", series: [] },
	]) {
		const res = await srv.put(path, { token, body: { cards: [card] } });
		expect(res.status).toBe(400);
	}

	const other = await srv.register();
	for (const res of [
		await srv.get(path, { token: other.token }),
		await srv.put(path, { token: other.token, body: { cards: [] } }),
	]) {
		expect(res.status).toBe(404);
	}
});
