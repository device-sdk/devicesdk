import type { Database } from "bun:sqlite";
import {
	chmod,
	copyFile,
	mkdtemp,
	readdir,
	readFile,
	rm,
	stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseFirmwareBuildSeq } from "@devicesdk/core";
import { verifyFirmwareAttestation } from "./otaAttestation";
import { canonicalOtaManifest } from "./otaCanonical";
import { sha256Hex } from "./otaCrypto";
import { parseAppVersion } from "./otaImage";
import { type OtaKeys, signWithActive } from "./otaKeys";

export interface SignedManifestRow {
	id: number;
	target: string;
	build: number;
	min_build: number;
	key_id: string;
	manifest: string;
	signature: string;
	sha256: string;
	size: number;
	created_at: number;
}

export class OtaSigningError extends Error {
	readonly code: string;

	constructor(code: string, message: string) {
		super(message);
		this.name = "OtaSigningError";
		this.code = code;
	}
}

const TARGET = /^([a-z0-9]+-(4mb|8mb)|pico2?-w)$/;

const targetLocks = new Map<string, Promise<unknown>>();

/** Remove stale private snapshots from an interrupted signing run. */
export async function cleanupOtaTempDirs(
	maxAgeMs = 60 * 60 * 1000,
): Promise<void> {
	let entries: string[] = [];
	try {
		entries = await readdir(tmpdir());
	} catch {
		return;
	}
	const now = Date.now();
	for (const name of entries) {
		if (!name.startsWith("devicesdk-ota-")) continue;
		const path = join(tmpdir(), name);
		try {
			const info = await stat(path);
			if (now - info.mtimeMs > maxAgeMs) {
				await rm(path, { recursive: true, force: true });
			}
		} catch {
			/* raced with another cleanup */
		}
	}
}

async function withTargetLock<T>(
	target: string,
	fn: () => Promise<T>,
): Promise<T> {
	const previous = targetLocks.get(target) ?? Promise.resolve();
	let release!: () => void;
	const current = new Promise<void>((resolve) => {
		release = resolve;
	});
	const chained = previous.then(() => current);
	targetLocks.set(target, chained);
	await previous;
	try {
		return await fn();
	} finally {
		release();
		if (targetLocks.get(target) === chained) targetLocks.delete(target);
	}
}

