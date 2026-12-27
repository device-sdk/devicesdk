#ifndef INPUT_WATCH_H
#define INPUT_WATCH_H

#include "gpio_input.h"

// Watches the configured inputs from a timer, so that a slow command (a UART
// read, a DHT sensor) does not make it miss a press.

// Call it once, before Core 1 starts.
void input_watch_init(void);

// Starts the timer, which also watches the pins of the local rules. Call it
// after rule_engine_init.
void input_watch_start(void);

// Watches a pin, or stops when `config->events` is 0. False: too many pins.
bool input_watch_set(const input_config_t* config);

#endif
