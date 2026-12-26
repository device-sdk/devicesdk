import * as readline from "node:readline";
import {
	type DeviceCommandRequest,
	type DeviceCommandResponse,
	DeviceSDKApiError,
	sendDeviceCommand,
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

interface InspectOptions {
	project?: string;
	config?: string;
	json?: boolean;
	/** Commands for non-interactive (--json) mode. Repeatable. */
	command?: string[];
}

const INSPECT_DOCS = "https://docs.devicesdk.com/cli/inspect/";

interface CommandOutcome {
	input: string;
	commandType?: string;
	response?: DeviceCommandResponse;
	error?: { code: string; message: string; hint?: string };
}

/** Reads one command per line; a JSON object line may use `command`/`input`. */
async function readCommandLines(): Promise<string[]> {
	const chunks: Buffer[] = [];
	for await (const chunk of process.stdin) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
	}
	const text = Buffer.concat(chunks).toString("utf-8");
	return text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => {
			if (!line.startsWith("{")) return line;
			try {
				const parsed = JSON.parse(line) as {
					command?: unknown;
					input?: unknown;
					line?: unknown;
				};
				for (const value of [parsed.command, parsed.input, parsed.line]) {
					if (typeof value === "string" && value.trim()) return value.trim();
				}
			} catch {
				// Not JSON - treat the line as a raw command.
			}
			return line;
		});
}

function errorCodeFor(error: unknown): {
	code: string;
	message: string;
	hint?: string;
} {
	if (error instanceof DeviceSDKApiError) {
		if (error.statusCode === 503) {
			return {
				code: "device_offline",
				message: "Device is not connected.",
				hint: "Power the board and wait for it to connect, then retry.",
			};
		}
		if (error.statusCode === 504) {
			return {
				code: "device_timeout",
				message: "Device did not respond in time.",
				hint: "The firmware may not support this command; retry or reflash.",
			};
		}
		return {
			code: error.code ?? "command_failed",
			message: error.message,
			hint: error.hint,
		};
	}
	return {
		code: "command_failed",
		message: error instanceof Error ? error.message : String(error),
	};
}

/**
 * Non-interactive `--json` mode: run the commands from --command or stdin,
 * emit one NDJSON event per command, then one final envelope. Nothing ever
 * reads from a TTY prompt here.
 */
async function runNonInteractive(
	token: string,
	projectId: string,
	deviceId: string,
	options: InspectOptions,
): Promise<void> {
	const fromFlags = (options.command ?? []).filter((c) => c.trim());
	let inputs = fromFlags;
	if (inputs.length === 0) {
		if (process.stdin.isTTY) {
			emitJsonError("No commands provided.", {
				code: "missing_input",
				hint: 'Pass --command "gpio read 15" (repeatable) or pipe NDJSON on stdin.',
				docs: INSPECT_DOCS,
			});
			process.exit(EXIT.CONFIG_INVALID);
			return;
		}
		inputs = await readCommandLines();
	}

	if (inputs.length === 0) {
		emitJsonError("No commands provided on stdin.", {
			code: "missing_input",
			hint: 'Pipe one command per line, e.g. `echo "temperature" | devicesdk inspect <device> --json`.',
			docs: INSPECT_DOCS,
		});
		process.exit(EXIT.CONFIG_INVALID);
		return;
	}

	const outcomes: CommandOutcome[] = [];
	for (const input of inputs) {
		const parsed = parseCommand(input);
		if ("error" in parsed) {
			const failure = {
				code: "invalid_command",
				message: parsed.error ?? "Invalid command",
			};
			outcomes.push({ input, error: failure });
			emitEvent("error", { input, error: failure });
			continue;
		}
		try {
			const response = await sendDeviceCommand(
				token,
				projectId,
				deviceId,
				parsed.command,
			);
			outcomes.push({
				input,
				commandType: parsed.command.type,
				response,
			});
			emitEvent("result", {
				input,
				commandType: parsed.command.type,
				response,
			});
		} catch (error) {
			const failure = errorCodeFor(error);
			outcomes.push({ input, error: failure });
			emitEvent("error", { input, error: failure });
		}
	}

	const failed = outcomes.filter((o) => o.error).length;
	const data = {
		deviceId,
		projectId,
		commands: outcomes.length,
		failed,
		outcomes,
	};
	if (failed > 0) {
		emitJsonError(`${failed} of ${outcomes.length} command(s) failed.`, {
			code: "inspect_command_failed",
			hint: "Inspect outcomes[].error for the per-command code and hint.",
			docs: INSPECT_DOCS,
			data,
		});
		process.exit(EXIT.GENERIC);
		return;
	}
	emitJsonSuccess(data);
}

