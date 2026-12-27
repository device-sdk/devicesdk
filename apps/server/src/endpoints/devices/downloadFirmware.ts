import { hostname as osHostname } from "node:os";
import { DEVICE_TYPES, TRANSPORT_NAMES } from "@devicesdk/core";
import { ApiException } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import {
	commitDeviceTokenRotation,
	prepareDeviceToken,
} from "../../foundation/deviceToken";
import { recalculateEsp32Checksum } from "../../foundation/esp32ImageChecksum";
import { ESP32_RELEASES } from "../../foundation/firmwareReleases";
import { logger } from "../../foundation/logger";
import { otaUnavailableResponse } from "../../foundation/otaAvailability";
import { derToPem } from "../../foundation/otaCrypto";
import { getOtaKeys } from "../../foundation/otaKeys";
import {
	currentTrustState,
	ensureTlsCasInTrust,
	OtaUnavailableError,
	otaUnavailableReason,
} from "../../foundation/otaTrust";
import { patchPicoTrustBlock } from "../../foundation/picoTrustPatch";
import { validateUf2Structure } from "../../foundation/picoUf2Checksum";
import { resolveProjectAndDevice } from "../../foundation/projectDeviceResolve";
import {
	ensureTlsMaterial,
	serverCaDers,
	trustCaDers,
} from "../../foundation/tlsCerts";
import { buildTrustRecord, patchTrustBlock } from "../../foundation/trustBlock";
import type { AppContext } from "../../types";

// These are the build-time patch placeholder strings baked into firmware binaries
// (firmware/esp32/main/config.h and firmware/pico/CMakeLists.txt). They are NOT
// real credentials. On download, this endpoint finds these exact byte sequences in
// the binary and replaces them with the user's real Wi-Fi/token/host/project/device
// values before streaming the patched image. Their lengths must not change.
const OLD_TOKEN = "e343ecb8036442e093a47718463c1716";
const OLD_SSID = "8d477eda147344f8b9b8d3e3bef7505b";
const OLD_PASS =
	"ebc8394548904aa583916609049d5ea527021de49780437a98915189223dcf8";
const OLD_HOST = "3ed66c2c3ed1474382278f70ba01dc4c";
const OLD_PROJECT_ID = "288f2d2493094af68ab37a96ef73a118";
const OLD_DEVICE_ID = "d09f91a7729141eb8911d7a0f1e1595f";
const OLD_CFG_MARKER = "DEVICESDK_UNPATCHED_IMG";
// "websocket", or "mqtt:" and the port of the broker.
const OLD_TRANSPORT = "5b0c6f1e9a7d4c3286e1f0a9d8b7c6e5";

const TOKEN_LENGTH = OLD_TOKEN.length;
const SSID_LENGTH = OLD_SSID.length; // 32 bytes
const PASS_LENGTH = OLD_PASS.length; // 63 bytes
const HOST_LENGTH = OLD_HOST.length; // 32 bytes
const PROJECT_LENGTH = OLD_PROJECT_ID.length; // 32 bytes
const DEVICE_LENGTH = OLD_DEVICE_ID.length; // 32 bytes
const encoder = new TextEncoder();

