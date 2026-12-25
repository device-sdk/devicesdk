#ifndef HEAP_GUARD_H
#define HEAP_GUARD_H

#include <stdbool.h>
#include "heap_guard_policy.h"

/**
 * Checks the free heap before a TLS connection or an OTA download. True means
 * go ahead. When the heap is too low it restarts the device, a limited number
 * of times. The decision is in heap_guard_policy.c.
 */
bool heap_guard(devicesdk_heap_stage_t stage);

/** A connection succeeded: forgets the failures. */
void heap_guard_reset(void);

/** A connection failed: counts it if the heap was fragmented. */
void heap_guard_note_connect_failure(void);

/** The server could not be reached, so the heap was not the cause. */
void heap_guard_note_network_failure(void);

#endif
