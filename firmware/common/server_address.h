#ifndef SERVER_ADDRESS_H
#define SERVER_ADDRESS_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

/**
 * How the board connects to the server. The server writes it into the image:
 * "websocket", or "mqtt:" and the port of the MQTT broker.
 */

/** The port in "mqtt:8883"; 0 means that the board uses the WebSocket. */
static inline uint16_t mqtt_port_of(const char *transport) {
    if (strncmp(transport, "mqtt:", 5) != 0) return 0;
    uint32_t port = 0;
    for (const char *p = transport + 5; *p; p++) {
        if (*p < '0' || *p > '9') return 0;
        port = port * 10 + (uint32_t)(*p - '0');
        if (port > 65535) return 0;
    }
    return (uint16_t)port;
}

/** Copies the name or the IP of "devicesdk.local:8080", without the port. */
static inline bool server_host_of(const char *address, char *out, size_t cap) {
    size_t len = strcspn(address, ":");
    if (len == 0 || len >= cap) return false;
    memcpy(out, address, len);
    out[len] = '\0';
    return true;
}

#endif
