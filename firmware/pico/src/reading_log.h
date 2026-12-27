#ifndef READING_LOG_H
#define READING_LOG_H

// Keeps readings in flash until the server has them: a ring of sectors, where
// the oldest one makes room when all are full. Pure logic, tested on the host.
// firmware/esp32/main has the same file.

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#define READING_LOG_SECTOR_SIZE 4096u
#define READING_LOG_SECTORS 12u
#define READING_LOG_SIZE (READING_LOG_SECTORS * READING_LOG_SECTOR_SIZE)

typedef struct {
    uint32_t time_s;  // Unix time, by the clock `clock` of the board
    float value;
    uint8_t index;  // Position in the configuration
    uint8_t clock;
    uint8_t state;  // READING_WAITS, or 0 when the server has it
    uint8_t check;  // Finds a reading that a power cut left half written
} log_reading_t;

#define READING_WAITS 0xFF
#define READING_LOG_HEADER_SIZE 8u
#define READING_LOG_SLOTS ((READING_LOG_SECTOR_SIZE - READING_LOG_HEADER_SIZE) / sizeof(log_reading_t))

// Offsets are from the start of the area. Written bits only go from 1 to 0.
typedef struct {
    bool (*read)(uint32_t offset, void *data, size_t size);
    bool (*write)(uint32_t offset, const void *data, size_t size);
    bool (*erase_sector)(uint32_t offset);
} reading_log_io_t;

typedef struct {
    uint32_t sector;
    uint32_t slot;
} log_position_t;

typedef struct {
    const reading_log_io_t *io;
    uint32_t magic;
    uint32_t sequence;     // Number of the sector in use, goes up by one each time
    log_position_t write;  // The next free slot
    log_position_t next;   // The first reading to send is here or later
    uint32_t waiting;
    // Of the newest reading. 0 when there is none.
    uint32_t last_time_s;
    uint8_t last_clock;
} reading_log_t;

static inline uint32_t log_offset(log_position_t position) {
    return position.sector * READING_LOG_SECTOR_SIZE + READING_LOG_HEADER_SIZE +
           position.slot * sizeof(log_reading_t);
}

static inline uint8_t log_check(const log_reading_t *reading) {
    const uint8_t *bytes = (const uint8_t *)reading;
    uint8_t check = 0x5A;
    for (size_t i = 0; i < offsetof(log_reading_t, state); i++) {
        check = (uint8_t)((check << 1 | check >> 7) ^ bytes[i]);
    }
    return check;
}

static inline bool log_same_position(log_position_t a, log_position_t b) {
    return a.sector == b.sector && a.slot == b.slot;
}

static inline log_position_t log_after(log_position_t position) {
    if (++position.slot == READING_LOG_SLOTS) {
        position.slot = 0;
        position.sector = (position.sector + 1) % READING_LOG_SECTORS;
    }
    return position;
}

static inline bool log_start_sector(reading_log_t *log, uint32_t sector) {
    const uint32_t header[2] = {log->magic, log->sequence + 1};
    uint32_t offset = sector * READING_LOG_SECTOR_SIZE;
    if (!log->io->erase_sector(offset) || !log->io->write(offset, header, sizeof(header))) return false;
    log->sequence++;
    log->write.sector = sector;
    log->write.slot = 0;
    return true;
}

static inline uint32_t log_sector_sequence(const reading_log_t *log, uint32_t sector) {
    uint32_t header[2];
    if (!log->io->read(sector * READING_LOG_SECTOR_SIZE, header, sizeof(header))) return 0;
    return header[0] == log->magic ? header[1] : 0;
}

