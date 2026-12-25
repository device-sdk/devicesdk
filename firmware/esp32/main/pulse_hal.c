// Pulse and encoder counters on GPIO interrupts. Not on the PCNT peripheral: the
// ESP32-C3 and the ESP32-C61 do not have one.

#include "driver/gpio.h"
#include "esp_attr.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "hal/gpio_ll.h"

#include "command_queue.h"
#include "hal.h"

static pulse_counter_t s_counters[MAX_PULSE_COUNTERS];
static portMUX_TYPE s_lock = portMUX_INITIALIZER_UNLOCKED;

static void IRAM_ATTR on_edge(void *arg) {
    pulse_counter_t *counter = arg;
    portENTER_CRITICAL_ISR(&s_lock);
    bool a = gpio_ll_get_level(&GPIO, counter->config.pin);
    bool b = counter->config.encoder && gpio_ll_get_level(&GPIO, counter->config.pin_b);
    pulse_counter_on_edge(counter, a, b, (uint32_t)esp_timer_get_time());
    portEXIT_CRITICAL_ISR(&s_lock);
}

static void watch_pin(uint8_t pin, const pulse_counter_config_t *config) {
    gpio_pull_t pull = config->pull == WORKER_PULL_UP     ? GPIO_PULL_UP
                       : config->pull == WORKER_PULL_DOWN ? GPIO_PULL_DOWN
                                                          : GPIO_PULL_NONE;
    devicesdk_hal_configure_gpio_input(pin, pull);
    gpio_set_intr_type(pin, pulse_counter_needs_every_edge(config)      ? GPIO_INTR_ANYEDGE
                            : config->edge == PULSE_EDGE_RISING ? GPIO_INTR_POSEDGE
                                                                : GPIO_INTR_NEGEDGE);
}

static void forget_pin(uint8_t pin) {
    gpio_intr_disable(pin);
    gpio_isr_handler_remove(pin);
}

bool devicesdk_hal_counter_configure(const pulse_counter_config_t *config, const char **error) {
    static bool installed = false;
    if (!installed) {
        esp_err_t err = gpio_install_isr_service(ESP_INTR_FLAG_IRAM);
        if (err != ESP_OK && err != ESP_ERR_INVALID_STATE) {
            *error = "Not enough memory for the counter";
            return false;
        }
        installed = true;
    }
    pulse_counter_t *counter = pulse_counter_slot(s_counters, config, error);
    if (!counter) return false;

    // A script configures its counters each time the board connects. The same
    // configuration keeps the count.
    bool same = counter->used && pulse_counter_same_config(&counter->config, config);
    if (counter->used && !same) {
        forget_pin(counter->config.pin);
        if (counter->config.encoder) forget_pin(counter->config.pin_b);
        counter->used = false;
    }
    watch_pin(config->pin, config);
    if (config->encoder) watch_pin(config->pin_b, config);
    if (!same) {
        int64_t now_us = esp_timer_get_time();
        pulse_counter_start(counter, config, gpio_get_level(config->pin),
                            config->encoder && gpio_get_level(config->pin_b), (uint32_t)now_us,
                            (uint32_t)(now_us / 1000));
        gpio_isr_handler_add(config->pin, on_edge, counter);
        if (config->encoder) gpio_isr_handler_add(config->pin_b, on_edge, counter);
    }
    gpio_intr_enable(config->pin);
    if (config->encoder) gpio_intr_enable(config->pin_b);
    return true;
}

bool devicesdk_hal_counter_read(uint8_t pin, bool reset, int32_t *count, uint32_t *elapsed_ms) {
    for (int i = 0; i < MAX_PULSE_COUNTERS; i++) {
        pulse_counter_t *counter = &s_counters[i];
        if (!counter->used || counter->config.pin != pin) continue;
        uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000);
        portENTER_CRITICAL(&s_lock);
        *count = counter->count;
        if (reset) counter->count = 0;
        portEXIT_CRITICAL(&s_lock);
        *elapsed_ms = now_ms - counter->since_ms;
        if (reset) counter->since_ms = now_ms;
        return true;
    }
    return false;
}
