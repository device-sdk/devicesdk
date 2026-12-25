#ifndef PULSE_COUNTER_H
#define PULSE_COUNTER_H

// Counts the pulses of a pin, or the steps of a quadrature encoder, from the
// interrupts of the pins. Pure logic, tested on the host. The ESP32 and the
// Pico firmware have the same file.
//
// No tables or switches: on the ESP32 this runs from IRAM, where the constants
// that they create in flash cannot be read while the flash is being written.

#include <stdbool.h>
#include <stdint.h>
#include <string.h>

#define MAX_PULSE_COUNTERS 8
#define MAX_PULSE_DEBOUNCE_US 100000u

typedef enum {
    PULSE_EDGE_RISING = 0,
    PULSE_EDGE_FALLING = 1,
    PULSE_EDGE_BOTH = 2
} pulse_edge_t;

typedef struct {
    uint8_t pin;
    uint8_t pin_b;  // second pin of an encoder
    bool encoder;
    uint8_t edge;  // pulse_edge_t; an encoder uses every edge
    uint8_t pull;  // pull of both pins, in the enum of the command queue
    uint32_t debounce_us;
} pulse_counter_config_t;

typedef struct {
    pulse_counter_config_t config;
    bool used;
    int32_t count;
    bool level;           // where the pin settled, for the debounce
    uint32_t last_edge_us;
    uint8_t phase;        // last position of the encoder, 0 to 3
    uint32_t since_ms;    // when the count started at zero
} pulse_counter_t;

#define PULSE_INLINE static inline __attribute__((always_inline))

PULSE_INLINE uint8_t pulse_counter_phase(bool a, bool b) {
    // The two bits are a Gray code: 00, 01, 11, 10.
    return (uint8_t)(a ? (b ? 2 : 3) : (b ? 1 : 0));
}

// The interrupt must come on every edge, not only on those that count.
PULSE_INLINE bool pulse_counter_needs_every_edge(const pulse_counter_config_t *config) {
    return config->encoder || config->debounce_us > 0 || config->edge == PULSE_EDGE_BOTH;
}

// One interrupt. `a` and `b` are the levels of the pins now.
PULSE_INLINE void pulse_counter_on_edge(pulse_counter_t *counter, bool a, bool b,
                                        uint32_t now_us) {
    const pulse_counter_config_t *config = &counter->config;
    if (config->encoder) {
        uint8_t phase = pulse_counter_phase(a, b);
        uint8_t step = (uint8_t)((phase - counter->phase) & 3);
        // Two positions at once: a step was missed and its direction is unknown.
        if (step == 1) counter->count++;
        if (step == 3) counter->count--;
        counter->phase = phase;
        return;
    }
    if (config->debounce_us == 0) {
        counter->count++;
        return;
    }
    // A contact bounces after it moves, not before: an edge is real when the pin
    // was quiet until now, and then it leaves the level where the pin was.
    if (now_us - counter->last_edge_us >= config->debounce_us) {
        bool rising = !counter->level;
        if (config->edge == PULSE_EDGE_BOTH || rising == (config->edge == PULSE_EDGE_RISING)) {
            counter->count++;
        }
    }
    counter->last_edge_us = now_us;
    counter->level = a;
}

static inline bool pulse_counter_same_config(const pulse_counter_config_t *x,
                                             const pulse_counter_config_t *y) {
    return x->pin == y->pin && x->encoder == y->encoder &&
           (!x->encoder || x->pin_b == y->pin_b) && x->edge == y->edge && x->pull == y->pull &&
           x->debounce_us == y->debounce_us;
}

// The slot for this configuration: the one that counts on the pin already, or a
// free one. NULL, and why, when there is none.
static inline pulse_counter_t *pulse_counter_slot(pulse_counter_t *counters,
                                                  const pulse_counter_config_t *config,
                                                  const char **error) {
    pulse_counter_t *slot = NULL;
    for (int i = 0; i < MAX_PULSE_COUNTERS; i++) {
        pulse_counter_t *counter = &counters[i];
        if (!counter->used) {
            if (!slot) slot = counter;
            continue;
        }
        const pulse_counter_config_t *other = &counter->config;
        if (other->pin == config->pin) continue;
        if ((other->encoder && (other->pin_b == config->pin ||
                                (config->encoder && other->pin_b == config->pin_b))) ||
            (config->encoder && other->pin == config->pin_b)) {
            *error = "Another counter uses this pin";
            return NULL;
        }
    }
    for (int i = 0; i < MAX_PULSE_COUNTERS; i++) {
        if (counters[i].used && counters[i].config.pin == config->pin) return &counters[i];
    }
    if (!slot) *error = "Too many counters (8 at most)";
    return slot;
}

static inline void pulse_counter_start(pulse_counter_t *counter,
                                       const pulse_counter_config_t *config, bool a, bool b,
                                       uint32_t now_us, uint32_t now_ms) {
    memset(counter, 0, sizeof(*counter));
    counter->config = *config;
    counter->used = true;
    counter->level = a;
    // The first edge is real, however soon it comes.
    counter->last_edge_us = now_us - config->debounce_us;
    counter->phase = pulse_counter_phase(a, b);
    counter->since_ms = now_ms;
}

#endif
