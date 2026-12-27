#ifndef OFFLINE_STORE_H
#define OFFLINE_STORE_H

#include "offline_readings.h"

// The readings of the time without a server, see offline_readings.h. All but
// offline_store_init and offline_store_count runs in the worker task.

/** Loads the saved configuration. Call it before the worker task. */
void offline_store_init(void);

/** False: the board has no room for the readings, or the flash fails. */
bool offline_store_set(const offline_config_t *config);
uint32_t offline_store_count(void);

/** The answer of the server to a batch of readings. */
void offline_store_answered(uint32_t batch, uint32_t unix_s);

void offline_store_run(bool connected);

#endif
