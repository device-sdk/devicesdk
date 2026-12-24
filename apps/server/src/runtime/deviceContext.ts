import type { Database } from "bun:sqlite";
import type { AlertSink } from "../alerts/service";
import type { ServerLogger } from "../foundation/logger";

/** What the parts of a device session share. */
export interface DeviceContext {
	readonly db: Database;
	readonly deviceId: string;
	readonly logger: ServerLogger;
	readonly alerts?: AlertSink;
	/**
	 * True once the device was deleted. Every write path checks it, so that a
	 * handler still in flight cannot recreate rows of a device that is gone.
	 */
	isDisposed(): boolean;
}
