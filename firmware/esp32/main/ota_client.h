#ifndef OTA_CLIENT_H
#define OTA_CLIENT_H

#include <stdbool.h>
#include "cJSON.h"

/** Reads after boot whether this image still has to be confirmed. */
void ota_client_init(void);

/** This image is new and rolls back unless the server confirms it. */
bool ota_client_awaits_commit(void);

/** `ota_begin` and `ota_commit` frames. They only take note of the request. */
void ota_client_handle_begin(const cJSON *payload);
void ota_client_handle_commit(const cJSON *payload);

/** Reports a failed update; call after the handshake of a new connection. */
void ota_client_report_result(void);

/** Runs the requested download or confirmation. Call from the WebSocket task. */
void ota_client_poll(void);

#endif
