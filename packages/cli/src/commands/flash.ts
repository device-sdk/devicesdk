import fs from "node:fs/promises";
import path from "node:path";
import {
	createDevice,
	createProject,
	DeviceSDKApiError,
	downloadDeviceFirmware,
	getDevice,
	getEsp32ChipName,
	getProject,
	isEsp32DeviceType,
} from "../api.js";
import { requireAuth } from "../credentials.js";
import { EXIT } from "../exitCodes.js";
import { checkEsptoolInstalled, flashESP32 } from "../flash/esp32.js";
import { flashPico } from "../flash/pico.js";
import {
	emitEvent,
	emitJsonError,
	emitJsonSuccess,
	isJsonMode,
} from "../output.js";
import { getConfigDir, loadConfig } from "../utils.js";

interface FlashOptions {
	config?: string;
	timeout?: number;
	host?: string;
	port?: string;
	baud?: number;
	before?: string;
	/** Physical flash size in MB: 4 = factory-only image, 8 = A/B OTA image. */
	flashSize?: number;
	json?: boolean;
}

const FLASH_DOCS = "https://docs.devicesdk.com/cli/flash/";

/**
 * Published ESP32 flash-size variants (plans/017): 4 MB factory layout for
 * esp32/esp32c3, 8 MB A/B OTA for esp32c61. Returns null for anything else so
 * the caller can fail with a clear message before downloading.
 */
export function flashSizeFor(
	deviceType: string,
	override?: number,
): 4 | 8 | null {
	const size = override ?? (deviceType === "esp32c61" ? 8 : 4);
	return size === 4 || size === 8 ? size : null;
}
const LED_SEQUENCE =
	"LED status sequence after reboot: 1 blink = booted, then 2 blinks = Wi-Fi connected, then 3 blinks = connected to your server.";

function fail(
	json: boolean,
	message: string,
	code: string,
	opts: { hint?: string; docs?: string } = {},
): never {
	if (json) {
		emitJsonError(message, {
			code,
			hint: opts.hint,
			docs: opts.docs ?? FLASH_DOCS,
		});
	} else {
		console.error(`✗ Error: ${message}`);
		if (opts.hint) console.error(`  ${opts.hint}`);
	}
	process.exit(EXIT.DEPLOY_ERROR);
}

async function ensureProjectExists(
	token: string,
	projectId: string,
	json: boolean,
): Promise<void> {
	try {
		await getProject(token, projectId);
	} catch (error) {
		if (error instanceof DeviceSDKApiError && error.statusCode === 404) {
			if (!json) console.log(`\nProject "${projectId}" not found. Creating...`);
			try {
				await createProject(token, projectId);
				if (!json) console.log(`✓ Created project "${projectId}"`);
				else emitEvent("project_created", { projectId });
				return;
			} catch (createError) {
				if (createError instanceof DeviceSDKApiError && !json) {
					console.error(
						`\n✗ Failed to create project "${projectId}": ${createError.message}`,
					);
					if (createError.responseBody) {
						console.error(JSON.stringify(createError.responseBody, null, 2));
					}
				}
				throw createError;
			}
		}
		throw error;
	}
}

async function ensureDeviceExists(
	token: string,
	projectId: string,
	deviceId: string,
	json: boolean,
	name?: string,
	description?: string,
): Promise<void> {
	try {
		await getDevice(token, projectId, deviceId);
	} catch (error) {
		if (error instanceof DeviceSDKApiError && error.statusCode === 404) {
			if (!json) console.log(`\nDevice "${deviceId}" not found. Creating...`);
			try {
				await createDevice(token, projectId, deviceId, name, description);
				if (!json) console.log(`✓ Created device "${deviceId}"`);
				else emitEvent("device_created", { deviceId });
				return;
			} catch (createError) {
				if (createError instanceof DeviceSDKApiError && !json) {
					console.error(
						`\n✗ Failed to create device "${deviceId}": ${createError.message}`,
					);
					if (createError.responseBody) {
						console.error(JSON.stringify(createError.responseBody, null, 2));
					}
				}
				throw createError;
			}
		}
		throw error;
	}
}