export async function signReleaseManifest(opts: {
	db: Database;
	keys: OtaKeys;
	firmwaresDir: string;
	firmwareRepo: string;
	attestationCacheDir: string;
	target: string;
	build: number;
	minBuild?: number;
	/** Digest and size the caller reviewed; checked against the cached image. */
	sha256?: string;
	size?: number;
	version?: string;
}): Promise<SignedManifestRow> {
	if (!TARGET.test(opts.target)) {
		throw new OtaSigningError(
			"invalid_target",
			`target must be <chip>-4mb, <chip>-8mb, pico-w or pico2-w, got '${opts.target}'`,
		);
	}
	if (opts.sha256 !== undefined && !/^[a-f0-9]{64}$/.test(opts.sha256)) {
		throw new OtaSigningError(
			"invalid_sha256",
			"sha256 must be 64 lowercase hex chars",
		);
	}
	if (
		!Number.isInteger(opts.build) ||
		opts.build < 1 ||
		opts.build > 0xffffffff
	) {
		throw new OtaSigningError("invalid_build", "build must be a uint32 >= 1");
	}
	const minBuild = opts.minBuild ?? 0;
	if (!Number.isInteger(minBuild) || minBuild < 0 || minBuild > opts.build) {
		throw new OtaSigningError(
			"invalid_min_build",
			"min_build must be 0..build",
		);
	}
	if (opts.version !== undefined) {
		const versionBuild = parseFirmwareBuildSeq(opts.version);
		if (versionBuild === undefined) {
			throw new OtaSigningError(
				"invalid_version",
				"version must be MAJOR.MINOR.PATCH+SSSSSSSSSS",
			);
		}
		if (versionBuild !== opts.build) {
			throw new OtaSigningError(
				"version_build_mismatch",
				`version carries build_seq ${versionBuild}, manifest build is ${opts.build}`,
			);
		}
	}

	return withTargetLock(opts.target, async () => {
		const existing = opts.db
			.query(
				"SELECT id, target, build, min_build, key_id, manifest, signature, sha256, size, created_at FROM ota_manifests WHERE target = ?1 AND build = ?2",
			)
			.get(opts.target, opts.build) as SignedManifestRow | null;
		if (existing) {
			if (
				(opts.sha256 === undefined || existing.sha256 === opts.sha256) &&
				(opts.size === undefined || existing.size === opts.size) &&
				existing.min_build === minBuild
			) {
				return existing;
			}
			throw new OtaSigningError(
				"build_exists",
				`${opts.target} build ${opts.build} is already signed with different bytes`,
			);
		}

		const latest = opts.db
			.query("SELECT MAX(build) AS build FROM ota_manifests WHERE target = ?1")
			.get(opts.target) as { build: number | null };
		const maxBuild = latest.build ?? 0;
		if (opts.build < maxBuild) {
			throw new OtaSigningError(
				"build_downgrade",
				`build ${opts.build} is older than the highest signed build (${maxBuild}); use a new roll-forward sequence`,
			);
		}
		if (opts.build > maxBuild + 1000) {
			throw new OtaSigningError(
				"build_jump_too_large",
				`build ${opts.build} is more than +1000 over the highest signed build (${maxBuild})`,
			);
		}

		const artifact = join(opts.firmwaresDir, `${opts.target}-app.bin`);
		const tempDir = await mkdtemp(join(tmpdir(), "devicesdk-ota-"));
		const snapshot = join(tempDir, "app.bin");
		try {
			await chmod(tempDir, 0o700);
			try {
				await copyFile(artifact, snapshot);
			} catch {
				throw new OtaSigningError(
					"artifact_missing",
					`${opts.target}-app.bin is not in the firmware cache`,
				);
			}
			await chmod(snapshot, 0o600);
			const info = await stat(snapshot);
			if (opts.size !== undefined && info.size !== opts.size) {
				throw new OtaSigningError(
					"size_mismatch",
					`artifact is ${info.size} bytes, manifest says ${opts.size}`,
				);
			}
			const bytes = new Uint8Array(await readFile(snapshot));
			const snapshotSha = sha256Hex(bytes);
			if (opts.sha256 !== undefined && snapshotSha !== opts.sha256) {
				throw new OtaSigningError(
					"sha256_mismatch",
					"artifact sha256 does not match",
				);
			}
			const embedded = parseAppVersion(bytes);
			if (embedded && embedded.build !== opts.build) {
				throw new OtaSigningError(
					"version_build_mismatch",
					`the image is build ${embedded.build}, not ${opts.build}`,
				);
			}
			await verifyFirmwareAttestation({
				repo: opts.firmwareRepo,
				family: opts.target.startsWith("pico") ? "pico" : "esp32",
				sha256: snapshotSha,
				cacheDir: opts.attestationCacheDir,
			});

			const manifest = canonicalOtaManifest({
				keyId: opts.keys.activeKeyId,
				target: opts.target,
				build: opts.build,
				minBuild,
				sha256: snapshotSha,
				size: info.size,
			});
			const signature = Buffer.from(
				await signWithActive(opts.keys, new TextEncoder().encode(manifest)),
			).toString("hex");
			const now = Date.now();
			try {
				const inserted = opts.db
					.query(
						"INSERT INTO ota_manifests (target, build, min_build, key_id, manifest, signature, sha256, size, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) RETURNING id",
					)
					.get(
						opts.target,
						opts.build,
						minBuild,
						opts.keys.activeKeyId,
						manifest,
						signature,
						snapshotSha,
						info.size,
						now,
					) as { id: number };
				return {
					id: inserted.id,
					target: opts.target,
					build: opts.build,
					min_build: minBuild,
					key_id: opts.keys.activeKeyId,
					manifest,
					signature,
					sha256: snapshotSha,
					size: info.size,
					created_at: now,
				};
			} catch (error) {
				if ((error as { code?: string }).code === "SQLITE_CONSTRAINT_UNIQUE") {
					throw new OtaSigningError(
						"build_exists",
						`${opts.target} build ${opts.build} was signed concurrently`,
					);
				}
				throw error;
			}
		} finally {
			await rm(tempDir, { recursive: true, force: true });
		}
	});
}

export function listSignedManifests(
	db: Database,
	limit = 50,
): SignedManifestRow[] {
	return db
		.query(
			"SELECT id, target, build, min_build, key_id, manifest, signature, sha256, size, created_at FROM ota_manifests ORDER BY build DESC, id DESC LIMIT ?1",
		)
		.all(Math.min(Math.max(limit, 1), 200)) as SignedManifestRow[];
}
