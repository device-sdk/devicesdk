#pragma once

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/**
 * Minimal SHA-256 used by the trust store (config hash and slot key ids).
 *
 * Kept dependency-free so the same implementation runs in the ESP-IDF build
 * and in the host unit tests. mbedTLS is already linked, but using it from the
 * pure trust-store code would drag ESP_PLATFORM guards into the tests.
 */
void devicesdk_sha256(const void *data, size_t len, uint8_t out[32]);

#ifdef __cplusplus
}
#endif
