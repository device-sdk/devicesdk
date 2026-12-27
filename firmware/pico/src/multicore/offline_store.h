#ifndef OFFLINE_STORE_H
#define OFFLINE_STORE_H

#include "offline_sources.h"

// The readings of the time without a server, see offline_readings.h.

// Loads the saved configuration. Call it after saved_config_init, before Core 1.
// `execute` runs a command on Core 1.
void offline_store_init(offline_execute_t execute);

// On Core 1. False: the flash fails.
bool offline_store_set(const offline_config_t* config);
// On Core 1: the answer of the server to a batch of readings.
void offline_store_answered(uint32_t batch, uint32_t unix_s);
void offline_store_run(bool connected);

uint32_t offline_store_count(void);

// On Core 0: the message to send, or null. Call offline_store_message_done after it.
const char* offline_store_message(void);
void offline_store_message_done(void);

#endif
