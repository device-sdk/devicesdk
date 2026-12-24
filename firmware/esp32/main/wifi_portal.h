#pragma once
#include <stdbool.h>
#include <stdint.h>

/**
 * Wi-Fi setup portal. When the device cannot join its network it opens its own
 * password-protected one; a phone that joins it gets a page to enter the new
 * Wi-Fi and server address.
 */
typedef struct {
    const char *device_id;
    const char *token;
    const char *ssid;  // current settings, shown in the form
    const char *host;
    /** True once the station is connected, i.e. the portal is not needed. */
    bool (*connected)(void);
    /** Reason of the last failed attempt (wifi_err_reason_t), 0 if none. */
    int (*last_failure)(void);
    /** Persists the new settings. False when they could not be stored. */
    bool (*save)(const char *ssid, const char *password, const char *host);
} wifi_portal_config_t;

/**
 * Runs the portal until the station connects to the known network. Restarts the
 * device when new settings are saved. Call it before the tasks that need the
 * heap (worker, WebSocket) exist.
 */
void wifi_portal_run(const wifi_portal_config_t *config);

/** True while the portal runs: the station then retries at a slower pace. */
bool wifi_portal_active(void);

/** True while a phone is on the portal; station scans would drop it. */
bool wifi_portal_has_client(void);
