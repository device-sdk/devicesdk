#include "hal.h"
#include "hal_mock.h"
#include <string.h>

hal_mock_state_t g_hal_mock;

void hal_mock_reset(void) {
    memset(&g_hal_mock, 0, sizeof(g_hal_mock));
    g_hal_mock.i2c_configure_return = true;
    g_hal_mock.i2c_write_return = true;
    g_hal_mock.i2c_read_return = 0;
    g_hal_mock.onewire_search_return = 0;
    g_hal_mock.onewire_read_return = true;
    g_hal_mock.onewire_read_celsius = 21.5f;
    g_hal_mock.dht_read_return = DHT_READ_OK;
    g_hal_mock.dht_celsius = 21.5f;
    g_hal_mock.dht_humidity_pct = 45.0f;
    g_hal_mock.led_strip_configure_return = true;
    g_hal_mock.led_strip_update_return = true;
    g_hal_mock.pwm_set_return = true;
    g_hal_mock.gpio_reserved_pin = 0xff;
}

void devicesdk_hal_init(void) {
    // No-op in tests
}

void devicesdk_hal_reboot(void) {
    g_hal_mock.reboot_called = true;
}

void devicesdk_hal_blink_led(int count) {
    (void)count;
}

bool devicesdk_hal_gpio_is_reserved(uint8_t pin) {
    return pin == g_hal_mock.gpio_reserved_pin;
}

void devicesdk_hal_set_gpio(uint8_t pin, gpio_state_t state) {
    if (g_hal_mock.gpio_set_call_count < MAX_MOCK_CALLS) {
        int idx = g_hal_mock.gpio_set_call_count++;
        g_hal_mock.gpio_set_calls[idx].pin = pin;
        g_hal_mock.gpio_set_calls[idx].state = (state == GPIO_STATE_HIGH) ? 1 : 0;
    }
}

bool devicesdk_hal_get_gpio_digital(uint8_t pin) {
    (void)pin;
    return g_hal_mock.gpio_digital_return;
}

uint16_t devicesdk_hal_get_gpio_analog(uint8_t pin) {
    (void)pin;
    return g_hal_mock.gpio_analog_return;
}

void devicesdk_hal_configure_gpio_input(uint8_t pin, gpio_pull_t pull) {
    if (g_hal_mock.gpio_configure_input_call_count < MAX_MOCK_CALLS) {
        int idx = g_hal_mock.gpio_configure_input_call_count++;
        g_hal_mock.gpio_configure_input_calls[idx].pin = pin;
        g_hal_mock.gpio_configure_input_calls[idx].pull = (int)pull;
    }
}

bool devicesdk_hal_set_pwm(uint8_t pin, uint32_t frequency, float duty_cycle) {
    if (g_hal_mock.pwm_set_call_count < MAX_MOCK_CALLS) {
        int idx = g_hal_mock.pwm_set_call_count++;
        g_hal_mock.pwm_set_calls[idx].pin = pin;
        g_hal_mock.pwm_set_calls[idx].frequency = frequency;
        g_hal_mock.pwm_set_calls[idx].duty_cycle = duty_cycle;
    }
    return g_hal_mock.pwm_set_return;
}

bool devicesdk_hal_led_strip_configure(uint8_t pin, uint16_t num_leds) {
    if (g_hal_mock.led_strip_configure_call_count < MAX_MOCK_CALLS) {
        int idx = g_hal_mock.led_strip_configure_call_count++;
        g_hal_mock.led_strip_configure_calls[idx].pin = pin;
        g_hal_mock.led_strip_configure_calls[idx].num_leds = num_leds;
    }
    return g_hal_mock.led_strip_configure_return;
}

bool devicesdk_hal_led_strip_update(const uint8_t *rgb, size_t num_pixels) {
    if (g_hal_mock.led_strip_update_call_count < MAX_MOCK_CALLS) {
        int idx = g_hal_mock.led_strip_update_call_count++;
        g_hal_mock.led_strip_update_calls[idx].num_pixels = num_pixels;
        g_hal_mock.led_strip_update_calls[idx].data_len = num_pixels * 3;
        size_t copy_len = num_pixels * 3;
        if (copy_len > MAX_MOCK_WRITE_DATA) copy_len = MAX_MOCK_WRITE_DATA;
        if (rgb) memcpy(g_hal_mock.led_strip_update_calls[idx].data, rgb, copy_len);
    }
    return g_hal_mock.led_strip_update_return;
}

