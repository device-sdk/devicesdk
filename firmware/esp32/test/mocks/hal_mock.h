#ifndef HAL_MOCK_H
#define HAL_MOCK_H

#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>

#include "hal.h"  // for dht_read_status_t

// Maximum tracked calls
#define MAX_MOCK_CALLS 128
#define MAX_MOCK_WRITE_DATA 256

// I2C write call record
typedef struct {
    uint8_t bus;
    uint8_t address;
    uint8_t data[MAX_MOCK_WRITE_DATA];
    size_t data_len;
} mock_i2c_write_call_t;

// I2C read call record
typedef struct {
    uint8_t bus;
    uint8_t address;
    size_t len;
    int reg;
} mock_i2c_read_call_t;

// I2C configure call record
typedef struct {
    uint8_t bus;
    uint8_t sda_pin;
    uint8_t scl_pin;
    uint32_t frequency;
} mock_i2c_configure_call_t;

// OneWire read call record
typedef struct {
    uint8_t pin;
    bool has_rom;
    uint8_t rom[8];
} mock_onewire_read_call_t;

// DHT read call record
typedef struct {
    uint8_t pin;
    uint8_t model;
} mock_dht_read_call_t;

// GPIO set call record
typedef struct {
    uint8_t pin;
    int state;  // 0=low, 1=high
} mock_gpio_set_call_t;

// GPIO configure input call record
typedef struct {
    uint8_t pin;
    int pull;
} mock_gpio_configure_input_call_t;

// PWM set call record
typedef struct {
    uint8_t pin;
    uint32_t frequency;
    float duty_cycle;
} mock_pwm_set_call_t;

// Addressable LED configure call record
typedef struct {
    uint8_t pin;
    uint16_t num_leds;
} mock_led_strip_configure_call_t;

// Addressable LED update call record
typedef struct {
    size_t num_pixels;
    size_t data_len;
    uint8_t data[MAX_MOCK_WRITE_DATA];
} mock_led_strip_update_call_t;

// Mock state
typedef struct {
    // GPIO set tracking
    mock_gpio_set_call_t gpio_set_calls[MAX_MOCK_CALLS];
    int gpio_set_call_count;

    // GPIO configure input tracking
    mock_gpio_configure_input_call_t gpio_configure_input_calls[MAX_MOCK_CALLS];
    int gpio_configure_input_call_count;

    // GPIO digital read return values
    bool gpio_digital_return;
    uint16_t gpio_analog_return;

    // PWM tracking
    mock_pwm_set_call_t pwm_set_calls[MAX_MOCK_CALLS];
    int pwm_set_call_count;
    bool pwm_set_return;

    // Pins the mock reports as reserved (flash/console). 0xff = none.
    uint8_t gpio_reserved_pin;

    // Addressable LED (WS2812) tracking
    mock_led_strip_configure_call_t led_strip_configure_calls[MAX_MOCK_CALLS];
    int led_strip_configure_call_count;
    mock_led_strip_update_call_t led_strip_update_calls[MAX_MOCK_CALLS];
    int led_strip_update_call_count;
    bool led_strip_configure_return;
    bool led_strip_update_return;

    // I2C configure tracking
    mock_i2c_configure_call_t i2c_configure_calls[MAX_MOCK_CALLS];
    int i2c_configure_call_count;

    // I2C write tracking
    mock_i2c_write_call_t i2c_write_calls[MAX_MOCK_CALLS];
    int i2c_write_call_count;

    // I2C read tracking
    mock_i2c_read_call_t i2c_read_calls[MAX_MOCK_CALLS];
    int i2c_read_call_count;

    // I2C scan tracking
    uint8_t i2c_scan_calls[MAX_MOCK_CALLS];
    int i2c_scan_call_count;

    // Return values
    bool i2c_configure_return;
    bool i2c_write_return;
    int i2c_read_return;
    uint8_t i2c_read_data[MAX_MOCK_WRITE_DATA];
    size_t i2c_read_data_len;
    uint8_t i2c_scan_addresses[128];
    uint8_t i2c_scan_address_count;

    // OneWire / DHT tracking
    uint8_t onewire_search_calls[MAX_MOCK_CALLS];
    int onewire_search_call_count;
    mock_onewire_read_call_t onewire_read_calls[MAX_MOCK_CALLS];
    int onewire_read_call_count;
    mock_dht_read_call_t dht_read_calls[MAX_MOCK_CALLS];
    int dht_read_call_count;

    // Return values for the sensor HALs
    int onewire_search_return;  // -1 for a bus error, or the ROM count
    uint8_t onewire_search_roms[8][8];
    bool onewire_read_return;
    float onewire_read_celsius;
    dht_read_status_t dht_read_return;
    float dht_celsius;
    float dht_humidity_pct;

    // Counters
    pulse_counter_config_t counter_config;
    int counter_configure_call_count;
    const char *counter_error;  // NULL when configuring works
    bool counter_reset;
    bool counter_read_return;
    int32_t counter_count;
    uint32_t counter_elapsed_ms;

    // Reboot tracking
    bool reboot_called;
} hal_mock_state_t;

#ifdef __cplusplus
extern "C" {
#endif

extern hal_mock_state_t g_hal_mock;

void hal_mock_reset(void);

#ifdef __cplusplus
}
#endif

#endif // HAL_MOCK_H
