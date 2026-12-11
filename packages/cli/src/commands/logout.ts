import { revokeToken } from "../api.js";
import { deleteCredentials, loadCredentials } from "../credentials.js";
import { EXIT } from "../exitCodes.js";

export default async function logout(): Promise<void> {
	try {
		// Tolerate a corrupt credentials file: logout must still remove it.
		const credentials = await loadCredentials({ tolerateCorrupt: true });

		if (credentials) {
			// Try to revoke token on server
			try {
				await revokeToken(credentials.accessToken, credentials.refreshToken);
			} catch {
				// Ignore errors revoking token
			}
		}

		await deleteCredentials();

		console.log("✓ Logged out successfully");
	} catch (error) {
		console.error("✗ Error: Failed to logout\n");
		if (error instanceof Error) {
			console.error(`  ${error.message}`);
		}
		process.exit(EXIT.GENERIC);
	}
}
