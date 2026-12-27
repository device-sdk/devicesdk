#ifndef UART_FRAMER_H
#define UART_FRAMER_H

// Cuts what arrives at a UART into messages: at an end marker, after a
// silence, or when the message is full. Pure logic, tested on the host.
// firmware/esp32/main has the same file.

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#define UART_MESSAGE_MAX 256
#define UART_END_MAX 4
#define UART_IDLE_MIN_MS 5
#define UART_IDLE_MAX_MS 10000

typedef struct {
    uint8_t end[UART_END_MAX];  // The end marker, which is not in the message
    uint8_t end_len;            // 0: no end marker
    uint16_t idle_ms;           // 0: a silence does not end a message
} uart_listen_config_t;

typedef struct {
    uart_listen_config_t config;
    bool listening;
    uint16_t len;
    uint32_t last_byte_ms;
    uint8_t data[UART_MESSAGE_MAX];
} uart_framer_t;

static inline void uart_framer_start(uart_framer_t *framer, const uart_listen_config_t *config) {
    framer->config = *config;
    framer->len = 0;
    framer->listening = true;
}

// True when `data` has a complete message of `len` bytes. Take it and set
// `len` to 0 before the next byte.
static inline bool uart_framer_push(uart_framer_t *framer, uint8_t byte, uint32_t now_ms) {
    framer->data[framer->len++] = byte;
    framer->last_byte_ms = now_ms;
    uint8_t end_len = framer->config.end_len;
    if (end_len > 0 && framer->len >= end_len &&
        memcmp(&framer->data[framer->len - end_len], framer->config.end, end_len) == 0) {
        framer->len -= end_len;
        return framer->len > 0;
    }
    return framer->len == UART_MESSAGE_MAX;
}

// The same for the silence. Call it when there are no more bytes.
static inline bool uart_framer_idle(const uart_framer_t *framer, uint32_t now_ms) {
    return framer->config.idle_ms > 0 && framer->len > 0 &&
           now_ms - framer->last_byte_ms >= framer->config.idle_ms;
}

#define UART_MESSAGE_JSON_MAX (UART_MESSAGE_MAX * 7 + 64)

// The message for the server. `out` has room for UART_MESSAGE_JSON_MAX.
static inline void uart_message_to_json(char *out, uint8_t port, const uint8_t *data, uint16_t len) {
    out += sprintf(out, "{\"type\":\"uart_data\",\"payload\":{\"port\":%u,\"data\":[", port);
    for (uint16_t i = 0; i < len; i++) {
        out += sprintf(out, "%s\"0x%02X\"", i ? "," : "", data[i]);
    }
    strcpy(out, "]}}");
}

#endif
