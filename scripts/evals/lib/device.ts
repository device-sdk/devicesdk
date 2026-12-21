import { errorMessage } from "./util.ts";

let coreConstantsPromise:
	| Promise<{ protocol: number; capabilities: string[] }>
	| undefined;

async function loadCoreConstants(): Promise<{
	protocol: number;
	capabilities: string[];
}> {
	if (!coreConstantsPromise) {
		coreConstantsPromise = import("../../../packages/core/dist/index.js").then(
			(mod: unknown) => {
				const rec =
					typeof mod === "object" && mod !== null
						? (mod as Record<string, unknown>)
						: {};
				return {
					protocol:
						typeof rec.DEVICE_PROTOCOL_VERSION === "number"
							? rec.DEVICE_PROTOCOL_VERSION
							: 1,
					capabilities: Array.isArray(rec.DEVICE_COMMAND_TYPES)
						? rec.DEVICE_COMMAND_TYPES.filter(
								(name): name is string => typeof name === "string",
							)
						: [],
				};
			},
		);
	}
	return coreConstantsPromise;
}

interface ConnectionWaiter {
	count: number;
	resolve: () => void;
	reject: (error: Error) => void;
	timer: ReturnType<typeof setTimeout>;
}

/**
 * Scripted stand-in for firmware: speaks the public device WebSocket protocol
 * (handshake + command acks + reboot -> reconnect). This is part of the
 * scenario environment, not an agent surface call.
 */
export class SimulatedDevice {
	private ws: WebSocket | null = null;
	private stopped = true;
	private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	private waiters: ConnectionWaiter[] = [];
	private readonly errors: string[] = [];
	connectionCount = 0;

	constructor(
		private readonly url: string,
		private readonly token: string,
	) {}

	async start(): Promise<void> {
		this.stopped = false;
		await this.openSocket();
	}

	private async openSocket(): Promise<void> {
		if (this.stopped) return;
		const core = await loadCoreConstants();
		const ws = new WebSocket(this.url, {
			headers: { Authorization: `Bearer ${this.token}` },
		} as unknown as string[]);
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				try {
					ws.close();
				} catch {
					// Ignore.
				}
				reject(new Error("simulated device WebSocket open timeout"));
			}, 5_000);
			ws.addEventListener(
				"open",
				() => {
					clearTimeout(timer);
					resolve();
				},
				{ once: true },
			);
			ws.addEventListener(
				"error",
				() => {
					clearTimeout(timer);
					reject(new Error("simulated device WebSocket error"));
				},
				{ once: true },
			);
		});
		if (this.stopped) {
			try {
				ws.close();
			} catch {
				// Ignore.
			}
			return;
		}
		this.ws = ws;
		ws.addEventListener("message", (event) => this.onMessage(ws, event));
		ws.addEventListener("close", () => {
			if (this.ws === ws) this.ws = null;
		});
		this.connectionCount += 1;
		this.resolveWaiters();
		this.sendRaw({
			type: "device_connected",
			payload: {
				protocol: core.protocol,
				firmware_version: "0.4.0",
				device_type: "esp32c61",
				capabilities: core.capabilities,
				limits: {
					max_frame_bytes: 4608,
					max_command_payload_bytes: 4096,
				},
			},
		});
	}

	private onMessage(ws: WebSocket, event: MessageEvent): void {
		if (ws !== this.ws) return;
		let frame: Record<string, unknown>;
		try {
			const parsed: unknown = JSON.parse(String(event.data));
			if (
				typeof parsed !== "object" ||
				parsed === null ||
				Array.isArray(parsed)
			) {
				return;
			}
			frame = parsed as Record<string, unknown>;
		} catch {
			return;
		}
		if (frame.type === "reboot") {
			// Real firmware reboots and comes back with the new version id.
			this.ws = null;
			try {
				ws.close(1000, "reboot");
			} catch {
				// Ignore.
			}
			this.scheduleReconnect();
			return;
		}
		const id = frame.id;
		if (typeof id === "string" || typeof id === "number") {
			this.sendRaw({ id, type: "command_result", payload: {} });
		}
	}

	private sendRaw(frame: Record<string, unknown>): void {
		const ws = this.ws;
		if (!ws || ws.readyState !== 1) return;
		try {
			ws.send(JSON.stringify(frame));
		} catch (error) {
			this.errors.push(errorMessage(error));
		}
	}

	sendMessage(type: string, payload: Record<string, unknown> = {}): void {
		this.sendRaw({ type, payload });
	}

	private scheduleReconnect(): void {
		if (this.stopped || this.reconnectTimer) return;
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = null;
			this.openSocket().catch((error) => {
				this.errors.push(errorMessage(error));
				this.scheduleReconnect();
			});
		}, 50);
	}

	private resolveWaiters(): void {
		const remaining: ConnectionWaiter[] = [];
		for (const waiter of this.waiters) {
			if (this.connectionCount >= waiter.count) {
				clearTimeout(waiter.timer);
				waiter.resolve();
			} else {
				remaining.push(waiter);
			}
		}
		this.waiters = remaining;
	}

	waitForConnection(count: number, timeoutMs = 5_000): Promise<void> {
		if (this.connectionCount >= count) return Promise.resolve();
		return new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.waiters = this.waiters.filter((waiter) => waiter.timer !== timer);
				reject(
					new Error(
						`simulated device did not reach connection ${count} (have ${this.connectionCount}; errors: ${this.errors.join(", ") || "none"})`,
					),
				);
			}, timeoutMs);
			this.waiters.push({ count, resolve, reject, timer });
		});
	}

	async stop(): Promise<void> {
		this.stopped = true;
		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = null;
		}
		for (const waiter of this.waiters) {
			clearTimeout(waiter.timer);
			waiter.reject(new Error("simulated device stopped"));
		}
		this.waiters = [];
		const ws = this.ws;
		this.ws = null;
		if (ws && ws.readyState === 1) {
			ws.close(1000, "test done");
			await new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, 500);
				ws.addEventListener(
					"close",
					() => {
						clearTimeout(timer);
						resolve();
					},
					{ once: true },
				);
			});
		}
	}
}
