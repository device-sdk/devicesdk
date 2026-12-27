import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { TransportHandle, TransportPlugin } from "@devicesdk/core";
import { z } from "zod";
import type { ServerLogger } from "../foundation/logger";
import type { Env } from "../types";
import { createTransportHost } from "./transportHost";

const PluginSchema = z.object({
	name: z.string().min(1),
	start: z.custom<TransportPlugin["start"]>(
		(value) => typeof value === "function",
	),
});

interface Loaded {
	plugin: TransportPlugin;
	port: number;
	handle: TransportHandle | null;
}

/**
 * The ways to connect a device other than the built-in WebSocket: the MQTT
 * broker, loaded only with MQTT_ENABLED, and the transport plugins that the
 * operator puts in PLUGINS_DIR. A transport that fails never stops the server.
 */
export class DeviceTransports {
	private loaded: Loaded[] = [];

	constructor(
		private readonly services: Pick<Env, "qb" | "DEVICE" | "config">,
		private readonly logger: ServerLogger,
	) {}

	async start(tls: { cert: string; key: string } | null): Promise<void> {
		const { mqttEnabled, mqttPort, pluginsDir } = this.services.config;
		if (mqttEnabled) {
			await this.load(
				"mqtt",
				mqttPort,
				() => import("@devicesdk/transport-mqtt"),
			);
		}
		if (existsSync(pluginsDir)) {
			const files = readdirSync(pluginsDir).filter((f) => f.endsWith(".js"));
			for (const file of files.sort()) {
				const url = pathToFileURL(resolve(join(pluginsDir, file))).href;
				await this.load(file, 0, () => import(url));
			}
		}
		await this.open(tls);
	}

	/** Uses a new certificate. The devices connect again by themselves. */
	async restart(tls: { cert: string; key: string } | null): Promise<void> {
		await this.stop();
		await this.open(tls);
	}

	async stop(): Promise<void> {
		for (const entry of this.loaded) {
			const { handle, plugin } = entry;
			entry.handle = null;
			try {
				await handle?.stop();
			} catch (error) {
				this.logger.error(error, `Transport ${plugin.name} did not stop`);
			}
		}
	}

	private async load(
		label: string,
		port: number,
		load: () => Promise<{ default?: unknown }>,
	): Promise<void> {
		try {
			const plugin = PluginSchema.parse((await load()).default);
			this.loaded.push({ plugin, port, handle: null });
		} catch (error) {
			this.logger.error(error, `Cannot load the device transport ${label}`);
		}
	}

	private async open(tls: { cert: string; key: string } | null): Promise<void> {
		for (const entry of this.loaded) {
			try {
				entry.handle = await entry.plugin.start(
					createTransportHost(this.services, entry.plugin.name, {
						tls,
						port: entry.port,
						log: this.logger,
					}),
				);
			} catch (error) {
				this.logger.error(
					error,
					`Cannot start the device transport ${entry.plugin.name}`,
				);
			}
		}
	}
}
