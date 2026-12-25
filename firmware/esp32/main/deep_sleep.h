#pragma once

#include <stdbool.h>
#include <stdint.h>

// Deep sleep: the chip turns off, and starts again as after a reset.

#define DEEP_SLEEP_MAX_SECONDS 604800  // one week
// After waking up, a board that has no server for this long goes back to sleep
// instead of emptying its battery.
#define DEEP_SLEEP_OFFLINE_MS 30000
// The server closes the connection when it knows that the board sleeps. Packets
// get lost just after joining the Wi-Fi: leave time to send the answer again.
#define DEEP_SLEEP_CLOSE_MS 8000

/** Call it once, at the start. `woke`: this start is the end of a deep sleep. */
void deep_sleep_init(bool woke);

/** True until the next reset of another kind. */
bool deep_sleep_woke(void);

/** The Wi-Fi channel before the sleep, where the scan starts. 0 if unknown. */
uint8_t deep_sleep_wifi_channel(void);

/** Sleeps as soon as the server closes the connection. */
void deep_sleep_request(uint32_t seconds);

/** Call it often, from the task that runs the updates of the firmware. */
void deep_sleep_poll(bool connected);
