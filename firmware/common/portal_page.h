#pragma once
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

/** The web page of the Wi-Fi setup, the same on every board. */

/** Sends a piece of the page; `text` is never empty. */
typedef void (*portal_write_t)(void *ctx, const char *text);

typedef enum {
    PORTAL_NO_FAILURE = 0,
    PORTAL_FAILED,  // other reasons
    PORTAL_NOT_FOUND,
    PORTAL_BAD_PASSWORD,
} portal_failure_t;

typedef struct {
    const char *device_id;
    /** What the fields show. */
    const char *ssid;
    const char *host;
    /** A problem with what the user typed, or NULL. */
    const char *error;
    /** Why the board did not join `known_ssid`. */
    portal_failure_t failure;
    const char *known_ssid;
    const char (*networks)[33];
    size_t network_count;
} portal_page_t;

void portal_page_form(const portal_page_t *page, portal_write_t write, void *ctx);
void portal_page_saved(const char *ssid, portal_write_t write, void *ctx);

/** Reads and checks the form. Returns an error message, or NULL. */
const char *portal_page_read(const char *body, char ssid[33], char password[64], char host[33]);

#ifdef __cplusplus
}
#endif
