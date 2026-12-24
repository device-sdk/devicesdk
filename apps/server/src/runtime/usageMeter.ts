import { recordDeviceUsage } from "../foundation/usageMetrics";
import type { DeviceContext } from "./deviceContext";

type UsageDelta = Omit<
	Parameters<typeof recordDeviceUsage>[1],
	"deviceId" | "projectId"
>;

/**
 * Counts the messages and the connected time of one device.
 *
 * Connected time is written every minute, so a long connection spreads across
 * buckets and survives a crash. The anchor advances by whole seconds only; the
 * sub-second remainder carries over.
 */
export class UsageMeter {
	private static readonly TICK_MS = 60_000;
	private flushedAt = 0;
	private tick: ReturnType<typeof setInterval> | null = null;

	constructor(
		private readonly context: DeviceContext,
		private readonly projectId: string,
		private readonly tickMs = UsageMeter.TICK_MS,
	) {}

	record(delta: UsageDelta): void {
		if (this.context.isDisposed()) return;
		recordDeviceUsage(this.context.db, {
			deviceId: this.context.deviceId,
			projectId: this.projectId,
			...delta,
		});
	}

	/** Starts counting the time of a new connection. */
	start(connectedSince: number): void {
		this.cancel();
		this.flushedAt = connectedSince;
		this.tick = setInterval(() => this.flush(), this.tickMs);
		this.tick.unref();
	}

	/** Writes the time since the last tick and stops counting. */
	stop(): void {
		if (!this.tick) return;
		this.cancel();
		this.flush();
	}

	/** Stops counting without writing anything. */
	cancel(): void {
		if (this.tick) clearInterval(this.tick);
		this.tick = null;
	}

	private flush(): void {
		const elapsed = Math.floor((Date.now() - this.flushedAt) / 1000);
		if (elapsed <= 0) return;
		this.record({ connectedSeconds: elapsed });
		this.flushedAt += elapsed * 1000;
	}
}