export interface ParseResult {
	command: DeviceCommandRequest;
	error?: never;
}

export interface ParseError {
	command?: never;
	error: string;
}

/**
 * Parses a REPL input line into a DeviceCommandRequest.
 * Returns { command } on success, { error } on failure.
 */
export function parseCommand(input: string): ParseResult | ParseError {
	const parts = input.trim().split(/\s+/);
	if (parts.length === 0 || parts[0] === "") {
		return { error: "Empty input" };
	}

	const cmd = parts[0].toLowerCase();

	// gpio read <pin>
	if (cmd === "gpio" && parts[1] === "read") {
		const pin = parseInt(parts[2], 10);
		if (Number.isNaN(pin)) return { error: `Invalid pin number: ${parts[2]}` };
		return {
			command: { type: "get_pin_state", payload: { pin, mode: "digital" } },
		};
	}

	// gpio write <pin> high|low
	if (cmd === "gpio" && parts[1] === "write") {
		const pin = parseInt(parts[2], 10);
		if (Number.isNaN(pin)) return { error: `Invalid pin number: ${parts[2]}` };
		const state = parts[3]?.toLowerCase();
		if (state !== "high" && state !== "low") {
			return {
				error: `Invalid state: "${parts[3]}" - must be "high" or "low"`,
			};
		}
		return {
			command: { type: "set_gpio_state", payload: { pin, state } },
		};
	}

	// adc read <pin>
	if (cmd === "adc" && parts[1] === "read") {
		const pin = parseInt(parts[2], 10);
		if (Number.isNaN(pin)) return { error: `Invalid pin number: ${parts[2]}` };
		return {
			command: { type: "get_pin_state", payload: { pin, mode: "analog" } },
		};
	}

	// pwm <pin> <frequency> <duty_cycle>
	if (cmd === "pwm") {
		const pin = parseInt(parts[1], 10);
		const frequency = parseInt(parts[2], 10);
		const duty_cycle = parseFloat(parts[3]);
		if (Number.isNaN(pin)) return { error: `Invalid pin number: ${parts[1]}` };
		if (Number.isNaN(frequency))
			return { error: `Invalid frequency: ${parts[2]}` };
		if (Number.isNaN(duty_cycle))
			return { error: `Invalid duty cycle: ${parts[3]}` };
		return {
			command: {
				type: "set_pwm_state",
				payload: { pin, frequency, duty_cycle },
			},
		};
	}

	// i2c scan [bus]
	if (cmd === "i2c" && parts[1] === "scan") {
		const bus = parts[2] !== undefined ? parseInt(parts[2], 10) : 0;
		if (Number.isNaN(bus)) return { error: `Invalid bus number: ${parts[2]}` };
		return {
			command: { type: "i2c_scan", payload: { bus } },
		};
	}

	// i2c configure <bus> <sda> <scl> [freq]
	if (cmd === "i2c" && parts[1] === "configure") {
		const bus = parseInt(parts[2], 10);
		const sda_pin = parseInt(parts[3], 10);
		const scl_pin = parseInt(parts[4], 10);
		if (Number.isNaN(bus)) return { error: `Invalid bus number: ${parts[2]}` };
		if (Number.isNaN(sda_pin)) return { error: `Invalid SDA pin: ${parts[3]}` };
		if (Number.isNaN(scl_pin)) return { error: `Invalid SCL pin: ${parts[4]}` };
		const payload: Record<string, unknown> = { bus, sda_pin, scl_pin };
		if (parts[5] !== undefined) {
			const frequency = parseInt(parts[5], 10);
			if (Number.isNaN(frequency))
				return { error: `Invalid frequency: ${parts[5]}` };
			payload.frequency = frequency;
		}
		return { command: { type: "i2c_configure", payload } };
	}

	// i2c read <bus> <addr> <bytes> [register]
	if (cmd === "i2c" && parts[1] === "read") {
		const bus = parseInt(parts[2], 10);
		const address = parts[3];
		const bytes_to_read = parseInt(parts[4], 10);
		if (Number.isNaN(bus)) return { error: `Invalid bus number: ${parts[2]}` };
		if (!address) return { error: "Missing I2C address" };
		if (Number.isNaN(bytes_to_read))
			return { error: `Invalid byte count: ${parts[4]}` };
		const payload: Record<string, unknown> = { bus, address, bytes_to_read };
		if (parts[5] !== undefined) {
			payload.register_to_read = parts[5];
		}
		return { command: { type: "i2c_read", payload } };
	}

	// i2c write <bus> <addr> <data...>
	if (cmd === "i2c" && parts[1] === "write") {
		const bus = parseInt(parts[2], 10);
		const address = parts[3];
		if (Number.isNaN(bus)) return { error: `Invalid bus number: ${parts[2]}` };
		if (!address) return { error: "Missing I2C address" };
		const data = parts.slice(4);
		if (data.length === 0) return { error: "Missing data bytes to write" };
		return {
			command: { type: "i2c_write", payload: { bus, address, data } },
		};
	}

	// monitor <pin> [pull], button <pin> [pull]
	if (cmd === "monitor" || cmd === "button") {
		const pin = parseInt(parts[1], 10);
		if (Number.isNaN(pin)) return { error: `Invalid pin number: ${parts[1]}` };
		const payload: Record<string, unknown> =
			cmd === "button" ? { pin } : { pin, enable: true };
		if (parts[2] !== undefined) {
			const pull = parts[2].toLowerCase();
			if (pull !== "up" && pull !== "down" && pull !== "none") {
				return {
					error: `Invalid pull mode: "${parts[2]}" - must be "up", "down", or "none"`,
				};
			}
			payload.pull = pull;
		}
		const type =
			cmd === "button" ? "configure_button" : "configure_gpio_input_monitoring";
		return { command: { type, payload } };
	}

	// reboot
	if (cmd === "reboot") {
		return { command: { type: "reboot", payload: {} } };
	}

	// sleep <seconds>
	if (cmd === "sleep") {
		const seconds = Number(parts[1]);
		if (!Number.isInteger(seconds) || seconds < 1 || seconds > 604_800) {
			return { error: "Usage: sleep <seconds, up to 604800>" };
		}
		return { command: { type: "deep_sleep", payload: { seconds } } };
	}

	// temperature (or temp)
	if (cmd === "temperature" || cmd === "temp") {
		return { command: { type: "get_temperature", payload: {} } };
	}

	// watchdog configure <timeout_ms> [disable]
	if (cmd === "watchdog" && parts[1] === "configure") {
		const timeout_ms = parseInt(parts[2], 10);
		if (Number.isNaN(timeout_ms))
			return { error: `Invalid timeout: ${parts[2]}` };
		const enable = parts[3] !== "disable";
		return {
			command: {
				type: "watchdog_configure",
				payload: { timeout_ms, enable },
			},
		};
	}

	// watchdog feed
	if (cmd === "watchdog" && parts[1] === "feed") {
		return { command: { type: "watchdog_feed", payload: {} } };
	}

	// servo <pin> <angle>
	if (cmd === "servo") {
		const pin = Number(parts[1]);
		const angle = Number(parts[2]);
		if (!Number.isInteger(pin) || !(angle >= 0 && angle <= 180)) {
			return { error: "Usage: servo <pin> <angle from 0 to 180>" };
		}
		return {
			command: {
				type: "set_pwm_state",
				payload: {
					pin,
					frequency: 50,
					duty_cycle: (544 + (1856 * angle) / 180) / 20_000,
				},
			},
		};
	}

	// counter start <pin> [rising|falling|both] [debounce_us]
	// counter encoder <pin> <pin_b>
	// counter read <pin> [reset]
	if (cmd === "counter") {
		const pin = Number(parts[2]);
		if (!parts[2] || !Number.isInteger(pin)) {
			return {
				error:
					"Usage: counter start <pin> [rising|falling|both] [debounce_us] | encoder <pin> <pin_b> | read <pin> [reset]",
			};
		}
		if (parts[1] === "read") {
			return {
				command: {
					type: "counter_read",
					payload: { pin, reset: parts[3] === "reset" },
				},
			};
		}
		if (parts[1] === "encoder") {
			const pin_b = Number(parts[3]);
			if (!parts[3] || !Number.isInteger(pin_b)) {
				return { error: `Invalid second pin: ${parts[3]}` };
			}
			return {
				command: {
					type: "counter_configure",
					payload: { pin, pin_b, edge: "both", pull: "up", debounce_us: 0 },
				},
			};
		}
		if (parts[1] === "start") {
			const edge = parts[3] ?? "falling";
			const debounce_us = Number(parts[4] ?? 0);
			if (edge !== "rising" && edge !== "falling" && edge !== "both") {
				return { error: `Invalid edge: ${edge} (use rising|falling|both)` };
			}
			if (!Number.isInteger(debounce_us)) {
				return { error: `Invalid debounce: ${parts[4]}` };
			}
			return {
				command: {
					type: "counter_configure",
					payload: { pin, edge, pull: "up", debounce_us },
				},
			};
		}
		return { error: `Unknown counter command: ${parts[1]}` };
	}

	// failsafe off | failsafe <seconds> <pin>=<high|low>...
	if (cmd === "failsafe") {
		const off = parts[1] === "off";
		const seconds = off ? 1 : Number(parts[1]);
		if (!Number.isInteger(seconds) || seconds < 1) {
			return { error: "Usage: failsafe <seconds> <pin>=<high|low>... | off" };
		}
		const outputs: { pin: number; state: "high" | "low" }[] = [];
		for (const part of off ? [] : parts.slice(2)) {
			const match = /^(\d+)=(high|low)$/.exec(part);
			if (!match) return { error: `Invalid output: ${part} (use 4=low)` };
			outputs.push({
				pin: Number(match[1]),
				state: match[2] as "high" | "low",
			});
		}
		if (!off && outputs.length === 0) {
			return { error: "Name at least one output, for example 4=low" };
		}
		return {
			command: {
				type: "configure_failsafe",
				payload: { timeout_ms: seconds * 1000, outputs },
			},
		};
	}

	// spi configure <bus> <clk> <mosi> <miso> <cs> <freq> [mode]
	if (cmd === "spi" && parts[1] === "configure") {
		const bus = parseInt(parts[2], 10);
		const clk_pin = parseInt(parts[3], 10);
		const mosi_pin = parseInt(parts[4], 10);
		const miso_pin = parseInt(parts[5], 10);
		const cs_pin = parseInt(parts[6], 10);
		const frequency = parseInt(parts[7], 10);
		if (Number.isNaN(bus)) return { error: `Invalid bus number: ${parts[2]}` };
		if (Number.isNaN(clk_pin)) return { error: `Invalid CLK pin: ${parts[3]}` };
		if (Number.isNaN(mosi_pin))
			return { error: `Invalid MOSI pin: ${parts[4]}` };
		if (Number.isNaN(miso_pin))
			return { error: `Invalid MISO pin: ${parts[5]}` };
		if (Number.isNaN(cs_pin)) return { error: `Invalid CS pin: ${parts[6]}` };
		if (Number.isNaN(frequency))
			return { error: `Invalid frequency: ${parts[7]}` };
		const mode = parts[8] !== undefined ? parseInt(parts[8], 10) : 0;
		return {
			command: {
				type: "spi_configure",
				payload: { bus, clk_pin, mosi_pin, miso_pin, cs_pin, frequency, mode },
			},
		};
	}

	// spi transfer <bus> <hex_bytes...>
	if (cmd === "spi" && parts[1] === "transfer") {
		const bus = parseInt(parts[2], 10);
		if (Number.isNaN(bus)) return { error: `Invalid bus number: ${parts[2]}` };
		const data = parts.slice(3);
		if (data.length === 0) return { error: "Missing data bytes" };
		return {
			command: { type: "spi_transfer", payload: { bus, data } },
		};
	}

	// spi write <bus> <hex_bytes...>
	if (cmd === "spi" && parts[1] === "write") {
		const bus = parseInt(parts[2], 10);
		if (Number.isNaN(bus)) return { error: `Invalid bus number: ${parts[2]}` };
		const data = parts.slice(3);
		if (data.length === 0) return { error: "Missing data bytes" };
		return {
			command: { type: "spi_write", payload: { bus, data } },
		};
	}

	// spi read <bus> <bytes>
	if (cmd === "spi" && parts[1] === "read") {
		const bus = parseInt(parts[2], 10);
		const bytes_to_read = parseInt(parts[3], 10);
		if (Number.isNaN(bus)) return { error: `Invalid bus number: ${parts[2]}` };
		if (Number.isNaN(bytes_to_read))
			return { error: `Invalid byte count: ${parts[3]}` };
		return {
			command: { type: "spi_read", payload: { bus, bytes_to_read } },
		};
	}

	// uart configure <port> <tx> <rx> <baud> [data_bits] [stop_bits] [parity]
	if (cmd === "uart" && parts[1] === "configure") {
		const port = parseInt(parts[2], 10);
		const tx_pin = parseInt(parts[3], 10);
		const rx_pin = parseInt(parts[4], 10);
		const baud_rate = parseInt(parts[5], 10);
		if (Number.isNaN(port)) return { error: `Invalid port: ${parts[2]}` };
		if (Number.isNaN(tx_pin)) return { error: `Invalid TX pin: ${parts[3]}` };
		if (Number.isNaN(rx_pin)) return { error: `Invalid RX pin: ${parts[4]}` };
		if (Number.isNaN(baud_rate))
			return { error: `Invalid baud rate: ${parts[5]}` };
		const payload: Record<string, unknown> = {
			port,
			tx_pin,
			rx_pin,
			baud_rate,
		};
		if (parts[6] !== undefined) payload.data_bits = parseInt(parts[6], 10);
		if (parts[7] !== undefined) payload.stop_bits = parseInt(parts[7], 10);
		if (parts[8] !== undefined) payload.parity = parts[8];
		return { command: { type: "uart_configure", payload } };
	}

	// uart write <port> <hex_bytes...>
	if (cmd === "uart" && parts[1] === "write") {
		const port = parseInt(parts[2], 10);
		if (Number.isNaN(port)) return { error: `Invalid port: ${parts[2]}` };
		const data = parts.slice(3);
		if (data.length === 0) return { error: "Missing data bytes" };
		return {
			command: { type: "uart_write", payload: { port, data } },
		};
	}

	// uart read <port> <bytes> [timeout_ms]
	if (cmd === "uart" && parts[1] === "read") {
		const port = parseInt(parts[2], 10);
		const bytes_to_read = parseInt(parts[3], 10);
		if (Number.isNaN(port)) return { error: `Invalid port: ${parts[2]}` };
		if (Number.isNaN(bytes_to_read))
			return { error: `Invalid byte count: ${parts[3]}` };
		const payload: Record<string, unknown> = { port, bytes_to_read };
		if (parts[4] !== undefined) {
			const timeout_ms = parseInt(parts[4], 10);
			if (Number.isNaN(timeout_ms))
				return { error: `Invalid timeout: ${parts[4]}` };
			payload.timeout_ms = timeout_ms;
		}
		return { command: { type: "uart_read", payload } };
	}

	// ws2812 configure <pin> <num_leds>
	if (cmd === "ws2812" && parts[1] === "configure") {
		const pin = parseInt(parts[2], 10);
		const num_leds = parseInt(parts[3], 10);
		if (Number.isNaN(pin)) return { error: `Invalid pin: ${parts[2]}` };
		if (Number.isNaN(num_leds))
			return { error: `Invalid LED count: ${parts[3]}` };
		return {
			command: { type: "pio_ws2812_configure", payload: { pin, num_leds } },
		};
	}

	// ws2812 fill <r> <g> <b> <num_leds>
	if (cmd === "ws2812" && parts[1] === "fill") {
		const r = parseInt(parts[2], 10);
		const g = parseInt(parts[3], 10);
		const b = parseInt(parts[4], 10);
		const num = parseInt(parts[5], 10);
		if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b))
			return { error: "Invalid RGB values" };
		if (Number.isNaN(num)) return { error: `Invalid LED count: ${parts[5]}` };
		const pixels: [number, number, number][] = Array.from(
			{ length: num },
			() => [r, g, b],
		);
		return {
			command: { type: "pio_ws2812_update", payload: { pixels } },
		};
	}

	return {
		error: `Unknown command: "${cmd}". Type "help" to see available commands.`,
	};
}