export class DownloadFirmware extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "Download device firmware",
		operationId: "devices-firmware-download",
		request: {
			params: z.object({
				projectId: z.string(),
				deviceId: z.string(),
			}),
			body: {
				content: {
					"application/json": {
						schema: z.object({
							ssid: z.string().max(32).optional(),
							pass: z.string().max(63).optional(),
							host: z.string().optional(),
							device_type: z.enum(DEVICE_TYPES),
							transport: z.enum(TRANSPORT_NAMES).optional().openapi({
								description:
									"How the board connects to the server. `mqtt` needs MQTT_ENABLED on the server. Default: `websocket`.",
							}),
							// Flash layout of the image. Each chip has one published
							// layout; another value gives an error.
							flash_size: z
								.number()
								.int()
								.refine((value) => value === 4_194_304 || value === 8_388_608)
								.optional(),
						}),
					},
				},
			},
		},
		responses: {
			200: {
				description: "Firmware file",
			},
			404: {
				description: "Project not found",
			},
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId } = data.params;
		const { ssid = "", pass = "" } = data.body;
		// Default to the host that served this request - the device should call
		// back to this self-hosted server. An explicit override still wins
		// (e.g. flashing for a different LAN address than the one the CLI used).
		// The firmware wants `host:port`; people paste the server's URL.
		const host = (data.body.host ?? new URL(c.req.url).host)
			.trim()
			.replace(/^(https?|wss?):\/\//i, "")
			.replace(/\/+$/, "");
		if (/[/\s]/.test(host)) {
			return c.json(
				{
					success: false,
					error: `Invalid host "${host}": expected e.g. devicesdk.local:8080, without a path.`,
					code: "invalid_host",
				},
				400,
			);
		}

		const useMqtt = data.body.transport === "mqtt";
		if (useMqtt && !c.env.config.mqttEnabled) {
			return c.json(
				{
					success: false,
					error: "MQTT is off on this server.",
					code: "mqtt_disabled",
					hint: "Start the server with MQTT_ENABLED=1, or use the websocket transport.",
				},
				400,
			);
		}

		const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
		if (resolved instanceof Response) return resolved;
		const { project, device } = resolved;

		// Prepare the replacement credential now (the raw value must be patched
		// into the image) but only persist/revoke it once the image is fully
		// built and validated below: a download that fails because the firmware
		// is unpublished or the patch/UF2 check rejects the blob must not
		// invalidate the device's current working token.
		const material = await prepareDeviceToken(c, project.id, device.id);

		const deviceType = data.body.device_type;
		const release = ESP32_RELEASES[deviceType];
		const sizeLabel = release ?? "4mb";
		const requestedMb = data.body.flash_size
			? data.body.flash_size / (1024 * 1024)
			: null;
		if (release && requestedMb !== null && release !== `${requestedMb}mb`) {
			const mb = release.replace("mb", "");
			return c.json(
				{
					success: false,
					error: `No ESP32 firmware is published for ${deviceType} with ${requestedMb} MB of flash.`,
					code: "FLASH_SIZE_NOT_SUPPORTED",
					device_type: deviceType,
					hint: `The ${deviceType} firmware uses the ${mb} MB layout; flash with --flash-size ${mb}.`,
				},
				400,
			);
		}
		const firmwareKey = release
			? `${deviceType}-${release}-client.bin`
			: `devicesdk-${deviceType}-client.uf2`;
		// Releases from before the sized names only had 4 MB images.
		const legacyKey = release === "4mb" ? `${deviceType}-client.bin` : null;
		let filename = release ? firmwareKey : "devicesdk-client.uf2";

		let object = await c.env.FIRMWARES.get(firmwareKey);
		if (!object && legacyKey) {
			object = await c.env.FIRMWARES.get(legacyKey);
			if (object) {
				filename = legacyKey;
			}
		}
		if (!object) {
			// The Zod enum accepts a device_type but the firmware artifact may not
			// have been published yet (e.g. esp32c3 is gated behind a build pipeline).
			// Distinguish this from "device record missing" with a structured code so
			// the CLI can surface a tailored "build from source" hint.
			return c.json(
				{
					success: false,
					error: `Firmware for device_type "${deviceType}" (${sizeLabel}) is not currently published.`,
					code: "FIRMWARE_NOT_PUBLISHED",
					device_type: deviceType,
					flash_size: sizeLabel,
				},
				404,
			);
		}

		const arrayBuffer = await object.arrayBuffer();
		const bytes = new Uint8Array(arrayBuffer);

		try {
			const tokenBytes = padAsciiToLength(
				material.rawToken,
				TOKEN_LENGTH,
				"Token",
			);
			const ssidBytes = padAsciiToLength(ssid, SSID_LENGTH, "SSID");
			const passBytes = padAsciiToLength(pass, PASS_LENGTH, "Password");
			const hostBytes = padAsciiToLength(host, HOST_LENGTH, "Hostname");
			const projectBytes = padAsciiToLength(
				projectId,
				PROJECT_LENGTH,
				"Project",
			);
			const deviceBytes = padAsciiToLength(deviceId, DEVICE_LENGTH, "Device");

			replacePlaceholder(bytes, OLD_TOKEN, tokenBytes, "Token");
			replacePlaceholder(bytes, OLD_SSID, ssidBytes, "SSID");
			replacePlaceholder(bytes, OLD_PASS, passBytes, "Password");
			replacePlaceholder(bytes, OLD_HOST, hostBytes, "Hostname");
			replacePlaceholder(bytes, OLD_PROJECT_ID, projectBytes, "Project");
			replacePlaceholder(bytes, OLD_DEVICE_ID, deviceBytes, "Device");
			// Releases before MQTT do not have this field: they use the WebSocket.
			const hasTransport = findPlaceholder(bytes, OLD_TRANSPORT) !== null;
			if (useMqtt && !hasTransport) {
				return c.json(
					{
						success: false,
						error: "This firmware release cannot connect with MQTT.",
						code: "firmware_without_mqtt",
						hint: "MQTT needs firmware 1.1.0 or later. Update the server.",
					},
					400,
				);
			}
			if (hasTransport) {
				replacePlaceholder(
					bytes,
					OLD_TRANSPORT,
					padAsciiToLength(
						useMqtt ? `mqtt:${c.env.config.mqttPort}` : "websocket",
						OLD_TRANSPORT.length,
						"Transport",
					),
					"Transport",
				);
			}
			// Clear the unpatched-image marker: an update over the network still
			// has it, and then the board uses the settings in its flash. Old ESP32
			// releases without the marker are refused (an unmarked image cannot
			// tell patched from OTA); Pico releases before 1.1.0 have none.
			if (findPlaceholder(bytes, OLD_CFG_MARKER) === null) {
				if (release) {
					return c.json(
						{
							success: false,
							error:
								"Firmware image predates the DEVICESDK_UNPATCHED_IMG config marker; rebuild and republish the current release instead of serving a legacy asset.",
							code: "firmware_predates_config_marker",
						},
						400,
					);
				}
			} else {
				replacePlaceholder(
					bytes,
					OLD_CFG_MARKER,
					new Uint8Array(OLD_CFG_MARKER.length),
					"Config marker",
				);
			}
			// ESP32 only: rewrite the TRUST_BLOCK placeholder to a neutral,
			// inactive trust state (no OTA key, no CA yet in P1b) with a valid
			// CRC. The block is deliberately invalid in release/OTA images so
			// booting one never overwrites NVS. Then recalculate the image
			// checksum over the patched bytes.
			if (deviceType.startsWith("esp32")) {
				// Only ESP32 images carry the OTA/TRUST_BLOCK; a broken signing
				// key set must never block Pico/UF2 downloads.
				const blocked = await otaUnavailableResponse(c);
				if (blocked) return blocked;
				const keys = await getOtaKeys(c.env.config.dataDir);
				const tlsMaterial = await ensureTlsMaterial(c.env.config.dataDir, {
					hostname: osHostname(),
					mdnsHostname: c.env.config.mdnsHostname,
				});
				const cas = await trustCaDers(c.env.config, tlsMaterial);
				try {
					await ensureTlsCasInTrust(
						c.env.qb.db,
						keys,
						cas,
						serverCaDers(tlsMaterial),
					);
				} catch (trustErr) {
					logger.error(
						trustErr,
						"OTA trust update failed for firmware download",
					);
					return c.json(
						{
							success: false,
							error:
								"OTA trust state cannot be updated; restore it from the backup before downloading ESP32 firmware.",
							code: "ota_unavailable",
						},
						503,
					);
				}
				const trust = await currentTrustState(c.env.qb.db, keys);
				patchTrustBlock(
					bytes,
					buildTrustRecord(trust.trust_seq, trust.otaKeysDer, trust.casDer),
				);
				await recalculateEsp32Checksum(bytes);
			}

			// Validate UF2 block structure after patching credentials.
			// No CRC/hash recalculation is needed for UF2 Pico firmware because:
			// 1. UF2 blocks have no per-block CRC in the spec (only magic numbers).
			// 2. Credentials are in .rodata (main flash), not in the RP2040 boot2 area
			//    (bytes 0-251 with CRC32 at offset 252).
			// 3. RP2350 image definition hashes only apply to signed/secure-boot builds.
			if (deviceType === "pico-w" || deviceType === "pico2-w") {
				try {
					const tlsMaterial = await ensureTlsMaterial(c.env.config.dataDir, {
						hostname: osHostname(),
						mdnsHostname: c.env.config.mdnsHostname,
					});
					const cas = await trustCaDers(c.env.config, tlsMaterial);
					// Pico has two CA slots. With an operator pin (3 trust CAs),
					// keep the operator CA plus the server's active CA; without a
					// pin, keep the server's active + standby pair.
					const picoCas = c.env.config.tlsPinnedCaFile
						? [cas[2], cas[0]]
						: [cas[0], cas[1]];
					patchPicoTrustBlock(
						bytes,
						picoCas.map((der) => derToPem(der, "CERTIFICATE")),
						await updateKeysOrNone(c),
					);
					validateUf2Structure(bytes);
				} catch (uf2Err) {
					const message =
						uf2Err instanceof Error ? uf2Err.message : "UF2 patch failed";
					// Legacy assets and oversized CAs are caller/configuration
					// errors; return the actionable message instead of a generic 500.
					if (
						message.includes("predates pinned-CA slots") ||
						message.includes("does not fit the Pico slot") ||
						message.includes("Pico needs one or two CA PEMs") ||
						message.startsWith("TLS_PINNED_CA_FILE")
					) {
						logger.error(uf2Err, "Pico UF2 cannot be provisioned");
						return c.json(
							{ success: false, error: message, code: "uf2_ca_slots" },
							400,
						);
					}
					logger.error(
						uf2Err,
						"UF2 structure validation failed after patching",
					);
					return c.json(
						{
							success: false,
							error: "Firmware validation failed after patching credentials",
						},
						500,
					);
				}
			}

			// The image is ready: swap the credential atomically and cut any
			// live socket running on the revoked one.
			commitDeviceTokenRotation(
				c,
				project.user_id,
				project.id,
				device.id,
				material,
			);
			c.env.DEVICE.disconnect(project.id, device.id);

			const headers: Record<string, string> = {
				"Content-Type": "application/octet-stream",
				"Content-Disposition": `attachment; filename="${filename}"`,
			};
			return new Response(bytes, { headers });
		} catch (err) {
			// currentTrustState can still race a trust change after the guard.
			if (err instanceof OtaUnavailableError) {
				return c.json(
					{ success: false, error: err.message, code: "ota_unavailable" },
					503,
				);
			}
			const message =
				err instanceof Error ? err.message : "Firmware patch failed";
			return c.json({ success: false, error: message }, 400);
		}
	}
}

