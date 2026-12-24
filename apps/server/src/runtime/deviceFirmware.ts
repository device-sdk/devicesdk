import type { DeviceCommand, DeviceType } from "@devicesdk/core";
import {
	commandNotSupportedError,
	type FirmwareCapabilityMatrix,
	matrixFromDeviceRow,
	matrixSupportsCommand,
	matrixToDeviceColumns,
	unknownCapabilities,
} from "../foundation/firmwareCapabilities";
import type { DeviceContext } from "./deviceContext";

/**
 * What the firmware of a device announced in its last handshake. It is kept in
 * the devices row, so the status and the command gate also work while the
 * device is offline.
 */
export class DeviceFirmware {
	private matrix: FirmwareCapabilityMatrix | null = null;
	/** Replaced by whatever the latest handshake says (null when absent). */
	private version: string | null = null;
	/** Sticky: once a device reports its type, it is kept. */
	private type: DeviceType | null = null;

	constructor(private readonly context: DeviceContext) {}

	get capabilities(): FirmwareCapabilityMatrix | null {
		return this.matrix;
	}

	restore(
		row:
			| (Parameters<typeof matrixFromDeviceRow>[0] & {
					firmware_version?: string | null;
					device_type?: string | null;
			  })
			| null,
	): void {
		this.matrix = matrixFromDeviceRow(row);
		this.version = row?.firmware_version ?? null;
		this.type = (row?.device_type as DeviceType | null) ?? null;
	}

	/** Uses the matrix of a new handshake. `save` stores it. */
	announce(matrix: FirmwareCapabilityMatrix): void {
		const unknown = unknownCapabilities(matrix);
		if (unknown.length > 0) {
			this.context.logger.warn(
				"Firmware announced commands this server does not know",
				{ deviceId: this.context.deviceId, unknown },
			);
		}
		this.matrix = matrix;
		this.version = matrix.firmwareVersion;
		this.type = matrix.deviceType;
	}

	save(matrix: FirmwareCapabilityMatrix): void {
		const columns = matrixToDeviceColumns(matrix);
		try {
			this.context.db
				.query(
					`UPDATE devices
					 SET firmware_version = ?1, device_type = ?2, protocol = ?3,
					     capabilities = ?4, limits = ?5, updated_at = ?6
					 WHERE id = ?7`,
				)
				.run(
					matrix.firmwareVersion,
					matrix.deviceType,
					columns.protocol,
					columns.capabilities,
					columns.limits,
					Date.now(),
					this.context.deviceId,
				);
		} catch (err) {
			this.context.logger.warn(
				"firmware capabilities write failed (degraded)",
				{ deviceId: this.context.deviceId, error: (err as Error).message },
			);
		}
	}

	/** Throws when the firmware did not announce a command. */
	assertSupports(commandType: DeviceCommand["type"]): void {
		if (matrixSupportsCommand(this.matrix, commandType)) return;
		const { message, code, hint, docs } = commandNotSupportedError(
			this.matrix,
			commandType,
		);
		throw Object.assign(new Error(message), { code, hint, docs });
	}

	/** The part of the status that watchers and the REST API share. */
	status(connected: boolean) {
		return {
			firmwareVersion: this.version,
			deviceType: this.type as string | null,
			protocol: this.matrix?.protocol ?? null,
			flashSize: connected ? (this.matrix?.flashSize ?? null) : null,
			capabilities: this.matrix?.capabilities ?? [],
			limits: this.matrix?.limits ?? null,
		};
	}

	/**
	 * Live-only values: null when disconnected (those of the last handshake
	 * would be stale) and after a server restart until the device reconnects.
	 * `uptime_ms` is a snapshot of the handshake; it does not advance.
	 */
	liveStatus(connected: boolean) {
		const matrix = connected ? this.matrix : null;
		return {
			telemetry: matrix?.telemetry ?? null,
			buildSeq: matrix?.buildSeq ?? null,
			trustSeq: matrix?.trustSeq ?? null,
			otaKeyIds: matrix?.otaKeyIds ?? [],
			caIds: matrix?.caIds ?? [],
		};
	}
}
