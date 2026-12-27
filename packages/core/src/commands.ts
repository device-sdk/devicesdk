// --- Generic Command Structure ---
export interface Command<T extends string, P> {
	id: string;
	type: T;
	payload: P;
}

// --- GPIO Commands ---
export type SetGpioStateCommand = Command<
	"set_gpio_state",
	{
		pin: number;
		state: "high" | "low";
	}
>;

// --- PWM Commands ---
export type SetPwmStateCommand = Command<
	"set_pwm_state",
	{
		pin: number;
		frequency: number;
		duty_cycle: number;
	}
>;

// --- Pin Monitoring Commands ---
export type SetPinConfigCommand = Command<
	"set_pin_config",
	{
		pin: number;
		mode: "analog" | "digital";
		report_policy: "interval" | "on_change";
		report_interval_ms?: number;
		report_change_threshold_percent?: number;
	}
>;

export type GetPinStateCommand = Command<
	"get_pin_state",
	{
		pin: number;
		mode: "analog" | "digital";
	}
>;

// --- I2C Commands ---
export type I2cScanCommand = Command<
	"i2c_scan",
	{
		bus: number;
	}
>;

export type I2cWriteCommand = Command<
	"i2c_write",
	{
		bus: number;
		address: string;
		data: string[];
	}
>;

export type I2cReadCommand = Command<
	"i2c_read",
	{
		bus: number;
		address: string;
		register_to_read?: string;
		bytes_to_read: number;
	}
>;

// --- I2C Configuration Command ---
export type I2cConfigureCommand = Command<
	"i2c_configure",
	{
		bus: number;
		sda_pin: number;
		scl_pin: number;
		frequency?: number;
	}
>;

// --- I2C Batch Commands (for reducing round-trips) ---
export type I2cBatchWriteCommand = Command<
	"i2c_batch_write",
	{
		bus: number;
		address: string;
		writes: string[][];
	}
>;

// --- Display Commands (optimized for large framebuffers) ---
export type DisplayController = "ssd1306" | "sh1106";

export interface DisplaySegment {
	offset: number;
	data: string; // base64
}

export type DisplayUpdateCommand = Command<
	"display_update",
	{
		bus: number;
		address: string;
		controller: DisplayController;
		width: number;
		height: number;
		// Columns 0..width-1 in the framebuffer map to columnOffset..columnOffset+width-1 in
		// controller RAM. Needed for glass sizes where the visible window is not at column 0
		// (e.g. the 0.42" 72x40 SSD1306 boards, which sit at column offset 28 on most FN4
		// boards - 30 and 32 also exist).
		columnOffset?: number;
		pageOffset?: number;
		init?: boolean;
		segments: DisplaySegment[];
	}
>;

// --- GPIO Input Monitoring Commands ---
export type ConfigureGpioInputMonitoringCommand = Command<
	"configure_gpio_input_monitoring",
	{
		pin: number;
		enable: boolean;
		pull?: "up" | "down" | "none";
		/** A change counts after the level is stable for this long. */
		debounce_ms?: number;
	}
>;

export type ConfigureButtonCommand = Command<
	"configure_button",
	{
		pin: number;
		pull?: "up" | "down" | "none";
		/** Level of a pressed button. By default the opposite of `pull`. */
		pressed?: "high" | "low";
		debounce_ms?: number;
		/** 0 reports each click at once, without double clicks. */
		double_click_ms?: number;
		long_press_ms?: number;
	}
>;

// --- Temperature Sensor Commands ---
export type GetTemperatureCommand = Command<
	"get_temperature",
	Record<string, never>
>;

// --- Watchdog Commands ---
export type WatchdogConfigureCommand = Command<
	"watchdog_configure",
	{
		timeout_ms: number;
		enable: boolean;
	}
>;

export type WatchdogFeedCommand = Command<
	"watchdog_feed",
	Record<string, never>
>;

