#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/**
 * Declarative trust store for signed OTA and pinned-CA TLS (plans/017 D3c).
 *
 * The exact same canonical byte format is used in two places:
 *   - TRUST_BLOCK: a fixed-size placeholder array in the firmware image. The
 *     server patches it on USB download. An unpatched OTA image keeps CRC 0
 *     (invalid), so booting it never overwrites NVS.
 *   - NVS blobs `trust_a` / `trust_b`: the two-slot A/B copy of the active
 *     trust state.
 *
 * Canonical record (little endian):
 *
 *   offset  size  field
 *   0       4     magic 0x54525354 ("TRST")
 *   4       1     version (1)
 *   5       1     flags (0; reserved)
 *   6       2     reserved (0)
 *   8       4     trust_seq
 *   12      1     n_keys
 *   13      1     n_cas
 *   14      2     reserved (0)
 *   16      ...   keys: n_keys * (u16 DER length + DER bytes)
 *   ...           cas:  n_cas  * (u16 DER length + DER bytes)
 *   ...     4     crc32 (IEEE, over every preceding byte of the record)
 *
 * The record is variable-length. TRUST_BLOCK reserves the maximum size and
 * leaves the unused tail zeroed; NVS stores only the canonical length.
 */

#define DEVICESDK_TRUST_MAGIC 0x54535254u /* little endian bytes 54 52 53 54 ("TRST") */
#define DEVICESDK_TRUST_VERSION 1u

#define DEVICESDK_TRUST_MAX_KEYS 2
#define DEVICESDK_TRUST_MAX_CAS 3
#define DEVICESDK_TRUST_KEY_MAX_BYTES 96   /* P-256 SPKI DER is 91 bytes */
#define DEVICESDK_TRUST_CA_MAX_BYTES 1536  /* DER, plans/017 D3c */

#define DEVICESDK_TRUST_HEADER_BYTES 16
#define DEVICESDK_TRUST_RECORD_MAX_BYTES                                            \
    (DEVICESDK_TRUST_HEADER_BYTES +                                                 \
     DEVICESDK_TRUST_MAX_KEYS * (2 + DEVICESDK_TRUST_KEY_MAX_BYTES) +               \
     DEVICESDK_TRUST_MAX_CAS * (2 + DEVICESDK_TRUST_CA_MAX_BYTES) + 4)

/** Size of the in-image TRUST_BLOCK placeholder (about 4.8 KB). */
#define DEVICESDK_TRUST_BLOCK_BYTES DEVICESDK_TRUST_RECORD_MAX_BYTES

/** A decoded trust store. Inputs are validated by parse/serialize. */
typedef struct {
    uint32_t trust_seq;
    uint8_t n_keys;
    uint8_t n_cas;
    uint16_t key_len[DEVICESDK_TRUST_MAX_KEYS];
    uint16_t ca_len[DEVICESDK_TRUST_MAX_CAS];
    uint8_t keys[DEVICESDK_TRUST_MAX_KEYS][DEVICESDK_TRUST_KEY_MAX_BYTES];
    uint8_t cas[DEVICESDK_TRUST_MAX_CAS][DEVICESDK_TRUST_CA_MAX_BYTES];
} devicesdk_trust_store_t;

/** The compiled TRUST_BLOCK placeholder (CRC invalid until the server patches). */
const uint8_t *devicesdk_trust_compiled_block(void);
size_t devicesdk_trust_compiled_block_size(void);

/** IEEE CRC32 (same polynomial/initial value as the server copy). */
uint32_t devicesdk_trust_crc32(const void *data, size_t len);

/** Decodes an exact canonical record. Returns false on any malformed field. */
bool devicesdk_trust_store_parse(
    const uint8_t *buf, size_t len, devicesdk_trust_store_t *out);

/**
 * Decodes a fixed-size TRUST_BLOCK-style buffer: the canonical record may be
 * shorter than `len`, but every trailing byte must be zero and the CRC must
 * cover only the canonical record.
 */
bool devicesdk_trust_store_parse_padded(
    const uint8_t *buf, size_t len, devicesdk_trust_store_t *out);

/** Encodes into `buf`; returns the record length, or 0 on invalid input. */
size_t devicesdk_trust_store_serialize(
    const devicesdk_trust_store_t *store, uint8_t *buf, size_t cap);

/** Whether a store fits a profile (4 MB boards use a reduced profile). */
bool devicesdk_trust_store_fits(
    const devicesdk_trust_store_t *store,
    uint8_t max_keys,
    uint8_t max_cas,
    uint16_t max_ca_bytes);

/**
 * Selects the newer of two NVS blobs. A valid CRC is mandatory; on an equal
 * trust_seq the first slot wins (stable boot choice).
 */
bool devicesdk_trust_store_select(
    const uint8_t *a,
    size_t a_len,
    const uint8_t *b,
    size_t b_len,
    devicesdk_trust_store_t *out);

/**
 * Picks the NVS slot to write next: the invalid slot first, otherwise the one
 * with the lower trust_seq (equal sequence -> B, keeping A as the fallback).
 * Returns 0 for `trust_a`, 1 for `trust_b`.
 */
int devicesdk_trust_store_seed_slot(
    bool a_valid, uint32_t a_seq, bool b_valid, uint32_t b_seq);

/** Reseeding may adopt newer keys but never lowers the monotonic trust_seq. */
uint32_t devicesdk_trust_store_merged_seq(uint32_t block_seq, uint32_t current_seq);

/** Builds a malloc'd PEM bundle of the active CA slots (caller frees). */
char *devicesdk_trust_build_ca_pem(const devicesdk_trust_store_t *store,
                                   size_t *out_len);

/** First 8 bytes of SHA-256(DER) as 16 lowercase hex chars + NUL. */
bool devicesdk_trust_store_key_id(
    const devicesdk_trust_store_t *store, uint8_t index, char out[17]);
bool devicesdk_trust_store_ca_id(
    const devicesdk_trust_store_t *store, uint8_t index, char out[17]);

/** Active store after boot (empty when NVS and TRUST_BLOCK are both absent). */
const devicesdk_trust_store_t *devicesdk_trust_current(void);

/** Test hook: install an in-memory store without touching NVS. */
void devicesdk_trust_set_current_for_test(const devicesdk_trust_store_t *store);

/**
 * Firmware boot path: load the newest valid NVS blob, seed from TRUST_BLOCK
 * when it was patched (valid CRC) and its config hash differs. Never panics;
 * a missing/invalid block leaves an empty store and keeps the device running.
 */
void devicesdk_trust_boot_init(void);
