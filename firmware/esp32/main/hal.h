#ifndef HAL_H
#define HAL_H

#include "pulse_counter.h"
#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>

typedef enum {
    GPIO_STATE_LOW = 0,
    GPIO_STATE_HIGH = 1
} gpio_state_t;

typedef enum {
    GPIO_PULL_NONE = 0,
    GPIO_PULL_UP = 1,
    GPIO_PULL_DOWN = 2
} gpio_pull_t;

typedef struct {
    uint8_t addresses[128];
    uint8_t count;
} i2c_scan_result_t;

typedef struct {
    uint8_t bus;
    uint8_t data[256];
    size_t len;
} spi_transfer_result_t;

typedef struct {
    uint8_t port;
    uint8_t data[256];
    size_t len;
} uart_read_result_t;

// System
void devicesdk_hal_init(void);
void devicesdk_hal_reboot(void);
void devicesdk_hal_blink_led(int count);

// Operator-requested reboot marker (NVS, survives the reset): the next boot
// reports reset_reason "command_reboot" instead of "software".
void devicesdk_hal_mark_command_reboot(void);
bool devicesdk_hal_consume_command_reboot(void);

// Whether a pin is owned by the flash/PSRAM controller (MSPI) or by the UART0
// console. Driving one of those from a remote command crashes or bricks the
// board, so every GPIO/PWM/I2C/SPI entry point rejects them.
bool devicesdk_hal_gpio_is_reserved(uint8_t pin);

// Addressable RGB LED strip (WS2812). Returns false on targets built without
// CONFIG_DEVICESDK_LED_IS_ADDRESSABLE, or when the strip could not be created.
bool devicesdk_hal_led_strip_configure(uint8_t pin, uint16_t num_leds);
bool devicesdk_hal_led_strip_update(const uint8_t *rgb, size_t num_pixels);

// The onboard LED, whatever its GPIO is. Only devicesdk_hal_set_gpio knows it.
#define DEVICESDK_PIN_ONBOARD_LED 99

// GPIO
void devicesdk_hal_set_gpio(uint8_t pin, gpio_state_t state);

/** Whether an output is on: high, or with PWM. */
bool devicesdk_hal_output_is_high(uint8_t pin);

/** If `pin` is the onboard LED, the status blinks leave it alone. */
void devicesdk_hal_keep_led(uint8_t pin);
bool devicesdk_hal_get_gpio_digital(uint8_t pin);
uint16_t devicesdk_hal_get_gpio_analog(uint8_t pin);
void devicesdk_hal_configure_gpio_input(uint8_t pin, gpio_pull_t pull);

// PWM
bool devicesdk_hal_set_pwm(uint8_t pin, uint32_t frequency, float duty_cycle);

// I2C
bool devicesdk_hal_i2c_configure(uint8_t bus, uint8_t sda_pin, uint8_t scl_pin, uint32_t frequency);
i2c_scan_result_t devicesdk_hal_i2c_scan(uint8_t bus);
bool devicesdk_hal_i2c_probe(uint8_t bus, uint8_t address);
bool devicesdk_hal_i2c_write(uint8_t bus, uint8_t address, const uint8_t *data, size_t len);
int devicesdk_hal_i2c_read(uint8_t bus, uint8_t address, uint8_t *buffer, size_t len, int reg);

// Temperature sensor
float devicesdk_hal_get_temperature(void);

// Watchdog timer
bool devicesdk_hal_watchdog_configure(uint32_t timeout_ms, bool enable);
void devicesdk_hal_watchdog_feed(void);

// SPI
bool devicesdk_hal_spi_configure(uint8_t bus, uint8_t clk_pin, uint8_t mosi_pin, uint8_t miso_pin, uint8_t cs_pin, uint32_t frequency, uint8_t mode);
spi_transfer_result_t devicesdk_hal_spi_transfer(uint8_t bus, const uint8_t *data, size_t len);
bool devicesdk_hal_spi_write(uint8_t bus, const uint8_t *data, size_t len);
spi_transfer_result_t devicesdk_hal_spi_read(uint8_t bus, size_t len);

// UART
bool devicesdk_hal_uart_configure(uint8_t port, uint8_t tx_pin, uint8_t rx_pin, uint32_t baud_rate, uint8_t data_bits, uint8_t stop_bits, uint8_t parity);
bool devicesdk_hal_uart_is_configured(uint8_t port);
/** Bytes that already arrived, without waiting. */
size_t devicesdk_hal_uart_receive(uint8_t port, uint8_t *data, size_t max);
bool devicesdk_hal_uart_write(uint8_t port, const uint8_t *data, size_t len);

// OneWire (DS18B20), driven by the espressif/onewire_bus component (RMT
// backend where the chip has RMT, UART backend otherwise - see onewire_dht.c).
// `roms` receives up to `max_roms` 8-byte ROM codes, family code first.
// Returns the number found (0 when the bus responds but has no DS18B20), or
// -1 when the bus could not be opened.
int devicesdk_hal_onewire_search(uint8_t pin, uint8_t roms[][8], int max_roms);
// `rom` NULL selects Skip ROM (single sensor on the bus). Returns true and
// sets *celsius on success; false on a missing device or a bad scratchpad CRC.
bool devicesdk_hal_onewire_read_temp(uint8_t pin, const uint8_t *rom, float *celsius);

// DHT read outcomes, so callers can tell "asked too soon" (fixable in the
// script's cron cadence) from "sensor broken" (timeout or bad checksum).
typedef enum {
    DHT_READ_OK = 0,
    DHT_READ_RATE_LIMITED = 1,
    DHT_READ_FAILED = 2
} dht_read_status_t;

// DHT11 (model 0) / DHT22 (model 1), bit-banged. Returns DHT_READ_RATE_LIMITED
// when called less than 2 s after this pin's previous attempt (every attempt
// stamps the 2 s window, successful or not - the sensors return corrupt frames
// when polled faster), and DHT_READ_FAILED on timeout or a checksum mismatch.
dht_read_status_t devicesdk_hal_dht_read(uint8_t pin, uint8_t model, float *celsius, float *humidity_pct);

// Counts pulses, or the steps of an encoder, from now on. The configuration a
// pin already has keeps its count. False, with the reason in `error`.
bool devicesdk_hal_counter_configure(const pulse_counter_config_t *config, const char **error);
// The count and the time since it was zero. False when the pin has no counter.
bool devicesdk_hal_counter_read(uint8_t pin, bool reset, int32_t *count, uint32_t *elapsed_ms);
uart_read_result_t devicesdk_hal_uart_read(uint8_t port, size_t bytes_to_read, uint32_t timeout_ms);

#endif // HAL_H
