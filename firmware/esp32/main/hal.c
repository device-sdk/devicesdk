#include "hal.h"
#include "command_queue.h"

#ifdef UNIT_TEST

// Stubs — replaced by mock in tests
void devicesdk_hal_init(void) {}
void devicesdk_hal_reboot(void) {}
void devicesdk_hal_blink_led(int count) { (void)count; }
bool devicesdk_hal_led_strip_configure(uint8_t pin, uint16_t num_leds) { (void)pin; (void)num_leds; return false; }
bool devicesdk_hal_led_strip_update(const uint8_t *rgb, size_t num_pixels) { (void)rgb; (void)num_pixels; return false; }
bool devicesdk_hal_gpio_is_reserved(uint8_t pin) { (void)pin; return false; }
void devicesdk_hal_mark_command_reboot(void) {}
bool devicesdk_hal_consume_command_reboot(void) { return false; }
void devicesdk_hal_set_gpio(uint8_t pin, gpio_state_t state) { (void)pin; (void)state; }
bool devicesdk_hal_get_gpio_digital(uint8_t pin) { (void)pin; return false; }
uint16_t devicesdk_hal_get_gpio_analog(uint8_t pin) { (void)pin; return 0; }
void devicesdk_hal_configure_gpio_input(uint8_t pin, gpio_pull_t pull) { (void)pin; (void)pull; }
bool devicesdk_hal_set_pwm(uint8_t pin, uint32_t frequency, float duty_cycle) { (void)pin; (void)frequency; (void)duty_cycle; return true; }
bool devicesdk_hal_i2c_configure(uint8_t bus, uint8_t sda_pin, uint8_t scl_pin, uint32_t frequency) { (void)bus; (void)sda_pin; (void)scl_pin; (void)frequency; return true; }
i2c_scan_result_t devicesdk_hal_i2c_scan(uint8_t bus) { (void)bus; i2c_scan_result_t r = {0}; return r; }
bool devicesdk_hal_i2c_probe(uint8_t bus, uint8_t address) { (void)bus; (void)address; return false; }
bool devicesdk_hal_i2c_write(uint8_t bus, uint8_t address, const uint8_t *data, size_t len) { (void)bus; (void)address; (void)data; (void)len; return true; }
int devicesdk_hal_i2c_read(uint8_t bus, uint8_t address, uint8_t *buffer, size_t len, int reg) { (void)bus; (void)address; (void)buffer; (void)len; (void)reg; return 0; }
float devicesdk_hal_get_temperature(void) { return 25.0f; }
bool devicesdk_hal_watchdog_configure(uint32_t timeout_ms, bool enable) { (void)timeout_ms; (void)enable; return true; }
void devicesdk_hal_watchdog_feed(void) {}
bool devicesdk_hal_spi_configure(uint8_t bus, uint8_t clk_pin, uint8_t mosi_pin, uint8_t miso_pin, uint8_t cs_pin, uint32_t frequency, uint8_t mode) { (void)bus; (void)clk_pin; (void)mosi_pin; (void)miso_pin; (void)cs_pin; (void)frequency; (void)mode; return true; }
spi_transfer_result_t devicesdk_hal_spi_transfer(uint8_t bus, const uint8_t *data, size_t len) { (void)bus; (void)data; (void)len; spi_transfer_result_t r = {0}; return r; }
bool devicesdk_hal_spi_write(uint8_t bus, const uint8_t *data, size_t len) { (void)bus; (void)data; (void)len; return true; }
spi_transfer_result_t devicesdk_hal_spi_read(uint8_t bus, size_t len) { (void)bus; (void)len; spi_transfer_result_t r = {0}; return r; }
bool devicesdk_hal_uart_configure(uint8_t port, uint8_t tx_pin, uint8_t rx_pin, uint32_t baud_rate, uint8_t data_bits, uint8_t stop_bits, uint8_t parity) { (void)port; (void)tx_pin; (void)rx_pin; (void)baud_rate; (void)data_bits; (void)stop_bits; (void)parity; return true; }
bool devicesdk_hal_uart_write(uint8_t port, const uint8_t *data, size_t len) { (void)port; (void)data; (void)len; return true; }
uart_read_result_t devicesdk_hal_uart_read(uint8_t port, size_t bytes_to_read, uint32_t timeout_ms) { (void)port; (void)bytes_to_read; (void)timeout_ms; uart_read_result_t r = {0}; return r; }

#else

#include "driver/gpio.h"
#include "driver/ledc.h"
#include "esp_adc/adc_oneshot.h"
#include "driver/i2c_master.h"
#include "soc/soc_caps.h"
#if SOC_TEMP_SENSOR_SUPPORTED
#include "driver/temperature_sensor.h"
#endif
#include "driver/spi_master.h"
#include "driver/uart.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "esp_task_wdt.h"
#include "esp_system.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "soc/spi_pins.h"
#include "soc/uart_channel.h"
#ifdef CONFIG_DEVICESDK_LED_IS_ADDRESSABLE
#include "led_strip.h"
#if SOC_RMT_SUPPORTED
#include "led_strip_rmt.h"
#else
#include "led_strip_spi.h"
#endif
#endif

static const char *TAG = "HAL";

#define ONBOARD_LED_PIN CONFIG_DEVICESDK_LED_PIN

// Pins wired to the SPI flash (and PSRAM, when enabled) are owned by the MSPI
// controller; driving one would corrupt the bus at runtime and crash the chip.
static bool pin_is_flash_pin(uint8_t pin) {
    if (pin == MSPI_IOMUX_PIN_NUM_CS0
        || pin == MSPI_IOMUX_PIN_NUM_CLK
        || pin == MSPI_IOMUX_PIN_NUM_MOSI
        || pin == MSPI_IOMUX_PIN_NUM_MISO
        || pin == MSPI_IOMUX_PIN_NUM_WP
        || pin == MSPI_IOMUX_PIN_NUM_HD) {
        return true;
    }
#if defined(CONFIG_IDF_TARGET_ESP32S3)
    // The chip select of the PSRAM that most boards have. This firmware does not
    // use it, but a low level would connect it to the bus of the flash.
    if (pin == MSPI_IOMUX_PIN_NUM_CS1) return true;
#endif
#if CONFIG_SPIRAM
    // CS1 is only wired to a chip (PSRAM) when PSRAM is enabled. On the
    // classic ESP32-WROVER the PSRAM takes GPIO16 (CS) and GPIO17 (CLK)
    // instead of the MSPI macros the newer targets expose; reserving CS1
    // unconditionally would block a free pin on PSRAM-less C3/C61 boards.
#if defined(CONFIG_IDF_TARGET_ESP32)
    if (pin == 16 || pin == 17) return true;
#endif
#ifdef MSPI_IOMUX_PIN_NUM_CS1
    if (pin == MSPI_IOMUX_PIN_NUM_CS1) return true;
#endif
#endif
    return false;
}

