#ifndef LOCAL_RULES_H
#define LOCAL_RULES_H

// Rules that the board follows by itself, also without a server: "a click on
// this pin toggles that one". Pure logic, tested on the host.
// firmware/esp32/main has the same file.

#include "gpio_input.h"

#define MAX_LOCAL_RULES 16
#define MAX_RULE_FOR_MS 86400000u  // one day
#define RULE_ANALOG_POLL_MS 1000u

// What starts a rule: one input_event_t, or one of these.
#define RULE_WHEN_ABOVE (1 << 5)
#define RULE_WHEN_BELOW (1 << 6)

typedef enum { RULE_SET_LOW = 0, RULE_SET_HIGH = 1, RULE_SET_TOGGLE = 2 } rule_state_t;

// Saved in flash as it is: keep the layout, or change LOCAL_RULES_VERSION.
typedef struct {
    uint32_t for_ms;  // Then the output goes to the other state. 0: it stays
    uint16_t level;   // For above and below, 0 to 4095
    uint8_t when_pin;
    uint8_t when;
    uint8_t pull;  // worker_gpio_pull_t
    uint8_t only_offline;
    uint8_t set_pin;
    uint8_t set_state;
} local_rule_t;

#define LOCAL_RULES_VERSION 1u

typedef struct {
    uint32_t count;
    local_rule_t rules[MAX_LOCAL_RULES];
} local_rules_config_t;

typedef struct {
    gpio_input_t input;
    volatile bool pending;  // The input event happened
    bool past;              // The analog value is on the other side of the level
    bool timing;
    bool end_high;
    uint32_t started_ms;
} local_rule_state_t;

typedef struct {
    local_rules_config_t config;
    local_rule_state_t states[MAX_LOCAL_RULES];
    uint32_t last_analog_ms;
    bool analog_read;
} local_rules_t;

typedef struct {
    uint16_t (*read_analog)(uint8_t pin);
    bool (*output_is_high)(uint8_t pin);
    void (*set_output)(uint8_t pin, bool high);
    void (*changed)(uint8_t rule, uint8_t pin, bool high);
} local_rules_io_t;

static inline bool rule_is_analog(const local_rule_t *rule) {
    return rule->when == RULE_WHEN_ABOVE || rule->when == RULE_WHEN_BELOW;
}

// Do not run it at the same time as local_rules_watch.
static inline void local_rules_configure(local_rules_t *state, const local_rules_config_t *config) {
    memset(state, 0, sizeof(*state));
    state->config = *config;
    for (uint32_t i = 0; i < config->count; i++) {
        const local_rule_t *rule = &config->rules[i];
        if (rule_is_analog(rule)) continue;
        input_config_t *input = &state->states[i].input.config;
        input->pin = rule->when_pin;
        input->events = rule->when;
        input->pressed_high = rule->pull == 2;  // WORKER_PULL_DOWN
        input->debounce_ms = DEFAULT_DEBOUNCE_MS;
        input->long_press_ms = DEFAULT_LONG_PRESS_MS;
        // Only wait for a second click when a rule needs it.
        for (uint32_t j = 0; j < config->count; j++) {
            if (config->rules[j].when_pin == rule->when_pin &&
                config->rules[j].when == INPUT_EVENT_DOUBLE_CLICK) {
                input->double_click_ms = DEFAULT_DOUBLE_CLICK_MS;
            }
        }
    }
}

// Call it often, from a timer, with the level of the pin of each rule.
static inline void local_rule_watch(local_rules_t *state, uint32_t i, bool raw, uint32_t now_ms) {
    local_rule_state_t *rule = &state->states[i];
    bool first = !rule->input.seeded;
    uint8_t events = gpio_input_poll(&rule->input, raw, now_ms);
    // A level that is already there when the rule starts counts too.
    if (first) events = state->config.rules[i].when & (raw ? INPUT_EVENT_HIGH : INPUT_EVENT_LOW);
    if (events) rule->pending = true;
}

static inline void local_rule_set(local_rules_t *state, const local_rules_io_t *io, uint32_t i,
                                  bool high) {
    uint8_t pin = state->config.rules[i].set_pin;
    // The last rule wins: an earlier one no longer ends on this output.
    for (uint32_t j = 0; j < state->config.count; j++) {
        if (state->config.rules[j].set_pin == pin) state->states[j].timing = false;
    }
    io->set_output(pin, high);
    io->changed((uint8_t)i, pin, high);
}

// Call it often, from the task that owns the outputs.
static inline void local_rules_run(local_rules_t *state, const local_rules_io_t *io, bool connected,
                                   uint32_t now_ms) {
    bool read_analog = !state->analog_read || now_ms - state->last_analog_ms >= RULE_ANALOG_POLL_MS;
    if (read_analog) {
        state->analog_read = true;
        state->last_analog_ms = now_ms;
    }
    for (uint32_t i = 0; i < state->config.count; i++) {
        const local_rule_t *rule = &state->config.rules[i];
        local_rule_state_t *current = &state->states[i];
        bool allowed = !(rule->only_offline && connected);
        bool fire = false;
        if (current->pending) {
            current->pending = false;
            fire = allowed;
        }
        if (rule_is_analog(rule) && read_analog) {
            uint16_t value = allowed ? io->read_analog(rule->when_pin) : 0;
            bool past = allowed && (rule->when == RULE_WHEN_ABOVE ? value > rule->level
                                                                  : value < rule->level);
            fire = past && !current->past;
            current->past = past;
        }
        if (fire) {
            bool high = rule->set_state == RULE_SET_TOGGLE ? !io->output_is_high(rule->set_pin)
                                                           : rule->set_state == RULE_SET_HIGH;
            local_rule_set(state, io, i, high);
            if (rule->for_ms) {
                current->timing = true;
                current->end_high = !high;
                current->started_ms = now_ms;
            }
        } else if (current->timing && now_ms - current->started_ms >= rule->for_ms) {
            local_rule_set(state, io, i, current->end_high);
        }
    }
}

#endif