bool devicesdk_hal_i2c_configure(uint8_t bus, uint8_t sda_pin, uint8_t scl_pin, uint32_t frequency) {
    if (g_hal_mock.i2c_configure_call_count < MAX_MOCK_CALLS) {
        int idx = g_hal_mock.i2c_configure_call_count++;
        g_hal_mock.i2c_configure_calls[idx].bus = bus;
        g_hal_mock.i2c_configure_calls[idx].sda_pin = sda_pin;
        g_hal_mock.i2c_configure_calls[idx].scl_pin = scl_pin;
        g_hal_mock.i2c_configure_calls[idx].frequency = frequency;
    }
    return g_hal_mock.i2c_configure_return;
}

i2c_scan_result_t devicesdk_hal_i2c_scan(uint8_t bus) {
    if (g_hal_mock.i2c_scan_call_count < MAX_MOCK_CALLS) {
        g_hal_mock.i2c_scan_calls[g_hal_mock.i2c_scan_call_count++] = bus;
    }

    i2c_scan_result_t result;
    memset(&result, 0, sizeof(result));
    result.count = g_hal_mock.i2c_scan_address_count;
    memcpy(result.addresses, g_hal_mock.i2c_scan_addresses, result.count);
    return result;
}

bool devicesdk_hal_i2c_write(uint8_t bus, uint8_t address, const uint8_t *data, size_t len) {
    if (g_hal_mock.i2c_write_call_count < MAX_MOCK_CALLS) {
        int idx = g_hal_mock.i2c_write_call_count++;
        g_hal_mock.i2c_write_calls[idx].bus = bus;
        g_hal_mock.i2c_write_calls[idx].address = address;
        size_t copy_len = (len < MAX_MOCK_WRITE_DATA) ? len : MAX_MOCK_WRITE_DATA;
        memcpy(g_hal_mock.i2c_write_calls[idx].data, data, copy_len);
        g_hal_mock.i2c_write_calls[idx].data_len = len;
    }
    return g_hal_mock.i2c_write_return;
}

int devicesdk_hal_i2c_read(uint8_t bus, uint8_t address, uint8_t *buffer, size_t len, int reg) {
    if (g_hal_mock.i2c_read_call_count < MAX_MOCK_CALLS) {
        int idx = g_hal_mock.i2c_read_call_count++;
        g_hal_mock.i2c_read_calls[idx].bus = bus;
        g_hal_mock.i2c_read_calls[idx].address = address;
        g_hal_mock.i2c_read_calls[idx].len = len;
        g_hal_mock.i2c_read_calls[idx].reg = reg;
    }

    if (g_hal_mock.i2c_read_return < 0) {
        return g_hal_mock.i2c_read_return;
    }

    size_t bytes_to_copy = (len < g_hal_mock.i2c_read_data_len) ? len : g_hal_mock.i2c_read_data_len;
    if (bytes_to_copy > 0) {
        memcpy(buffer, g_hal_mock.i2c_read_data, bytes_to_copy);
    }
    return g_hal_mock.i2c_read_return > 0 ? g_hal_mock.i2c_read_return : (int)bytes_to_copy;
}

float devicesdk_hal_get_temperature(void) {
    return 25.0f;
}

bool devicesdk_hal_watchdog_configure(uint32_t timeout_ms, bool enable) {
    (void)timeout_ms;
    (void)enable;
    return true;
}

void devicesdk_hal_watchdog_feed(void) {
}

bool devicesdk_hal_spi_configure(uint8_t bus, uint8_t clk_pin, uint8_t mosi_pin, uint8_t miso_pin, uint8_t cs_pin, uint32_t frequency, uint8_t mode) {
    (void)bus; (void)clk_pin; (void)mosi_pin; (void)miso_pin; (void)cs_pin; (void)frequency; (void)mode;
    return true;
}

spi_transfer_result_t devicesdk_hal_spi_transfer(uint8_t bus, const uint8_t *data, size_t len) {
    spi_transfer_result_t result;
    memset(&result, 0, sizeof(result));
    result.bus = bus;
    if (len > sizeof(result.data)) len = sizeof(result.data);
    for (size_t i = 0; i < len; i++) result.data[i] = data ? data[i] : 0;
    result.len = len;
    return result;
}

