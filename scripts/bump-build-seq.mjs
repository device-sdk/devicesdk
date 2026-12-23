#!/usr/bin/env node
/**
 * Advance firmware/BUILD_SEQ once per firmware release version bump.
 *
 * Run by the root `version-packages` script after `changeset version`. The
 * release workflow checks out main shallowly (no tags are available), so this
 * compares the working tree with HEAD instead of relying on git tags:
 *
 * - only a changed `firmware/esp32/package.json` version triggers an increment;
 * - an uncommitted manual advance or a second invocation is already advanced
 *   relative to HEAD, so it is left untouched; an advance committed on main is
 *   part of HEAD, so it receives one more increment (still monotonic and valid);
 * - an invalid/out-of-range file or an increment past 4294967295 fails.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const MAX_BUILD_SEQ = 4294967295;
const BUILD_SEQ_PATH = "firmware/BUILD_SEQ";
const ESP32_PACKAGE_PATH = "firmware/esp32/package.json";

function gitShow(root, spec) {
	try {
		return execFileSync("git", ["-C", root, "show", spec], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
		});
	} catch (error) {
		const detail = error.stderr?.toString?.().trim() || error.message;
		throw new Error(`cannot read ${spec} from HEAD (${detail})`);
	}
}

function parseBuildSeq(raw, source) {
	const trimmed = raw.trim();
	if (!/^\d+$/.test(trimmed)) {
		throw new Error(
			`${source} must contain only decimal digits, got ${JSON.stringify(raw)}`,
		);
	}
	const value = BigInt(trimmed);
	if (value < 1n || value > BigInt(MAX_BUILD_SEQ)) {
		throw new Error(
			`${source} must be between 1 and ${MAX_BUILD_SEQ}, got ${trimmed}`,
		);
	}
	return Number(value);
}

function parseVersion(raw, source) {
	let pkg;
	try {
		pkg = JSON.parse(raw);
	} catch {
		throw new Error(`${source} is not valid JSON`);
	}
	if (typeof pkg?.version !== "string" || pkg.version.trim() === "") {
		throw new Error(`${source} has no string version`);
	}
	return pkg.version;
}

function run() {
	const root = process.cwd();
	const seqPath = path.join(root, BUILD_SEQ_PATH);
	const packagePath = path.join(root, ESP32_PACKAGE_PATH);
	const currentSeqRaw = readFileSync(seqPath, "utf8");
	const currentPackageRaw = readFileSync(packagePath, "utf8");
	const currentSeq = parseBuildSeq(currentSeqRaw, BUILD_SEQ_PATH);
	const currentVersion = parseVersion(currentPackageRaw, ESP32_PACKAGE_PATH);
	const headVersion = parseVersion(
		gitShow(root, `HEAD:${ESP32_PACKAGE_PATH}`),
		`${ESP32_PACKAGE_PATH} at HEAD`,
	);

	if (currentVersion === headVersion) {
		console.log(
			`BUILD_SEQ ${currentSeq} unchanged (firmware/esp32 version ${currentVersion} matches HEAD)`,
		);
		return;
	}

	const headSeq = parseBuildSeq(
		gitShow(root, `HEAD:${BUILD_SEQ_PATH}`),
		`${BUILD_SEQ_PATH} at HEAD`,
	);
	if (currentSeq > headSeq) {
		console.log(
			`BUILD_SEQ ${currentSeq} already advanced from HEAD (${headSeq}); leaving it unchanged`,
		);
		return;
	}
	if (currentSeq < headSeq) {
		throw new Error(
			`${BUILD_SEQ_PATH} regressed from ${headSeq} in HEAD to ${currentSeq}`,
		);
	}
	if (currentSeq === MAX_BUILD_SEQ) {
		throw new Error(`cannot increment ${BUILD_SEQ_PATH} past ${MAX_BUILD_SEQ}`);
	}

	const nextSeq = currentSeq + 1;
	const lineEnding = currentSeqRaw.endsWith("\r\n")
		? "\r\n"
		: currentSeqRaw.endsWith("\n")
			? "\n"
			: "";
	writeFileSync(seqPath, `${nextSeq}${lineEnding}`, "utf8");
	console.log(
		`BUILD_SEQ ${currentSeq} -> ${nextSeq} (firmware/esp32 ${headVersion} -> ${currentVersion})`,
	);
}

try {
	run();
} catch (error) {
	const message = error instanceof Error ? error.message : String(error);
	console.error(`bump-build-seq: ${message}`);
	process.exitCode = 1;
}
