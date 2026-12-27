#include "input_watch.h"

#ifdef UNIT_TEST

static gpio_input_t s_inputs[MAX_GPIO_INPUTS];

bool input_watch_set(const input_config_t *config) {
    return gpio_input_set(s_inputs, config);
}

#else

#include "driver/gpio.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "response_queue.h"
#include "rule_engine.h"

static const char *TAG = "Inputs";

extern QueueHandle_t gpio_notification_queue;

static gpio_input_t s_inputs[MAX_GPIO_INPUTS];
static portMUX_TYPE s_lock = portMUX_INITIALIZER_UNLOCKED;
static esp_timer_handle_t s_timer = NULL;

static void poll_inputs(void *arg) {
    (void)arg;
    uint32_t now_ms = (uint32_t)(esp_timer_get_time() / 1000);
    for (int i = 0; i < MAX_GPIO_INPUTS; i++) {
        gpio_input_t *input = &s_inputs[i];
        taskENTER_CRITICAL(&s_lock);
        uint8_t pin = input->config.pin;
        uint8_t events = input->config.events
                             ? gpio_input_poll(input, gpio_get_level(pin), now_ms) : 0;
        taskEXIT_CRITICAL(&s_lock);
        while (events) {
            gpio_notification_t notification = {.pin = pin, .event = events & -events};
            events &= events - 1;
            xQueueSend(gpio_notification_queue, &notification, 0);
        }
    }
    rule_engine_watch(now_ms);
}

bool input_watch_start(void) {
    if (s_timer) return true;
    const esp_timer_create_args_t args = {.callback = poll_inputs, .name = "inputs",
                                          .skip_unhandled_events = true};
    if (esp_timer_create(&args, &s_timer) != ESP_OK) return false;
    if (esp_timer_start_periodic(s_timer, GPIO_INPUT_POLL_MS * 1000) == ESP_OK) return true;
    ESP_LOGE(TAG, "Cannot start the timer");
    esp_timer_delete(s_timer);
    s_timer = NULL;
    return false;
}

bool input_watch_set(const input_config_t *config) {
    taskENTER_CRITICAL(&s_lock);
    bool ok = gpio_input_set(s_inputs, config);
    taskEXIT_CRITICAL(&s_lock);
    return ok && (config->events == 0 || input_watch_start());
}

#endif
