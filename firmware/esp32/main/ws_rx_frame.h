#ifndef WS_RX_FRAME_H
#define WS_RX_FRAME_H

#include <stdbool.h>
#include <stddef.h>
#include <string.h>

/**
 * Appends one WebSocket chunk to the frame reassembly buffer.
 *
 * `cap` is the largest frame this firmware accepts, in bytes, excluding the
 * trailing NUL, so the buffer must hold at least `cap + 1` bytes. Keeping the
 * capacity and the terminator separate is what makes a frame of exactly
 * `cap` bytes accepted: the handshake advertises `cap` as `max_frame_bytes`,
 * so a frame at the announced limit must parse rather than be dropped.
 *
 * Returns false when the frame would exceed `cap` (or when the accumulator
 * state is corrupt); the caller drops the frame and reports an error.
 */
static inline bool ws_rx_frame_append(char *buf, size_t cap, size_t *len,
                                      const char *chunk, size_t chunk_len) {
    if (!buf || !len || !chunk) return false;
    if (*len > cap) return false;
    if (chunk_len > cap - *len) return false;
    memcpy(buf + *len, chunk, chunk_len);
    *len += chunk_len;
    return true;
}

#endif // WS_RX_FRAME_H
