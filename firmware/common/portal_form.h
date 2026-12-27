#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Pure helpers of the Wi-Fi setup portal, kept free of ESP-IDF so they run in
// the host tests.

#define PORTAL_AP_NAME_CAP 33   // 32 bytes + NUL
#define PORTAL_PASSWORD_CAP 11  // 10 characters + NUL

/** Network name: "DeviceSDK-<device>", cut to the 32 bytes Wi-Fi allows. */
void portal_ap_name(const char *device_id, char out[PORTAL_AP_NAME_CAP]);

/**
 * Network password, derived from the device token. The server derives the same
 * value when it patches the firmware (foundation/wifiSetup.ts) so the dashboard
 * can show it; it does not reveal the token.
 */
void portal_password(const char *token, char out[PORTAL_PASSWORD_CAP]);

/**
 * Reads one field of an application/x-www-form-urlencoded body. False when the
 * field is missing, malformed, contains a NUL or does not fit in `cap`.
 */
bool portal_form_get(const char *body, const char *key, char *out, size_t cap);

/** Escapes text for HTML content and quoted attributes. False if it is cut. */
bool portal_html_escape(const char *in, char *out, size_t cap);

/** Checks what the user typed. Returns an error message, or NULL when valid. */
const char *portal_validate(const char *ssid, const char *password,
                            const char *host);

/**
 * Builds the reply to a DNS query: every name resolves to `ip` (network byte
 * order), so phones find the portal. Returns the length, or 0 to ignore it.
 */
size_t portal_dns_reply(const uint8_t *query, size_t len, uint32_t ip,
                        uint8_t *out, size_t cap);

#ifdef __cplusplus
}
#endif
