#ifndef RULE_ENGINE_H
#define RULE_ENGINE_H

#include "local_rules.h"

// Runs the local rules of the board and keeps them in flash.

/** Starts the saved rules. Call it before the worker task and the Wi-Fi. */
void rule_engine_init(void);

/** Replaces the rules and saves them. Rules that are already set just go on. */
bool rule_engine_set(const local_rules_config_t *config);

uint32_t rule_engine_count(void);

/** From the input timer. */
void rule_engine_watch(uint32_t now_ms);

/** From the worker task: sets the outputs. */
void rule_engine_run(bool connected, uint32_t now_ms);

#endif
