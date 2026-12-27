import type { DeviceCommandType } from "@devicesdk/core";

/**
 * Commands the local simulator actually implements (see
 * `useSimulator.handleDeviceCommand`). The simulator connects to the dev
 * worker as a device, so it announces this list in its `device_connected`
 * handshake; keep it in sync with the switch in useSimulator.ts.
 */
export const SIMULATOR_COMMAND_CAPABILITIES: readonly DeviceCommandType[] = [
	"set_gpio_state",
	"set_pwm_state",
	"set_pin_config",
	"get_pin_state",
	"configure_gpio_input_monitoring",
	"configure_button",
	"display_update",
	"i2c_configure",
	"i2c_scan",
	"i2c_write",
	"i2c_read",
	"i2c_batch_write",
	"reboot",
	"get_temperature",
	"onewire_search",
	"onewire_read_temp",
	"dht_read",
	"counter_configure",
	"counter_read",
	"deep_sleep",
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
];
