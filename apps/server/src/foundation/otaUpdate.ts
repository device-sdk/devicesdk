import { randomBytes } from "node:crypto";
import type { Env, tableDevices } from "../types";
import {
	type DeviceStatusResult,
	getDeviceConnectionStatus,
} from "./deviceStatus";
import { otaTarget } from "./firmwareReleases";
import {
	activeOtaAttempt,
	createOtaAttempt,
	markOtaAttempt,
	type OtaAttemptRow,
} from "./otaAttempts";
import { recordOtaAudit } from "./otaAudit";
import type { CachedAppImage } from "./otaImage";
import type { SignedManifestRow } from "./otaSigning";

export interface OtaRefusal {
	code: string;
	error: string;
}

/** Why this device cannot take an OTA update right now, or null. */
function otaRefusal(status: DeviceStatusResult): OtaRefusal | null {
	if (!status.connected) {
		return { code: "device_offline", error: "Device is not connected." };
	}
	if (!status.capabilities.includes("ota")) {
		return {
			code: "ota_not_supported",
			error:
				"This firmware cannot update over the network: flash the board over USB.",
		};
	}
	if (!status.deviceType) {
		return {
			code: "invalid_handshake",
			error: "Device did not announce its type.",
		};
	}
	if (!otaTarget(status.deviceType)) {
		return {
			code: "ota_not_supported",
			error: `There are no updates over the network for ${status.deviceType}.`,
		};
	}
	return null;
}

export type OtaOfferResult =
	| {
			ok: true;
			target: string;
			currentBuild: number;
			build: number;
			nonce: string;
	  }
	| ({ ok: false } & OtaRefusal);

const inProgress = {
	ok: false,
	code: "ota_in_progress",
	error: "This device already has an OTA attempt in progress.",
} as const;

/** Records an attempt and sends the signed install offer to a live device. */
export async function offerOta(
	env: Env,
	input: {
		userId: string;
		project: { id: string; slug: string };
		device: { id: string; slug: string };
		/** Defaults to the newest signed build above the running one. */
		build?: number;
	},
): Promise<OtaOfferResult> {
	const { project, device } = input;
	const db = env.qb.db;
	const status = await getDeviceConnectionStatus(env, project.id, device.id);
	const refusal = otaRefusal(status);
	if (refusal) return { ok: false, ...refusal };

	const target = otaTarget(status.deviceType ?? "") as string;
	const currentBuild = status.buildSeq ?? 0;
	const row = (
		input.build
			? db
					.query("SELECT * FROM ota_manifests WHERE target = ?1 AND build = ?2")
					.get(target, input.build)
			: db
					.query(
						"SELECT * FROM ota_manifests WHERE target = ?1 AND build > ?2 ORDER BY build DESC LIMIT 1",
					)
					.get(target, currentBuild)
	) as SignedManifestRow | null;
	if (!row) {
		return {
			ok: false,
			code: "no_release",
			error: "No signed release is newer than the running build.",
		};
	}
	if (activeOtaAttempt(db, device.id)) return inProgress;

	const nonce = randomBytes(16).toString("hex");
	let attempt: OtaAttemptRow;
	try {
		attempt = createOtaAttempt(db, {
			deviceId: device.id,
			target,
			build: row.build,
			nonce,
			manifest: row.manifest,
			signature: row.signature,
		});
	} catch (error) {
		if (String((error as Error).message).includes("UNIQUE constraint failed")) {
			return inProgress;
		}
		throw error;
	}
	const sent = env.DEVICE.get(project.id, device.id).sendOtaBegin({
		manifest: row.manifest,
		signature: row.signature,
		build: row.build,
		sha256: row.sha256,
		size: row.size,
		target,
		path: `/v1/projects/${project.slug}/devices/${device.slug}/ota/${row.build}`,
		nonce,
	});
	if (!sent) {
		markOtaAttempt(db, attempt.id, "failed", { resultCode: "send_failed" });
		return {
			ok: false,
			code: "device_offline",
			error: "Device disconnected before the OTA offer could be sent.",
		};
	}
	recordOtaAudit(
		db,
		"ota_begin",
		{ userId: input.userId, projectId: project.id, deviceId: device.id },
		{
			target,
			current_build: currentBuild,
			build: row.build,
			nonce: nonce.slice(0, 8),
		},
	);
	return { ok: true, target, currentBuild, build: row.build, nonce };
}

export type OtaDeviceState =
	| "update_available"
	| "up_to_date"
	| "updating"
	| "offline"
	| "unsupported";

export interface OtaDeviceOverview {
	device_id: string;
	name: string | null;
	state: OtaDeviceState;
	device_type: string | null;
	firmware_version: string | null;
	/** Newest build this device can move to; null when there is none. */
	update: {
		target: string;
		build: number;
		version: string | null;
		approved: boolean;
	} | null;
	last_attempt: {
		build: number;
		status: string;
		result_code: string | null;
		updated_at: number;
	} | null;
}

/** Firmware state of one device, as shown on the project's Firmware page. */
export async function describeOtaDevice(
	env: Env,
	device: tableDevices,
	images: readonly CachedAppImage[],
): Promise<OtaDeviceOverview> {
	const db = env.qb.db;
	const status = await getDeviceConnectionStatus(
		env,
		device.project_id,
		device.id,
	);
	const refusal = otaRefusal(status);
	const active = activeOtaAttempt(db, device.id);
	const attempt = db
		.query(
			"SELECT build, status, result_code, updated_at FROM ota_attempts WHERE device_id = ?1 ORDER BY id DESC LIMIT 1",
		)
		.get(device.id) as
		| (Pick<
				OtaAttemptRow,
				"build" | "status" | "result_code" | "bytes_served" | "updated_at"
		  > & { size: number | null })
		| null;

	let update: OtaDeviceOverview["update"] = null;
	if (!refusal) {
		const target = otaTarget(status.deviceType ?? "") as string;
		const signed = db
			.query("SELECT MAX(build) AS build FROM ota_manifests WHERE target = ?1")
			.get(target) as { build: number | null };
		const image = images.find((item) => item.target === target);
		const signedBuild = signed.build ?? 0;
		const build = Math.max(signedBuild, image?.build ?? 0);
		if (build > (status.buildSeq ?? 0)) {
			update = {
				target,
				build,
				version: image?.build === build ? image.version : null,
				approved: build === signedBuild,
			};
		}
	}

	let state: OtaDeviceState = update ? "update_available" : "up_to_date";
	// The device drops its socket while it downloads, so check this first.
	if (active) state = "updating";
	else if (refusal?.code === "device_offline") state = "offline";
	else if (refusal) state = "unsupported";

	return {
		device_id: device.device_slug,
		name: device.name || null,
		state,
		device_type: status.deviceType ?? device.device_type ?? null,
		firmware_version: status.firmwareVersion ?? device.firmware_version ?? null,
		update,
		last_attempt: attempt,
	};
}
