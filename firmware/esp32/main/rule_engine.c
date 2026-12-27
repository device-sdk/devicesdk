#include "rule_engine.h"

static local_rules_t s_rules;

uint32_t rule_engine_count(void) {
    return s_rules.config.count;
}

#ifdef UNIT_TEST

bool rule_engine_set(const local_rules_config_t *config) {
    local_rules_configure(&s_rules, config);
    return true;
}

#else

#include "command_queue.h"
#include "driver/gpio.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "hal.h"
#include "input_watch.h"
#include "nvs.h"
#include "response_queue.h"

static const char *TAG = "Rules";
#define NVS_NAMESPACE "rules"
#define NVS_KEY "v1"
_Static_assert(LOCAL_RULES_VERSION == 1, "rename NVS_KEY with the version");

extern QueueHandle_t gpio_notification_queue;

static portMUX_TYPE s_lock = portMUX_INITIALIZER_UNLOCKED;

static void set_output(uint8_t pin, bool high) {
    devicesdk_hal_set_gpio(pin, high ? GPIO_STATE_HIGH : GPIO_STATE_LOW);
}

static void output_changed(uint8_t rule, uint8_t pin, bool high) {
    ESP_LOGI(TAG, "Rule %u sets pin %u %s", rule, pin, high ? "high" : "low");
    gpio_notification_t notification = {
        .pin = pin, .event = high ? RULE_EVENT_HIGH : RULE_EVENT_LOW, .rule = rule};
    xQueueSend(gpio_notification_queue, &notification, 0);
}

static const local_rules_io_t s_io = {
    .read_analog = devicesdk_hal_get_gpio_analog,
    .output_is_high = devicesdk_hal_output_is_high,
    .set_output = set_output,
    .changed = output_changed,
};

static bool start(const local_rules_config_t *config) {
    for (uint32_t i = 0; i < config->count; i++) {
        const local_rule_t *rule = &config->rules[i];
        devicesdk_hal_keep_led(rule->set_pin);
        if (rule_is_analog(rule)) continue;
        gpio_pull_t pull = rule->pull == WORKER_PULL_UP     ? GPIO_PULL_UP
                           : rule->pull == WORKER_PULL_DOWN ? GPIO_PULL_DOWN
                                                            : GPIO_PULL_NONE;
        devicesdk_hal_configure_gpio_input(rule->when_pin, pull);
    }
    taskENTER_CRITICAL(&s_lock);
    local_rules_configure(&s_rules, config);
    taskEXIT_CRITICAL(&s_lock);
    return config->count == 0 || input_watch_start();
}

void rule_engine_init(void) {
    nvs_handle_t handle;
    if (nvs_open(NVS_NAMESPACE, NVS_READONLY, &handle) != ESP_OK) return;
    local_rules_config_t config;
    size_t size = sizeof(config);
    bool ok = nvs_get_blob(handle, NVS_KEY, &config, &size) == ESP_OK && size == sizeof(config) &&
              config.count <= MAX_LOCAL_RULES;
    nvs_close(handle);
    if (!ok || config.count == 0) return;
    ESP_LOGI(TAG, "%u saved rules", (unsigned)config.count);
    start(&config);
}

bool rule_engine_set(const local_rules_config_t *config) {
    if (memcmp(&s_rules.config, config, sizeof(*config)) == 0) return true;
    if (!start(config)) return false;
    nvs_handle_t handle;
    if (nvs_open(NVS_NAMESPACE, NVS_READWRITE, &handle) != ESP_OK) return false;
    bool ok = nvs_set_blob(handle, NVS_KEY, config, sizeof(*config)) == ESP_OK &&
              nvs_commit(handle) == ESP_OK;
    nvs_close(handle);
    return ok;
}

void rule_engine_watch(uint32_t now_ms) {
    for (uint32_t i = 0; i < s_rules.config.count; i++) {
        taskENTER_CRITICAL(&s_lock);
        const local_rule_t *rule = &s_rules.config.rules[i];
        if (i < s_rules.config.count && !rule_is_analog(rule)) {
            local_rule_watch(&s_rules, i, gpio_get_level(rule->when_pin), now_ms);
        }
        taskEXIT_CRITICAL(&s_lock);
    }
}

void rule_engine_run(bool connected, uint32_t now_ms) {
    local_rules_run(&s_rules, &s_io, connected, now_ms);
}

#endif
