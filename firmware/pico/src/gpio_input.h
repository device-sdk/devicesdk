#ifndef GPIO_INPUT_H
#define GPIO_INPUT_H

// Watched inputs: noise filter, and clicks, double clicks and long presses.
// Pure logic, tested on the host. firmware/esp32/main has the same file.

#include <stdbool.h>
#include <stdint.h>
#include <string.h>

#define MAX_GPIO_INPUTS 32
#define GPIO_INPUT_POLL_MS 5u
#define DEFAULT_DEBOUNCE_MS 10
#define MAX_DEBOUNCE_MS 1000
#define DEFAULT_DOUBLE_CLICK_MS 300
#define MAX_DOUBLE_CLICK_MS 2000
#define DEFAULT_LONG_PRESS_MS 600
#define MIN_LONG_PRESS_MS 100
#define MAX_LONG_PRESS_MS 30000

typedef enum {
    INPUT_EVENT_LOW = 1 << 0,
    INPUT_EVENT_HIGH = 1 << 1,
    INPUT_EVENT_CLICK = 1 << 2,
    INPUT_EVENT_DOUBLE_CLICK = 1 << 3,
    INPUT_EVENT_LONG_PRESS = 1 << 4,
    // Only in the messages to the server: a local rule set an output
    RULE_EVENT_LOW = 1 << 5,
    RULE_EVENT_HIGH = 1 << 6,
} input_event_t;

#define INPUT_LEVEL_EVENTS (INPUT_EVENT_LOW | INPUT_EVENT_HIGH)
#define INPUT_BUTTON_EVENTS (INPUT_EVENT_CLICK | INPUT_EVENT_DOUBLE_CLICK | INPUT_EVENT_LONG_PRESS)

typedef struct {
    uint8_t pin;
    uint8_t events;            // The events to report. None: the input is not watched.
    bool pressed_high;         // Level of a pressed button
    uint16_t debounce_ms;      // A level counts after it is stable for this long
    uint16_t double_click_ms;  // 0: report each click at once, without double clicks
    uint16_t long_press_ms;
} input_config_t;

typedef struct {
    input_config_t config;
    bool seeded;
    bool level;  // After the filter
    bool raw;
    bool ignore_press;  // Until the release: held since the start, or already long
    bool one_click;     // Waits for a second click
    uint32_t raw_since_ms;
    uint32_t pressed_at_ms;
    uint32_t released_at_ms;
} gpio_input_t;

static inline uint8_t input_level_changed(gpio_input_t *in, uint32_t now_ms) {
    uint8_t events = in->level ? INPUT_EVENT_HIGH : INPUT_EVENT_LOW;
    if (in->level == in->config.pressed_high) {
        in->pressed_at_ms = now_ms;
        in->ignore_press = false;
        return events;
    }
    in->released_at_ms = now_ms;
    if (in->ignore_press) return events;
    if (in->one_click) {
        in->one_click = false;
        return events | INPUT_EVENT_DOUBLE_CLICK;
    }
    if (in->config.double_click_ms == 0) return events | INPUT_EVENT_CLICK;
    in->one_click = true;
    return events;
}

// Call it often with the level of the pin. Returns the events, as bits.
static inline uint8_t gpio_input_poll(gpio_input_t *in, bool raw, uint32_t now_ms) {
    if (in->config.events == 0) return 0;
    if (!in->seeded) {
        in->seeded = true;
        in->level = in->raw = raw;
        in->raw_since_ms = now_ms;
        in->ignore_press = true;
        in->one_click = false;
        return 0;
    }
    if (raw != in->raw) {
        in->raw = raw;
        in->raw_since_ms = now_ms;
    }
    uint8_t events = 0;
    if (in->raw != in->level && now_ms - in->raw_since_ms >= in->config.debounce_ms) {
        in->level = in->raw;
        events = input_level_changed(in, now_ms);
    }
    bool pressed = in->level == in->config.pressed_high;
    if (pressed && !in->ignore_press && now_ms - in->pressed_at_ms >= in->config.long_press_ms) {
        in->ignore_press = true;
        in->one_click = false;
        events |= INPUT_EVENT_LONG_PRESS;
    }
    if (!pressed && in->one_click && now_ms - in->released_at_ms >= in->config.double_click_ms) {
        in->one_click = false;
        events |= INPUT_EVENT_CLICK;
    }
    return events & in->config.events;
}

// Puts a pin in the table, in place of what it had. False when the table is full.
static inline bool gpio_input_set(gpio_input_t inputs[MAX_GPIO_INPUTS], const input_config_t *config) {
    gpio_input_t *slot = NULL;
    for (int i = 0; i < MAX_GPIO_INPUTS; i++) {
        bool used = inputs[i].config.events != 0;
        if (used && inputs[i].config.pin == config->pin) {
            slot = &inputs[i];
            break;
        }
        if (!used && !slot) slot = &inputs[i];
    }
    if (!slot) return config->events == 0;
    memset(slot, 0, sizeof(*slot));
    slot->config = *config;
    return true;
}

// JSON names of a message to the server about `event`.
static inline const char *input_message_type(uint8_t event) {
    if (event & INPUT_LEVEL_EVENTS) return "gpio_state_changed";
    return event & INPUT_BUTTON_EVENTS ? "button_event" : "local_rule";
}

static inline const char *input_message_field(uint8_t event) {
    return event & INPUT_BUTTON_EVENTS ? "event" : "state";
}

static inline const char *input_event_name(uint8_t event) {
    switch (event) {
        case INPUT_EVENT_CLICK: return "click";
        case INPUT_EVENT_DOUBLE_CLICK: return "double_click";
        case INPUT_EVENT_LONG_PRESS: return "long_press";
        case INPUT_EVENT_HIGH:
        case RULE_EVENT_HIGH: return "high";
        default: return "low";
    }
}

// 0 when there is no such event.
static inline uint8_t input_event_from_name(const char *name) {
    for (uint8_t event = INPUT_EVENT_LOW; event <= INPUT_EVENT_LONG_PRESS; event <<= 1) {
        if (strcmp(name, input_event_name(event)) == 0) return event;
    }
    return 0;
}

#endif