// --- SPI Commands ---
export type SpiConfigureCommand = Command<
	"spi_configure",
	{
		bus: number;
		clk_pin: number;
		mosi_pin: number;
		miso_pin: number;
		cs_pin: number;
		frequency: number;
		mode: 0 | 1 | 2 | 3;
	}
>;

export type SpiTransferCommand = Command<
	"spi_transfer",
	{
		bus: number;
		data: string[];
	}
>;

export type SpiWriteCommand = Command<
	"spi_write",
	{
		bus: number;
		data: string[];
	}
>;

export type SpiReadCommand = Command<
	"spi_read",
	{
		bus: number;
		bytes_to_read: number;
	}
>;

// --- UART Commands ---
export type UartConfigureCommand = Command<
	"uart_configure",
	{
		port: number;
		tx_pin: number;
		rx_pin: number;
		baud_rate: number;
		data_bits?: 5 | 6 | 7 | 8;
		stop_bits?: 1 | 2;
		parity?: "none" | "even" | "odd";
	}
>;

export type UartWriteCommand = Command<
	"uart_write",
	{
		port: number;
		data: string[];
	}
>;

export type UartReadCommand = Command<
	"uart_read",
	{
		port: number;
		bytes_to_read: number;
		timeout_ms?: number;
	}
>;

export type UartListenCommand = Command<
	"uart_listen",
	{
		port: number;
		enable: boolean;
		/** Bytes that end a message, up to 4. They are not in the message. */
		end?: string[];
		/** A silence this long ends a message. */
		idle_ms?: number;
	}
>;

// --- PIO Commands (Pico only) ---
export type PioWs2812ConfigureCommand = Command<
	"pio_ws2812_configure",
	{
		pin: number;
		num_leds: number;
	}
>;

export type PioWs2812UpdateCommand = Command<
	"pio_ws2812_update",
	{
		pixels: [number, number, number][];
	}
>;

// --- OneWire Commands (DS18B20) ---
/** Enumerate the ROM codes of every DS18B20 on the bus attached to `pin`. */
export type OnewireSearchCommand = Command<"onewire_search", { pin: number }>;

/**
 * Read a DS18B20 temperature. `rom` omitted uses Skip ROM, which only works
 * when a single sensor sits on the bus; `rom` is 16 uppercase hex characters
 * (a 64-bit ROM code, e.g. "28FF641E8D3C4A41").
 */
export type OnewireReadTempCommand = Command<
	"onewire_read_temp",
	{
		pin: number;
		rom?: string;
	}
>;

// --- DHT Commands (DHT11 / DHT22) ---
export type DhtReadCommand = Command<
	"dht_read",
	{
		pin: number;
		model: "dht11" | "dht22";
	}
>;

// --- Deep Sleep Command ---
export type DeepSleepCommand = Command<"deep_sleep", { seconds: number }>;

// --- Counter Commands ---
export type CounterConfigureCommand = Command<
	"counter_configure",
	{
		pin: number;
		/** Second pin of a quadrature encoder. */
		pin_b?: number;
		edge: "rising" | "falling" | "both";
		pull: "up" | "down" | "none";
		debounce_us: number;
	}
>;
export type CounterReadCommand = Command<
	"counter_read",
	{
		pin: number;
		/** Start again from zero after reading. */
		reset: boolean;
	}
>;

// --- Fail-safe Command ---
export type ConfigureFailsafeCommand = Command<
	"configure_failsafe",
	{
		timeout_ms: number;
		/** Empty turns the fail-safe off. */
		outputs: { pin: number; state: "high" | "low" }[];
	}
>;

// --- Local Rules Command ---
export type ConfigureLocalRulesCommand = Command<
	"configure_local_rules",
	{
		/** Replaces the rules that the board has. Empty removes them. */
		rules: {
			when:
				| {
						pin: number;
						event: "high" | "low" | "click" | "double_click" | "long_press";
						pull?: "up" | "down" | "none";
				  }
				| { pin: number; above: number }
				| { pin: number; below: number };
			set: { pin: number; state: "high" | "low" | "toggle"; for_ms?: number };
			only_offline?: boolean;
		}[];
	}
