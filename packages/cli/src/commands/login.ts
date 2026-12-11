import open from "open";
import {
	type AuthPollResult,
	DeviceSDKApiError,
	getApiUrl,
	getMe,
	pollAuth,
	setApiUrl,
	setVerbose,
	startAuth,
} from "../api.js";
import { type Credentials, saveCredentials } from "../credentials.js";
import { EXIT } from "../exitCodes.js";
import {
	emitEvent,
	emitJsonError,
	emitJsonSuccess,
	isJsonMode,
} from "../output.js";

const MIN_POLL_INTERVAL = 2000; // floor for a pathological server interval
const MAX_POLL_INTERVAL = 10000; // cap so a misconfigured server can't crawl
const MAX_POLL_TIME = 600000; // 10-minute hard cap regardless of expires_in
const POLL_ERROR_RETRIES = 3; // transient poll failures before giving up

const LOGIN_DOCS = "https://docs.devicesdk.com/cli/login/";

let isVerbose = false;

export default async function login(options?: {
	verbose?: boolean;
	host?: string;
	json?: boolean;
}): Promise<void> {
	const json = isJsonMode(options);

	if (options?.verbose) {
		setVerbose(true);
		isVerbose = true;
	}

	if (options?.host) {
		setApiUrl(options.host);
	}

	if (!json) console.log("Starting authentication...\n");

	try {
		const authStart = await startAuth();

		const authUrl = `${authStart.verification_url}?code=${authStart.user_code}`;

		if (json) {
			// The caller (an agent, CI job, or MCP client) gets the URL and code
			// as an event and is expected to show them to the human; the CLI
			// keeps polling in the background. Never open a browser here.
			emitEvent("auth_url", {
				url: authUrl,
				verificationUrl: authStart.verification_url,
				code: authStart.user_code,
				expiresIn: authStart.expires_in,
				interval: authStart.interval,
			});
		} else {
			console.log(`Opening browser to authenticate...`);
			console.log(`If browser doesn't open, visit: ${authUrl}`);
			console.log(`Enter this code in the browser: ${authStart.user_code}\n`);

			// Open browser
			await open(authUrl).catch(() => {
				// Ignore errors opening the browser
			});

			console.log("Waiting for authentication...");
		}

		// The server tells us how long the device code lives and how often to
		// poll - honour it (with a sane cap and floor) so slow typists are not
		// cut off at an arbitrary minute and a misconfigured server cannot
		// make the loop spin or crawl.
		const expiresInMs = authStart.expires_in * 1000;
		const deadline = Math.min(
			Number.isFinite(expiresInMs) && expiresInMs > 0
				? expiresInMs
				: MAX_POLL_TIME,
			MAX_POLL_TIME,
		);
		const serverIntervalMs = authStart.interval * 1000;
		const intervalMs =
			Number.isFinite(serverIntervalMs) && serverIntervalMs > 0
				? Math.min(
						Math.max(serverIntervalMs, MIN_POLL_INTERVAL),
						MAX_POLL_INTERVAL,
					)
				: MIN_POLL_INTERVAL;

		const startTime = Date.now();
		let authResult = null;
		let pollErrors = 0;

		while (!authResult && Date.now() - startTime < deadline) {
			await new Promise((resolve) => setTimeout(resolve, intervalMs));

			let pollResult: AuthPollResult;
			try {
				pollResult = await pollAuth(authStart.device_code);
				pollErrors = 0;
			} catch (error) {
				// Transient poll failures (network blips, 5xx) must not abort
				// the whole login - retry a bounded number of times. 4xx
				// failures are deterministic and abort immediately.
				// 429 (poll rate limit) is transient like a 5xx: the server
				// may have shed load rather than rejected the device code.
				if (
					error instanceof DeviceSDKApiError &&
					error.statusCode < 500 &&
					error.statusCode !== 429
				) {
					throw error;
				}
				pollErrors++;
				if (pollErrors >= POLL_ERROR_RETRIES) {
					throw error;
				}
				if (isVerbose && !json) {
					process.stdout.write(
						`\rPoll failed (retry ${pollErrors}/${POLL_ERROR_RETRIES})...`,
					);
				}
				continue;
			}

			// Outside the retry catch above: process.exit never returns (in
			// production) but the test exit mock throws - a throw here must not
			// be mistaken for a transient poll failure and retried.
			if (pollResult === "denied") {
				if (json) {
					emitJsonError("Login request was denied.", {
						code: "login_denied",
						hint: "Run `devicesdk login` again if you still want to sign in.",
						docs: LOGIN_DOCS,
					});
				} else {
					console.error("\n✗ Error: Login request was denied\n");
					console.error(
						"  Run `devicesdk login` again if you still want to sign in",
					);
				}
				process.exit(EXIT.GENERIC);
			}
			authResult = pollResult === "pending" ? null : pollResult;

			if (!authResult && isVerbose && !json) {
				const elapsed = Math.round((Date.now() - startTime) / 1000);
				process.stdout.write(`\rWaiting for approval... (${elapsed}s)`);
			}
		}

		if (!authResult) {
			if (json) {
				emitJsonError("Authentication timed out.", {
					code: "login_timeout",
					hint: "Run `devicesdk login` again and approve the code before it expires.",
					docs: LOGIN_DOCS,
				});
			} else {
				console.error("\n✗ Error: Authentication timed out\n");
				console.error("  Please try again with `devicesdk login`");
			}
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
				await new Promise((resolve) => setTimeout(resolve, intervalMs));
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
			// Persist the URL that was actually used: DEVICESDK_API_URL wins
			// over --host in getApiUrl(), so when both are set the requests
			// went to the env var URL - storing the --host URL would make the
			// next command target a different server.
			host: await getApiUrl(),
		};

		await saveCredentials(credentials);

		if (json) {
			emitJsonSuccess({
				email: user.email,
				host: credentials.host,
				expiresAt: credentials.expiresAt,
			});
			return;
		}
		console.log(`\n✓ Logged in as ${user.email}`);
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "Authentication failed";
		if (json) {
			emitJsonError(message, {
				code:
					error instanceof DeviceSDKApiError
						? (error.code ?? "auth_failed")
						: "auth_failed",
				hint:
					error instanceof DeviceSDKApiError
						? error.hint
						: "Check the server URL (`devicesdk login --host <url>`) and that the server is reachable.",
				docs: LOGIN_DOCS,
			});
		} else {
			console.error("\n✗ Error: Authentication failed\n");
			console.error(`  ${message}`);
			if (error instanceof DeviceSDKApiError && error.hint) {
				console.error(`  ${error.hint}`);
			}
		}
		process.exit(EXIT.GENERIC);
	}
}
