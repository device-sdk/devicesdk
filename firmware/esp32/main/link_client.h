#ifndef LINK_CLIENT_H
#define LINK_CLIENT_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "esp_err.h"
#include "ws_reconnect.h"
#include "ws_rx_state.h"

/**
 * The library that keeps the connection to the server: WebSocket or MQTT. Both
 * carry the same JSON messages; ws_link.c has everything else, such as when to
 * connect again and what to do with a message.
 */
typedef struct {
    bool (*init)(bool use_tls, const char *ca_pem, size_t ca_pem_len);
    /** Never from the callbacks below. */
    esp_err_t (*start)(void);
    esp_err_t (*stop)(void);
    /** Sends one message. Returns a negative number when it fails. */
    int (*send)(const char *text, uint32_t timeout_ms);
    /** After a lost connection: when to try again. */
    void (*retry_in)(uint32_t delay_ms);
} link_client_t;

extern const link_client_t link_client_ws;
extern const link_client_t link_client_mqtt;

/** The client calls these from its own task; they are in ws_link.c. */
void ws_link_on_before_connect(void);
void ws_link_on_connected(void);
void ws_link_on_down(const char *why, ws_link_event_t event);
/** The task of the client ended. */
void ws_link_on_finish(void);
void ws_link_on_chunk(const ws_rx_chunk_t *chunk);
void ws_link_on_error(int sock_errno, esp_err_t tls_error);
/** The server does not accept the token. */
void ws_link_on_auth_refused(void);

#endif