bool devicesdk_hal_gpio_is_reserved(uint8_t pin) {
    if (pin >= GPIO_NUM_MAX) return true;
    if (pin_is_flash_pin(pin)) return true;
    // UART0 is the firmware console *and* the only recovery path when a bad
    // image breaks Wi-Fi or the native USB. Reserve its default pins on every
    // target; note this also blocks GPIO20/21 on the ESP32-C3, which is
    // intentional. -1 (USB-only targets) never matches.
    if ((int)pin == UART_NUM_0_TXD_DIRECT_GPIO_NUM) return true;
    if ((int)pin == UART_NUM_0_RXD_DIRECT_GPIO_NUM) return true;
    return false;
}

#ifdef CONFIG_DEVICESDK_LED_IS_ADDRESSABLE
static led_strip_handle_t led_strip_handle = NULL;
static bool led_strip_is_on = false;
static uint8_t led_strip_pin = 0;
static uint16_t led_strip_num_leds = 0;
// blink_led() runs on the boot/Wi-Fi and WebSocket event tasks while
// configure/update/set_gpio run on the worker task. Every access to the handle
// and its pin/length goes through this mutex so a reconfigure can never free it
// mid-refresh.
static SemaphoreHandle_t led_strip_mutex = NULL;

static bool led_strip_lock(void) {
    if (!led_strip_mutex) return false;
    return xSemaphoreTake(led_strip_mutex, portMAX_DELAY) == pdTRUE;
}

static void led_strip_unlock(void) {
    if (led_strip_mutex) xSemaphoreGive(led_strip_mutex);
}

// Same criteria as the GPIO/PWM paths: reject numbers above the target's GPIO
// count and let the target mask reject pads that cannot output (the classic
// ESP32 input-only GPIO 34..39). This is GPIO_IS_VALID_OUTPUT_GPIO written
// directly because the macro's `>= 0` test warns for a uint8_t argument; the
// range check still has to come first so the shift is in bounds.
static bool led_strip_pin_is_valid(uint8_t pin) {
    if (pin >= GPIO_NUM_MAX) return false;
    if (((1ULL << pin) & SOC_GPIO_VALID_OUTPUT_GPIO_MASK) == 0) return false;
    if (pin_is_flash_pin(pin)) return false;
    return true;
}

// Creates (or recreates) the strip handle. On chips without RMT (ESP32-C61)
// the led_strip SPI backend is used; it owns SPI2_HOST and MOSI only.
static bool led_strip_create(uint8_t pin, uint16_t num_leds) {
    led_strip_config_t strip_config = {
        .strip_gpio_num = pin,
        .max_leds = num_leds,
        .led_model = LED_MODEL_WS2812,
        .color_component_format = LED_STRIP_COLOR_COMPONENT_FMT_GRB,
    };
#if SOC_RMT_SUPPORTED
    led_strip_rmt_config_t rmt_config = {
        .clk_src = RMT_CLK_SRC_DEFAULT,
        .resolution_hz = 10 * 1000 * 1000,
    };
    esp_err_t err = led_strip_new_rmt_device(&strip_config, &rmt_config, &led_strip_handle);
#else
    led_strip_spi_config_t spi_config = {
        .clk_src = SPI_CLK_SRC_DEFAULT,
        .spi_bus = SPI2_HOST,
        .flags.with_dma = true,
    };
    esp_err_t err = led_strip_new_spi_device(&strip_config, &spi_config, &led_strip_handle);
#endif
    if (err != ESP_OK) {
        led_strip_handle = NULL;
        led_strip_num_leds = 0;
        ESP_LOGE(TAG, "led_strip init failed on GPIO %d (%s)", pin, esp_err_to_name(err));
        return false;
    }
    led_strip_pin = pin;
    led_strip_num_leds = num_leds;
    return true;
}

static void led_strip_destroy(void) {
    if (led_strip_handle) {
        led_strip_del(led_strip_handle);
        led_strip_handle = NULL;
    }
    led_strip_num_leds = 0;
}
#endif

// Track pins configured as inputs
static uint64_t gpio_input_configured_mask = 0;
// Pins the firmware drives as outputs (GPIO or PWM). get_pin_state must not
// reconfigure those as inputs: reading a pin you drive used to disable its
// output, and reading a PWM pin silently killed the PWM.
static uint64_t gpio_output_configured_mask = 0;
// Pins connected to PWM now. Any other use of the pin disconnects it.
static uint64_t gpio_pwm_mask = 0;

// ADC
static adc_oneshot_unit_handle_t adc1_handle = NULL;
static bool adc_channels_configured[10] = {false};  // ADC1 channels 0-9

// PWM (LEDC)
// All timers share one clock. With LEDC_AUTO_CLK the first one chooses it, and
// the frequencies that it cannot reach are refused from then on.
#if SOC_LEDC_SUPPORT_APB_CLOCK
#define LEDC_CLOCK LEDC_USE_APB_CLK
#else
#define LEDC_CLOCK LEDC_USE_PLL_DIV_CLK
#endif
#define LEDC_CLOCK_HZ 80000000u
static int ledc_channel_map[GPIO_NUM_MAX];
static int ledc_next_channel = 0;
// Channels with the same frequency share a timer, so a servo at 50 Hz and an LED
// at 1 kHz work together. 0 means that the timer is free.
static uint32_t ledc_timer_frequency[LEDC_TIMER_MAX];
static ledc_timer_t ledc_channel_timer[LEDC_CHANNEL_MAX];
static bool ledc_channel_map_initialized = false;

// I2C
static i2c_master_bus_handle_t i2c_bus_handles[2] = {NULL, NULL};
static uint32_t i2c_bus_frequency[2] = {100000, 100000};
// The boot display (WS task) and the worker both reach the I2C bus; the device
// cache below is not reentrant, so every entry point serialises on this mutex.
// A reconfigure frees handles the other task may be using.
static SemaphoreHandle_t i2c_mutex = NULL;

static bool i2c_lock(void) {
    if (!i2c_mutex) return false;
    return xSemaphoreTake(i2c_mutex, portMAX_DELAY) == pdTRUE;
}

static void i2c_unlock(void) {
    if (i2c_mutex) xSemaphoreGive(i2c_mutex);
}

// Cache I2C device handles per bus+address
#define MAX_I2C_DEVICES_PER_BUS 16
typedef struct {
    uint8_t address;
    i2c_master_dev_handle_t handle;
} i2c_device_cache_entry_t;

static i2c_device_cache_entry_t i2c_device_cache[2][MAX_I2C_DEVICES_PER_BUS];
static int i2c_device_cache_count[2] = {0, 0};

// Temperature sensor
#if SOC_TEMP_SENSOR_SUPPORTED
static temperature_sensor_handle_t temp_sensor_handle = NULL;
#endif

// Watchdog
static bool wdt_subscribed = false;

// SPI
static spi_device_handle_t spi_device_handles[2] = {NULL, NULL};
static bool spi_bus_initialized[2] = {false, false};

// UART
static bool uart_port_initialized[3] = {false, false, false};

