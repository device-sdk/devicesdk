#ifndef COMMAND_QUEUE_H
#define COMMAND_QUEUE_H

#include <stdint.h>
#include <stddef.h>
#include <stdbool.h>

#include "device_capabilities.h"
#include "failsafe.h"
#include "local_rules.h"
#include "offline_readings.h"
#include "pulse_counter.h"
#include "uart_framer.h"

// Maximum sizes for variable-length data in commands
#define MAX_MESSAGE_ID_LEN 64
#define MAX_I2C_DATA_LEN  256

// OneWire ROM codes are 8 bytes; the search response caps at this many sensors.
#define ONEWIRE_ROM_LEN 8
#define MAX_ONEWIRE_ROMS 8
// Largest inline byte arrays a command may carry. The WebSocket frame limit
// (4608 bytes) bounds a hex-encoded array (`"0x00",` is 7 bytes per entry) to
// ~650 bytes, so these caps are already unreachable through the protocol;
// keeping them at the old 4096 only bloated worker_command_t to ~4.2 KB
// (command queue 33 KB of heap, plus a 4.2 KB stack copy per dispatch, or a
// second copy in i2c_batch_write). At 1024 the struct is ~1.1 KB.
#define MAX_SPI_DATA_LEN  1024
#define MAX_UART_DATA_LEN 1024
// A blocking UART read stalls the single worker task, so it must not outlive
// the server's 5 s ack window by much. The parser rejects larger timeouts
// instead of letting a `timeout_ms: 4294967295` frame park the worker for
// weeks (the tick conversion made it worse).
#define MAX_UART_READ_TIMEOUT_MS 10000
// Addressable-LED updates carry num_leds * 3 bytes inline. The real ceiling is
// the server's 4096-byte command-payload limit, not the queue buffer: the
// worst-case JSON for one pixel is "[255,255,255]" (13 bytes) plus a comma,
// and the {"pixels":[]} wrapper adds 13 more. (4096 - 13) / 14 = 291, so a
// larger strip would be silently unreachable through the server. Deriving the
// value here keeps the parser, HAL and buffer in sync.
#define LED_STRIP_PIXEL_MAX_JSON_BYTES 14
#define LED_STRIP_PAYLOAD_JSON_OVERHEAD 13
#define MAX_LED_STRIP_PIXELS \
    ((DEVICESDK_MAX_COMMAND_PAYLOAD_BYTES - LED_STRIP_PAYLOAD_JSON_OVERHEAD) / LED_STRIP_PIXEL_MAX_JSON_BYTES)

// Command types for worker task
typedef enum {
    // GPIO commands
    CMD_GPIO_SET,
    CMD_GPIO_GET_DIGITAL,
    CMD_GPIO_GET_ANALOG,
    CMD_GPIO_CONFIGURE_INPUT,
    CMD_GPIO_DISABLE_MONITORING,
    CMD_BUTTON_CONFIGURE,

    // PWM commands
    CMD_PWM_SET,

    // I2C commands
    CMD_I2C_CONFIGURE,
    CMD_I2C_SCAN,
    CMD_I2C_WRITE,
    CMD_I2C_READ,

    // Temperature sensor
    CMD_GET_TEMPERATURE,

    // Watchdog timer
    CMD_WATCHDOG_CONFIGURE,
    CMD_WATCHDOG_FEED,

    // Outputs to set after too long without the server
    CMD_RULES_CONFIGURE,
    CMD_OFFLINE_CONFIGURE,
    CMD_OFFLINE_ANSWER,  // Not a command of a script: it gets no response
    CMD_FAILSAFE_CONFIGURE,

    // SPI commands
    CMD_SPI_CONFIGURE,
    CMD_SPI_TRANSFER,
    CMD_SPI_WRITE,
    CMD_SPI_READ,

    // UART commands
    CMD_UART_CONFIGURE,
    CMD_UART_WRITE,
    CMD_UART_READ,
    CMD_UART_LISTEN,

    // OneWire (DS18B20) commands
    CMD_ONEWIRE_SEARCH,
    CMD_ONEWIRE_READ_TEMP,

    // DHT11 / DHT22 commands
    CMD_DHT_READ,

    // Pulse and encoder counters
    CMD_COUNTER_CONFIGURE,
    CMD_COUNTER_READ,

    // Display commands (uses shared buffer for large framebuffer data)
    CMD_DISPLAY_UPDATE,

    // Addressable LED (WS2812) commands
    CMD_LED_STRIP_CONFIGURE,
    CMD_LED_STRIP_UPDATE,

    // System commands
    CMD_REBOOT,
    CMD_DEEP_SLEEP
} command_type_t;

// GPIO state enum matching hal.h
typedef enum {
    WORKER_GPIO_LOW = 0,
    WORKER_GPIO_HIGH = 1
} worker_gpio_state_t;

// GPIO pull enum matching hal.h
typedef enum {
    WORKER_PULL_NONE = 0,
    WORKER_PULL_UP = 1,
    WORKER_PULL_DOWN = 2
} worker_gpio_pull_t;

// GPIO command payload
typedef struct {
    uint8_t pin;
    worker_gpio_state_t state;
    worker_gpio_pull_t pull;
} gpio_payload_t;

// Watched input: monitoring or a button
typedef struct {
    input_config_t config;
    worker_gpio_pull_t pull;
} input_payload_t;

// PWM command payload
typedef struct {
    uint8_t pin;
    uint32_t frequency;
    float duty_cycle;
} pwm_payload_t;

