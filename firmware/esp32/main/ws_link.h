#ifndef WS_LINK_H
#define WS_LINK_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/** Builds the pinned CA bundle from the trust store. */
void ws_link_load_ca(void);

/** The CA bundle (PEM), or NULL when the trust store has none. */
const char *ws_link_ca_pem(size_t *len);

/** Prepares the connection; `reset_reason` goes into the handshake. */
void ws_link_init(const char *reset_reason);

/** FreeRTOS task that keeps the WebSocket to the server open. */
void ws_link_task(void *pvParameters);

/** Sends a text frame. Does nothing while disconnected. */
void ws_link_send(const char *text);

/** The connection to the server is open. */
bool ws_link_is_connected(void);

/** Closes the connection. Only from the WebSocket task. */
void ws_link_stop(void);

/** Opens the connection again after a delay. Only from the WebSocket task. */
void ws_link_restart_in(uint32_t delay_ms);

/**
 * The first command of the user arrived: the hardware is theirs now, so the
 * decorative LED and OLED feedback stops.
 */
void devicesdk_on_user_command(void);

/** Values for the diagnostic heartbeat. */
typedef struct {
    bool connected;
    uint32_t retries;
    int auth_failures;
    uint32_t oversize_drops;
    uint32_t out_of_order_drops;
} ws_link_stats_t;

void ws_link_get_stats(ws_link_stats_t *stats);

#endif