static i2c_master_dev_handle_t get_or_create_i2c_device(uint8_t bus, uint8_t address) {
    if (bus > 1 || !i2c_bus_handles[bus]) return NULL;

    // Look up in cache
    for (int i = 0; i < i2c_device_cache_count[bus]; i++) {
        if (i2c_device_cache[bus][i].address == address) {
            return i2c_device_cache[bus][i].handle;
        }
    }

    // Create new device handle
    if (i2c_device_cache_count[bus] >= MAX_I2C_DEVICES_PER_BUS) {
        ESP_LOGE(TAG, "I2C device cache full for bus %d", bus);
        return NULL;
    }

    i2c_device_config_t dev_cfg = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = address,
        .scl_speed_hz = i2c_bus_frequency[bus],
    };

    i2c_master_dev_handle_t dev_handle;
    esp_err_t ret = i2c_master_bus_add_device(i2c_bus_handles[bus], &dev_cfg, &dev_handle);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "Failed to add I2C device 0x%02X on bus %d: %s", address, bus, esp_err_to_name(ret));
        return NULL;
    }

    int idx = i2c_device_cache_count[bus]++;
    i2c_device_cache[bus][idx].address = address;
    i2c_device_cache[bus][idx].handle = dev_handle;
    return dev_handle;
}

void devicesdk_hal_init(void) {
    if (!i2c_mutex) {
        i2c_mutex = xSemaphoreCreateMutex();
        if (!i2c_mutex) {
            ESP_LOGE(TAG, "Failed to create the I2C mutex");
        }
    }
    if (!ledc_channel_map_initialized) {
        for (int i = 0; i < GPIO_NUM_MAX; i++) {
            ledc_channel_map[i] = -1;
        }
        ledc_channel_map_initialized = true;
    }

#ifdef CONFIG_DEVICESDK_LED_IS_ADDRESSABLE
    if (!led_strip_mutex) {
        led_strip_mutex = xSemaphoreCreateMutex();
        if (!led_strip_mutex) {
            ESP_LOGE(TAG, "Failed to create the addressable LED mutex");
        }
    }
    if (led_strip_create(ONBOARD_LED_PIN, 1)) {
        led_strip_clear(led_strip_handle);
        ESP_LOGI(TAG, "Addressable LED initialized on GPIO %d", ONBOARD_LED_PIN);
    }
#endif

    ESP_LOGI(TAG, "HAL initialized");
}

#define DEVICESDK_NVS_NS "devicesdk"
#define DEVICESDK_NVS_REBOOT_KEY "cmd_reboot"

void devicesdk_hal_mark_command_reboot(void) {
    nvs_handle_t handle;
    if (nvs_open(DEVICESDK_NVS_NS, NVS_READWRITE, &handle) != ESP_OK) {
        ESP_LOGW(TAG, "Could not open NVS to mark a command reboot");
        return;
    }
    if (nvs_set_u8(handle, DEVICESDK_NVS_REBOOT_KEY, 1) != ESP_OK ||
        nvs_commit(handle) != ESP_OK) {
        // The reboot still happens; only the reset-reason label is lost.
        ESP_LOGW(TAG, "Could not persist the command-reboot marker");
    }
    nvs_close(handle);
}

bool devicesdk_hal_consume_command_reboot(void) {
    nvs_handle_t handle;
    if (nvs_open(DEVICESDK_NVS_NS, NVS_READWRITE, &handle) != ESP_OK) {
        return false;
    }
    uint8_t value = 0;
    bool marked = nvs_get_u8(handle, DEVICESDK_NVS_REBOOT_KEY, &value) == ESP_OK &&
                  value == 1;
    if (marked) {
        if (nvs_erase_key(handle, DEVICESDK_NVS_REBOOT_KEY) != ESP_OK ||
            nvs_commit(handle) != ESP_OK) {
            ESP_LOGW(TAG, "Could not clear the command-reboot marker");
        }
    }
    nvs_close(handle);
    return marked;
}

void devicesdk_hal_reboot(void) {
    ESP_LOGI(TAG, "Rebooting device...");
    // Written right before the reset so the next handshake can tell an
    // operator-requested reboot from a crash/watchdog.
    devicesdk_hal_mark_command_reboot();
    esp_restart();
}

static bool led_is_kept = false;

void devicesdk_hal_blink_led(int count) {
    if (led_is_kept) return;
    for (int i = 0; i < count; ++i) {
#ifdef CONFIG_DEVICESDK_LED_IS_ADDRESSABLE
        // The lock covers each handle use, not the delays: a reconfigure may
        // run between the on and off halves, which only means this blink ends
        // early instead of touching a freed handle.
        if (led_strip_lock()) {
            if (led_strip_handle) {
                esp_err_t err = led_strip_set_pixel(led_strip_handle, 0, 16, 16, 16);
                if (err == ESP_OK) err = led_strip_refresh(led_strip_handle);
                if (err != ESP_OK) {
                    ESP_LOGW(TAG, "blink set/refresh failed: %s", esp_err_to_name(err));
                }
            }
            led_strip_unlock();
        }
        vTaskDelay(100 / portTICK_PERIOD_MS);
        if (led_strip_lock()) {
            if (led_strip_handle) led_strip_clear(led_strip_handle);
            led_strip_unlock();
        }
        vTaskDelay(100 / portTICK_PERIOD_MS);
#else
        devicesdk_hal_set_gpio(DEVICESDK_PIN_ONBOARD_LED, GPIO_STATE_HIGH);
        vTaskDelay(100 / portTICK_PERIOD_MS);
        devicesdk_hal_set_gpio(DEVICESDK_PIN_ONBOARD_LED, GPIO_STATE_LOW);
        vTaskDelay(100 / portTICK_PERIOD_MS);
#endif
    }
}

bool devicesdk_hal_led_strip_configure(uint8_t pin, uint16_t num_leds) {
#ifdef CONFIG_DEVICESDK_LED_IS_ADDRESSABLE
    if (!led_strip_pin_is_valid(pin)) {
        ESP_LOGE(TAG, "Invalid LED strip pin: %u", (unsigned)pin);
        return false;
    }
    if (num_leds == 0 || num_leds > MAX_LED_STRIP_PIXELS) {
        ESP_LOGE(TAG, "Invalid LED count %u", (unsigned)num_leds);
        return false;
    }
    if (!led_strip_lock()) {
        ESP_LOGE(TAG, "Addressable LED mutex not initialized");
        return false;
    }

    // The SPI backend can only own SPI2_HOST once, so changing pin/length
    // requires tearing the previous strip down first. Keep enough state to put
    // the old strip back if the new one cannot be created.
    if (led_strip_handle && led_strip_pin == pin && led_strip_num_leds == num_leds) {
        led_strip_clear(led_strip_handle);
        led_strip_unlock();
        return true;
    }

    uint8_t old_pin = led_strip_pin;
    uint16_t old_num_leds = led_strip_num_leds;
    bool had_strip = led_strip_handle != NULL;

    led_strip_destroy();
    if (!led_strip_create(pin, num_leds)) {
        // Restore the previous strip, or fall back to the onboard LED so the
        // boot blink and virtual pin 99 keep working after a bad configure.
        bool restored = false;
        if (had_strip && old_num_leds > 0 && led_strip_pin_is_valid(old_pin)) {
            restored = led_strip_create(old_pin, old_num_leds);
        }
        if (!restored) {
            restored = led_strip_create(ONBOARD_LED_PIN, 1);
        }
        if (restored) {
            led_strip_clear(led_strip_handle);
            ESP_LOGW(TAG, "Restored addressable LED on GPIO %d (%u pixels)",
                     led_strip_pin, (unsigned)led_strip_num_leds);
        }
        led_strip_unlock();
        return false;
    }
    led_strip_clear(led_strip_handle);
    ESP_LOGI(TAG, "Addressable LED configured on GPIO %d (%u pixels)", pin, (unsigned)num_leds);
    led_strip_unlock();
    return true;
#else
    (void)pin;
    (void)num_leds;
    return false;
#endif
}

