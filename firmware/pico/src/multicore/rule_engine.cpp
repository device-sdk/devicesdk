#include "rule_engine.h"

#include <stdio.h>

#include "core1_worker.h"
#include "hal.h"
#include "pico/critical_section.h"
#include "pico/stdlib.h"
#include "saved_config.h"

namespace {

constexpr uint32_t kMagic = 0x44534C00u + LOCAL_RULES_VERSION;
constexpr uint8_t kLedPin = 99;

local_rules_t s_rules;
critical_section_t s_lock;

void set_output(uint8_t pin, bool high) {
    hal_set_gpio(pin, high ? GPIO_STATE_HIGH : GPIO_STATE_LOW);
}

void output_changed(uint8_t rule, uint8_t pin, bool high) {
    printf("[Rules] rule %u sets pin %u %s\n", rule, pin, high ? "high" : "low");
    gpio_notification_t notification = {pin, (uint8_t)(high ? RULE_EVENT_HIGH : RULE_EVENT_LOW), rule};
    queue_try_add(&g_gpio_notification_queue, &notification);
}

const local_rules_io_t kIo = {hal_get_gpio_analog, hal_output_is_high, set_output, output_changed};

void start(const local_rules_config_t* config) {
    for (uint32_t i = 0; i < config->count; i++) {
        const local_rule_t* rule = &config->rules[i];
        if (rule_is_analog(rule)) continue;
        gpio_pull_t pull = rule->pull == WORKER_PULL_UP     ? GPIO_PULL_UP
                           : rule->pull == WORKER_PULL_DOWN ? GPIO_PULL_DOWN
                                                            : GPIO_PULL_NONE;
        hal_configure_gpio_input(rule->when_pin, pull);
    }
    critical_section_enter_blocking(&s_lock);
    local_rules_configure(&s_rules, config);
    critical_section_exit(&s_lock);
}

}  // namespace

void rule_engine_init(void) {
    critical_section_init(&s_lock);
    local_rules_config_t config;
    if (!saved_config_load(SAVED_LOCAL_RULES, kMagic, &config, sizeof(config)) ||
        config.count > MAX_LOCAL_RULES) {
        return;
    }
    printf("[Rules] %lu saved rules\n", (unsigned long)config.count);
    start(&config);
}

bool rule_engine_set(const local_rules_config_t* config) {
    if (memcmp(&s_rules.config, config, sizeof(*config)) == 0) return true;
    start(config);
    return saved_config_save(SAVED_LOCAL_RULES, kMagic, config, sizeof(*config));
}

uint32_t rule_engine_count(void) {
    return s_rules.config.count;
}

bool rule_engine_uses_led(void) {
    for (uint32_t i = 0; i < s_rules.config.count; i++) {
        if (s_rules.config.rules[i].set_pin == kLedPin) return true;
    }
    return false;
}

void rule_engine_watch(uint32_t now_ms) {
    critical_section_enter_blocking(&s_lock);
    for (uint32_t i = 0; i < s_rules.config.count; i++) {
        const local_rule_t* rule = &s_rules.config.rules[i];
        if (!rule_is_analog(rule)) local_rule_watch(&s_rules, i, gpio_get(rule->when_pin), now_ms);
    }
    critical_section_exit(&s_lock);
}

void rule_engine_run(bool connected, uint32_t now_ms) {
    local_rules_run(&s_rules, &kIo, connected, now_ms);
}