bool devicesdk_hal_spi_write(uint8_t bus, const uint8_t *data, size_t len) {
    (void)bus; (void)data; (void)len;
    return true;
}

spi_transfer_result_t devicesdk_hal_spi_read(uint8_t bus, size_t len) {
    spi_transfer_result_t result;
    memset(&result, 0, sizeof(result));
    result.bus = bus;
    if (len > sizeof(result.data)) len = sizeof(result.data);
    result.len = len;
    return result;
}

bool devicesdk_hal_uart_configure(uint8_t port, uint8_t tx_pin, uint8_t rx_pin, uint32_t baud_rate, uint8_t data_bits, uint8_t stop_bits, uint8_t parity) {
    (void)port; (void)tx_pin; (void)rx_pin; (void)baud_rate; (void)data_bits; (void)stop_bits; (void)parity;
    return true;
}

bool devicesdk_hal_uart_write(uint8_t port, const uint8_t *data, size_t len) {
    (void)port; (void)data; (void)len;
    return true;
}

uart_read_result_t devicesdk_hal_uart_read(uint8_t port, size_t bytes_to_read, uint32_t timeout_ms) {
    (void)bytes_to_read; (void)timeout_ms;
    uart_read_result_t result;
    memset(&result, 0, sizeof(result));
    result.port = port;
    return result;
}

int devicesdk_hal_onewire_search(uint8_t pin, uint8_t roms[][8], int max_roms) {
    if (g_hal_mock.onewire_search_call_count < MAX_MOCK_CALLS) {
        g_hal_mock.onewire_search_calls[g_hal_mock.onewire_search_call_count++] = pin;
    }
    if (g_hal_mock.onewire_search_return < 0) return -1;

    int count = g_hal_mock.onewire_search_return;
    if (count > max_roms) count = max_roms;
    if (count > 8) count = 8;
    for (int i = 0; i < count; i++) {
        memcpy(roms[i], g_hal_mock.onewire_search_roms[i], 8);
    }
    return count;
}

bool devicesdk_hal_onewire_read_temp(uint8_t pin, const uint8_t *rom, float *celsius) {
    if (g_hal_mock.onewire_read_call_count < MAX_MOCK_CALLS) {
        int idx = g_hal_mock.onewire_read_call_count++;
        g_hal_mock.onewire_read_calls[idx].pin = pin;
        g_hal_mock.onewire_read_calls[idx].has_rom = (rom != NULL);
        if (rom) memcpy(g_hal_mock.onewire_read_calls[idx].rom, rom, 8);
    }

    if (!g_hal_mock.onewire_read_return) return false;
    *celsius = g_hal_mock.onewire_read_celsius;
    return true;
}

dht_read_status_t devicesdk_hal_dht_read(uint8_t pin, uint8_t model, float *celsius, float *humidity_pct) {
    if (g_hal_mock.dht_read_call_count < MAX_MOCK_CALLS) {
        int idx = g_hal_mock.dht_read_call_count++;
        g_hal_mock.dht_read_calls[idx].pin = pin;
        g_hal_mock.dht_read_calls[idx].model = model;
    }

    if (g_hal_mock.dht_read_return != DHT_READ_OK) {
        return g_hal_mock.dht_read_return;
    }
    *celsius = g_hal_mock.dht_celsius;
    *humidity_pct = g_hal_mock.dht_humidity_pct;
    return DHT_READ_OK;
}

bool devicesdk_hal_counter_configure(const pulse_counter_config_t *config, const char **error) {
    g_hal_mock.counter_configure_call_count++;
    g_hal_mock.counter_config = *config;
    if (g_hal_mock.counter_error) *error = g_hal_mock.counter_error;
    return g_hal_mock.counter_error == NULL;
}

bool devicesdk_hal_counter_read(uint8_t pin, bool reset, int32_t *count, uint32_t *elapsed_ms) {
    (void)pin;
    g_hal_mock.counter_reset = reset;
    *count = g_hal_mock.counter_count;
    *elapsed_ms = g_hal_mock.counter_elapsed_ms;
    return g_hal_mock.counter_read_return;
}
