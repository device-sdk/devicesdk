#include "config_store.h"

#include <string.h>

static void rollback(const devicesdk_config_store_ops_t *ops, void *ctx,
                     const char *const fields[][2], size_t field_count) {
    for (size_t i = 0; i < field_count; i++) ops->erase(ctx, fields[i][0]);
    ops->erase(ctx, "cfg_hash_usb");
    ops->commit(ctx);
}

bool devicesdk_config_store(const devicesdk_config_store_ops_t *ops, void *ctx,
                            const char *const fields[][2], size_t field_count,
                            const uint8_t hash[32]) {
    bool ok = true;
    for (size_t i = 0; i < field_count; i++) {
        if (ops->set_str(ctx, fields[i][0], fields[i][1]) != 0) ok = false;
    }
    // Never persist a hash that claims fields the failed write did not store.
    if (!ok || ops->set_blob(ctx, "cfg_hash_usb", hash, 32) != 0) {
        rollback(ops, ctx, fields, field_count);
        return false;
    }
    if (ops->commit(ctx) != 0) {
        rollback(ops, ctx, fields, field_count);
        return false;
    }
    return true;
}
