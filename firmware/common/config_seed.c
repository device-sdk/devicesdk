#include "config_seed.h"

config_seed_action_t devicesdk_config_seed_decide(
    bool nvs_complete, bool looks_unpatched, bool has_hash, bool hash_matches) {
    if (!nvs_complete) {
        return looks_unpatched ? CONFIG_USE_COMPILED_UNPATCHED
                               : CONFIG_SEED_FROM_COMPILED;
    }
    if (!looks_unpatched && (!has_hash || !hash_matches)) {
        return CONFIG_REFRESH_FROM_COMPILED;
    }
    return CONFIG_USE_NVS;
}
