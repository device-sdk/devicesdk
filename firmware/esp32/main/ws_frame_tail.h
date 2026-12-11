#ifndef WS_FRAME_TAIL_H
#define WS_FRAME_TAIL_H

#include <stdbool.h>
#include <stddef.h>
#include <string.h>

// Number of trailing bytes kept from a dropped (oversize) WebSocket frame.
// The server serialises commands as `{...command, id}`, so the top-level id is
// the last field; 128 bytes comfortably holds `,"id":"<uuid>"}` even when the
// id is split across two chunks.
#define WS_FRAME_TAIL_MAX 128

typedef struct {
    char data[WS_FRAME_TAIL_MAX];
    size_t len;
} ws_frame_tail_t;

static inline void ws_frame_tail_reset(ws_frame_tail_t *tail) {
    tail->len = 0;
}

// Append a chunk, keeping only the last WS_FRAME_TAIL_MAX bytes.
static inline void ws_frame_tail_push(ws_frame_tail_t *tail, const char *data, size_t len) {
    if (!data || len == 0) return;

    if (len >= WS_FRAME_TAIL_MAX) {
        memcpy(tail->data, data + (len - WS_FRAME_TAIL_MAX), WS_FRAME_TAIL_MAX);
        tail->len = WS_FRAME_TAIL_MAX;
        return;
    }

    if (tail->len + len > WS_FRAME_TAIL_MAX) {
        size_t drop = tail->len + len - WS_FRAME_TAIL_MAX;
        memmove(tail->data, tail->data + drop, tail->len - drop);
        tail->len -= drop;
    }
    memcpy(tail->data + tail->len, data, len);
    tail->len += len;
}

// Extract the last top-level-looking `"id":"..."` from the retained tail.
// Returns false when no complete id is present. A nested id inside the payload
// is only returned when it is the last occurrence, but the server puts the
// top-level id after the payload, so the last occurrence is the right one.
static inline bool ws_frame_tail_last_id(const ws_frame_tail_t *tail, char *out, size_t out_len) {
    if (!out || out_len == 0) return false;
    out[0] = '\0';

    size_t last = tail->len;
    for (size_t i = 0; i + 4 <= tail->len; i++) {
        if (memcmp(tail->data + i, "\"id\"", 4) == 0) {
            last = i;
        }
    }
    if (last == tail->len) return false;

    size_t p = last + 4;
    while (p < tail->len && (tail->data[p] == ' ' || tail->data[p] == '\t' ||
                             tail->data[p] == '\r' || tail->data[p] == '\n')) {
        p++;
    }
    if (p >= tail->len || tail->data[p] != ':') return false;
    p++;
    while (p < tail->len && (tail->data[p] == ' ' || tail->data[p] == '\t' ||
                             tail->data[p] == '\r' || tail->data[p] == '\n')) {
        p++;
    }
    if (p >= tail->len || tail->data[p] != '"') return false;
    p++;

    size_t i = 0;
    while (p < tail->len && tail->data[p] != '"') {
        if (i + 1 < out_len) out[i++] = tail->data[p];
        p++;
    }
    if (p >= tail->len) {
        out[0] = '\0';  // closing quote fell outside the retained tail
        return false;
    }
    out[i] = '\0';
    return i > 0;
}

#endif // WS_FRAME_TAIL_H
