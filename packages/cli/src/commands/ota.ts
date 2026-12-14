import { readFileSync, statSync } from "node:fs";
import { getDeviceStatus } from "../api/devices.js";
import {
	otaExportStandby,
	otaKeys,
	otaPlan,
	otaReleases,
	otaSign,
	otaStatus,
	otaTrust,
} from "../api/ota.js";
import { requireAuth } from "../credentials.js";
import { EXIT } from "../exitCodes.js";
import { emitJsonSuccess, isJsonMode } from "../output.js";

interface OtaOptions {
	json?: boolean;
}

/** OTA only moves forward: refuse an explicit build at or below the current one. */
export function isOtaDowngrade(
	targetBuild: number,
	currentBuild: number,
): boolean {
	return targetBuild <= currentBuild;
}

function print(value: unknown): void {
	console.log(JSON.stringify(value, null, 2));
}

export async function otaKeysCommand(options: OtaOptions = {}): Promise<void> {
	const token = await requireAuth();
	const keys = await otaKeys(token);
	if (isJsonMode(options)) {
		emitJsonSuccess({ keys });
		return;
	}
	console.log(`active  ${keys.active.key_id}`);
	console.log(
		`standby ${keys.standby.key_id}${keys.standby.private_in_data_dir ? "" : " (exported)"}`,
	);
	console.log(`trust_seq ${keys.trust_seq}`);
}

export async function otaTrustCommand(options: OtaOptions = {}): Promise<void> {
	const token = await requireAuth();
	const trust = await otaTrust(token);
	if (isJsonMode(options)) {
		emitJsonSuccess(trust);
		return;
	}
	print(trust.items);
}

export async function otaReleasesCommand(
	options: OtaOptions = {},
): Promise<void> {
	const token = await requireAuth();
	const releases = await otaReleases(token);
	if (isJsonMode(options)) {
		emitJsonSuccess(releases);
		return;
	}
	for (const row of releases.items) {
		console.log(`${row.target} build ${row.build} ${row.sha256.slice(0, 12)}…`);
	}
}

export async function otaSignCommand(
	target: string,
	options: OtaOptions & {
		build?: string;
		minBuild?: string;
		file?: string;
		version?: string;
	},
): Promise<void> {
	const token = await requireAuth();
	if (!options.build || !options.file) {
		console.error("✗ --build and --file are required");
		process.exit(EXIT.CONFIG_INVALID);
	}
	const manifest = await otaSign(token, {
		target,
		build: Number(options.build),
		minBuild: options.minBuild ? Number(options.minBuild) : undefined,
		file: options.file,
		version: options.version,
	});
	if (isJsonMode(options)) {
		emitJsonSuccess({ manifest });
		return;
	}
	print({ manifest });
}

export async function otaExportCommand(
	options: OtaOptions & {
		passphraseFile?: string;
		out?: string;
	},
): Promise<void> {
	const token = await requireAuth();
	if (!options.passphraseFile || !options.out) {
		console.error("✗ --passphrase-file and --out are required");
		process.exit(EXIT.CONFIG_INVALID);
	}
	const info = statSync(options.passphraseFile);
	if ((info.mode & 0o077) !== 0) {
		console.error(
			`Warning: ${options.passphraseFile} is readable by other users.`,
		);
	}
	const passphrase = readFileSync(options.passphraseFile, "utf-8").replace(
		/\r?\n$/,
		"",
	);
	if (passphrase.length < 12) {
		console.error("✗ passphrase must be at least 12 characters");
		process.exit(EXIT.CONFIG_INVALID);
	}
	const result = await otaExportStandby(token, passphrase, options.out);
	if (isJsonMode(options)) {
		emitJsonSuccess(result);
		return;
	}
	console.log(
		`✓ standby key ${result.key_id} written to ${options.out} (mode 600)`,
	);
	console.log("  This is the only copy; store it offline with the passphrase.");
}

export async function otaPlanCommand(
	projectId: string,
	deviceId: string,
	options: OtaOptions & { build?: string; confirm?: boolean },
): Promise<void> {
	const token = await requireAuth();
	const result = await otaPlan(token, projectId, deviceId, {
		build: options.build ? Number(options.build) : undefined,
		confirm: options.confirm,
	});
	if (isJsonMode(options)) {
		emitJsonSuccess(result);
		return;
	}
	print(result);
}

export async function otaUpdateCommand(
	projectId: string,
	deviceId: string,
	options: OtaOptions & { build?: string; dryRun?: boolean; yes?: boolean },
): Promise<void> {
	const token = await requireAuth();
	if (options.build) {
		const target = Number(options.build);
		const status = await getDeviceStatus(token, projectId, deviceId);
		const current = status.build_seq ?? 0;
		if (isOtaDowngrade(target, current)) {
			console.error(
				`Refusing build ${target}: the device is on build ${current}; OTA only moves forward.`,
			);
			process.exit(EXIT.CONFIG_INVALID);
		}
	}
	const confirm = options.yes === true && options.dryRun !== true;
	const result = await otaPlan(token, projectId, deviceId, {
		build: options.build ? Number(options.build) : undefined,
		confirm,
	});
	if (!confirm) {
		if (isJsonMode(options)) emitJsonSuccess(result);
		else {
			print(result);
			console.log("Dry run. Re-run with --yes to send the signed OTA offer.");
		}
		return;
	}
	if (isJsonMode(options)) {
		emitJsonSuccess(result);
		return;
	}
	print(result);
	console.log(
		"OTA offer sent; the device will reboot twice (download + verify).",
	);
}

export async function otaStatusCommand(
	projectId: string,
	deviceId: string,
	options: OtaOptions = {},
): Promise<void> {
	const token = await requireAuth();
	const status = await otaStatus(token, projectId, deviceId);
	if (isJsonMode(options)) {
		emitJsonSuccess(status);
		return;
	}
	print(status.attempt);
}