bool devicesdk_hal_led_strip_update(const uint8_t *rgb, size_t num_pixels) {
#ifdef CONFIG_DEVICESDK_LED_IS_ADDRESSABLE
    if (!rgb || num_pixels == 0 || num_pixels > MAX_LED_STRIP_PIXELS) {
        return false;
    }
    if (!led_strip_lock()) {
        return false;
    }
    if (!led_strip_handle || num_pixels != led_strip_num_leds) {
        led_strip_unlock();
        return false;
    }
    bool ok = true;
    for (size_t i = 0; i < num_pixels; i++) {
        esp_err_t err = led_strip_set_pixel(led_strip_handle, i, rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]);
        if (err != ESP_OK) {
            ESP_LOGE(TAG, "led_strip_set_pixel(%u) failed: %s", (unsigned)i, esp_err_to_name(err));
            ok = false;
            break;
        }
    }
    if (ok) {
        esp_err_t err = led_strip_refresh(led_strip_handle);
        if (err != ESP_OK) {
            ESP_LOGE(TAG, "led_strip_refresh failed: %s", esp_err_to_name(err));
            ok = false;
        }
    }
    led_strip_unlock();
    return ok;
#else
    (void)rgb;
    (void)num_pixels;
    return false;
#endif
}

void devicesdk_hal_set_gpio(uint8_t pin, gpio_state_t state) {
    bool onboard_led = pin == DEVICESDK_PIN_ONBOARD_LED;
    if (onboard_led) pin = ONBOARD_LED_PIN;
#ifdef CONFIG_DEVICESDK_LED_IS_ADDRESSABLE
    // An addressable LED needs the strip driver. After a configure on another
    // pin or of the SPI bus, the onboard LED has no driver and stays as it is:
    // its GPIO can belong to something else now.
    if (led_strip_lock()) {
        bool owns_pin = led_strip_handle && pin == led_strip_pin;
        if (owns_pin) {
            led_strip_is_on = state == GPIO_STATE_HIGH;
            if (state == GPIO_STATE_HIGH) {
                led_strip_set_pixel(led_strip_handle, 0, 16, 16, 16);
                led_strip_refresh(led_strip_handle);
            } else {
                led_strip_clear(led_strip_handle);
            }
            led_strip_unlock();
            return;
        }
        led_strip_unlock();
    }
    if (onboard_led) return;
#endif
    if (pin >= GPIO_NUM_MAX) {
        ESP_LOGE(TAG, "Invalid GPIO pin: %d", pin);
        return;
    }
    if (devicesdk_hal_gpio_is_reserved(pin)) {
        ESP_LOGE(TAG, "Refusing to drive reserved GPIO %d", pin);
        return;
    }
    gpio_config_t io_conf = {
        .pin_bit_mask = (1ULL << pin),
        // INPUT_OUTPUT keeps the input buffer enabled so get_pin_state can
        // read back the real level of a pin we drive (a pure OUTPUT pin reads
        // as 0 regardless of the latch).
        .mode = GPIO_MODE_INPUT_OUTPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_config(&io_conf);
    gpio_output_configured_mask |= (1ULL << pin);
    gpio_input_configured_mask &= ~(1ULL << pin);
    gpio_pwm_mask &= ~(1ULL << pin);
    gpio_set_level(pin, state == GPIO_STATE_HIGH ? 1 : 0);
}

bool devicesdk_hal_output_is_high(uint8_t pin) {
    if (pin == DEVICESDK_PIN_ONBOARD_LED) pin = ONBOARD_LED_PIN;
#ifdef CONFIG_DEVICESDK_LED_IS_ADDRESSABLE
    if (led_strip_handle && pin == led_strip_pin) return led_strip_is_on;
#endif
    if (pin >= GPIO_NUM_MAX) return false;
    if (gpio_pwm_mask & (1ULL << pin)) return true;
    return (gpio_output_configured_mask & (1ULL << pin)) && gpio_get_level(pin);
}

void devicesdk_hal_keep_led(uint8_t pin) {
    if (pin == DEVICESDK_PIN_ONBOARD_LED || pin == ONBOARD_LED_PIN) led_is_kept = true;
}

bool devicesdk_hal_get_gpio_digital(uint8_t pin) {
    if (pin >= GPIO_NUM_MAX) {
        ESP_LOGE(TAG, "Invalid GPIO pin: %d", pin);
        return false;
    }
    // Only initialize the pin if the firmware has not already configured it as
    // an output/PWM input. Reading an output as an input would silently turn
    // the output off (and break PWM), so leave driven pins alone.
    if (!(gpio_input_configured_mask & (1ULL << pin)) &&
        !(gpio_output_configured_mask & (1ULL << pin))) {
        gpio_config_t io_conf = {
            .pin_bit_mask = (1ULL << pin),
            .mode = GPIO_MODE_INPUT,
            .pull_up_en = GPIO_PULLUP_DISABLE,
            .pull_down_en = GPIO_PULLDOWN_DISABLE,
            .intr_type = GPIO_INTR_DISABLE,
        };
        gpio_config(&io_conf);
        gpio_input_configured_mask |= (1ULL << pin);
    }
    return gpio_get_level(pin) == 1;
}

uint16_t devicesdk_hal_get_gpio_analog(uint8_t pin) {
    if (pin >= GPIO_NUM_MAX) return 0;
    // ESP32 ADC1 GPIO mapping: GPIO 32-39 -> ADC1 channels 4-7, 0-3
    // Use adc_oneshot_io_to_channel to map automatically
    adc_unit_t unit;
    adc_channel_t channel;
    esp_err_t ret = adc_oneshot_io_to_channel(pin, &unit, &channel);
    if (ret != ESP_OK || unit != ADC_UNIT_1) {
        ESP_LOGE(TAG, "Invalid ADC pin: %d (must be ADC1, not ADC2 which conflicts with WiFi)", pin);
        return 0;
    }

    // Lazy init ADC1
    if (!adc1_handle) {
        adc_oneshot_unit_init_cfg_t init_cfg = {
            .unit_id = ADC_UNIT_1,
        };
        ret = adc_oneshot_new_unit(&init_cfg, &adc1_handle);
        if (ret != ESP_OK) {
            ESP_LOGE(TAG, "Failed to init ADC1: %s", esp_err_to_name(ret));
            return 0;
        }
    }

    // Configure channel if not already done
    if (channel < 10 && !adc_channels_configured[channel]) {
        adc_oneshot_chan_cfg_t chan_cfg = {
            .atten = ADC_ATTEN_DB_12,
            .bitwidth = ADC_BITWIDTH_DEFAULT,
        };
        ret = adc_oneshot_config_channel(adc1_handle, channel, &chan_cfg);
        if (ret != ESP_OK) {
            ESP_LOGE(TAG, "Failed to configure ADC channel %d: %s", channel, esp_err_to_name(ret));
            return 0;
        }
        adc_channels_configured[channel] = true;
    }

    int raw_value = 0;
    ret = adc_oneshot_read(adc1_handle, channel, &raw_value);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "ADC read failed on pin %d: %s", pin, esp_err_to_name(ret));
        return 0;
    }

    return (uint16_t)raw_value;
}

