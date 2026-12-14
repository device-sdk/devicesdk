import type { Database } from "bun:sqlite";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { parseFirmwareBuildSeq } from "@devicesdk/core";
import { verifyFirmwareAttestation } from "./otaAttestation";
import { canonicalOtaManifest } from "./otaCanonical";
import { sha256Hex } from "./otaCrypto";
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

const TARGET = /^[a-z0-9]+-(4mb|8mb)$/;

export async function signReleaseManifest(opts: {
	db: Database;
	keys: OtaKeys;
	firmwaresDir: string;
	firmwareRepo: string;
	target: string;
	build: number;
	minBuild?: number;
	sha256: string;
	size: number;
	version?: string;
	allowExisting?: boolean;
}): Promise<SignedManifestRow> {
	if (!TARGET.test(opts.target)) {
		throw new OtaSigningError(
			"invalid_target",
			`target must be <chip>-4mb or <chip>-8mb, got '${opts.target}'`,
		);
	}
	if (!/^[a-f0-9]{64}$/.test(opts.sha256)) {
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

	const existing = opts.db
		.query(
			"SELECT id, target, build, min_build, key_id, manifest, signature, sha256, size, created_at FROM ota_manifests WHERE target = ?1 AND build = ?2",
		)
		.get(opts.target, opts.build) as SignedManifestRow | null;
	if (existing) {
		if (
			existing.sha256 === opts.sha256 &&
			existing.size === opts.size &&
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
	if (opts.build > maxBuild + 1000) {
		throw new OtaSigningError(
			"build_jump_too_large",
			`build ${opts.build} is more than +1000 over the highest signed build (${maxBuild})`,
		);
	}

	const artifact = join(opts.firmwaresDir, `${opts.target}-app.bin`);
	let info: Awaited<ReturnType<typeof stat>>;
	try {
		info = await stat(artifact);
	} catch {
		throw new OtaSigningError(
			"artifact_missing",
			`${opts.target}-app.bin is not in the firmware cache`,
		);
	}
	if (info.size !== opts.size) {
		throw new OtaSigningError(
			"size_mismatch",
			`artifact is ${info.size} bytes, manifest says ${opts.size}`,
		);
	}
	const bytes = new Uint8Array(await readFile(artifact));
	if (sha256Hex(bytes) !== opts.sha256) {
		throw new OtaSigningError(
			"sha256_mismatch",
			"artifact sha256 does not match",
		);
	}

	await verifyFirmwareAttestation({
		file: artifact,
		repo: opts.firmwareRepo,
		sha256: opts.sha256,
	});

	const manifest = canonicalOtaManifest({
		keyId: opts.keys.activeKeyId,
		target: opts.target,
		build: opts.build,
		minBuild,
		sha256: opts.sha256,
		size: opts.size,
	});
	const signature = Buffer.from(
		await signWithActive(opts.keys, new TextEncoder().encode(manifest)),
	).toString("hex");
	const now = Date.now();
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
			opts.sha256,
			opts.size,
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
		sha256: opts.sha256,
		size: opts.size,
		created_at: now,
	};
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
