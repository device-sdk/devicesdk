#ifndef RESPONSE_QUEUE_H
#define RESPONSE_QUEUE_H

#include "command_queue.h"
#include <stdint.h>
#include <stddef.h>

// Maximum sizes for response data
#define MAX_RESPONSE_DATA_LEN 256
#define MAX_ERROR_MSG_LEN 128
#define MAX_I2C_SCAN_RESULTS 128
#define MAX_I2C_READ_DATA 256
#define MAX_SPI_RESPONSE_DATA 256
#define MAX_UART_RESPONSE_DATA 256

// Response status
typedef enum {
    RESPONSE_SUCCESS,
    RESPONSE_ERROR
} response_status_t;

// GPIO response data
typedef struct {
    uint8_t pin;
    bool digital_value;
    uint16_t analog_value;
    const char* mode;  // "digital" or "analog"
} gpio_response_data_t;

// I2C scan response data
typedef struct {
    uint8_t bus;
    uint8_t addresses[MAX_I2C_SCAN_RESULTS];
    uint8_t count;
} i2c_scan_response_data_t;

// I2C read response data
typedef struct {
    uint8_t bus;
    uint8_t address;
    uint8_t data[MAX_I2C_READ_DATA];
    size_t data_len;
} i2c_read_response_data_t;

// I2C configure response data
typedef struct {
    uint8_t bus;
    uint8_t sda_pin;
    uint8_t scl_pin;
    uint32_t frequency;
} i2c_configure_response_data_t;

// Temperature response data
typedef struct {
    float celsius;
} temperature_response_data_t;

// SPI transfer/read response data
typedef struct {
    uint8_t bus;
    uint8_t data[MAX_SPI_RESPONSE_DATA];
    size_t data_len;
} spi_response_data_t;

// UART read response data
typedef struct {
    uint8_t port;
    uint8_t data[MAX_UART_RESPONSE_DATA];
    size_t data_len;
} uart_read_response_data_t;

// OneWire search response data
typedef struct {
    uint8_t pin;
    uint8_t count;
    uint8_t roms[MAX_ONEWIRE_ROMS][ONEWIRE_ROM_LEN];
} onewire_search_response_data_t;

// OneWire temperature response data. `has_rom` false means the read used
// Skip ROM, and the JSON frame reports an empty rom string.
typedef struct {
    uint8_t pin;
    bool has_rom;
    uint8_t rom[ONEWIRE_ROM_LEN];
    float celsius;
} onewire_temp_response_data_t;

// DHT read response data
typedef struct {
    uint8_t pin;
    float celsius;
    float humidity_pct;
} dht_response_data_t;

// Counter read response data
typedef struct {
    uint8_t pin;
    int32_t count;
    uint32_t elapsed_ms;
} counter_response_data_t;

// Display update response data
typedef struct {
    uint8_t width;
    uint8_t height;
    const char* controller;
    size_t segments_count;
    size_t bytes_written;
} display_update_response_data_t;

// Union of all response data types
typedef union {
    gpio_response_data_t gpio;
    i2c_scan_response_data_t i2c_scan;
    i2c_read_response_data_t i2c_read;
    i2c_configure_response_data_t i2c_configure;
    temperature_response_data_t temperature;
    onewire_search_response_data_t onewire_search;
    onewire_temp_response_data_t onewire_temp;
    dht_response_data_t dht;
    counter_response_data_t counter;
    uint32_t deep_sleep_seconds;
    spi_response_data_t spi;
    uart_read_response_data_t uart_read;
    display_update_response_data_t display;
} response_data_t;

// Worker response structure
typedef struct {
    uint32_t sequence_id;
    char message_id[MAX_MESSAGE_ID_LEN];
    response_status_t status;
    command_type_t original_cmd;
    char error_msg[MAX_ERROR_MSG_LEN];
    response_data_t data;
} worker_response_t;

// Something happened on a watched input, or a local rule set an output
typedef struct {
    uint8_t pin;
    uint8_t event;  // One input_event_t
    uint8_t rule;
} gpio_notification_t;

#endif // RESPONSE_QUEUE_H