/**
 * The keys a Pico accepts updates from. A broken signing key set must not block
 * the download: without keys the board updates over USB only.
 */
async function updateKeysOrNone(c: AppContext): Promise<Uint8Array[]> {
	try {
		const { dataDir } = c.env.config;
		if (await otaUnavailableReason(c.env.qb.db, dataDir)) return [];
		const keys = await getOtaKeys(dataDir);
		return (await currentTrustState(c.env.qb.db, keys)).otaKeysDer;
	} catch (err) {
		logger.error(err, "Pico firmware without update keys");
		return [];
	}
}

function padAsciiToLength(value: string, length: number, label: string) {
	const encoded = encoder.encode(value);
	if (encoded.length > length) {
		throw new ApiException(`${label} too long (max ${length} bytes)`);
	}
	const out = new Uint8Array(length);
	out.set(encoded.slice(0, length));
	return out;
}

/** Bytes between the data of two UF2 blocks: 512 minus 256 of data. */
const UF2_DATA_GAP = 256;

/**
 * Where a placeholder is in the image: its offset, and how many of its bytes
 * come before the gap when it crosses two UF2 blocks.
 */
function findPlaceholder(
	bytes: Uint8Array,
	placeholder: string,
): { offset: number; split: number } | null {
	const needle = encoder.encode(placeholder);
	const contiguous = findSequence(bytes, needle);
	if (contiguous !== -1) return { offset: contiguous, split: needle.length };

	for (let split = 1; split < needle.length; split++) {
		// Look for the longer half first: a short one is found everywhere.
		const headIsLonger = split * 2 >= needle.length;
		const part = headIsLonger ? needle.slice(0, split) : needle.slice(split);
		for (
			let at = findSequence(bytes, part);
			at !== -1;
			at = findSequence(bytes, part, at + 1)
		) {
			const offset = headIsLonger ? at : at - UF2_DATA_GAP - split;
			if (
				needle.every(
					(byte, i) =>
						bytes[offset + i + (i < split ? 0 : UF2_DATA_GAP)] === byte,
				)
			) {
				return { offset, split };
			}
		}
	}
	return null;
}

function replacePlaceholder(
	bytes: Uint8Array,
	placeholder: string,
	value: Uint8Array,
	label: string,
) {
	if (placeholder.length !== value.length) {
		throw new ApiException(`${label} length mismatch`);
	}
	const found = findPlaceholder(bytes, placeholder);
	if (!found) {
		throw new ApiException(`${label} placeholder not found in firmware`);
	}
	const { offset, split } = found;
	bytes.set(value.slice(0, split), offset);
	if (split < value.length) {
		bytes.set(value.slice(split), offset + split + UF2_DATA_GAP);
	}
}

function findSequence(
	haystack: Uint8Array,
	needle: Uint8Array,
	start = 0,
): number {
	if (!needle.length) return -1;
	for (let i = start; i <= haystack.length - needle.length; i++) {
		let match = true;
		for (let j = 0; j < needle.length; j++) {
			if (haystack[i + j] !== needle[j]) {
				match = false;
				break;
			}
		}
		if (match) return i;
	}
	return -1;
}