void devicesdk_hal_configure_gpio_input(uint8_t pin, gpio_pull_t pull) {
    if (pin >= GPIO_NUM_MAX) {
        ESP_LOGE(TAG, "Invalid GPIO pin: %d", pin);
        return;
    }
    if (devicesdk_hal_gpio_is_reserved(pin)) {
        ESP_LOGE(TAG, "Refusing to use reserved GPIO %d as input", pin);
        return;
    }
    gpio_config_t io_conf = {
        .pin_bit_mask = (1ULL << pin),
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = (pull == GPIO_PULL_UP) ? GPIO_PULLUP_ENABLE : GPIO_PULLUP_DISABLE,
        .pull_down_en = (pull == GPIO_PULL_DOWN) ? GPIO_PULLDOWN_ENABLE : GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_config(&io_conf);
    gpio_input_configured_mask |= (1ULL << pin);
    gpio_output_configured_mask &= ~(1ULL << pin);
    gpio_pwm_mask &= ~(1ULL << pin);
}

// Bits of the duty cycle. The faster the timer, the fewer steps it has: 13 bits
// up to 9.7 kHz. A very slow one needs more, because its divider ends at 1023.
static int ledc_resolution_for(uint32_t frequency) {
    int bits = 13;
    while (bits > 1 && (LEDC_CLOCK_HZ >> bits) < frequency) bits--;
    while (bits < SOC_LEDC_TIMER_BIT_WIDTH && (LEDC_CLOCK_HZ >> bits) / 1000 >= frequency) bits++;
    return bits;
}

// A timer that runs at `frequency`, or one that no other channel uses. -1 when
// there is none. `channel` is the one that changes, or -1.
static int ledc_timer_for(int channel, uint32_t frequency) {
    int unused = -1;
    for (int timer = 0; timer < LEDC_TIMER_MAX; timer++) {
        if (ledc_timer_frequency[timer] == frequency) return timer;
        bool shared = false;
        for (int other = 0; other < ledc_next_channel; other++) {
            if (other != channel && ledc_channel_timer[other] == (ledc_timer_t)timer) shared = true;
        }
        if (!shared && unused < 0) unused = timer;
    }
    return unused;
}

bool devicesdk_hal_set_pwm(uint8_t pin, uint32_t frequency, float duty_cycle) {
    if (pin >= GPIO_NUM_MAX) {
        ESP_LOGE(TAG, "Invalid PWM pin: %d", pin);
        return false;
    }
    if (devicesdk_hal_gpio_is_reserved(pin)) {
        ESP_LOGE(TAG, "Refusing PWM on reserved GPIO %d", pin);
        return false;
    }
    if (frequency == 0) {
        ESP_LOGE(TAG, "Invalid PWM frequency: 0");
        return false;
    }
    // Clamp duty cycle to [0.0, 1.0]; NaN maps to 0.
    if (!(duty_cycle >= 0.0f)) {
        duty_cycle = 0.0f;
    } else if (duty_cycle > 1.0f) {
        duty_cycle = 1.0f;
    }
    int channel = ledc_channel_map[pin];
    if (channel < 0 && ledc_next_channel >= LEDC_CHANNEL_MAX) {
        ESP_LOGE(TAG, "No more LEDC channels available");
        return false;
    }
    int timer = ledc_timer_for(channel, frequency);
    if (timer < 0) {
        ESP_LOGE(TAG, "All %d PWM timers have another frequency", LEDC_TIMER_MAX);
        return false;
    }
    if (ledc_timer_frequency[timer] != frequency) {
        ledc_timer_config_t timer_conf = {
            .speed_mode = LEDC_LOW_SPEED_MODE,
            .duty_resolution = (ledc_timer_bit_t)ledc_resolution_for(frequency),
            .timer_num = (ledc_timer_t)timer,
            .freq_hz = frequency,
            .clk_cfg = LEDC_CLOCK,
        };
        esp_err_t err = ledc_timer_config(&timer_conf);
        if (err != ESP_OK) {
            // A frequency that the timer cannot reach: report it instead of acking.
            ESP_LOGE(TAG, "Invalid PWM frequency %lu: %s", (unsigned long)frequency, esp_err_to_name(err));
            return false;
        }
        ledc_timer_frequency[timer] = frequency;
    }
    if (channel < 0) {
        channel = ledc_next_channel;
        ledc_channel_config_t ch_conf = {
            .gpio_num = pin,
            .speed_mode = LEDC_LOW_SPEED_MODE,
            .channel = (ledc_channel_t)channel,
            .intr_type = LEDC_INTR_DISABLE,
            .timer_sel = (ledc_timer_t)timer,
            .duty = 0,
            .hpoint = 0,
        };
        esp_err_t err = ledc_channel_config(&ch_conf);
        if (err != ESP_OK) {
            ESP_LOGE(TAG, "Failed to attach PWM channel to GPIO %d: %s", pin, esp_err_to_name(err));
            return false;
        }
        ledc_channel_map[pin] = channel;
        ledc_next_channel++;
    } else {
        if (ledc_channel_timer[channel] != (ledc_timer_t)timer) {
            ledc_bind_channel_timer(LEDC_LOW_SPEED_MODE, (ledc_channel_t)channel, (ledc_timer_t)timer);
        }
        if (!(gpio_pwm_mask & (1ULL << pin))) {
            ledc_set_pin(pin, LEDC_LOW_SPEED_MODE, (ledc_channel_t)channel);
        }
    }
    ledc_channel_timer[channel] = (ledc_timer_t)timer;
    gpio_pwm_mask |= (1ULL << pin);
    // Keep the input buffer enabled so get_pin_state can read the pin.
    // gpio_set_direction() would also disconnect the pin from LEDC.
    gpio_input_enable(pin);

    // Up to 2^bits, which is always on.
    uint32_t duty = (uint32_t)(duty_cycle * (float)(1u << ledc_resolution_for(frequency)) + 0.5f);
    ledc_set_duty(LEDC_LOW_SPEED_MODE, (ledc_channel_t)channel, duty);
    ledc_update_duty(LEDC_LOW_SPEED_MODE, (ledc_channel_t)channel);
    gpio_output_configured_mask |= (1ULL << pin);
    gpio_input_configured_mask &= ~(1ULL << pin);
    return true;
}

bool devicesdk_hal_i2c_configure(uint8_t bus, uint8_t sda_pin, uint8_t scl_pin, uint32_t frequency) {
    if (bus > 1) return false;
    if (devicesdk_hal_gpio_is_reserved(sda_pin) || devicesdk_hal_gpio_is_reserved(scl_pin)) {
        ESP_LOGE(TAG, "Refusing I2C%d on reserved pin SDA=%d SCL=%d", bus, sda_pin, scl_pin);
        return false;
    }
    if (sda_pin == scl_pin) {
        ESP_LOGE(TAG, "I2C%d SDA and SCL are the same pin (%d)", bus, sda_pin);
        return false;
    }
    if (frequency == 0) frequency = 100000;
    if (!i2c_lock()) return false;

    // Deinitialize existing bus if configured
    if (i2c_bus_handles[bus]) {
        // Remove all cached devices first
        for (int i = 0; i < i2c_device_cache_count[bus]; i++) {
            i2c_master_bus_rm_device(i2c_device_cache[bus][i].handle);
        }
        i2c_device_cache_count[bus] = 0;

        i2c_del_master_bus(i2c_bus_handles[bus]);
        i2c_bus_handles[bus] = NULL;
    }

    i2c_master_bus_config_t bus_cfg = {
        .i2c_port = bus,
        .sda_io_num = sda_pin,
        .scl_io_num = scl_pin,
        .clk_source = I2C_CLK_SRC_DEFAULT,
        .glitch_ignore_cnt = 7,
        .flags.enable_internal_pullup = true,
    };

    esp_err_t ret = i2c_new_master_bus(&bus_cfg, &i2c_bus_handles[bus]);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "Failed to configure I2C bus %d: %s", bus, esp_err_to_name(ret));
        i2c_unlock();
        return false;
    }
    i2c_bus_frequency[bus] = frequency;

    ESP_LOGI(TAG, "I2C%d configured: SDA=%d, SCL=%d, freq=%lu Hz", bus, sda_pin, scl_pin, (unsigned long)frequency);
    i2c_unlock();
    return true;
}