/**
 * Formats a device response for terminal display.
 */
export function formatResponse(response: DeviceCommandResponse): string {
	const { type, payload } = response;

	if (type === "pin_state_update") {
		const p = payload as { pin: number; mode: string; value: number };
		if (p.mode === "analog") {
			return `Pin ${p.pin} (analog): ${p.value}`;
		}
		return `Pin ${p.pin}: ${p.value === 1 ? "HIGH" : "LOW"}`;
	}

	if (type === "i2c_scan_result") {
		const p = payload as { bus: number; addresses_found: string[] };
		if (p.addresses_found.length === 0) {
			return `No I2C devices found on bus ${p.bus}`;
		}
		return `Found ${p.addresses_found.length} device(s) on bus ${p.bus}: ${p.addresses_found.join(", ")}`;
	}

	if (type === "i2c_read_result") {
		const p = payload as { bus: number; address: string; data: string[] };
		return `Read from ${p.address}: [${p.data.join(", ")}]`;
	}

	if (type === "temperature_result") {
		const p = payload as { celsius: number };
		return `Temperature: ${p.celsius.toFixed(1)}°C`;
	}

	if (type === "spi_transfer_result") {
		const p = payload as { bus: number; data: string[] };
		return `SPI transfer on bus ${p.bus}: [${p.data.join(", ")}]`;
	}

	if (type === "spi_read_result") {
		const p = payload as { bus: number; data: string[] };
		return `SPI read from bus ${p.bus}: [${p.data.join(", ")}]`;
	}

	if (type === "uart_read_result") {
		const p = payload as { port: number; data: string[]; bytes_read: number };
		return `UART port ${p.port} read ${p.bytes_read} bytes: [${p.data.join(", ")}]`;
	}

	if (type === "command_ack") {
		return "OK";
	}

	if (type === "command_error") {
		const p = payload as { error: string };
		return `\x1b[31mError: ${p.error}\x1b[0m`;
	}

	// Fallback: show raw JSON
	return JSON.stringify(payload, null, 2);
}

