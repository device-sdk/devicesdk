#ifndef RULE_ENGINE_H
#define RULE_ENGINE_H

#include "local_rules.h"

// Runs the local rules of the board and keeps them in flash.

// Starts the saved rules of this project and device. Call it on Core 0, after
// input_watch_init and before Core 1 starts.
void rule_engine_init(const char* project_id, const char* device_id);

// Replaces the rules and saves them. Rules that are already set just go on.
bool rule_engine_set(const local_rules_config_t* config);

uint32_t rule_engine_count(void);

// Whether a rule uses the onboard LED: the status blinks leave it alone then.
bool rule_engine_uses_led(void);

// From the input timer.
void rule_engine_watch(uint32_t now_ms);

// From Core 1: sets the outputs.
void rule_engine_run(bool connected, uint32_t now_ms);

#endif