i2c_scan_result_t devicesdk_hal_i2c_scan(uint8_t bus) {
    i2c_scan_result_t result = {0};

    if (bus > 1 || !i2c_bus_handles[bus]) {
        ESP_LOGE(TAG, "I2C bus %d not configured", bus);
        return result;
    }
    ESP_LOGI(TAG, "Scanning I2C bus %d...", bus);
    // One lock per probe, not for the whole sweep: 112 probes at up to 100 ms
    // each would otherwise block the boot/status display (other task) for
    // more than ten seconds.
    for (uint8_t addr = 0x08; addr < 0x78; addr++) {
        if (!i2c_lock()) return result;
        esp_err_t ret = i2c_master_probe(i2c_bus_handles[bus], addr, 100);
        i2c_unlock();
        if (ret == ESP_OK) {
            result.addresses[result.count++] = addr;
            ESP_LOGI(TAG, "  Found device at 0x%02X", addr);
        }
    }
    ESP_LOGI(TAG, "I2C scan complete, found %d devices", result.count);
    return result;
}

bool devicesdk_hal_i2c_probe(uint8_t bus, uint8_t address) {
    if (bus > 1 || !i2c_bus_handles[bus]) return false;
    if (!i2c_lock()) return false;
    bool ok = i2c_master_probe(i2c_bus_handles[bus], address, 50) == ESP_OK;
    i2c_unlock();
    return ok;
}

bool devicesdk_hal_i2c_write(uint8_t bus, uint8_t address, const uint8_t *data, size_t len) {
    if (!i2c_lock()) return false;
    i2c_master_dev_handle_t dev = get_or_create_i2c_device(bus, address);
    if (!dev) {
        i2c_unlock();
        return false;
    }

    esp_err_t ret = i2c_master_transmit(dev, data, len, 100);
    i2c_unlock();
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "I2C write failed to 0x%02X on bus %d: %s", address, bus, esp_err_to_name(ret));
        return false;
    }
    return true;
}

int devicesdk_hal_i2c_read(uint8_t bus, uint8_t address, uint8_t *buffer, size_t len, int reg) {
    if (!i2c_lock()) return -1;
    i2c_master_dev_handle_t dev = get_or_create_i2c_device(bus, address);
    if (!dev) {
        i2c_unlock();
        return -1;
    }

    esp_err_t ret;
    if (reg >= 0) {
        uint8_t reg_byte = (uint8_t)reg;
        ret = i2c_master_transmit_receive(dev, &reg_byte, 1, buffer, len, 100);
    } else {
        ret = i2c_master_receive(dev, buffer, len, 100);
    }
    i2c_unlock();

    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "I2C read failed from 0x%02X on bus %d: %s", address, bus, esp_err_to_name(ret));
        return -1;
    }
    return (int)len;
}

// === Temperature Sensor ===

float devicesdk_hal_get_temperature(void) {
#if SOC_TEMP_SENSOR_SUPPORTED
    if (!temp_sensor_handle) {
        temperature_sensor_config_t config = TEMPERATURE_SENSOR_CONFIG_DEFAULT(-10, 80);
        esp_err_t ret = temperature_sensor_install(&config, &temp_sensor_handle);
        if (ret != ESP_OK) {
            ESP_LOGE(TAG, "Failed to install temperature sensor: %s", esp_err_to_name(ret));
            return -999.0f;
        }
        ret = temperature_sensor_enable(temp_sensor_handle);
        if (ret != ESP_OK) {
            ESP_LOGE(TAG, "Failed to enable temperature sensor: %s", esp_err_to_name(ret));
            temperature_sensor_uninstall(temp_sensor_handle);
            temp_sensor_handle = NULL;
            return -999.0f;
        }
    }

    float celsius = 0.0f;
    esp_err_t ret = temperature_sensor_get_celsius(temp_sensor_handle, &celsius);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "Failed to read temperature: %s", esp_err_to_name(ret));
        return -999.0f;
    }
    return celsius;
#else
    return -999.0f;
#endif
}

// === Watchdog Timer ===