function printHelp(): void {
	console.log(`
Available commands:
  gpio read <pin>                         Read digital pin state
  gpio write <pin> high|low               Set GPIO output state
  adc read <pin>                          Read analog pin value
  pwm <pin> <frequency> <duty_cycle>      Set PWM output
  i2c scan [bus]                          Scan for I2C devices (default bus 0)
  i2c configure <bus> <sda> <scl> [freq]  Configure I2C bus pins
  i2c read <bus> <addr> <bytes> [reg]     Read bytes from I2C device
  i2c write <bus> <addr> <data...>        Write bytes to I2C device
  monitor <pin> [up|down|none]            Enable GPIO input monitoring
  button <pin> [up|down|none]             Report clicks and long presses
  temperature (or temp)                   Read on-die temperature sensor
  sleep <seconds>                         Deep sleep (ESP32)
  servo <pin> <angle>                     Move a servo (0 to 180)
  counter start <pin> [edge] [debounce]   Count pulses (falling edges by default)
  counter encoder <pin> <pin_b>           Count the steps of an encoder
  counter read <pin> [reset]              Read a counter
  watchdog configure <ms> [disable]       Set watchdog timeout (ms)
  watchdog feed                           Feed the watchdog timer
  failsafe <seconds> <pin>=<state>...     Set outputs after this long offline
  failsafe off                            Turn the fail-safe off
  spi configure <bus> <clk> <mosi> <miso> <cs> <freq> [mode]
                                          Configure SPI bus
  spi transfer <bus> <hex_bytes...>       Full-duplex SPI transfer
  spi write <bus> <hex_bytes...>          SPI write
  spi read <bus> <bytes>                  SPI read
  uart configure <port> <tx> <rx> <baud> [data_bits] [stop_bits] [parity]
                                          Configure UART port
  uart write <port> <hex_bytes...>        Write to UART
  uart read <port> <bytes> [timeout_ms]   Read from UART
  ws2812 configure <pin> <num_leds>       Configure WS2812 LED strip (Pico)
  ws2812 fill <r> <g> <b> <num_leds>     Fill all LEDs with color
  reboot                                  Reboot the device
  help                                    Show this help
  exit / Ctrl-C                           Exit inspect mode
`);
}

