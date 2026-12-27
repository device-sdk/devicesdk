#ifndef OFFLINE_READINGS_H
#define OFFLINE_READINGS_H

// The board reads its sensors by itself while there is no server, and sends
// the readings when the server is back. Pure logic, tested on the host.
// firmware/esp32/main has the same file.

#include <math.h>
#include <stdio.h>

#include "reading_log.h"

#define MAX_OFFLINE_READINGS 8
#define MAX_OFFLINE_NAME_LEN 32
#define MAX_OFFLINE_EVERY_S 86400u
#define OFFLINE_BATCH 16
#define OFFLINE_ANSWER_S 10u
#define OFFLINE_TRIES 3
#define OFFLINE_MESSAGE_MAX (OFFLINE_BATCH * 100 + 80)

typedef enum {
    OFFLINE_ANALOG = 0,
    OFFLINE_DIGITAL,
    OFFLINE_CHIP_TEMPERATURE,
    OFFLINE_DS18B20,
    OFFLINE_DHT_CELSIUS,
    OFFLINE_DHT_HUMIDITY,
    OFFLINE_COUNTER,
    OFFLINE_SOURCES,
} offline_source_t;

// Saved in flash as it is: keep the layout, or change OFFLINE_CONFIG_VERSION.
typedef struct {
    char entity_id[MAX_OFFLINE_NAME_LEN + 1];
    uint8_t source;  // offline_source_t
    uint8_t pin;
    uint8_t model;  // dht_model_t
    uint8_t has_rom;
    uint8_t rom[8];
    float scale;
    float offset;
} offline_reading_t;

#define OFFLINE_CONFIG_VERSION 1u

typedef struct {
    uint32_t every_s;
    uint32_t count;
    offline_reading_t readings[MAX_OFFLINE_READINGS];
} offline_config_t;

static inline const char *offline_source_name(uint8_t source) {
    static const char *const names[OFFLINE_SOURCES] = {"analog",      "digital",      "chip_temperature", "ds18b20",
                                                       "dht_celsius", "dht_humidity", "counter"};
    return names[source];
}

// OFFLINE_SOURCES when there is no such sensor.
static inline uint8_t offline_source_from_name(const char *name) {
    uint8_t source = 0;
    while (source < OFFLINE_SOURCES && strcmp(name, offline_source_name(source)) != 0) source++;
    return source;
}

// Only what needs no escaping in JSON.
static inline bool offline_set_entity_id(offline_reading_t *reading, const char *id) {
    size_t len = strlen(id);
    if (len == 0 || len > MAX_OFFLINE_NAME_LEN) return false;
    if (strspn(id, "abcdefghijklmnopqrstuvwxyz0123456789_.-") != len) return false;
    memcpy(reading->entity_id, id, len + 1);
    return true;
}

typedef struct {
    // `again`: the sensor is the one of the previous call, so use its answer.
    bool (*read)(const offline_reading_t *reading, bool again, float *value);
    void (*send)(const char *json);
    bool (*save)(const offline_config_t *config);
} offline_io_t;

typedef struct {
    offline_config_t config;
    offline_config_t next_config;  // Waits for the readings of the old one to leave
    bool has_next_config;
    bool log_works;
    reading_log_t log;

    // The clock of the board: Unix time = clock_base_s + uptime. After a power
    // cut it goes on from the newest reading, until the server gives the time.
    uint32_t clock_base_s;
    uint8_t clock;
    bool clock_set;
    uint8_t late_clock;  // Readings of this clock are off by late_by_s
    bool has_late_clock;
    uint32_t late_by_s;

    bool connected;
    bool ask;  // Send a message also without readings, to get the time
    bool waiting;
    uint8_t tries;
    uint8_t batch_count;
    uint32_t batch;
    uint32_t sent_at_s;
    uint32_t last_read_s;
} offline_state_t;

static inline void offline_init(offline_state_t *state, const offline_config_t *config,
                                const reading_log_io_t *log_io, uint32_t magic) {
    memset(state, 0, sizeof(*state));
    if (config) state->config = *config;
    state->log_works = reading_log_init(&state->log, log_io, magic);
    state->clock_base_s = state->log.last_time_s;
    state->clock = (uint8_t)(state->log.last_clock + 1);
}

static inline bool offline_use_config(offline_state_t *state, const offline_io_t *io,
                                      const offline_config_t *config, uint32_t uptime_s) {
    state->config = *config;
    state->last_read_s = uptime_s;
    return io->save(config);
}

