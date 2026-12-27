import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./bump-build-seq.mjs", import.meta.url));
const roots = [];

afterEach(() => {
	for (const root of roots.splice(0)) {
		rmSync(root, { recursive: true, force: true });
	}
});

function git(root, ...args) {
	const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
}

function writeVersion(root, version, family = "esp32") {
	const packagePath = path.join(root, "firmware", family, "package.json");
	const pkg = JSON.parse(readFileSync(packagePath, "utf8"));
	pkg.version = version;
	writeFileSync(packagePath, `${JSON.stringify(pkg, null, "\t")}\n`);
}

function initRepo(version = "1.0.0", seq = "1") {
	const root = mkdtempSync(path.join(os.tmpdir(), "bump-build-seq-"));
	roots.push(root);
	for (const family of ["esp32", "pico"]) {
		const directory = path.join(root, "firmware", family);
		mkdirSync(directory, { recursive: true });
		writeFileSync(
			path.join(directory, "package.json"),
			`${JSON.stringify(
				{ name: `@devicesdk/firmware-${family}`, version, private: true },
				null,
				"\t",
			)}\n`,
		);
	}
	writeFileSync(path.join(root, "firmware", "BUILD_SEQ"), `${seq}\n`);
	git(root, "init", "-q");
	git(root, "config", "user.email", "test@example.com");
	git(root, "config", "user.name", "Test");
	git(root, "add", ".");
	git(root, "commit", "-q", "-m", "init");
	return root;
}

function runBump(root) {
	return spawnSync(process.execPath, [SCRIPT], {
		cwd: root,
		encoding: "utf8",
	});
}

function readSeq(root) {
	return readFileSync(path.join(root, "firmware", "BUILD_SEQ"), "utf8");
}

test("version changed increments BUILD_SEQ by one", () => {
	const root = initRepo("1.0.0", "1");
	writeVersion(root, "1.0.1");

	const result = runBump(root);

	assert.equal(result.status, 0, result.stderr);
	assert.equal(readSeq(root), "2\n");
});

test("a new Pico version increments BUILD_SEQ too", () => {
	const root = initRepo("1.0.0", "1");
	writeVersion(root, "1.1.0", "pico");

	const result = runBump(root);

	assert.equal(result.status, 0, result.stderr);
	assert.equal(readSeq(root), "2\n");
});

test("new versions of both families increment BUILD_SEQ once", () => {
	const root = initRepo("1.0.0", "1");
	writeVersion(root, "1.1.0", "pico");
	writeVersion(root, "1.0.1", "esp32");

	assert.equal(runBump(root).status, 0);
	assert.equal(runBump(root).status, 0);
	assert.equal(readSeq(root), "2\n");
});

test("version unchanged leaves BUILD_SEQ untouched", () => {
	const root = initRepo("1.0.0", "4");

	const result = runBump(root);

	assert.equal(result.status, 0, result.stderr);
	assert.equal(readSeq(root), "4\n");
});

test("second run is idempotent", () => {
	const root = initRepo("1.0.0", "1");
	writeVersion(root, "1.0.1");

	assert.equal(runBump(root).status, 0);
	assert.equal(readSeq(root), "2\n");
	const second = runBump(root);

	assert.equal(second.status, 0, second.stderr);
	assert.equal(readSeq(root), "2\n");
});

test("already advanced BUILD_SEQ is left unchanged", () => {
	const root = initRepo("1.0.0", "1");
	writeVersion(root, "1.0.1");
	writeFileSync(path.join(root, "firmware", "BUILD_SEQ"), "7\n");

	const result = runBump(root);

	assert.equal(result.status, 0, result.stderr);
	assert.equal(readSeq(root), "7\n");
});

test("advance already committed on main is incremented once more", () => {
	const root = initRepo("1.0.0", "7");
	writeVersion(root, "1.0.1");

	const result = runBump(root);

	assert.equal(result.status, 0, result.stderr);
	assert.equal(readSeq(root), "8\n");
});

for (const invalid of ["", "abc", "0", "-1", "1.5", "4294967296"]) {
	test(`invalid BUILD_SEQ ${JSON.stringify(invalid)} fails`, () => {
		const root = initRepo("1.0.0", "1");
		writeVersion(root, "1.0.1");
		writeFileSync(path.join(root, "firmware", "BUILD_SEQ"), `${invalid}\n`);

		const result = runBump(root);

		assert.notEqual(result.status, 0);
		assert.match(result.stderr, /BUILD_SEQ/);
		assert.equal(readSeq(root), `${invalid}\n`);
	});
}

test("increment past 4294967295 fails", () => {
	const root = initRepo("1.0.0", "4294967295");
	writeVersion(root, "1.0.1");

	const result = runBump(root);

	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /4294967295/);
	assert.equal(readSeq(root), "4294967295\n");
});