export default async function inspect(
	deviceId: string,
	options: InspectOptions,
): Promise<void> {
	const json = isJsonMode(options);
	try {
		const token = await requireAuth();

		// Resolve project ID
		let projectId: string;
		if (options.project) {
			projectId = options.project;
		} else {
			const config = await loadConfig(options.config);
			projectId = config.projectId;
		}

		if (json) {
			await runNonInteractive(token, projectId, deviceId, options);
			return;
		}

		console.log(
			`Connecting to device "${deviceId}" in project "${projectId}"...`,
		);
		console.log('Type "help" for available commands, "exit" to quit.\n');

		const rl = readline.createInterface({
			input: process.stdin,
			output: process.stdout,
			terminal: true,
			prompt: `devicesdk:${deviceId}> `,
		});

		// Serial queue - ensures commands don't interleave on piped input
		let commandQueue: Promise<void> = Promise.resolve();
		// Resolver for an in-flight reboot confirmation prompt; settled by the
		// close handler when stdin ends (EOF/Ctrl-D) while the prompt is open.
		let pendingQuestion: (() => void) | null = null;
		// readline throws ERR_USE_AFTER_CLOSE if prompt() runs after the
		// interface closed (e.g. piped input that ends mid-command). Every
		// prompt goes through this helper so EOF can never crash the REPL.
		let closed = false;
		// Set as soon as exit/quit/EOF arrives: already-buffered lines must
		// not run (and must not send commands) after the user asked to leave.
		let exiting = false;
		const prompt = () => {
			if (!closed) rl.prompt();
		};

		prompt();

		rl.on("line", (line) => {
			commandQueue = commandQueue.then(async () => {
				if (exiting) return;
				const input = line.trim();

				if (!input) {
					prompt();
					return;
				}

				if (input === "exit" || input === "quit") {
					exiting = true;
					rl.close(); // 'close' event handler logs "Goodbye." and calls process.exit(0)
					return;
				}

				if (input === "help") {
					printHelp();
					prompt();
					return;
				}

				const parsed = parseCommand(input);

				if ("error" in parsed) {
					console.error(`\x1b[33m${parsed.error}\x1b[0m`);
					prompt();
					return;
				}

				// Confirm reboot to avoid accidental reboots. The confirmation
				// stays inside this queue slot so a piped "exit" (or any other
				// line) cannot process.exit while the reboot is in flight.
				if (parsed.command.type === "reboot") {
					// stdin already ended (piped input): there is nobody to
					// answer, and rl.question on a closed interface throws.
					if (closed) {
						console.log("Aborted.");
						return;
					}
					await new Promise<void>((resolve) => {
						// EOF/Ctrl-D during the prompt never invokes the answer
						// callback - settle the queue slot from the close
						// handler instead so `echo reboot | devicesdk inspect`
						// cannot hang forever.
						pendingQuestion = () => {
							console.log("Aborted.");
							prompt();
							resolve();
						};
						rl.question("Reboot the device? [y/N] ", async (answer) => {
							pendingQuestion = null;
							if (answer.toLowerCase() !== "y") {
								console.log("Aborted.");
								prompt();
								resolve();
								return;
							}
							await executeCommand(
								token,
								projectId,
								deviceId,
								parsed.command,
								prompt,
							);
							resolve();
						});
					});
					return;
				}

				await executeCommand(
					token,
					projectId,
					deviceId,
					parsed.command,
					prompt,
				);
			});
		});

		rl.on("close", async () => {
			closed = true;
			console.log("\nGoodbye.");
			// Settle an in-flight reboot prompt: readline never invokes the
			// question callback on EOF, so without this the queue slot would
			// never resolve and the drain below would hang forever.
			pendingQuestion?.();
			// Drain the queue (a reboot may still be in flight) before exiting.
			await commandQueue;
			process.exit(EXIT.SUCCESS);
		});
	} catch (error) {
		if (error instanceof DeviceSDKApiError) {
			if (json) {
				emitJsonError(error.message, {
					code: error.code ?? "inspect_failed",
					hint: error.hint,
					docs: INSPECT_DOCS,
				});
			} else {
				console.error(`✗ Error: ${error.message}`);
				if (error.hint) console.error(`  ${error.hint}`);
			}
			process.exit(EXIT.GENERIC);
		}
		throw error;
	}
}

async function executeCommand(
	token: string,
	projectId: string,
	deviceId: string,
	command: DeviceCommandRequest,
	prompt: () => void,
): Promise<void> {
	try {
		const response = await sendDeviceCommand(
			token,
			projectId,
			deviceId,
			command,
		);
		console.log(formatResponse(response));
	} catch (error) {
		if (error instanceof DeviceSDKApiError) {
			if (error.statusCode === 503) {
				console.error("\x1b[33mDevice is not connected.\x1b[0m");
			} else if (error.statusCode === 504) {
				console.error("\x1b[33mTimeout: Device did not respond.\x1b[0m");
			} else {
				console.error(`\x1b[31mError: ${error.message}\x1b[0m`);
			}
			if (error.hint) console.error(`  ${error.hint}`);
		} else {
			console.error(`\x1b[31mError: ${(error as Error).message}\x1b[0m`);
		}
	}
	prompt();
}