// False: the configuration cannot be saved.
static inline bool offline_configure(offline_state_t *state, const offline_io_t *io,
                                     const offline_config_t *config, uint32_t uptime_s) {
    if (!state->log_works && config->count > 0) return false;
    state->has_next_config = false;
    if (memcmp(&state->config, config, sizeof(*config)) == 0) return true;
    // A saved reading only knows its position in the configuration.
    if (state->log.waiting > 0) {
        state->next_config = *config;
        state->has_next_config = true;
        return true;
    }
    return offline_use_config(state, io, config, uptime_s);
}

static inline void offline_send(offline_state_t *state, const offline_io_t *io, uint32_t uptime_s) {
    static char json[OFFLINE_MESSAGE_MAX];
    log_reading_t batch[OFFLINE_BATCH];
    // The first message has no readings: its answer gives the time.
    uint32_t count = state->clock_set ? reading_log_peek(&state->log, batch, OFFLINE_BATCH) : 0;
    char *out = json;
    out += sprintf(out, "{\"type\":\"offline_readings\",\"payload\":{\"batch\":%u,\"readings\":[",
                   (unsigned)++state->batch);
    bool first = true;
    for (uint32_t i = 0; i < count; i++) {
        if (batch[i].index >= state->config.count) continue;
        uint32_t time_s = batch[i].time_s;
        if (state->has_late_clock && batch[i].clock == state->late_clock) time_s += state->late_by_s;
        out += sprintf(out, "%s{\"entity_id\":\"%s\",\"value\":%.7g,\"at\":%lu}", first ? "" : ",",
                       state->config.readings[batch[i].index].entity_id, (double)batch[i].value,
                       (unsigned long)time_s);
        first = false;
    }
    strcpy(out, "]}}");
    state->batch_count = (uint8_t)count;
    state->waiting = true;
    state->sent_at_s = uptime_s;
    io->send(json);
}

// The server has the batch, and says what time it is.
static inline void offline_answered(offline_state_t *state, const offline_io_t *io, uint32_t batch,
                                    uint32_t unix_s, uint32_t uptime_s) {
    if (!state->waiting || batch != state->batch) return;
    state->waiting = false;
    state->ask = false;
    state->tries = 0;
    if (!state->clock_set) {
        state->late_by_s = unix_s - (state->clock_base_s + uptime_s);
        state->late_clock = state->clock++;
        state->has_late_clock = true;
        state->clock_set = true;
        // After a power cut, the clock goes on from here.
        if (state->config.count > 0) {
            reading_log_add(&state->log, unix_s, state->clock, MAX_OFFLINE_READINGS, 0, 0);
        }
    }
    state->clock_base_s = unix_s - uptime_s;
    reading_log_sent(&state->log, state->batch_count);
    state->batch_count = 0;
    if (state->has_next_config && state->log.waiting == 0) {
        state->has_next_config = false;
        offline_use_config(state, io, &state->next_config, uptime_s);
    }
}

static inline bool offline_same_sensor(const offline_reading_t *a, const offline_reading_t *b) {
    bool dht = (a->source == OFFLINE_DHT_CELSIUS || a->source == OFFLINE_DHT_HUMIDITY) &&
               (b->source == OFFLINE_DHT_CELSIUS || b->source == OFFLINE_DHT_HUMIDITY);
    return dht && a->pin == b->pin;
}

static inline void offline_read_all(offline_state_t *state, const offline_io_t *io, uint32_t uptime_s) {
    for (uint32_t i = 0; i < state->config.count; i++) {
        const offline_reading_t *reading = &state->config.readings[i];
        float value;
        bool again = i > 0 && offline_same_sensor(reading - 1, reading);
        if (!io->read(reading, again, &value)) continue;
        value = value * reading->scale + reading->offset;
        if (!isfinite(value)) continue;
        reading_log_add(&state->log, state->clock_base_s + uptime_s, state->clock, (uint8_t)i, value,
                        READING_WAITS);
    }
}

// Call it often, from the task that reads the sensors.
static inline void offline_run(offline_state_t *state, const offline_io_t *io, bool connected,
                               uint32_t uptime_s) {
    if (!state->log_works) return;
    if (connected != state->connected) {
        state->connected = connected;
        state->waiting = false;
        state->tries = 0;
        state->ask = true;
        state->last_read_s = uptime_s;
    }
    if (!connected) {
        if (state->config.count > 0 && uptime_s - state->last_read_s >= state->config.every_s) {
            state->last_read_s = uptime_s;
            offline_read_all(state, io, uptime_s);
        }
        return;
    }
    if (state->config.count == 0 && state->log.waiting == 0) return;
    if (!state->ask && state->log.waiting == 0) return;
    if (state->waiting) {
        if (uptime_s - state->sent_at_s < OFFLINE_ANSWER_S) return;
        state->waiting = false;
    }
    // An older server does not answer.
    if (state->tries == OFFLINE_TRIES) return;
    state->tries++;
    offline_send(state, io, uptime_s);
}

#endif
