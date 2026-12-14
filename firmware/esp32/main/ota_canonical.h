#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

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

/** ECDSA P-256/SHA-256 verify over `manifest->canonical` (firmware only). */
bool devicesdk_ota_manifest_verify(
    const devicesdk_ota_manifest_t *manifest,
    const uint8_t *spki_der,
    size_t spki_len,
    const uint8_t *sig_der,
    size_t sig_len);

/** Canonical trust_update check plus ECDSA verify (firmware/host mbedTLS). */
bool devicesdk_ota_trust_verify(
    const char *json,
    size_t len,
    const uint8_t *spki_der,
    size_t spki_len,
    const uint8_t *sig_der,
    size_t sig_len);
