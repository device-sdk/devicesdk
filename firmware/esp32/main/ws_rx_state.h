#ifndef WS_RX_STATE_H
#define WS_RX_STATE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "ws_frame_tail.h"
#include "ws_rx_frame.h"

/**
 * Pure reassembly state machine for the device-side WebSocket.
 *
 * The esp_websocket_client dispatches one DATA event per chunk of a frame, and
 * a message may be split across a single large frame (payload_len > buffer) or
 * across several frames (RFC 6455: text + continuation frames, FIN only on the
 * last). Control frames (PING/PONG/CLOSE) are also propagated to the app and
 * must never touch the assembly buffer.
 *
 * Keeping this out of devicesdk_main.c makes every edge case host-testable:
 * continuation/FIN handling, control opcodes, out-of-order chunks, the exact
 * frame-size limit and the tail used to recover the command id from a dropped
 * frame.
 */

/** Opcodes we accept (RFC 6455 low nibble). */
#define WS_RX_OPCODE_CONTINUATION 0x0
#define WS_RX_OPCODE_TEXT 0x1

typedef struct {
    const char *data;
    size_t len;
    size_t offset;  // payload_offset of this chunk within its frame
    size_t total;   // payload_len of this frame
    uint8_t opcode; // raw low nibble
    bool fin;       // FIN flag of this frame
} ws_rx_chunk_t;

typedef enum {
    WS_RX_NONE = 0,  // consumed; more data needed (or the frame was ignored)
    WS_RX_MESSAGE,   // complete message in buf[0..len), NUL-terminated
    WS_RX_DROPPED,   // message discarded; `tail` holds its last bytes
} ws_rx_event_t;

typedef enum {
    WS_RX_DROP_NONE = 0,
    WS_RX_DROP_OVERSIZE,
    WS_RX_DROP_OUT_OF_ORDER,
} ws_rx_drop_reason_t;

typedef struct {
    char *buf;   // capacity cap + 1 (NUL)
    size_t cap;  // largest accepted message, excluding the NUL
    size_t len;
    size_t frame_bytes;       // bytes consumed from the current frame
    uint8_t message_opcode;   // opcode that opened the message, 0 when idle
    bool dropped;
    ws_rx_drop_reason_t drop_reason;
    ws_frame_tail_t tail;
} ws_rx_state_t;

/** Initialise/reset a state object. `buf` must hold cap + 1 bytes. */
void ws_rx_state_init(ws_rx_state_t *st, char *buf, size_t cap);

/** Reset the per-message part (len, drop flag, tail, message opcode). */
void ws_rx_state_reset(ws_rx_state_t *st);

/**
 * Feed one DATA chunk. Returns WS_RX_MESSAGE once per complete message and
 * WS_RX_DROPPED once per dropped message (both are followed by an implicit
 * per-message reset; the caller only has to read `buf`/`len` or `tail`).
 */
ws_rx_event_t ws_rx_state_feed(ws_rx_state_t *st, const ws_rx_chunk_t *chunk);

#endif // WS_RX_STATE_H
