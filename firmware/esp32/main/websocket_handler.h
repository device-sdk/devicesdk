#ifndef WEBSOCKET_HANDLER_H
#define WEBSOCKET_HANDLER_H

#ifndef UNIT_TEST
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#endif

#include "command_queue.h"

struct cJSON;

// Initialize the websocket handler with the command queue
void websocket_handler_init(void *cmd_queue_handle);

// Dispatch an already-parsed message to the worker queue. Takes ownership of
// nothing: the caller keeps (and frees) the cJSON tree. Split out so the
// WebSocket path parses each frame exactly once (the transport handler needs
// to inspect `type` for rate_limit before dispatching).
bool handle_websocket_message_json(struct cJSON *json);

// Parse a JSON message and dispatch the appropriate command to the worker queue.
// Returns true if the message was handled (even if the command was unknown).
// Returns false only on parse failure. Rejects frames nested deeper than
// WS_JSON_MAX_DEPTH *before* parsing, because cJSON recurses.
bool handle_websocket_message(const char *message);

#ifdef UNIT_TEST
// Test-only helpers: under UNIT_TEST, queue_command captures its argument instead
// of pushing to FreeRTOS, so tests can assert on what would have been queued.
const worker_command_t *test_get_last_queued_command(void);
void test_reset_last_queued_command(void);
// Whether the last handled message was rejected by the capability gate.
bool test_last_message_unknown(void);
#endif

#endif // WEBSOCKET_HANDLER_H
