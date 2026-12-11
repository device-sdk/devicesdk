import { describe, expect, test } from "bun:test";
import { joinLoopbackPath } from "../../src/mcp/route";

describe("joinLoopbackPath", () => {
	test("builds the expected path for well-formed segments", () => {
		expect(
			joinLoopbackPath(["v1", "projects", "my-proj", "env", "MY_KEY"]),
		).toBe("/v1/projects/my-proj/env/MY_KEY");
		expect(joinLoopbackPath(["v1", "user", "me"])).toBe("/v1/user/me");
	});

	test("encodes path/query/fragment separators inside a segment", () => {
		// encodeURIComponent is applied per segment, so none of these can
		// introduce an extra segment or terminate the path.
		expect(joinLoopbackPath(["v1", "a/b", "c"])).toBe("/v1/a%2Fb/c");
		expect(joinLoopbackPath(["v1", "a?b", "c"])).toBe("/v1/a%3Fb/c");
		expect(joinLoopbackPath(["v1", "a#b", "c"])).toBe("/v1/a%23b/c");
		expect(joinLoopbackPath(["v1", "a\\b", "c"])).toBe("/v1/a%5Cb/c");
		expect(joinLoopbackPath(["v1", "a%2e%2eb", "c"])).toBe(
			"/v1/a%252e%252eb/c",
		);
		expect(joinLoopbackPath(["v1", "a\u0000b", "c"])).toBe("/v1/a%00b/c");
	});

	test("refuses dot segments that URL normalization would rewrite", () => {
		// encodeURIComponent leaves "." and ".." untouched, so these are the
		// one class of value the per-segment encoding cannot neutralize.
		// They must be rejected instead of silently resolving to another path.
		expect(() => joinLoopbackPath(["v1", "projects", "..", "env"])).toThrow(
			/Unsafe loopback path/,
		);
		expect(() => joinLoopbackPath(["v1", "projects", ".", "env"])).toThrow(
			/Unsafe loopback path/,
		);
		expect(() => joinLoopbackPath([".."])).toThrow(/Unsafe loopback path/);
		expect(() => joinLoopbackPath(["."])).toThrow(/Unsafe loopback path/);
	});
});
