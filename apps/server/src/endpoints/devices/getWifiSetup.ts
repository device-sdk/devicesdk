import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { resolveProjectAndDevice } from "../../foundation/projectDeviceResolve";
import { wifiSetupNetwork } from "../../foundation/wifiSetup";
import type { AppContext } from "../../types";

export class GetWifiSetup extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "Network the device opens for Wi-Fi setup",
		description:
			"An ESP32 that cannot join its Wi-Fi opens this network. Join it with a " +
			"phone to give the device new Wi-Fi settings.",
		operationId: "devices-wifi-setup",
		request: {
			params: z.object({
				projectId: z.string().min(1).max(36),
				deviceId: z.string().min(1).max(36),
			}),
		},
		responses: {
			"200": {
				description: "Name and password of the network",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({ network: z.string(), password: z.string() }),
					}),
				),
			},
			"404": { description: "Device not found, or it has no setup network" },
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const resolved = await resolveProjectAndDevice(
			c,
			data.params.projectId,
			data.params.deviceId,
		);
		if (resolved instanceof Response) return resolved;
		const { device } = resolved;
		const unavailable = (error: string) =>
			c.json({ success: false, error, code: "no_wifi_setup" }, 404);
		if (device.device_type?.startsWith("pico")) {
			return unavailable("Pico boards have no Wi-Fi setup network.");
		}
		if (!device.wifi_setup_password) {
			return unavailable(
				"Flash this device again to give it a Wi-Fi setup network.",
			);
		}
		return c.json({
			success: true,
			result: {
				network: wifiSetupNetwork(device.device_slug),
				password: device.wifi_setup_password,
			},
		});
	}
}
