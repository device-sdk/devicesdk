#include "rule_engine.h"

#include <stdio.h>

#include "core1_worker.h"
#include "hal.h"
#include "hardware/flash.h"
#include "pico/critical_section.h"
#include "pico/flash.h"
#include "pico/stdlib.h"

namespace {

// Not the last sector: the RP2350 tools can write a marker there.
constexpr uint32_t kFlashOffset = PICO_FLASH_SIZE_BYTES - 2 * FLASH_SECTOR_SIZE;
constexpr uint32_t kMagic = 0x44534C00u + LOCAL_RULES_VERSION;
constexpr uint8_t kLedPin = 99;

struct saved_rules_t {
    uint32_t magic;
    uint32_t owner;  // Hash of the project and the device: a reflash keeps this sector
    uint32_t checksum;
    local_rules_config_t config;
};

// A whole number of flash pages.
constexpr size_t kPagesSize =
    (sizeof(saved_rules_t) + FLASH_PAGE_SIZE - 1) / FLASH_PAGE_SIZE * FLASH_PAGE_SIZE;

local_rules_t s_rules;
critical_section_t s_lock;
uint32_t s_owner = 0;

uint32_t hash(const void* data, size_t size, uint32_t seed = 2166136261u) {
    const uint8_t* bytes = static_cast<const uint8_t*>(data);
    for (size_t i = 0; i < size; i++) seed = (seed ^ bytes[i]) * 16777619u;
    return seed;
}

void write_flash(void* pages) {
    flash_range_erase(kFlashOffset, FLASH_SECTOR_SIZE);
    flash_range_program(kFlashOffset, static_cast<const uint8_t*>(pages), kPagesSize);
}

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

void rule_engine_init(const char* project_id, const char* device_id) {
    critical_section_init(&s_lock);
    s_owner = hash(device_id, strlen(device_id), hash(project_id, strlen(project_id) + 1));
    const saved_rules_t* saved = reinterpret_cast<const saved_rules_t*>(XIP_BASE + kFlashOffset);
    if (saved->magic != kMagic || saved->owner != s_owner ||
        saved->checksum != hash(&saved->config, sizeof(saved->config)) ||
        saved->config.count > MAX_LOCAL_RULES) {
        return;
    }
    printf("[Rules] %lu saved rules\n", (unsigned long)saved->config.count);
    start(&saved->config);
}

bool rule_engine_set(const local_rules_config_t* config) {
    if (memcmp(&s_rules.config, config, sizeof(*config)) == 0) return true;
    start(config);
    alignas(4) static uint8_t pages[kPagesSize];
    memset(pages, 0xFF, sizeof(pages));
    saved_rules_t* saved = reinterpret_cast<saved_rules_t*>(pages);
    saved->magic = kMagic;
    saved->owner = s_owner;
    saved->config = *config;
    saved->checksum = hash(&saved->config, sizeof(saved->config));
    return flash_safe_execute(write_flash, pages, 1000) == PICO_OK;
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