export default async function flash(
	deviceId: string,
	options: FlashOptions = {},
): Promise<void> {
	const json = isJsonMode(options);
	if (!deviceId) {
		if (json) {
			emitJsonError("Device ID is required.", {
				code: "missing_device_id",
				hint: "Run `devicesdk flash <device>` with a device key from devicesdk.ts.",
				docs: FLASH_DOCS,
			});
		} else {
			console.error("✗ Error: Device ID is required");
		}
		process.exit(EXIT.CONFIG_INVALID);
	}

	try {
		const token = await requireAuth();
		const config = await loadConfig(options.config);
		const configDir = getConfigDir(options.config);

		const deviceConfig = config.devices[deviceId];
		if (!deviceConfig) {
			const msg = `Device "${deviceId}" not found in config`;
			const hint = `Available devices: ${Object.keys(config.devices).join(", ")}`;
			if (json)
				emitJsonError(msg, {
					code: "device_not_in_config",
					hint,
					docs: FLASH_DOCS,
				});
			else {
				console.error(`✗ Error: ${msg}\n`);
				console.error(`  ${hint}`);
			}
			process.exit(EXIT.CONFIG_INVALID);
		}

		await ensureProjectExists(token, config.projectId, json);
		await ensureDeviceExists(
			token,
			config.projectId,
			deviceId,
			json,
			deviceConfig.name,
			deviceConfig.description,
		);

		const deviceType = deviceConfig.deviceType;

		if (isEsp32DeviceType(deviceType)) {
			// Check esptool is installed before downloading firmware
			const hasEsptool = await checkEsptoolInstalled();
			if (!hasEsptool) {
				fail(
					json,
					"esptool.py is not installed or not in PATH",
					"esptool_missing",
					{
						hint: "Install it with: pip install esptool",
						docs: "https://docs.espressif.com/projects/esptool/en/latest/",
					},
				);
			}

			const flashSize = flashSizeFor(deviceType, options.flashSize);
			if (flashSize === null) {
				fail(
					json,
					`Invalid --flash-size ${options.flashSize}: expected 4 or 8 (MB).`,
					"invalid_flash_size",
					{
						hint: "Use --flash-size 4 for factory-layout boards or 8 for the C61 A/B OTA layout.",
						docs: FLASH_DOCS,
					},
				);
			}
			if (json) {
				emitEvent("firmware_download", { deviceId, deviceType, flashSize });
			} else {
				console.log(`\n⬇ Downloading firmware for ${deviceId}...`);
			}
			const firmwareBin = await downloadDeviceFirmware(
				token,
				config.projectId,
				deviceId,
				deviceConfig.wifi,
				deviceType,
				{ host: options.host, flashSize },
			);

			const firmwareDir = path.join(
				configDir,
				".devicesdk",
				"firmware",
				deviceId,
			);
			await fs.mkdir(firmwareDir, { recursive: true });
			const firmwarePath = path.join(firmwareDir, `${deviceType}-client.bin`);
			await fs.writeFile(firmwarePath, firmwareBin);

			if (!json && !options.port) {
				console.log("\nConnect your ESP32 device via USB...");
			}

			if (json) {
				emitEvent("flashing", { deviceId, deviceType, transport: "serial" });
			}
			const result = await flashESP32({
				firmwarePath,
				port: options.port,
				baud: options.baud,
				timeoutMs: options.timeout ?? 60_000,
				chipName: getEsp32ChipName(deviceType),
				before: options.before,
			});

			if (json) {
				emitJsonSuccess({
					deviceId,
					deviceType,
					port: result.port,
					ledSequence: LED_SEQUENCE,
				});
				return;
			}
			console.log(`\n✓ Flashed ${deviceId} via ${result.port}`);
			console.log(`\n${LED_SEQUENCE}`);
		} else {
			// Pico device type: no OTA layouts, so --flash-size does not apply.
			if (json) {
				emitEvent("firmware_download", { deviceId, deviceType });
			} else {
				console.log(`\n⬇ Downloading firmware for ${deviceId}...`);
			}
			const firmware = await downloadDeviceFirmware(
				token,
				config.projectId,
				deviceId,
				deviceConfig.wifi,
				deviceType,
				{ host: options.host },
			);

			const firmwareDir = path.join(configDir, ".devicesdk", "firmware");
			await fs.mkdir(firmwareDir, { recursive: true });
			const firmwarePath = path.join(firmwareDir, `${deviceId}.uf2`);
			await fs.writeFile(firmwarePath, firmware);

			if (!json) {
				console.log(
					'\nConnect your Raspberry Pi Pico in BOOTSEL mode (should appear as volume "RPI-RP2" or "RP2350")...',
				);
			}
			if (json) {
				emitEvent("flashing", { deviceId, deviceType, transport: "uf2" });
			}
			const result = await flashPico({
				firmwarePath,
				timeoutMs: options.timeout ?? 120_000,
			});
			if (json) {
				emitJsonSuccess({
					deviceId,
					deviceType,
					mountpoint: result.mountpoint,
					ledSequence: LED_SEQUENCE,
				});
				return;
			}
			console.log(`\n✓ Flashed ${deviceId} to ${result.mountpoint}`);
			console.log(`\n${LED_SEQUENCE}`);
		}
	} catch (error) {
		if (
			error instanceof DeviceSDKApiError &&
			error.code === "FIRMWARE_NOT_PUBLISHED"
		) {
			const dt = (error.responseBody as { device_type?: string } | undefined)
				?.device_type;
			const message = `Firmware for ${dt ?? "this device_type"} is not yet published.`;
			const hint =
				"To build from source, see TROUBLESHOOT.md -> 'Build ESP32 from source'.";
			if (json) {
				emitJsonError(message, {
					code: "firmware_not_published",
					hint,
					docs: FLASH_DOCS,
				});
			} else {
				console.error(`\n✗ ${message}`);
				console.error(`\n  ${hint}`);
			}
			process.exit(EXIT.DEPLOY_ERROR);
		}
		if (
			error instanceof DeviceSDKApiError &&
			error.code === "command_not_supported"
		) {
			if (json) {
				emitJsonError(error.message, {
					code: error.code,
					hint: error.hint,
					docs: error.docs ?? FLASH_DOCS,
				});
			} else {
				console.error(`✗ Error: ${error.message}`);
				if (error.hint) console.error(`  ${error.hint}`);
			}
			process.exit(EXIT.DEPLOY_ERROR);
		}
		const message = error instanceof Error ? error.message : "Flash failed";
		if (json) {
			emitJsonError(message, {
				code:
					error instanceof DeviceSDKApiError
						? (error.code ?? "flash_failed")
						: "flash_failed",
				hint:
					error instanceof DeviceSDKApiError
						? error.hint
						: "Check the board is connected and the serial port is free.",
				docs: FLASH_DOCS,
			});
		} else {
			console.error("✗ Error: Flash failed\n");
			if (error instanceof Error) console.error(`  ${error.message}`);
			if (error instanceof DeviceSDKApiError && error.hint) {
				console.error(`  ${error.hint}`);
			}
		}
		process.exit(EXIT.DEPLOY_ERROR);
	}
}