// I2C configure payload
typedef struct {
    uint8_t bus;
    uint8_t sda_pin;
    uint8_t scl_pin;
    uint32_t frequency;
} i2c_configure_payload_t;

// I2C scan payload
typedef struct {
    uint8_t bus;
} i2c_scan_payload_t;

// I2C write payload
typedef struct {
    uint8_t bus;
    uint8_t address;
    uint8_t data[MAX_I2C_DATA_LEN];
    size_t data_len;
} i2c_write_payload_t;

// I2C read payload
typedef struct {
    uint8_t bus;
    uint8_t address;
    size_t length;
    int reg;  // -1 for no register
} i2c_read_payload_t;

// Watchdog configure payload
typedef struct {
    uint32_t timeout_ms;
    bool enable;
} watchdog_configure_payload_t;

// SPI configure payload
typedef struct {
    uint8_t bus;
    uint8_t clk_pin;
    uint8_t mosi_pin;
    uint8_t miso_pin;
    uint8_t cs_pin;
    uint32_t frequency;
    uint8_t mode;
} spi_configure_payload_t;

// SPI data payload (for transfer and write)
typedef struct {
    uint8_t bus;
    uint8_t data[MAX_SPI_DATA_LEN];
    size_t data_len;
} spi_data_payload_t;

// SPI read payload
typedef struct {
    uint8_t bus;
    size_t length;
} spi_read_payload_t;

typedef enum {
    WORKER_PARITY_NONE = 0,
    WORKER_PARITY_ODD = 1,
    WORKER_PARITY_EVEN = 2
} worker_uart_parity_t;

// UART configure payload
typedef struct {
    uint8_t port;
    uint8_t tx_pin;
    uint8_t rx_pin;
    uint32_t baud_rate;
    uint8_t data_bits;
    uint8_t stop_bits;
    uint8_t parity;
} uart_configure_payload_t;

// UART write payload
typedef struct {
    uint8_t port;
    uint8_t data[MAX_UART_DATA_LEN];
    size_t data_len;
} uart_write_payload_t;

// UART read payload
typedef struct {
    uint8_t port;
    size_t bytes_to_read;
    uint32_t timeout_ms;
} uart_read_payload_t;

// UART listen payload
typedef struct {
    uint8_t port;
    bool enable;
    uart_listen_config_t config;
} uart_listen_payload_t;

// OneWire search payload
typedef struct {
    uint8_t pin;
} onewire_search_payload_t;

// OneWire read-temperature payload. `has_rom` false means Skip ROM, which is
// only valid when a single sensor sits on the bus.
typedef struct {
    uint8_t pin;
    bool has_rom;
    uint8_t rom[ONEWIRE_ROM_LEN];
} onewire_read_temp_payload_t;

// DHT model selector, kept numeric so the payload stays trivially copyable.
typedef enum {
    DHT_MODEL_DHT11 = 0,
    DHT_MODEL_DHT22 = 1
} dht_model_t;

// DHT read payload
typedef struct {
    uint8_t pin;
    uint8_t model;  // dht_model_t
} dht_read_payload_t;

// Counter read payload
typedef struct {
    uint8_t pin;
    bool reset;
} counter_read_payload_t;

// Display update payload (framebuffer data in shared buffer)
typedef struct {
    uint8_t bus;
    uint8_t address;
    uint8_t width;
    uint8_t height;
    uint8_t controller;  // 0 = ssd1306, 1 = sh1106
    uint8_t col_offset;  // RAM column offset (non-zero for e.g. 0.42" 72x40 SSD1306)
    uint8_t page_offset; // RAM page offset (usually 0)
    bool init;
} display_update_payload_t;

// Addressable LED configuration payload
typedef struct {
    uint8_t pin;
    uint16_t num_leds;
} led_strip_configure_payload_t;

// Addressable LED pixel payload: num_pixels * 3 bytes (R,G,B per pixel)
typedef struct {
    uint8_t data[MAX_LED_STRIP_PIXELS * 3];
    size_t data_len;
} led_strip_update_payload_t;

// The server has a batch of offline readings
typedef struct {
    uint32_t batch;
    uint32_t unix_s;
} offline_answer_payload_t;

// Union of all payloads
typedef union {
    gpio_payload_t gpio;
    input_payload_t input;
    pwm_payload_t pwm;
    i2c_configure_payload_t i2c_configure;
    i2c_scan_payload_t i2c_scan;
    i2c_write_payload_t i2c_write;
    i2c_read_payload_t i2c_read;
    watchdog_configure_payload_t watchdog_configure;
    failsafe_config_t failsafe;
    local_rules_config_t rules;
    offline_config_t offline;
    offline_answer_payload_t offline_answer;
    spi_configure_payload_t spi_configure;
    spi_data_payload_t spi_data;
    spi_read_payload_t spi_read;
    uart_configure_payload_t uart_configure;
    uart_write_payload_t uart_write;
    uart_read_payload_t uart_read;
    uart_listen_payload_t uart_listen;
    onewire_search_payload_t onewire_search;
    onewire_read_temp_payload_t onewire_read_temp;
    dht_read_payload_t dht_read;
    pulse_counter_config_t counter_configure;
    counter_read_payload_t counter_read;
    uint32_t deep_sleep_seconds;
    display_update_payload_t display;
    led_strip_configure_payload_t led_strip_configure;
    led_strip_update_payload_t led_strip_update;
} command_payload_t;

// Worker command structure
typedef struct {
    command_type_t type;
    uint32_t sequence_id;
    char message_id[MAX_MESSAGE_ID_LEN];
    command_payload_t payload;
} worker_command_t;

#endif // COMMAND_QUEUE_H
