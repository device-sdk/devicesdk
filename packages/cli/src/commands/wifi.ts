import { getWifiSetup } from "../api.js";
import { type ActionOptions, runForProject } from "./call.js";

export function wifiCommand(
	deviceId: string,
	options: ActionOptions,
): Promise<void> {
	return runForProject(
		options,
		async (token, projectId) => ({
			projectId,
			deviceId,
			...(await getWifiSetup(token, projectId, deviceId)),
		}),
		({ network, password }) => {
			console.log(`Network:  ${network}`);
			console.log(`Password: ${password}`);
			console.log(
				"\nThe device opens this network when it has no Wi-Fi for five minutes, or one minute after a restart.\nJoin it with a phone to enter the new settings.",
			);
		},
	);
}