>;

// --- Offline Readings Command ---
export type ConfigureOfflineReadingsCommand = Command<
	"configure_offline_readings",
	{
		every_s: number;
		/** Replaces the readings that the board has. Empty removes them. */
		readings: {
			entity_id: string;
			read:
				| "analog"
				| "digital"
				| "chip_temperature"
				| "ds18b20"
				| "dht_celsius"
				| "dht_humidity"
				| "counter";
			/** Not for `chip_temperature`. */
			pin?: number;
			model?: "dht11" | "dht22";
			rom?: string;
			scale?: number;
			offset?: number;
		}[];
	}
>;

// --- Device Commands ---
export type RebootCommand = Command<"reboot", Record<string, never>>;

/**
 * Canonical list of every command type name the platform knows about. The
 * server validates REST/MCP input against this list, and each firmware
 * advertises the subset it actually implements in the `device_connected`
 * handshake (`capabilities`). Adding a command here does not make a firmware
 * support it: the firmware table is the source of truth for that target.
 */
export const DEVICE_COMMAND_TYPES = [
	"set_gpio_state",
	"get_pin_state",
	"set_pwm_state",
	"set_pin_config",
	"i2c_scan",
	"i2c_read",
	"i2c_write",
	"i2c_configure",
	"i2c_batch_write",
	"display_update",
	"configure_gpio_input_monitoring",
	"configure_button",
	"reboot",
	"get_temperature",
	"watchdog_configure",
	"watchdog_feed",
	"configure_failsafe",
	"configure_local_rules",
	"configure_offline_readings",
	"spi_configure",
	"spi_transfer",
	"spi_write",
	"spi_read",
	"uart_configure",
	"uart_write",
	"uart_read",
	"uart_listen",
	"pio_ws2812_configure",
	"pio_ws2812_update",
	"onewire_search",
	"onewire_read_temp",
	"dht_read",
	"counter_configure",
	"counter_read",
	"deep_sleep",
] as const satisfies readonly DeviceCommand["type"][];

export type DeviceCommandType = (typeof DEVICE_COMMAND_TYPES)[number];

// Compile-time guard: every member of the DeviceCommand union must appear in
// DEVICE_COMMAND_TYPES, otherwise the handshake/capability plumbing silently
// loses a command.
type _UnlistedCommands = Exclude<DeviceCommand["type"], DeviceCommandType>;
const _allCommandsListed: _UnlistedCommands extends never ? true : never = true;
void _allCommandsListed;

// --- Union of all possible commands ---
export type DeviceCommand =
	| SetGpioStateCommand
	| SetPwmStateCommand
	| SetPinConfigCommand
	| GetPinStateCommand
	| I2cConfigureCommand
	| I2cScanCommand
	| I2cWriteCommand
	| I2cReadCommand
	| I2cBatchWriteCommand
	| DisplayUpdateCommand
	| RebootCommand
	| ConfigureGpioInputMonitoringCommand
	| ConfigureButtonCommand
	| GetTemperatureCommand
	| WatchdogConfigureCommand
	| WatchdogFeedCommand
	| ConfigureFailsafeCommand
	| ConfigureLocalRulesCommand
	| ConfigureOfflineReadingsCommand
	| SpiConfigureCommand
	| SpiTransferCommand
	| SpiWriteCommand
	| SpiReadCommand
	| UartConfigureCommand
	| UartWriteCommand
	| UartReadCommand
	| UartListenCommand
	| PioWs2812ConfigureCommand
	| PioWs2812UpdateCommand
	| OnewireSearchCommand
	| OnewireReadTempCommand
	| DhtReadCommand
	| CounterConfigureCommand
	| CounterReadCommand
	| DeepSleepCommand;
