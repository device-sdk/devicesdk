import { createHash } from "node:crypto";

/** Incremental SHA-256 (hex), shared by the archive writer and verifier. */
export function createSha256(): {
	update: (chunk: Uint8Array) => void;
	digest: () => string;
} {
	const hash = createHash("sha256");
	return {
		update: (chunk: Uint8Array) => {
			hash.update(chunk);
		},
		digest: () => hash.digest("hex"),
	};
}

export function sha256Hex(data: Uint8Array | string): string {
	return createHash("sha256")
		.update(typeof data === "string" ? Buffer.from(data, "utf8") : data)
		.digest("hex");
}

/** SHA-256 of a file, streamed (safe for large databases). */
export async function sha256File(path: string): Promise<string> {
	const { createReadStream } = await import("node:fs");
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) {
		hash.update(chunk);
	}
	return hash.digest("hex");
}
