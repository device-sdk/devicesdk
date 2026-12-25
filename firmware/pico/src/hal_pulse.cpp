// Pulse and encoder counters on GPIO interrupts. The commands and therefore the
// interrupts run on core 1; core 0 has its own handler, for the radio.

#include "hal.h"
#include "hardware/gpio.h"
#include "hardware/sync.h"
#include "multicore/command_queue.h"
#include "pico/stdlib.h"
#include "utils/pin_guard.h"

static pulse_counter_t s_counters[MAX_PULSE_COUNTERS];

static void __not_in_flash_func(on_edge)(uint pin, uint32_t events) {
    (void)events;
    for (int i = 0; i < MAX_PULSE_COUNTERS; i++) {
        pulse_counter_t *counter = &s_counters[i];
        const pulse_counter_config_t *config = &counter->config;
        if (!counter->used || (config->pin != pin && !(config->encoder && config->pin_b == pin))) {
            continue;
        }
        pulse_counter_on_edge(counter, gpio_get(config->pin),
                              config->encoder && gpio_get(config->pin_b), time_us_32());
        return;
    }
}

static void watch_pin(uint8_t pin, const pulse_counter_config_t *config) {
    hal_configure_gpio_input(pin, config->pull == WORKER_PULL_UP     ? GPIO_PULL_UP
                                  : config->pull == WORKER_PULL_DOWN ? GPIO_PULL_DOWN
                                                                     : GPIO_PULL_NONE);
    uint32_t events = pulse_counter_needs_every_edge(config) ? GPIO_IRQ_EDGE_RISE | GPIO_IRQ_EDGE_FALL
                      : config->edge == PULSE_EDGE_RISING    ? GPIO_IRQ_EDGE_RISE
                                                             : GPIO_IRQ_EDGE_FALL;
    // Edges from before are still latched.
    gpio_acknowledge_irq(pin, GPIO_IRQ_EDGE_RISE | GPIO_IRQ_EDGE_FALL);
    gpio_set_irq_enabled_with_callback(pin, events, true, &on_edge);
}

static void forget_pin(uint8_t pin) {
    gpio_set_irq_enabled(pin, GPIO_IRQ_EDGE_RISE | GPIO_IRQ_EDGE_FALL, false);
}

bool hal_counter_configure(const pulse_counter_config_t *config, const char **error) {
    pulse_counter_t *counter = pulse_counter_slot(s_counters, config, error);
    if (!counter) return false;

    // A script configures its counters each time the board connects. The same
    // configuration keeps the count.
    bool same = counter->used && pulse_counter_same_config(&counter->config, config);
    forget_pin(config->pin);
    if (config->encoder) forget_pin(config->pin_b);
    if (!same) {
        if (counter->used) {
            forget_pin(counter->config.pin);
            if (counter->config.encoder) forget_pin(counter->config.pin_b);
        }
        // The pull has to act before the first level is read.
        counter->used = false;
        watch_pin(config->pin, config);
        if (config->encoder) watch_pin(config->pin_b, config);
        busy_wait_us(10);
        uint32_t irq = save_and_disable_interrupts();
        pulse_counter_start(counter, config, gpio_get(config->pin),
                            config->encoder && gpio_get(config->pin_b), time_us_32(),
                            to_ms_since_boot(get_absolute_time()));
        restore_interrupts(irq);
        return true;
    }
    watch_pin(config->pin, config);
    if (config->encoder) watch_pin(config->pin_b, config);
    return true;
}

bool hal_counter_read(uint8_t pin, bool reset, int32_t *count, uint32_t *elapsed_ms) {
    for (int i = 0; i < MAX_PULSE_COUNTERS; i++) {
        pulse_counter_t *counter = &s_counters[i];
        if (!counter->used || counter->config.pin != pin) continue;
        uint32_t now_ms = to_ms_since_boot(get_absolute_time());
        uint32_t irq = save_and_disable_interrupts();
        *count = counter->count;
        if (reset) counter->count = 0;
        restore_interrupts(irq);
        *elapsed_ms = now_ms - counter->since_ms;
        if (reset) counter->since_ms = now_ms;
        return true;
    }
    return false;
}
