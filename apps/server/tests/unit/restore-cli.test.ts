import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, parseArgs } from "../../src/restore";

/** plans/016 F6.1: the `--recover` CLI path, without booting a server. */
let dir: string;
let previousDataDir: string | undefined;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dsdk-recover-cli-"));
	previousDataDir = process.env.DATA_DIR;
	process.env.DATA_DIR = dir;
});

afterEach(() => {
	if (previousDataDir === undefined) delete process.env.DATA_DIR;
	else process.env.DATA_DIR = previousDataDir;
	rmSync(dir, { recursive: true, force: true });
});

describe("restore --recover", () => {
	test("parses the flag and refuses to combine it with an archive", async () => {
		expect(parseArgs(["--recover"]).recover).toBe(true);
		expect(await main(["--recover", "archive.tar.gz"])).toBe(2);
		expect(await main(["--recover", "--dry-run"])).toBe(2);
	});

	test("rolls back an interrupted restore and exits 0", async () => {
		const undo = join(dir, ".restore-undo-crash");
		await writeFile(join(dir, "devicesdk.sqlite"), "NEW");
		await mkdir(undo, { recursive: true });
		await writeFile(join(undo, "devicesdk.sqlite"), "OLD");
		await writeFile(
			join(undo, "journal.json"),
			JSON.stringify({
				version: 1,
				archive: "fixture",
				started_at: 0,
				targets: [{ rel: "devicesdk.sqlite", hadOld: true, hasNew: true }],
			}),
		);

		expect(await main(["--recover"])).toBe(0);
		expect(await readFile(join(dir, "devicesdk.sqlite"), "utf-8")).toBe("OLD");
		expect(existsSync(undo)).toBe(false);
	});

	test("exits 0 when there is nothing to recover", async () => {
		expect(await main(["--recover"])).toBe(0);
	});
});
