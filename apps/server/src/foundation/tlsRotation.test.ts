import { describe, expect, test } from "bun:test";
import { rotateTlsListener, type TlsServeMaterial } from "./tlsRotation";

const oldMaterial: TlsServeMaterial = {
	leafPem: "old-leaf",
	keyPem: "old-key",
	chainPem: "old-chain",
};
const newMaterial: TlsServeMaterial = {
	leafPem: "new-leaf",
	keyPem: "new-key",
	chainPem: "new-chain",
};

describe("TLS listener rotation", () => {
	test("restarts only when the in-memory leaf changes", () => {
		let stopped = 0;
		const served: TlsServeMaterial[] = [];
		const result = rotateTlsListener({
			server: "s1",
			current: oldMaterial,
			next: oldMaterial,
			serve: (m) => {
				served.push(m);
				return "s2";
			},
			stop: () => stopped++,
			onRotated: () => {},
			onFallback: () => {},
		});
		expect(result.rotated).toBe(false);
		expect(stopped).toBe(0);
		expect(served).toHaveLength(0);
	});

	test("serves the new leaf and reports it on success", () => {
		let active = oldMaterial;
		const result = rotateTlsListener({
			server: "s1",
			current: oldMaterial,
			next: newMaterial,
			serve: () => "s2",
			stop: () => {},
			onRotated: (m) => {
				active = m;
			},
			onFallback: () => {},
		});
		expect(result.rotated).toBe(true);
		expect(result.server).toBe("s2");
		expect(active).toBe(newMaterial);
	});

	test("resumes the old leaf when the new bind fails", () => {
		const served: string[] = [];
		let fallbackError: unknown;
		let rotated = false;
		const result = rotateTlsListener({
			server: "s1",
			current: oldMaterial,
			next: newMaterial,
			serve: (m) => {
				served.push(m.leafPem);
				if (m.leafPem === "new-leaf") throw new Error("EADDRINUSE");
				return "s-old";
			},
			stop: () => {},
			onRotated: () => {
				rotated = true;
			},
			onFallback: (error) => {
				fallbackError = error;
			},
		});
		expect(served).toEqual(["new-leaf", "old-leaf"]);
		expect(result.rotated).toBe(false);
		expect(result.active).toBe(oldMaterial);
		expect(result.server).toBe("s-old");
		expect((fallbackError as Error).message).toContain("EADDRINUSE");
		expect(rotated).toBe(false);
	});
});
