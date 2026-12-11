import open from "open";
import {
	getApiUrl,
	getMe,
	normalizeHost,
	pollAuth,
	setApiUrl,
	setVerbose,
	startAuth,
} from "../api.js";
import { type Credentials, saveCredentials } from "../credentials.js";
import { EXIT } from "../exitCodes.js";

const POLL_INTERVAL = 5000; // 5 seconds
const MAX_POLL_TIME = 60000; // 1 minute

let isVerbose = false;

export default async function login(options?: {
	verbose?: boolean;
	host?: string;
}): Promise<void> {
	if (options?.verbose) {
		setVerbose(true);
		isVerbose = true;
	}

	if (options?.host) {
		setApiUrl(options.host);
	}

	console.log("Starting authentication...\n");

	try {
		const authStart = await startAuth();

		const authUrl = `${authStart.verification_url}?code=${authStart.user_code}`;

		console.log(`Opening browser to authenticate...`);
		console.log(`If browser doesn't open, visit: ${authUrl}`);
		console.log(`Enter this code in the browser: ${authStart.user_code}\n`);

		// Open browser
		await open(authUrl).catch(() => {
			// Ignore errors opening browser
		});

		console.log("Waiting for authentication...");

		const startTime = Date.now();
		let authResult = null;

		while (!authResult && Date.now() - startTime < MAX_POLL_TIME) {
			await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL));

			try {
				authResult = await pollAuth(authStart.device_code);
			} catch (error) {
				console.error("\npollAuth error:", error);
				throw error;
			}

			if (!authResult && isVerbose) {
				const elapsed = Math.round((Date.now() - startTime) / 1000);
				process.stdout.write(`\rWaiting for approval... (${elapsed}s)`);
			}
		}

		if (!authResult) {
			console.error("\n✗ Error: Authentication timed out\n");
			console.error("  Please try again with `devicesdk login`");
			process.exit(EXIT.GENERIC);
		}

		// Get user info (retry once if token not yet active)
		let user = null;
		try {
			user = await getMe(authResult.access_token);
		} catch (error) {
			if (
				error instanceof Error &&
				"statusCode" in error &&
				(error as Error & { statusCode: number }).statusCode === 401
			) {
				// Token might not be active yet; wait once and retry
				await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL));
				user = await getMe(authResult.access_token);
			} else {
				throw error;
			}
		}

		// Save credentials
		const credentials: Credentials = {
			accessToken: authResult.access_token,
			refreshToken: authResult.refresh_token,
			expiresAt: Date.now() + authResult.expires_in * 1000,
			email: user.email,
			// Persist the server URL so every later command targets it.
			host: options?.host ? normalizeHost(options.host) : await getApiUrl(),
		};

		await saveCredentials(credentials);

		console.log(`\n✓ Logged in as ${user.email}`);
	} catch (error) {
		console.error("\n✗ Error: Authentication failed\n");
		if (error instanceof Error) {
			console.error(`  ${error.message}`);
			console.error(`  Stack: ${error.stack}`);
		}
		process.exit(EXIT.GENERIC);
	}
}
