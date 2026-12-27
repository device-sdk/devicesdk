#pragma once
#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

/** Pure config NVS decision (plans/017 D1). */
typedef enum {
    CONFIG_USE_COMPILED_UNPATCHED = 0,
    CONFIG_SEED_FROM_COMPILED,
    CONFIG_REFRESH_FROM_COMPILED,
    CONFIG_USE_NVS,
} config_seed_action_t;

config_seed_action_t devicesdk_config_seed_decide(
    bool nvs_complete, bool looks_unpatched, bool has_hash, bool hash_matches);

#ifdef __cplusplus
}
#endif
