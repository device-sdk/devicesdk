import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();

beforeEach(() => {
	vi.stubGlobal("fetch", fetchMock);
	fetchMock.mockReset();
});

afterEach(() => {
	vi.unstubAllGlobals();
});

function jsonResponse(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

describe("env vars API helpers", () => {
	it("listEnvVars returns key, updated_at and secret entries", async () => {
		const { listEnvVars } = await import("./envVars.js");
		fetchMock.mockResolvedValueOnce(
			jsonResponse(200, {
				success: true,
				result: {
					vars: [
						{ key: "API_KEY", updated_at: 1000, secret: true },
						{ key: "REGION", updated_at: 2000, secret: false },
					],
				},
			}),
		);

		const vars = await listEnvVars("tok", "proj");

		expect(vars).toEqual([
			{ key: "API_KEY", updated_at: 1000, secret: true },
			{ key: "REGION", updated_at: 2000, secret: false },
		]);
		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(url).toBe("http://localhost:8787/v1/projects/proj/env");
		expect(init.method ?? "GET").toBe("GET");
	});

	it("setEnvVars omits the secret flag when no option is given", async () => {
		const { setEnvVars } = await import("./envVars.js");
		fetchMock.mockResolvedValueOnce(
			jsonResponse(200, {
				success: true,
				result: {
					count: 1,
					keys: ["API_KEY"],
					secret_keys: [],
				},
			}),
		);

		const result = await setEnvVars("tok", "proj", { API_KEY: "abc123" });

		expect(result).toEqual({
			count: 1,
			keys: ["API_KEY"],
			secret_keys: [],
		});
		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(init.method).toBe("PUT");
		expect(JSON.parse(String(init.body))).toEqual({
			vars: { API_KEY: "abc123" },
		});
	});

	it("setEnvVars sends secret=true and secret=false explicitly", async () => {
		const { setEnvVars } = await import("./envVars.js");
		fetchMock.mockImplementation(() =>
			Promise.resolve(
				jsonResponse(200, {
					success: true,
					result: { count: 1, keys: ["API_KEY"], secret_keys: ["API_KEY"] },
				}),
			),
		);

		await setEnvVars("tok", "proj", { API_KEY: "abc123" }, { secret: true });
		await setEnvVars("tok", "proj", { API_KEY: "abc123" }, { secret: false });

		const first = fetchMock.mock.calls[0] as [string, RequestInit];
		const second = fetchMock.mock.calls[1] as [string, RequestInit];
		expect(JSON.parse(String(first[1].body))).toEqual({
			vars: { API_KEY: "abc123" },
			secret: true,
		});
		expect(JSON.parse(String(second[1].body))).toEqual({
			vars: { API_KEY: "abc123" },
			secret: false,
		});
	});
});
