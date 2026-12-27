import {
	DEFAULT_ANALOG_READ,
	DEFAULT_TEMPERATURE_CELSIUS,
	type DeviceCommand,
	type DeviceResponse,
	type DisplayUpdateCommand,
	defaultCommandResponse,
} from "@devicesdk/core";
import { ref } from "vue";
import { usePinStateStore } from "@/stores/pinState";
import { useSimulatorStore } from "@/stores/simulator";
import { useUartStore } from "@/stores/uart";
import { useWidgetsStore } from "@/stores/widgets";

/**
 * Bridge between incoming DeviceCommands (firmware → simulator) and the Pinia stores.
 * In Phase 2 this becomes a thin router into the emulator registry; for now it handles
 * the same command set as the original Pico simulator, adapted to ESP32.
 */
export function useSimulator() {
	const simulator = useSimulatorStore();
	const pinState = usePinStateStore();
	const widgets = useWidgetsStore();
	const uart = useUartStore();

	const latestDisplayUpdate = ref<DisplayUpdateCommand>();

	function handleDeviceCommand(command: DeviceCommand): DeviceResponse | null {
		switch (command.type) {
			case "set_gpio_state": {
				const { pin, state } = command.payload;
				pinState.setMode(pin, "digital_output");
				pinState.setDigital(pin, state);
				simulator.addLog(
					`GPIO ${pin} → ${state.toUpperCase()}`,
					"set_gpio_state",
				);
				return defaultCommandResponse(command);
			}

			case "set_pwm_state": {
				const { pin, frequency, duty_cycle } = command.payload;
				pinState.setPwm(pin, { frequency, dutyCycle: duty_cycle });
				simulator.addLog(
					`GPIO ${pin} PWM: ${frequency} Hz, ${Math.round(duty_cycle * 100)}% duty`,
					"set_pwm_state",
				);
				return defaultCommandResponse(command);
			}

			case "set_pin_config": {
				const { pin, mode, report_policy } = command.payload;
				simulator.addLog(
					`GPIO ${pin} config: ${mode} (${report_policy})`,
					"set_pin_config",
				);
				return defaultCommandResponse(command);
			}

			case "get_pin_state": {
				const { pin, mode } = command.payload;
				const s = pinState.get(pin);
				// PinStateUpdate is a discriminated union by mode: digital → "high"|"low",
				// analog → number. Build the frame inline per branch so TS can narrow.
				if (mode === "digital") {
					const value = s.digitalState === "high" ? "high" : "low";
					simulator.addLog(
						`GPIO ${pin} read: ${value} (digital)`,
						"get_pin_state",
					);
					return {
						id: command.id,
						type: "pin_state_update",
						payload: { pin, mode: "digital", value },
					};
				}
				const value = s.analog?.raw ?? DEFAULT_ANALOG_READ;
				simulator.addLog(
					`GPIO ${pin} read: ${value} (analog)`,
					"get_pin_state",
				);
				return {
					id: command.id,
					type: "pin_state_update",
					payload: { pin, mode: "analog", value },
				};
			}

			case "configure_gpio_input_monitoring": {
				const { pin, enable, pull } = command.payload;
				pinState.setMonitoring(pin, {
					enabled: enable,
					pull: pull ?? "none",
				});
				simulator.addLog(
					`GPIO ${pin} monitoring ${enable ? "enabled" : "disabled"}`,
					"configure_gpio_input_monitoring",
				);
				return defaultCommandResponse(command);
			}

			case "configure_button": {
				const { pin, pull = "up", pressed } = command.payload;
				pinState.setMonitoring(pin, {
					enabled: true,
					pull,
					button: {
						pressed: pressed ?? (pull === "down" ? "high" : "low"),
						doubleClickMs: command.payload.double_click_ms ?? 300,
						longPressMs: command.payload.long_press_ms ?? 600,
					},
				});
				simulator.addLog(`GPIO ${pin} is a button`, "configure_button");
				return defaultCommandResponse(command);
			}

			case "display_update": {
				latestDisplayUpdate.value = command;
				simulator.addLog(
					`Display update: ${command.payload.width}x${command.payload.height} (${command.payload.segments.length} segments)`,
					"display_update",
				);
				return defaultCommandResponse(command);
			}

			case "i2c_configure": {
				simulator.addLog(
					`I2C bus ${command.payload.bus} configured: SDA=GPIO ${command.payload.sda_pin}, SCL=GPIO ${command.payload.scl_pin}`,
					"i2c_configure",
				);
				return defaultCommandResponse(command);
			}

			case "i2c_scan": {
				simulator.addLog(`I2C scan bus ${command.payload.bus}: []`, "i2c_scan");
				return defaultCommandResponse(command);
			}

			case "i2c_write": {
				simulator.addLog(
					`I2C write to ${command.payload.address}: [${command.payload.data.join(", ")}]`,
					"i2c_write",
				);
				return defaultCommandResponse(command);
			}

			case "i2c_read": {
				simulator.addLog(
					`I2C read from ${command.payload.address}: ${command.payload.bytes_to_read} bytes`,
					"i2c_read",
				);
				return defaultCommandResponse(command);
			}

			case "i2c_batch_write": {
				simulator.addLog(
					`I2C batch write to ${command.payload.address}: ${command.payload.writes.length} writes`,
					"i2c_batch_write",
				);
				return defaultCommandResponse(command);
			}

			case "reboot": {
				pinState.resetAll();
				latestDisplayUpdate.value = undefined;
				uart.reset();
				simulator.addLog("Device rebooted", "reboot");
				return defaultCommandResponse(command);
			}

			case "get_temperature": {
				simulator.addLog(
					`Temperature: ${DEFAULT_TEMPERATURE_CELSIUS.toFixed(1)}°C (simulated)`,
					"get_temperature",
				);
				return defaultCommandResponse(command);
			}

			case "onewire_search": {
				const reply = defaultCommandResponse(command);
				const roms =
					reply.type === "onewire_search_result" ? reply.payload.roms : [];
				simulator.addLog(
					`OneWire search on GPIO ${command.payload.pin}: ${roms.length} sensor(s) (simulated)`,
					"onewire_search",
				);
				return reply;
			}

			case "onewire_read_temp": {
				const rom = command.payload.rom;
				// Parity with the firmwares: a present-but-malformed rom must not
				// silently degrade into a Skip ROM read (wrong sensor on a
				// multi-drop bus).
				if (rom !== undefined && !ROM_RE.test(rom)) {
					return errorReply(
						command,
						"Invalid rom (expected 16 uppercase hex characters)",
					);
				}
				const reply = defaultCommandResponse(command);
				const romValue = typeof rom === "string" ? rom : "";
				const celsius =
					reply.type === "onewire_temp_result"
						? reply.payload.celsius
						: DEFAULT_TEMPERATURE_CELSIUS;
				simulator.addLog(
					`DS18B20 on GPIO ${command.payload.pin}${romValue ? ` (${romValue})` : ""}: ${celsius}°C (simulated)`,
					"onewire_read_temp",
				);
				return reply;
			}

			case "dht_read": {
				const reply = defaultCommandResponse(command);
				const data =
					reply.type === "dht_read_result"
						? reply.payload
						: { celsius: DEFAULT_TEMPERATURE_CELSIUS, humidity_pct: 0 };
				simulator.addLog(
					`${command.payload.model.toUpperCase()} on GPIO ${command.payload.pin}: ${data.celsius}°C, ${data.humidity_pct}% RH (simulated)`,
					"dht_read",
				);
				return reply;
			}

			case "counter_configure": {
				const { pin, pin_b, edge } = command.payload;
				simulator.addLog(
					pin_b === undefined
						? `Counting ${edge === "both" ? "both edges" : `${edge} edges`} on GPIO ${pin} (simulated)`
						: `Counting encoder steps on GPIO ${pin} and ${pin_b} (simulated)`,
					"counter_configure",
				);
				return defaultCommandResponse(command);
			}

			case "counter_read": {
				const reply = defaultCommandResponse(command);
				const count =
					reply.type === "counter_read_result" ? reply.payload.count : 0;
				simulator.addLog(
					`Counter on GPIO ${command.payload.pin}: ${count} (simulated)`,
					"counter_read",
				);
				return reply;
			}

			case "deep_sleep":
				simulator.addLog(
					`Deep sleep for ${command.payload.seconds} s (simulated: the device stays on)`,
					"deep_sleep",
				);
				return defaultCommandResponse(command);

			case "watchdog_configure": {
				const { enable, timeout_ms } = command.payload;
				simulator.addLog(
					`Watchdog ${enable ? `enabled (${timeout_ms}ms)` : "disabled"} (simulated)`,
					"watchdog_configure",
				);
				return defaultCommandResponse(command);
			}

			case "watchdog_feed": {
				simulator.addLog("Watchdog fed (simulated)", "watchdog_feed");
				return defaultCommandResponse(command);
			}

			case "configure_failsafe": {
				const { timeout_ms, outputs } = command.payload;
				simulator.addLog(
					outputs.length > 0
						? `Fail-safe after ${timeout_ms / 1000} s without the server: ${outputs.map(({ pin, state }) => `GPIO ${pin} ${state}`).join(", ")} (simulated)`
						: "Fail-safe off (simulated)",
					"configure_failsafe",
				);
				return defaultCommandResponse(command);
			}

			case "configure_local_rules": {
				const { rules } = command.payload;
				pinState.setLocalRules(rules);
				simulator.addLog(
					`${rules.length} local rules`,
					"configure_local_rules",
				);
				return defaultCommandResponse(command);
			}

			case "configure_offline_readings": {
				const { every_s, readings } = command.payload;
				simulator.addLog(
					readings.length > 0
						? `Without a server, the board reads every ${every_s} s: ${readings.map(({ entity_id }) => entity_id).join(", ")} (not simulated)`
						: "No offline readings",
					"configure_offline_readings",
				);
				return defaultCommandResponse(command);
			}

			case "spi_configure": {
				simulator.addLog(
					`SPI bus ${command.payload.bus} configured: CLK=GPIO ${command.payload.clk_pin}, MOSI=GPIO ${command.payload.mosi_pin}, MISO=GPIO ${command.payload.miso_pin}, CS=GPIO ${command.payload.cs_pin}`,
					"spi_configure",
				);
				return defaultCommandResponse(command);
			}

			case "spi_transfer": {
				simulator.addLog(
					`SPI transfer on bus ${command.payload.bus}: ${command.payload.data.length} bytes`,
					"spi_transfer",
				);
				return defaultCommandResponse(command);
			}

			case "spi_write": {
				simulator.addLog(
					`SPI write on bus ${command.payload.bus}: [${command.payload.data.join(", ")}]`,
					"spi_write",
				);
				return defaultCommandResponse(command);
			}

			case "spi_read": {
				simulator.addLog(
					`SPI read on bus ${command.payload.bus}: ${command.payload.bytes_to_read} bytes`,
					"spi_read",
				);
				return defaultCommandResponse(command);
			}

			case "uart_configure": {
				uart.configure(
					command.payload.port,
					command.payload.tx_pin,
					command.payload.rx_pin,
					command.payload.baud_rate,
				);
				simulator.addLog(
					`UART port ${command.payload.port} configured: TX=GPIO ${command.payload.tx_pin}, RX=GPIO ${command.payload.rx_pin}, ${command.payload.baud_rate} baud`,
					"uart_configure",
				);
				return defaultCommandResponse(command);
			}

			case "uart_write": {
				const data = command.payload.data;
				simulator.addLog(
					`UART write port ${command.payload.port}: ${bytesSummary(data)}`,
					"uart_write",
				);
				return defaultCommandResponse(command);
			}

			case "uart_listen": {
				const { port, enable, end, idle_ms } = command.payload;
				uart.listen(port, enable ? { end, idle_ms } : undefined);
				simulator.addLog(
					`UART port ${port} ${enable ? "listens" : "stops listening"}`,
					"uart_listen",
				);
				return defaultCommandResponse(command);
			}

			case "uart_read": {
				if (uart.ports[command.payload.port]?.listening) {
					return {
						id: command.id,
						type: "command_error",
						payload: {
							command_type: "uart_read",
							error: "The port is listening: its data arrives as uart_data",
						},
					};
				}
				const { data, bytesRead } = uart.takeRead(
					command.payload.port,
					command.payload.bytes_to_read,
				);
				simulator.addLog(
					`UART read port ${command.payload.port}: ${bytesRead} byte(s) ${bytesSummary(data)}`,
					"uart_read",
				);
				return {
					id: command.id,
					type: "uart_read_result",
					payload: {
						port: command.payload.port,
						data,
						bytes_read: bytesRead,
					},
				};
			}

			case "pio_ws2812_configure": {
				simulator.addLog(
					`WS2812 configured: GPIO ${command.payload.pin}, ${command.payload.num_leds} LEDs`,
					"pio_ws2812_configure",
				);
				return defaultCommandResponse(command);
			}

			case "pio_ws2812_update": {
				simulator.addLog(
					`WS2812 update: ${command.payload.pixels.length} pixels`,
					"pio_ws2812_update",
				);
				return defaultCommandResponse(command);
			}

			default:
				return defaultCommandResponse(command);
		}
	}

	return {
		latestDisplayUpdate,
		handleDeviceCommand,
		widgets,
	};
}

function errorReply(command: DeviceCommand, error: string): DeviceResponse {
	return {
		id: command.id,
		type: "command_error",
		payload: { command_type: command.type, error },
	};
}

/** Matches the server-side ROM validation (`deviceSender.ts`). */
const ROM_RE = /^[0-9A-F]{16}$/;

/** Cap on hex bytes rendered per log line, so big writes stay readable. */
const LOG_BYTES_MAX = 48;

/** Compact hex + ASCII rendering of bytes for log lines. */
function bytesSummary(data: string[]): string {
	if (data.length === 0) return "[]";
	const shown = data.slice(0, LOG_BYTES_MAX);
	const hex = shown.join(", ");
	const suffix = data.length > LOG_BYTES_MAX ? " ..." : "";
	const chars = shown.map((hexByte) => {
		const code = Number.parseInt(hexByte, 16);
		return code >= 0x20 && code <= 0x7e ? String.fromCharCode(code) : ".";
	});
	return `[${hex}${suffix}] (${chars.join("")}${suffix})`;
}