// False: the flash does not work.
static inline bool reading_log_init(reading_log_t *log, const reading_log_io_t *io, uint32_t magic) {
    memset(log, 0, sizeof(*log));
    log->io = io;
    log->magic = magic;
    uint32_t newest = 0;
    for (uint32_t s = 0; s < READING_LOG_SECTORS; s++) {
        uint32_t sequence = log_sector_sequence(log, s);
        if (sequence > log->sequence) {
            log->sequence = sequence;
            newest = s;
        }
    }
    if (log->sequence == 0) return log_start_sector(log, 0);

    bool found = false;
    log->write.sector = newest;
    log->write.slot = READING_LOG_SLOTS;
    for (uint32_t back = READING_LOG_SECTORS; back-- > 0;) {
        log_position_t position = {(newest + READING_LOG_SECTORS - back) % READING_LOG_SECTORS, 0};
        if (log->sequence <= back || log_sector_sequence(log, position.sector) != log->sequence - back) {
            continue;
        }
        for (; position.slot < READING_LOG_SLOTS; position.slot++) {
            static const uint8_t empty[sizeof(log_reading_t)] = {
                0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
            log_reading_t reading;
            if (!io->read(log_offset(position), &reading, sizeof(reading))) return false;
            if (memcmp(&reading, empty, sizeof(empty)) == 0) {
                if (back == 0) log->write.slot = position.slot;
                break;
            }
            if (reading.check != log_check(&reading)) continue;
            log->last_time_s = reading.time_s;
            log->last_clock = reading.clock;
            if (reading.state != READING_WAITS) continue;
            log->waiting++;
            if (!found) log->next = position;
            found = true;
        }
    }
    if (!found) log->next = log->write;
    return true;
}

// Moves `position` to the next reading to send. False when there is none.
static inline bool log_find_waiting(const reading_log_t *log, log_position_t *position,
                                    log_reading_t *reading) {
    if (position->slot == READING_LOG_SLOTS) return false;
    for (; !log_same_position(*position, log->write); *position = log_after(*position)) {
        if (!log->io->read(log_offset(*position), reading, sizeof(*reading))) return false;
        if (reading->state == READING_WAITS && reading->check == log_check(reading)) return true;
        // The sector in use is full, and the next one is the oldest.
        if (log->write.slot == READING_LOG_SLOTS && position->sector == log->write.sector &&
            position->slot == READING_LOG_SLOTS - 1) {
            return false;
        }
    }
    return false;
}

static inline uint32_t reading_log_peek(const reading_log_t *log, log_reading_t *out, uint32_t max) {
    log_position_t position = log->next;
    uint32_t count = 0;
    while (count < max && count < log->waiting && log_find_waiting(log, &position, &out[count])) {
        count++;
        position = log_after(position);
    }
    return count;
}

// The server has the first `count` readings.
static inline void reading_log_sent(reading_log_t *log, uint32_t count) {
    log_reading_t reading;
    while (count-- > 0 && log->waiting > 0 && log_find_waiting(log, &log->next, &reading)) {
        const uint8_t sent = 0;
        log->io->write(log_offset(log->next) + offsetof(log_reading_t, state), &sent, 1);
        log->next = log_after(log->next);
        log->waiting--;
    }
}

// `state` is READING_WAITS, or 0 to only keep the time.
static inline bool reading_log_add(reading_log_t *log, uint32_t time_s, uint8_t clock, uint8_t index,
                                   float value, uint8_t state) {
    if (log->write.slot == READING_LOG_SLOTS) {
        uint32_t sector = (log->write.sector + 1) % READING_LOG_SECTORS;
        // The oldest readings make room.
        log_position_t position = {sector, 0};
        log_position_t end = {(sector + 1) % READING_LOG_SECTORS, 0};
        log_reading_t old;
        if (log->waiting > 0 && log->next.sector == sector) {
            for (; position.sector == sector; position = log_after(position)) {
                if (log->io->read(log_offset(position), &old, sizeof(old)) &&
                    old.state == READING_WAITS && old.check == log_check(&old)) {
                    log->waiting--;
                }
            }
            log->next = end;
        }
        if (!log_start_sector(log, sector)) return false;
        if (log->waiting == 0) log->next = log->write;
    }
    log_reading_t reading = {time_s, value, index, clock, state, 0};
    reading.check = log_check(&reading);
    bool ok = log->io->write(log_offset(log->write), &reading, sizeof(reading));
    // Not log_after: the next sector starts only with its first reading.
    log->write.slot++;
    if (!ok) return false;
    log->last_time_s = time_s;
    log->last_clock = clock;
    if (state == READING_WAITS) log->waiting++;
    return true;
}

#endif
