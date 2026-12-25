#ifndef FAILSAFE_H
#define FAILSAFE_H

// Outputs that the board sets by itself after too long without the server.
// Pure logic, tested on the host. firmware/esp32/main has the same file.

#include <stdbool.h>
#include <stdint.h>
#include <string.h>

#define MAX_FAILSAFE_OUTPUTS 16
#define MIN_FAILSAFE_TIMEOUT_MS 1000u
#define MAX_FAILSAFE_TIMEOUT_MS 86400000u  // one day
// A connection that drops sooner than this does not count as a return of the
// server, so a link that keeps flapping cannot postpone the outputs forever.
#define FAILSAFE_STABLE_MS 5000u

typedef struct {
    uint8_t pin;
    bool high;
} failsafe_output_t;

// What the script asks for. No outputs means no fail-safe.
typedef struct {
    uint32_t timeout_ms;
    uint8_t count;
    failsafe_output_t outputs[MAX_FAILSAFE_OUTPUTS];
} failsafe_config_t;

typedef struct {
    failsafe_config_t config;
    bool connected;
    bool applied;
    uint32_t connected_at_ms;
    uint32_t last_online_ms;
} failsafe_t;

static inline void failsafe_configure(failsafe_t *state, const failsafe_config_t *config,
                                      uint32_t now_ms) {
    memset(state, 0, sizeof(*state));
    state->config = *config;
    state->connected_at_ms = now_ms;
    state->last_online_ms = now_ms;
}

// Call it often. True once per outage, when the outputs have to be set.
static inline bool failsafe_poll(failsafe_t *state, bool connected, uint32_t now_ms) {
    if (state->config.count == 0) return false;
    if (connected) {
        if (!state->connected) state->connected_at_ms = now_ms;
        if (now_ms - state->connected_at_ms >= FAILSAFE_STABLE_MS) {
            state->last_online_ms = now_ms;
            state->applied = false;
        }
        state->connected = true;
        return false;
    }
    state->connected = false;
    if (state->applied || now_ms - state->last_online_ms < state->config.timeout_ms) return false;
    state->applied = true;
    return true;
}

#endif
