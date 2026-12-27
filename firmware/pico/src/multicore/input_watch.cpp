#include "input_watch.h"

#include "core1_worker.h"
#include "rule_engine.h"
#include "pico/critical_section.h"
#include "pico/stdlib.h"

static gpio_input_t s_inputs[MAX_GPIO_INPUTS];
static critical_section_t s_lock;
static repeating_timer_t s_timer;

// Runs in an interrupt.
static bool poll_inputs(repeating_timer_t*) {
    uint32_t now_ms = to_ms_since_boot(get_absolute_time());
    critical_section_enter_blocking(&s_lock);
    for (gpio_input_t& input : s_inputs) {
        if (input.config.events == 0) continue;
        uint8_t events = gpio_input_poll(&input, gpio_get(input.config.pin), now_ms);
        while (events) {
            gpio_notification_t notification = {input.config.pin, (uint8_t)(events & -events), 0};
            events &= events - 1;
            queue_try_add(&g_gpio_notification_queue, &notification);
        }
    }
    critical_section_exit(&s_lock);
    rule_engine_watch(now_ms);
    return true;
}

void input_watch_init(void) {
    critical_section_init(&s_lock);
    memset(s_inputs, 0, sizeof(s_inputs));
}

void input_watch_start(void) {
    add_repeating_timer_ms(-(int32_t)GPIO_INPUT_POLL_MS, poll_inputs, nullptr, &s_timer);
}

bool input_watch_set(const input_config_t* config) {
    critical_section_enter_blocking(&s_lock);
    bool ok = gpio_input_set(s_inputs, config);
    critical_section_exit(&s_lock);
    return ok;
}
