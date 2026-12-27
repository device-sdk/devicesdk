#ifndef OTA_CLIENT_H
#define OTA_CLIENT_H

#include <stdint.h>

#include <string>

#include "picojson.h"

class WebsocketClient;

// Updates over the network. The server offers a signed file, the board writes
// it in the slot that does not run, and starts it once. The new firmware stays
// when the server confirms it; if not, the old one comes back (boot_state.h).

// Reads if this start is the trial of an update. Core 1 must run already.
void ota_client_init();
bool ota_client_awaits_commit();

// The messages `ota_begin` and `ota_commit`.
void ota_client_handle(const std::string& type, const picojson::object& payload);

// Reports an update that failed. After the handshake of a new connection.
void ota_client_report_result(WebsocketClient& client);

// Runs the download or the confirmation, from the main loop. A download takes
// some seconds and closes the connection. True: restart the board.
bool ota_client_poll(WebsocketClient& client);

#endif  // OTA_CLIENT_H
