#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/** Minimal NVS operations used when seeding/refreshing `devcfg`. */
typedef struct {
    int (*set_str)(void *ctx, const char *key, const char *value);
    int (*set_blob)(void *ctx, const char *key, const void *data, size_t len);
    int (*erase)(void *ctx, const char *key);
    int (*commit)(void *ctx);
} devicesdk_config_store_ops_t;

/**
 * Writes the six credential fields and the hash in one logical transaction.
 * The hash is written only when every field succeeded; any failure erases the
 * partial keys and commits the rollback so the next boot retries the seed.
 * Returns true only when the final commit succeeded.
 */
bool devicesdk_config_store(const devicesdk_config_store_ops_t *ops, void *ctx,
                            const char *const fields[][2], size_t field_count,
                            const uint8_t hash[32]);
