#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "ota_manifest.h"

/** Canonical trust_update check plus ECDSA verify (firmware/host mbedTLS). */
bool devicesdk_ota_trust_verify(
    const char *json,
    size_t len,
    const uint8_t *spki_der,
    size_t spki_len,
    const uint8_t *sig_der,
    size_t sig_len);
