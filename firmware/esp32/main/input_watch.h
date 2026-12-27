#ifndef INPUT_WATCH_H
#define INPUT_WATCH_H

#include "gpio_input.h"

// Watches the configured inputs from a timer, so that a slow command (a UART
// read, a DHT sensor) does not make it miss a press.

/** Watches a pin, or stops when `config->events` is 0. False: too many pins. */
bool input_watch_set(const input_config_t *config);

/** Starts the timer, which also watches the pins of the local rules. */
bool input_watch_start(void);

#endif
