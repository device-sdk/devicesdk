#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/** Canonical OTA manifest validation (plans/017 D2/P2). */

typedef struct {
    char key_id[17];
    char target[33];
    uint32_t build;
    uint32_t min_build;
    char sha256[65];
    uint64_t size;
    /// Exact canonical bytes (the signature covers these, not a re-encode).
    char canonical[320];
    size_t canonical_len;
} devicesdk_ota_manifest_t;

/**
 * Parses and validates the exact canonical form. A valid signature over any
 * other serialization (field reorder, extra key, whitespace) is rejected.
 */
bool devicesdk_ota_manifest_parse(
    const char *json, size_t len, devicesdk_ota_manifest_t *out);

/** ECDSA P-256/SHA-256 verify over `manifest->canonical`. */
bool devicesdk_ota_manifest_verify(
    const devicesdk_ota_manifest_t *manifest,
    const uint8_t *spki_der,
    size_t spki_len,
    const uint8_t *sig_der,
    size_t sig_len);

/** ECDSA P-256/SHA-256 verify of a message with a public key in SPKI DER. */
bool devicesdk_ota_verify_message(const char *message, size_t message_len,
                                  const uint8_t *spki_der, size_t spki_len,
                                  const uint8_t *sig_der, size_t sig_len);

#ifdef __cplusplus
}
#endif
