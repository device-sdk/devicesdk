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
				"\nThe device opens this network about a minute after it fails to join its Wi-Fi.\nJoin it with a phone to enter the new settings.",
			);
		},
	);
}
