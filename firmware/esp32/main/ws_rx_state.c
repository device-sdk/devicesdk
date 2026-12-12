#include "ws_rx_state.h"

#include <string.h>

void ws_rx_state_reset(ws_rx_state_t *st) {
    st->len = 0;
    st->frame_bytes = 0;
    st->message_opcode = 0;
    st->dropped = false;
    st->drop_reason = WS_RX_DROP_NONE;
    ws_frame_tail_reset(&st->tail);
}

void ws_rx_state_init(ws_rx_state_t *st, char *buf, size_t cap) {
    memset(st, 0, sizeof(*st));
    st->buf = buf;
    st->cap = cap;
    ws_rx_state_reset(st);
}

static ws_rx_event_t finish_drop(ws_rx_state_t *st) {
    st->message_opcode = 0;
    st->frame_bytes = 0;
    st->len = 0;
    st->dropped = false;  // the tail/reason stay for the caller to read
    return WS_RX_DROPPED;
}

static ws_rx_event_t finish_message(ws_rx_state_t *st) {
    st->buf[st->len] = '\0';
    st->message_opcode = 0;
    st->frame_bytes = 0;
    return WS_RX_MESSAGE;
}

ws_rx_event_t ws_rx_state_feed(ws_rx_state_t *st, const ws_rx_chunk_t *chunk) {
    if (!st || !chunk) return WS_RX_NONE;

    uint8_t opcode = chunk->opcode & 0x0f;

    // An empty final frame terminates the message (a peer may send the FIN as
    // an empty continuation). Control frames never carry a message.
    if (chunk->len == 0) {
        if (!chunk->fin) return WS_RX_NONE;
        if (opcode != WS_RX_OPCODE_CONTINUATION && opcode != WS_RX_OPCODE_TEXT) {
            return WS_RX_NONE;
        }
        if (st->dropped) {
            return finish_drop(st);
        }
        if (st->message_opcode == WS_RX_OPCODE_TEXT) {
            return finish_message(st);
        }
        return WS_RX_NONE;
    }

    // Only text and continuation frames belong to a message. PING/PONG/CLOSE
    // payloads are not JSON and may interleave a partially received frame.
    if (opcode != WS_RX_OPCODE_CONTINUATION && opcode != WS_RX_OPCODE_TEXT) {
        return WS_RX_NONE;
    }

    if (chunk->offset == 0) {
        // A new WS frame starts. For a continuation frame this only resets the
        // per-frame counter; the message (and its opcode) stays open.
        st->frame_bytes = 0;
        if (opcode == WS_RX_OPCODE_TEXT) {
            // A new text frame always starts a new message; a partial previous
            // message is abandoned.
            st->len = 0;
            st->dropped = false;
            st->drop_reason = WS_RX_DROP_NONE;
            ws_frame_tail_reset(&st->tail);
            st->message_opcode = WS_RX_OPCODE_TEXT;
        }
    }

    if (opcode == WS_RX_OPCODE_CONTINUATION &&
        st->message_opcode != WS_RX_OPCODE_TEXT) {
        return WS_RX_NONE;
    }

    bool frame_end = (chunk->offset + chunk->len >= chunk->total);

    if (st->dropped) {
        ws_frame_tail_push(&st->tail, chunk->data, chunk->len);
        st->frame_bytes += chunk->len;
        if (frame_end && chunk->fin) return finish_drop(st);
        return WS_RX_NONE;
    }

    if (chunk->offset != st->frame_bytes) {
        ws_frame_tail_reset(&st->tail);
        ws_frame_tail_push(&st->tail, chunk->data, chunk->len);
        st->len = 0;
        st->dropped = true;
        st->drop_reason = WS_RX_DROP_OUT_OF_ORDER;
        st->frame_bytes = chunk->offset + chunk->len;
        if (frame_end && chunk->fin) return finish_drop(st);
        return WS_RX_NONE;
    }

    if (!ws_rx_frame_append(st->buf, st->cap, &st->len, chunk->data, chunk->len)) {
        // Keep the tail of everything seen so far (buffered prefix plus this
        // chunk) so the command id at the end of the frame is recoverable.
        ws_frame_tail_reset(&st->tail);
        ws_frame_tail_push(&st->tail, st->buf, st->len);
        ws_frame_tail_push(&st->tail, chunk->data, chunk->len);
        st->len = 0;
        st->dropped = true;
        st->drop_reason = WS_RX_DROP_OVERSIZE;
        st->frame_bytes = chunk->offset + chunk->len;
        if (frame_end && chunk->fin) return finish_drop(st);
        return WS_RX_NONE;
    }

    st->frame_bytes += chunk->len;
    if (!frame_end) return WS_RX_NONE;
    if (!chunk->fin) return WS_RX_NONE;
    return finish_message(st);
}
