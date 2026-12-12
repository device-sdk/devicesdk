#ifndef WEBSOCKET_HANDLER_H
#define WEBSOCKET_HANDLER_H

#include "picojson.h"
#include "device_capabilities.h"
#include <cstdint>
#include <string>

// Largest inbound WS message handed to the dispatcher, in bytes. This is the
// same value announced as limits.max_frame_bytes and enforced by the frame
// ring/reassembler (lib/lwip_ws/ws_frame.h, WS_MAX_MESSAGE_BYTES); the
// static_assert in websocket_handler.cpp keeps them equal.
#define MAX_WS_MESSAGE_SIZE DEVICESDK_MAX_FRAME_BYTES

// A raw data frame handed from the lwIP recv callback to the main loop. The
// data points into the ring slot and is valid only until ws_frame_ring_pop().
// No heap allocation happens on either side.
typedef struct {
    const char* data;
    size_t len;
    uint8_t opcode;  // WS_OPCODE_TEXT or WS_OPCODE_CONTINUATION
    bool fin;
} ws_frame_t;

// Bounded single-producer/single-consumer ring between the CYW43 callback
// (interrupt context) and the main loop. Two slots cover back-to-back frames;
// a full ring drops the connection instead of silently losing fragments.
bool ws_frame_ring_push(uint8_t opcode, bool fin, const char* data, size_t len);

// Main-loop consumer. Returns false when the ring is empty. The returned
// pointer is valid until the matching ws_frame_ring_pop().
bool ws_frame_ring_peek(ws_frame_t* out);
void ws_frame_ring_pop();
// Drops every buffered frame. Main loop only, called after the connection is
// gone (no producer can run).
void ws_frame_ring_clear();

// True (and cleared) when the producer had to drop a frame because the ring
// was full. The main loop answers with a generic command_error.
bool ws_frame_ring_take_overflow();

typedef void (*send_response_fn)(const char* json);
typedef void (*configure_gpio_input_fn)(uint8_t pin);

void websocket_handler_init(send_response_fn send_fn, configure_gpio_input_fn gpio_fn = nullptr);
void handle_websocket_message(const picojson::value& payload);

// Emit a command_error for a raw inbound payload that could not be parsed or
// dispatched, best-effort recovering the top-level command id from the raw
// bytes so the server resolves the pending command instead of timing out.
void websocket_error_for_raw_payload(const char* data, size_t len, const char* message);

// Message ID access for deferred commands
const std::string& get_current_message_id();
void set_current_message_id(const std::string& id);

#endif // WEBSOCKET_HANDLER_H