bool devicesdk_hal_watchdog_configure(uint32_t timeout_ms, bool enable) {
    esp_err_t ret;

    if (enable) {
        // A task watchdog shorter than 1 s interacts badly with the worker's
        // 1-tick loop and turns a slightly slow command into a panic loop.
        if (timeout_ms < 1000) {
            ESP_LOGE(TAG, "Watchdog timeout %lu ms is too short (minimum 1000 ms)",
                     (unsigned long)timeout_ms);
            return false;
        }
        esp_task_wdt_config_t wdt_config = {
            .timeout_ms = timeout_ms,
            // Preserve the idle-task coverage from sdkconfig instead of
            // silently disabling it for the rest of the boot.
            .idle_core_mask = 0
#ifdef CONFIG_ESP_TASK_WDT_CHECK_IDLE_TASK_CPU0
                              | (1u << 0)
#endif
#ifdef CONFIG_ESP_TASK_WDT_CHECK_IDLE_TASK_CPU1
                              | (1u << 1)
#endif
            ,
            .trigger_panic = true,
        };
        ret = esp_task_wdt_reconfigure(&wdt_config);
        if (ret != ESP_OK) {
            ESP_LOGE(TAG, "Failed to reconfigure watchdog: %s", esp_err_to_name(ret));
            return false;
        }

        if (!wdt_subscribed) {
            ret = esp_task_wdt_add(NULL);
            if (ret != ESP_OK) {
                ESP_LOGE(TAG, "Failed to add task to watchdog: %s", esp_err_to_name(ret));
                return false;
            }
            wdt_subscribed = true;
        }
        ESP_LOGI(TAG, "Watchdog configured: timeout=%lu ms", (unsigned long)timeout_ms);
    } else {
        if (wdt_subscribed) {
            ret = esp_task_wdt_delete(NULL);
            if (ret != ESP_OK) {
                ESP_LOGE(TAG, "Failed to remove task from watchdog: %s", esp_err_to_name(ret));
                return false;
            }
            wdt_subscribed = false;
        }
        ESP_LOGI(TAG, "Watchdog disabled for current task");
    }
    return true;
}

void devicesdk_hal_watchdog_feed(void) {
    if (wdt_subscribed) {
        esp_err_t ret = esp_task_wdt_reset();
        if (ret != ESP_OK) {
            ESP_LOGE(TAG, "Failed to feed watchdog: %s", esp_err_to_name(ret));
        }
    }
}

// === SPI ===

bool devicesdk_hal_spi_configure(uint8_t bus, uint8_t clk_pin, uint8_t mosi_pin, uint8_t miso_pin, uint8_t cs_pin, uint32_t frequency, uint8_t mode) {
    // SPI3_HOST is preferred (SPI2 may be used by LED strip on SPI-backend chips),
    // but the RISC-V C-series only exposes SPI2 — on those we fall back to SPI2.
    // On the C61 the addressable LED uses SPI2 too, so the LED gives it up below.
#if SOC_SPI_PERIPH_NUM >= 3
    spi_host_device_t host = SPI3_HOST;
#else
    spi_host_device_t host = SPI2_HOST;
#endif

    if (bus > 1) {
        ESP_LOGE(TAG, "Invalid SPI bus: %d (must be 0 or 1)", bus);
        return false;
    }
    if (devicesdk_hal_gpio_is_reserved(clk_pin) ||
        devicesdk_hal_gpio_is_reserved(mosi_pin) ||
        devicesdk_hal_gpio_is_reserved(miso_pin) ||
        devicesdk_hal_gpio_is_reserved(cs_pin)) {
        ESP_LOGE(TAG, "Refusing SPI%d on a reserved pin (CLK=%d MOSI=%d MISO=%d CS=%d)",
                 bus, clk_pin, mosi_pin, miso_pin, cs_pin);
        return false;
    }
    if (clk_pin == mosi_pin || clk_pin == miso_pin || clk_pin == cs_pin ||
        mosi_pin == miso_pin || mosi_pin == cs_pin || miso_pin == cs_pin) {
        ESP_LOGE(TAG, "SPI%d reuses the same pin for two signals", bus);
        return false;
    }
#if SOC_SPI_PERIPH_NUM < 3
    if (bus > 0) {
        // This target exposes a single general-purpose SPI host. Advertising
        // bus 1 would silently drive the same pins as bus 0.
        ESP_LOGE(TAG, "SPI bus 1 is not available on this target");
        return false;
    }
#endif

#if defined(CONFIG_DEVICESDK_LED_IS_ADDRESSABLE) && !SOC_RMT_SUPPORTED
    if (led_strip_lock()) {
        if (led_strip_handle) ESP_LOGW(TAG, "SPI takes the bus of the LED: the LED stops until a restart");
        led_strip_destroy();
        led_strip_unlock();
    }
#endif

    // Clean up existing device and bus if configured
    if (spi_device_handles[bus]) {
        spi_bus_remove_device(spi_device_handles[bus]);
        spi_device_handles[bus] = NULL;
    }
    if (spi_bus_initialized[bus]) {
        spi_bus_free(host);
        spi_bus_initialized[bus] = false;
    }

    spi_bus_config_t bus_cfg = {
        .mosi_io_num = mosi_pin,
        .miso_io_num = miso_pin,
        .sclk_io_num = clk_pin,
        .quadwp_io_num = -1,
        .quadhd_io_num = -1,
        .max_transfer_sz = 256,
    };

    esp_err_t ret = spi_bus_initialize(host, &bus_cfg, SPI_DMA_CH_AUTO);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "Failed to initialize SPI bus %d: %s", bus, esp_err_to_name(ret));
        return false;
    }
    spi_bus_initialized[bus] = true;

    spi_device_interface_config_t dev_cfg = {
        .mode = mode,
        .clock_speed_hz = (int)frequency,
        .spics_io_num = cs_pin,
        .queue_size = 1,
    };

    ret = spi_bus_add_device(host, &dev_cfg, &spi_device_handles[bus]);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "Failed to add SPI device on bus %d: %s", bus, esp_err_to_name(ret));
        spi_bus_free(host);
        spi_bus_initialized[bus] = false;
        return false;
    }

    ESP_LOGI(TAG, "SPI bus %d configured: CLK=%d, MOSI=%d, MISO=%d, CS=%d, freq=%lu Hz, mode=%d",
             bus, clk_pin, mosi_pin, miso_pin, cs_pin, (unsigned long)frequency, mode);
    return true;
}

spi_transfer_result_t devicesdk_hal_spi_transfer(uint8_t bus, const uint8_t *data, size_t len) {
    spi_transfer_result_t result = {0};
    result.bus = bus;

    if (bus > 1 || !spi_device_handles[bus]) {
        ESP_LOGE(TAG, "SPI bus %d not configured", bus);
        return result;
    }

    if (len > sizeof(result.data)) {
        ESP_LOGE(TAG, "SPI transfer length %zu exceeds max %zu", len, sizeof(result.data));
        return result;
    }

    uint8_t tx_buf[256];
    uint8_t rx_buf[256];
    memcpy(tx_buf, data, len);
    memset(rx_buf, 0, len);

    spi_transaction_t trans = {
        .length = len * 8,
        .tx_buffer = tx_buf,
        .rx_buffer = rx_buf,
    };

    esp_err_t ret = spi_device_transmit(spi_device_handles[bus], &trans);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "SPI transfer failed on bus %d: %s", bus, esp_err_to_name(ret));
        return result;
    }

    memcpy(result.data, rx_buf, len);
    result.len = len;
    return result;
}

