import { revokeToken } from "../api.js";
import { deleteCredentials, loadCredentials } from "../credentials.js";
import { EXIT } from "../exitCodes.js";
import {
	emitJsonError,
	emitJsonSuccess,
	isJsonMode,
	printHumanError,
} from "../output.js";

interface LogoutOptions {
	json?: boolean;
}

export default async function logout(
	options: LogoutOptions = {},
): Promise<void> {
	const json = isJsonMode(options);
	let tokenRevoked = false;
	try {
		// Tolerate a corrupt credentials file: logout must still remove it.
		const credentials = await loadCredentials({ tolerateCorrupt: true });

		if (credentials) {
			// Try to revoke token on server. A network failure must not block
			// removing the local file - the credential is gone locally either
			// way, and the server revokes it when the token eventually expires.
			try {
				await revokeToken(credentials.accessToken, credentials.refreshToken);
				tokenRevoked = true;
			} catch {
				tokenRevoked = false;
			}
		}

		await deleteCredentials();

		if (json) {
			emitJsonSuccess({
				loggedOut: true,
				credentialsRemoved: true,
				hadCredentials: credentials !== null,
				tokenRevoked,
			});
			return;
		}
		console.log("✓ Logged out successfully");
	} catch (error) {
		const message = error instanceof Error ? error.message : "Failed to logout";
		if (json) {
			emitJsonError(message, {
				code: "logout_failed",
				hint: "Remove ~/.devicesdk/credentials.json manually if the file is unreadable.",
			});
		} else {
			printHumanError("Failed to logout", { prefix: "✗ Error:" });
			printHumanError(message, {
				prefix: " ",
				hint: "Remove ~/.devicesdk/credentials.json manually if the file is unreadable.",
			});
		}
		process.exit(EXIT.GENERIC);
	}
}
