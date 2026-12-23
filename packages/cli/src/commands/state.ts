import WebSocket from "ws";
import {
	classifyTransportError,
	DeviceSDKApiError,
	type EntityStateRow,
	getDeviceState,
	getDeviceStateHistory,
	getWatchUrl,
} from "../api.js";
import { requireAuth } from "../credentials.js";
import { EXIT } from "../exitCodes.js";
import {
	emitEvent,
	emitJsonError,
	emitJsonSuccess,
	isJsonMode,
} from "../output.js";
import { loadConfig } from "../utils.js";

interface StateOptions {
	project?: string;
	device?: string;
	entity?: string;
	since?: string;
	limit?: number;
	tail?: boolean;
	config?: string;
	json?: boolean;
}

const DEFAULT_HISTORY_LIMIT = 100;
const MAX_HISTORY_LIMIT = 2000;
const MAX_VALUE_CHARS = 120;

const RECONNECT_INITIAL_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
const MAX_RECONNECT_ATTEMPTS = 5;
const RECONNECT_MIN_LIFETIME_MS = 5_000;

function formatRelativeTime(ms: number): string {
	const seconds = Math.floor((Date.now() - ms) / 1000);
	if (seconds < 0) return "just now";
	if (seconds < 60) return `${seconds}s ago`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h ago`;
	const days = Math.floor(hours / 24);
	return `${days}d ago`;
}

// A device can emit arbitrary strings. Terminal escape sequences in them must
// not repaint the operator's terminal (readable or not), so ANSI CSI and other
// C0/DEL control characters are removed before display.
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
const ANSI_CSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/g;

export function sanitizeText(text: string): string {
	return text
		.replace(ANSI_CSI_RE, "")
		.replace(CONTROL_CHARS_RE, " ")
		.replace(/ {2,}/g, " ")
		.trim();
}

/** Compact one-line rendering of an emitted value. */
export function formatStateValue(value: unknown): string {
	let text: string;
	if (typeof value === "string") text = value;
	else if (value === null) text = "null";
	else if (typeof value === "number" || typeof value === "boolean")
		text = String(value);
	else {
		try {
			text = JSON.stringify(value) ?? "";
		} catch {
			text = "[unserializable]";
		}
	}
	text = sanitizeText(text);
	return text.length > MAX_VALUE_CHARS
		? `${text.slice(0, MAX_VALUE_CHARS - 3)}...`
		: text;
}

/**
 * Parses `--since`: a relative window (`30s`, `15m`, `24h`, `7d`), an ISO
 * date/time, or an epoch-ms integer. Returns undefined for empty input and
 * throws for anything else so the caller can report a config error.
 */
export function parseSince(input: string | undefined): number | undefined {
	if (input === undefined || input.trim() === "") return undefined;
	const value = input.trim();
	const relative = /^(\d+)(s|m|h|d)$/.exec(value);
	if (relative) {
		const amount = Number(relative[1]);
		const unitMs =
			relative[2] === "s"
				? 1_000
				: relative[2] === "m"
					? 60_000
					: relative[2] === "h"
						? 3_600_000
						: 86_400_000;
		return Date.now() - amount * unitMs;
	}
	if (/^\d+$/.test(value)) return Number(value);
	const parsed = Date.parse(value);
	if (Number.isNaN(parsed)) {
		throw new Error(
			`Invalid --since "${input}". Use a relative window (30m, 24h, 7d), an ISO date, or epoch milliseconds.`,
		);
	}
	return parsed;
}

interface TailFrame {
	event: string;
	data?: unknown;
	replay?: boolean;
}

function isStateFrame(value: unknown): value is {
	entity_id: string;
	value: unknown;
	source: string;
} {
	if (!value || typeof value !== "object") return false;
	const data = value as Record<string, unknown>;
	return typeof data.entity_id === "string" && typeof data.source === "string";
}

function printStateFrame(
	entityId: string,
	value: unknown,
	source: string,
	replay?: boolean,
): void {
	const time = new Date().toLocaleTimeString(undefined, {
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
	});
	const suffix = replay ? " (replayed)" : "";
	console.log(
		`${time}  ${entityId} = ${formatStateValue(value)} (${source})${suffix}`,
	);
}

async function tailStates(
	token: string,
	projectId: string,
	deviceId: string,
	entity: string | undefined,
	json: boolean,
): Promise<void> {
	let ws: WebSocket | null = null;
	let finished = false;
	let resolveDone: (() => void) | null = null;
	let attempts = 0;
	let delay = RECONNECT_INITIAL_MS;
	let openedAt: number | undefined;
	let pendingClassification:
		| ReturnType<typeof classifyTransportError>
		| undefined;

	const finish = (reason?: string, code?: string, hint?: string) => {
		if (finished) return;
		finished = true;
		try {
			ws?.close();
		} catch {
			/* already closing */
		}
		if (reason) {
			if (json) {
				emitEvent("state_session_error", {
					reason,
					...(code ? { code } : {}),
					...(hint ? { hint } : {}),
				});
			} else {
				console.error(`✗ ${reason}`);
				if (hint) console.error(`  ${hint}`);
			}
			process.exitCode = EXIT.GENERIC;
		}
		resolveDone?.();
	};

	const open = async () => {
		if (finished) return;
		const pending = pendingClassification;
		if (pending) {
			const classified = await pending;
			if (finished) return;
			if (classified) {
				finish(classified.message, classified.code, classified.hint);
				return;
			}
		}
		const url = await getWatchUrl(projectId, deviceId);
		const socket = new WebSocket(url, {
			headers: { Authorization: `Bearer ${token}` },
			handshakeTimeout: 10_000,
		});
		ws = socket;
		socket.on("open", () => {
			openedAt = Date.now();
			delay = RECONNECT_INITIAL_MS;
		});
		socket.on("message", (raw) => {
			let frame: TailFrame;
			try {
				frame = JSON.parse(raw.toString()) as TailFrame;
			} catch {
				return;
			}
			if (frame.event !== "state" || !isStateFrame(frame.data)) return;
			const data = frame.data;
			if (entity && data.entity_id !== entity) return;
			if (json) {
				emitEvent("state", {
					entity_id: data.entity_id,
					value: data.value,
					source: data.source,
					replay: frame.replay === true,
				});
			} else {
				printStateFrame(data.entity_id, data.value, data.source, frame.replay);
			}
		});
		socket.on("unexpected-response", (_req, res) => {
			if (res.statusCode === 401 || res.statusCode === 403) {
				finish(
					"Watcher upgrade failed: run `devicesdk login` to re-authenticate.",
				);
			}
		});
		socket.on("close", () => {
			ws = null;
			if (finished) return;
			const pending = pendingClassification;
			pendingClassification = undefined;
			const continueClose = () => {
				if (finished) return;
				const opened = openedAt;
				openedAt = undefined;
				if (
					opened !== undefined &&
					Date.now() - opened >= RECONNECT_MIN_LIFETIME_MS
				) {
					attempts = 0;
				}
				attempts++;
				if (attempts >= MAX_RECONNECT_ATTEMPTS) {
					finish(
						`Failed to reconnect after ${MAX_RECONNECT_ATTEMPTS} attempts.`,
					);
					return;
				}
				const wait = delay;
				delay = Math.min(delay * 2, RECONNECT_MAX_MS);
				if (!json) console.error(`⚠ Reconnecting in ${wait / 1000}s...`);
				setTimeout(() => void open(), wait);
			};
			if (pending) {
				void pending.then((classified) => {
					if (finished) return;
					if (classified) {
						finish(classified.message, classified.code, classified.hint);
						return;
					}
					continueClose();
				});
			} else {
				continueClose();
			}
		});
		socket.on("error", (err: Error) => {
			// Classify TLS/scheme failures before `close` decides whether to
			// reconnect: fatal errors finish with their code/hint instead of
			// printing "Reconnecting" or opening a second socket during a probe.
			const task = classifyTransportError(err, url).catch(() => null);
			pendingClassification = task;
			void task.then((classified) => {
				if (classified && !finished) {
					finish(classified.message, classified.code, classified.hint);
				}
			});
		});
	};

	const onSigint = () => {
		process.off("SIGINT", onSigint);
		finish();
	};
	process.on("SIGINT", onSigint);

	await open();
	// Keep the process alive until the socket gives up or SIGINT arrives.
	if (finished) return;
	await new Promise<void>((resolve) => {
		resolveDone = resolve;
	});
}

/** Table rendering shared by the latest and history modes. */
function printRows(
	headers: string[],
	rows: string[][],
	alignRight: Set<number> = new Set(),
): void {
	const widths = headers.map((header, index) =>
		Math.max(header.length, ...rows.map((row) => (row[index] ?? "").length), 0),
	);
	const render = (cells: string[]) =>
		cells
			.map((cell, index) =>
				alignRight.has(index)
					? cell.padStart(widths[index])
					: cell.padEnd(widths[index]),
			)
			.join("  ")
			.trimEnd();
	console.log(render(headers));
	console.log(
		`  ${"─".repeat(widths.reduce((sum, w) => sum + w, 0) + (widths.length - 1) * 2)}`,
	);
	for (const row of rows) console.log(render(row));
}

async function resolveTargets(
	projectId: string | undefined,
	deviceId: string | undefined,
	configPath: string | undefined,
): Promise<{ projectId: string; deviceId: string }> {
	let project = projectId;
	let device = deviceId;
	if (!project || !device) {
		const config = await loadConfig(configPath);
		if (!project) project = config.projectId;
		if (!device) {
			const deviceKeys = Object.keys(config.devices);
			if (deviceKeys.length === 1) device = deviceKeys[0];
			else if (deviceKeys.length === 0) {
				throw new Error(
					"No devices declared in devicesdk.ts. Pass a device id or add one under `devices`.",
				);
			} else {
				throw new Error(
					`Project has multiple devices (${deviceKeys.join(", ")}). Pass the device id.`,
				);
			}
		}
	}
	return { projectId: project as string, deviceId: device as string };
}

export default async function state(
	deviceArg: string | undefined,
	entityArg: string | undefined,
	options: StateOptions = {},
): Promise<void> {
	const json = isJsonMode(options);
	const entity = entityArg ?? options.entity;

	if (
		options.tail &&
		(options.since !== undefined || options.limit !== undefined)
	) {
		const message =
			"--since and --limit only apply to history; --tail streams live values.";
		if (json) emitEvent("state_warning", { message });
		else console.error(`⚠ ${message}`);
	}

	let since: number | undefined;
	try {
		since = parseSince(options.since);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (json)
			emitJsonError(message, {
				code: "invalid_since",
				docs: "https://docs.devicesdk.com/cli/state/",
			});
		else console.error(`✗ Error: ${message}`);
		process.exit(EXIT.CONFIG_INVALID);
	}

	if (
		options.limit !== undefined &&
		(!Number.isInteger(options.limit) || options.limit < 1)
	) {
		const message = `Invalid --limit "${options.limit}". Use a positive integer (max ${MAX_HISTORY_LIMIT}).`;
		if (json)
			emitJsonError(message, {
				code: "invalid_limit",
				docs: "https://docs.devicesdk.com/cli/state/",
			});
		else console.error(`✗ Error: ${message}`);
		process.exit(EXIT.CONFIG_INVALID);
	}
	const limit =
		options.limit === undefined
			? DEFAULT_HISTORY_LIMIT
			: Math.min(options.limit, MAX_HISTORY_LIMIT);

	try {
		const token = await requireAuth();
		let target: { projectId: string; deviceId: string };
		try {
			target = await resolveTargets(
				options.project,
				deviceArg ?? options.device,
				options.config,
			);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (json)
				emitJsonError(message, {
					code: "device_not_resolved",
					hint: "Pass the device id as the first argument or set it in devicesdk.ts.",
					docs: "https://docs.devicesdk.com/cli/state/",
				});
			else console.error(`✗ Error: ${message}`);
			process.exit(EXIT.CONFIG_INVALID);
		}

		if (options.tail) {
			await tailStates(token, target.projectId, target.deviceId, entity, json);
			return;
		}

		if (entity) {
			const page = await getDeviceStateHistory(
				token,
				target.projectId,
				target.deviceId,
				entity,
				{ since, limit },
			);
			if (json) {
				emitJsonSuccess({
					projectId: target.projectId,
					deviceId: target.deviceId,
					entity,
					states: page.states,
					nextCursor: page.next_cursor,
				});
				return;
			}
			if (page.states.length === 0) {
				console.log(
					`No state history for "${entity}" in the selected window - call DEVICE.emitState("${entity}", value) from your script.`,
				);
				return;
			}
			printRows(
				["TIME", "VALUE", "SOURCE"],
				page.states.map((row) => [
					new Date(row.created_at ?? 0).toLocaleString(),
					formatStateValue(row.value),
					row.source,
				]),
			);
			if (page.next_cursor) {
				console.log(
					`\nMore rows available (next cursor: ${page.next_cursor}).`,
				);
			}
			return;
		}

		const { states } = await getDeviceState(
			token,
			target.projectId,
			target.deviceId,
		);
		if (json) {
			emitJsonSuccess({
				projectId: target.projectId,
				deviceId: target.deviceId,
				states,
			});
			return;
		}
		if (states.length === 0) {
			console.log(
				"No state emitted yet - call DEVICE.emitState() from your script.",
			);
			return;
		}
		printRows(
			["ENTITY", "VALUE", "SOURCE", "UPDATED"],
			states.map((row: EntityStateRow) => [
				row.entity_id,
				formatStateValue(row.value),
				row.source,
				row.updated_at ? formatRelativeTime(row.updated_at) : "-",
			]),
		);
	} catch (error) {
		if (error instanceof DeviceSDKApiError) {
			if (json)
				emitJsonError(error.message, {
					code: error.code,
					hint: error.hint,
					docs: "https://docs.devicesdk.com/cli/state/",
				});
			else {
				console.error(`✗ Error: ${error.message}`);
				if (error.hint) console.error(`  ${error.hint}`);
			}
			process.exit(
				error.statusCode === 401 ? EXIT.NOT_AUTHENTICATED : EXIT.GENERIC,
			);
		}
		throw error;
	}
}