bool devicesdk_hal_spi_write(uint8_t bus, const uint8_t *data, size_t len) {
    if (bus > 1 || !spi_device_handles[bus]) {
        ESP_LOGE(TAG, "SPI bus %d not configured", bus);
        return false;
    }

    if (len > 256) {
        ESP_LOGE(TAG, "SPI write length %zu exceeds max 256", len);
        return false;
    }

    spi_transaction_t trans = {
        .length = len * 8,
        .tx_buffer = data,
        .rx_buffer = NULL,
    };

    esp_err_t ret = spi_device_transmit(spi_device_handles[bus], &trans);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "SPI write failed on bus %d: %s", bus, esp_err_to_name(ret));
        return false;
    }
    return true;
}

spi_transfer_result_t devicesdk_hal_spi_read(uint8_t bus, size_t len) {
    spi_transfer_result_t result = {0};
    result.bus = bus;

    if (bus > 1 || !spi_device_handles[bus]) {
        ESP_LOGE(TAG, "SPI bus %d not configured", bus);
        return result;
    }

    if (len > sizeof(result.data)) {
        ESP_LOGE(TAG, "SPI read length %zu exceeds max %zu", len, sizeof(result.data));
        return result;
    }

    uint8_t tx_buf[256];
    uint8_t rx_buf[256];
    memset(tx_buf, 0, len);
    memset(rx_buf, 0, len);

    spi_transaction_t trans = {
        .length = len * 8,
        .tx_buffer = tx_buf,
        .rx_buffer = rx_buf,
    };

    esp_err_t ret = spi_device_transmit(spi_device_handles[bus], &trans);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "SPI read failed on bus %d: %s", bus, esp_err_to_name(ret));
        return result;
    }

    memcpy(result.data, rx_buf, len);
    result.len = len;
    return result;
}

// === UART ===

// Holds what arrives while the worker is busy with another command.
#define UART_RX_BUFFER 2048

bool devicesdk_hal_uart_configure(uint8_t port, uint8_t tx_pin, uint8_t rx_pin, uint32_t baud_rate, uint8_t data_bits, uint8_t stop_bits, uint8_t parity) {
    if (port == 0) {
        ESP_LOGE(TAG, "UART port 0 is reserved for debug console");
        return false;
    }
    if (port > 2) {
        ESP_LOGE(TAG, "Invalid UART port: %d (must be 1 or 2)", port);
        return false;
    }
    if (devicesdk_hal_gpio_is_reserved(tx_pin) || devicesdk_hal_gpio_is_reserved(rx_pin)) {
        ESP_LOGE(TAG, "Refusing UART%d on reserved pin TX=%d RX=%d", port, tx_pin, rx_pin);
        return false;
    }
    if (tx_pin == rx_pin) {
        ESP_LOGE(TAG, "UART%d TX and RX are the same pin (%d)", port, tx_pin);
        return false;
    }

    // Clean up existing port if configured
    if (uart_port_initialized[port]) {
        uart_driver_delete(port);
        uart_port_initialized[port] = false;
    }

    uart_word_length_t word_len;
    switch (data_bits) {
        case 5: word_len = UART_DATA_5_BITS; break;
        case 6: word_len = UART_DATA_6_BITS; break;
        case 7: word_len = UART_DATA_7_BITS; break;
        default: word_len = UART_DATA_8_BITS; break;
    }

    uart_stop_bits_t stop;
    switch (stop_bits) {
        case 2: stop = UART_STOP_BITS_2; break;
        default: stop = UART_STOP_BITS_1; break;
    }

    uart_parity_t par;
    switch (parity) {
        case WORKER_PARITY_ODD: par = UART_PARITY_ODD; break;
        case WORKER_PARITY_EVEN: par = UART_PARITY_EVEN; break;
        default: par = UART_PARITY_DISABLE; break;
    }

    uart_config_t uart_config = {
        .baud_rate = (int)baud_rate,
        .data_bits = word_len,
        .parity = par,
        .stop_bits = stop,
        .flow_ctrl = UART_HW_FLOWCTRL_DISABLE,
        .source_clk = UART_SCLK_DEFAULT,
    };

    esp_err_t ret = uart_driver_install(port, UART_RX_BUFFER, 0, 0, NULL, 0);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "Failed to install UART driver for port %d: %s", port, esp_err_to_name(ret));
        return false;
    }

    ret = uart_param_config(port, &uart_config);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "Failed to configure UART port %d: %s", port, esp_err_to_name(ret));
        uart_driver_delete(port);
        return false;
    }

    ret = uart_set_pin(port, tx_pin, rx_pin, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "Failed to set UART pins for port %d: %s", port, esp_err_to_name(ret));
        uart_driver_delete(port);
        return false;
    }

    uart_port_initialized[port] = true;
    ESP_LOGI(TAG, "UART port %d configured: TX=%d, RX=%d, baud=%lu", port, tx_pin, rx_pin, (unsigned long)baud_rate);
    return true;
}

bool devicesdk_hal_uart_write(uint8_t port, const uint8_t *data, size_t len) {
    if (port == 0 || port > 2 || !uart_port_initialized[port]) {
        ESP_LOGE(TAG, "UART port %d not configured", port);
        return false;
    }

    int written = uart_write_bytes(port, data, len);
    if (written < 0) {
        ESP_LOGE(TAG, "UART write failed on port %d", port);
        return false;
    }
    return true;
}

bool devicesdk_hal_uart_is_configured(uint8_t port) {
    return port > 0 && port <= 2 && uart_port_initialized[port];
}

size_t devicesdk_hal_uart_receive(uint8_t port, uint8_t *data, size_t max) {
    if (!devicesdk_hal_uart_is_configured(port)) return 0;
    int count = uart_read_bytes(port, data, max, 0);
    return count > 0 ? (size_t)count : 0;
}

uart_read_result_t devicesdk_hal_uart_read(uint8_t port, size_t bytes_to_read, uint32_t timeout_ms) {
    uart_read_result_t result = {0};
    result.port = port;

    if (port == 0 || port > 2 || !uart_port_initialized[port]) {
        ESP_LOGE(TAG, "UART port %d not configured", port);
        return result;
    }

    if (bytes_to_read > sizeof(result.data)) {
        bytes_to_read = sizeof(result.data);
    }
    // Defense in depth: the parser already caps timeout_ms, but a long block
    // here parks the only worker task and every later command times out.
    if (timeout_ms > MAX_UART_READ_TIMEOUT_MS) {
        timeout_ms = MAX_UART_READ_TIMEOUT_MS;
    }

    TickType_t ticks = pdMS_TO_TICKS(timeout_ms);
    int read_len = uart_read_bytes(port, result.data, bytes_to_read, ticks);
    if (read_len < 0) {
        ESP_LOGE(TAG, "UART read failed on port %d", port);
        return result;
    }

    result.len = (size_t)read_len;
    return result;
}

#endif // UNIT_TEST
