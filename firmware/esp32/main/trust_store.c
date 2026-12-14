#include "trust_store.h"

#include <stdlib.h>
#include <string.h>

#include "base64.h"
#include "sha256.h"

#if defined(ESP_PLATFORM)
#include "esp_log.h"
#include "nvs.h"

static const char *TAG = "trust_store";
#define DEVICESDK_TRUST_NVS_NAMESPACE "devcfg"
#define DEVICESDK_TRUST_NVS_KEY_A "trust_a"
#define DEVICESDK_TRUST_NVS_KEY_B "trust_b"
#define DEVICESDK_TRUST_NVS_KEY_HASH "cfg_hash"

/*
 * NVS profile (plans/017 §10). The 4 MB partition has only 0x6000 (24 KB) of
 * NVS, so it stores a reduced store: one OTA key and two P-256 DER CAs of at
 * most 1 KB each (~2.2 KB per blob, two blobs ~4.4 KB). The 8 MB layout has
 * 0x8000 and keeps the full 2-key / 3-CA, 1536-byte-CA store.
 */
#if defined(CONFIG_ESPTOOLPY_FLASHSIZE_8MB)
#define DEVICESDK_TRUST_NVS_MAX_KEYS 2
#define DEVICESDK_TRUST_NVS_MAX_CAS 3
#define DEVICESDK_TRUST_NVS_MAX_CA_BYTES 1536
#else
#define DEVICESDK_TRUST_NVS_MAX_KEYS 1
#define DEVICESDK_TRUST_NVS_MAX_CAS 2
#define DEVICESDK_TRUST_NVS_MAX_CA_BYTES 1024
#endif
#endif

/*
 * The fixed-size placeholder array the server locates and patches in the
 * firmware image. Only the magic and version are non-zero: n_keys/n_cas are 0
 * ("inactive") and the CRC is 0, which is deliberately invalid so an
 * unpatched image (an OTA release artifact) never reseeds NVS.
 *
 * Do not reorder or resize without updating the server's trustBlock.ts and the
 * CRC tests; the offsets are part of the on-flash contract.
 */
const uint8_t devicesdk_trust_block[DEVICESDK_TRUST_BLOCK_BYTES]
    __attribute__((used, aligned(4))) = {
        [0] = 0x54, /* 'T' */
        [1] = 0x52, /* 'R' */
        [2] = 0x53, /* 'S' */
        [3] = 0x54, /* 'T' */
        [4] = (uint8_t)DEVICESDK_TRUST_VERSION,
};

/* Only the active store is resident. Boot decodes into heap buffers that are
 * released before Wi-Fi starts (a full store is ~4.8 KB and the main task
 * stack is only ~3.5 KB, so neither .bss nor the stack can hold several). */
static devicesdk_trust_store_t s_current;

static uint16_t read_le16(const uint8_t *p) {
    return (uint16_t)(p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t read_le32(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void write_le16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)v;
    p[1] = (uint8_t)(v >> 8);
}

static void write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)v;
    p[1] = (uint8_t)(v >> 8);
    p[2] = (uint8_t)(v >> 16);
    p[3] = (uint8_t)(v >> 24);
}

const uint8_t *devicesdk_trust_compiled_block(void) { return devicesdk_trust_block; }

size_t devicesdk_trust_compiled_block_size(void) {
    return sizeof(devicesdk_trust_block);
}

uint32_t devicesdk_trust_crc32(const void *data, size_t len) {
    const uint8_t *p = (const uint8_t *)data;
    uint32_t crc = 0xFFFFFFFFu;
    for (size_t i = 0; i < len; i++) {
        crc ^= p[i];
        for (unsigned bit = 0; bit < 8; bit++) {
            uint32_t mask = (uint32_t)-(int32_t)(crc & 1u);
            crc = (crc >> 1) ^ (0xEDB88320u & mask);
        }
    }
    return crc ^ 0xFFFFFFFFu;
}

static bool parse_internal(
    const uint8_t *buf, size_t len, devicesdk_trust_store_t *out, bool allow_trailing) {
    if (!buf || !out || len < DEVICESDK_TRUST_HEADER_BYTES + 4) return false;
    if (read_le32(buf) != DEVICESDK_TRUST_MAGIC) return false;
    if (buf[4] != DEVICESDK_TRUST_VERSION) return false;
    if (buf[5] != 0) return false;
    if (read_le16(buf + 6) != 0) return false;
    if (read_le16(buf + 14) != 0) return false;

    /* Decode directly into the caller's storage: a store is ~4.8 KB and the
     * ESP main task stack is only ~3.5 KB. Callers on the firmware side pass
     * static storage; host tests use their (large) test stacks. */
    memset(out, 0, sizeof(*out));
    out->trust_seq = read_le32(buf + 8);
    out->n_keys = buf[12];
    out->n_cas = buf[13];
    if (out->n_keys > DEVICESDK_TRUST_MAX_KEYS ||
        out->n_cas > DEVICESDK_TRUST_MAX_CAS) {
        memset(out, 0, sizeof(*out));
        return false;
    }

    size_t pos = DEVICESDK_TRUST_HEADER_BYTES;
    for (uint8_t i = 0; i < out->n_keys; i++) {
        if (pos + 2 > len) goto invalid;
        uint16_t key_len = read_le16(buf + pos);
        pos += 2;
        if (key_len == 0 || key_len > DEVICESDK_TRUST_KEY_MAX_BYTES) goto invalid;
        if (pos + key_len > len) goto invalid;
        out->key_len[i] = key_len;
        memcpy(out->keys[i], buf + pos, key_len);
        pos += key_len;
    }
    for (uint8_t i = 0; i < out->n_cas; i++) {
        if (pos + 2 > len) goto invalid;
        uint16_t ca_len = read_le16(buf + pos);
        pos += 2;
        if (ca_len == 0 || ca_len > DEVICESDK_TRUST_CA_MAX_BYTES) goto invalid;
        if (pos + ca_len > len) goto invalid;
        out->ca_len[i] = ca_len;
        memcpy(out->cas[i], buf + pos, ca_len);
        pos += ca_len;
    }

    if (pos + 4 > len) goto invalid;
    {
        size_t canonical_len = pos + 4;
        if (allow_trailing) {
            for (size_t i = canonical_len; i < len; i++) {
                if (buf[i] != 0) goto invalid;
            }
        } else if (canonical_len != len) {
            goto invalid;
        }
    }

    if (devicesdk_trust_crc32(buf, pos) != read_le32(buf + pos)) goto invalid;
    return true;

invalid:
    memset(out, 0, sizeof(*out));
    return false;
}

bool devicesdk_trust_store_parse(
    const uint8_t *buf, size_t len, devicesdk_trust_store_t *out) {
    return parse_internal(buf, len, out, false);
}

bool devicesdk_trust_store_parse_padded(
    const uint8_t *buf, size_t len, devicesdk_trust_store_t *out) {
    return parse_internal(buf, len, out, true);
}

size_t devicesdk_trust_store_serialize(
    const devicesdk_trust_store_t *store, uint8_t *buf, size_t cap) {
    if (!store || !buf) return 0;
    if (store->n_keys > DEVICESDK_TRUST_MAX_KEYS ||
        store->n_cas > DEVICESDK_TRUST_MAX_CAS) {
        return 0;
    }
    size_t need = DEVICESDK_TRUST_HEADER_BYTES + 4;
    for (uint8_t i = 0; i < store->n_keys; i++) {
        if (store->key_len[i] == 0 || store->key_len[i] > DEVICESDK_TRUST_KEY_MAX_BYTES) {
            return 0;
        }
        need += 2 + store->key_len[i];
    }
    for (uint8_t i = 0; i < store->n_cas; i++) {
        if (store->ca_len[i] == 0 || store->ca_len[i] > DEVICESDK_TRUST_CA_MAX_BYTES) {
            return 0;
        }
        need += 2 + store->ca_len[i];
    }
    if (need > cap || need > DEVICESDK_TRUST_RECORD_MAX_BYTES) return 0;

    memset(buf, 0, need);
    write_le32(buf, DEVICESDK_TRUST_MAGIC);
    buf[4] = (uint8_t)DEVICESDK_TRUST_VERSION;
    buf[5] = 0;
    write_le16(buf + 6, 0);
    write_le32(buf + 8, store->trust_seq);
    buf[12] = store->n_keys;
    buf[13] = store->n_cas;
    write_le16(buf + 14, 0);

    size_t pos = DEVICESDK_TRUST_HEADER_BYTES;
    for (uint8_t i = 0; i < store->n_keys; i++) {
        write_le16(buf + pos, store->key_len[i]);
        pos += 2;
        memcpy(buf + pos, store->keys[i], store->key_len[i]);
        pos += store->key_len[i];
    }
    for (uint8_t i = 0; i < store->n_cas; i++) {
        write_le16(buf + pos, store->ca_len[i]);
        pos += 2;
        memcpy(buf + pos, store->cas[i], store->ca_len[i]);
        pos += store->ca_len[i];
    }
    write_le32(buf + pos, devicesdk_trust_crc32(buf, pos));
    return need;
}

bool devicesdk_trust_store_fits(
    const devicesdk_trust_store_t *store,
    uint8_t max_keys,
    uint8_t max_cas,
    uint16_t max_ca_bytes) {
    if (!store) return false;
    if (store->n_keys > max_keys || store->n_cas > max_cas) return false;
    for (uint8_t i = 0; i < store->n_cas; i++) {
        if (store->ca_len[i] > max_ca_bytes) return false;
    }
    return true;
}

bool devicesdk_trust_store_select(
    const uint8_t *a,
    size_t a_len,
    const uint8_t *b,
    size_t b_len,
    devicesdk_trust_store_t *out) {
    if (!out) return false;
    devicesdk_trust_store_t *other = malloc(sizeof(*other));
    if (!other) return false;
    bool a_valid = a && devicesdk_trust_store_parse(a, a_len, out);
    bool b_valid = b && devicesdk_trust_store_parse(b, b_len, other);
    if (!a_valid && !b_valid) {
        free(other);
        return false;
    }
    if (a_valid && (!b_valid || out->trust_seq >= other->trust_seq)) {
        free(other);
        return true;
    }
    *out = *other;
    free(other);
    return true;
}

int devicesdk_trust_store_seed_slot(
    bool a_valid, uint32_t a_seq, bool b_valid, uint32_t b_seq) {
    if (!a_valid) return 0;
    if (!b_valid) return 1;
    /* Equal sequences: write B so the current A copy remains a fallback. */
    return (a_seq <= b_seq) ? 1 : 0;
}

uint32_t devicesdk_trust_store_merged_seq(uint32_t block_seq, uint32_t current_seq) {
    return block_seq > current_seq ? block_seq : current_seq;
}

static bool fingerprint_hex(const uint8_t *der, size_t len, char out[17]) {
    uint8_t digest[32];
    static const char hex[] = "0123456789abcdef";
    devicesdk_sha256(der, len, digest);
    for (unsigned i = 0; i < 8; i++) {
        out[i * 2] = hex[digest[i] >> 4];
        out[i * 2 + 1] = hex[digest[i] & 0x0f];
    }
    out[16] = '\0';
    return true;
}

char *devicesdk_trust_build_ca_pem(const devicesdk_trust_store_t *store,
                                   size_t *out_len) {
    if (!store || store->n_cas == 0) {
        if (out_len) *out_len = 0;
        return NULL;
    }
    size_t cap = 64;
    for (uint8_t i = 0; i < store->n_cas; i++) cap += store->ca_len[i] * 2 + 128;
    char *out = malloc(cap);
    if (!out) return NULL;
    size_t used = 0;
    for (uint8_t i = 0; i < store->n_cas; i++) {
        char *b64 = base64_encode(store->cas[i], store->ca_len[i]);
        if (!b64) {
            free(out);
            return NULL;
        }
        const char *head = "-----BEGIN CERTIFICATE-----\n";
        const char *tail = "-----END CERTIFICATE-----\n";
        size_t head_len = strlen(head), tail_len = strlen(tail);
        size_t b64_len = strlen(b64);
        size_t lines = (b64_len + 63) / 64;
        if (used + head_len + b64_len + lines + tail_len + 1 > cap) {
            free(b64);
            free(out);
            return NULL;
        }
        memcpy(out + used, head, head_len); used += head_len;
        for (size_t j = 0; j < b64_len; j += 64) {
            size_t chunk = b64_len - j > 64 ? 64 : b64_len - j;
            memcpy(out + used, b64 + j, chunk); used += chunk;
            out[used++] = '\n';
        }
        memcpy(out + used, tail, tail_len); used += tail_len;
        free(b64);
    }
    out[used] = '\0';
    if (out_len) *out_len = used;
    return out;
}

bool devicesdk_trust_store_key_id(
    const devicesdk_trust_store_t *store, uint8_t index, char out[17]) {
    if (!store || !out || index >= store->n_keys) return false;
    return fingerprint_hex(store->keys[index], store->key_len[index], out);
}

bool devicesdk_trust_store_ca_id(
    const devicesdk_trust_store_t *store, uint8_t index, char out[17]) {
    if (!store || !out || index >= store->n_cas) return false;
    return fingerprint_hex(store->cas[index], store->ca_len[index], out);
}

const devicesdk_trust_store_t *devicesdk_trust_current(void) { return &s_current; }

void devicesdk_trust_set_current_for_test(const devicesdk_trust_store_t *store) {
    if (store) {
        s_current = *store;
    } else {
        memset(&s_current, 0, sizeof(s_current));
    }
}

#if defined(ESP_PLATFORM)

#define DEVICESDK_TRUST_NVS_KEY_TRIES "seed_tries"
#define DEVICESDK_TRUST_NVS_KEY_TRIES_HASH "seed_hash"
#define DEVICESDK_TRUST_SEED_MAX_TRIES 3

static bool load_slot(nvs_handle_t handle, const char *key,
                      devicesdk_trust_store_t *out, uint8_t *scratch,
                      size_t scratch_len) {
    size_t len = 0;
    esp_err_t err = nvs_get_blob(handle, key, NULL, &len);
    if (err != ESP_OK || len == 0 || len > scratch_len) return false;
    err = nvs_get_blob(handle, key, scratch, &len);
    if (err != ESP_OK) return false;
    return devicesdk_trust_store_parse(scratch, len, out);
}

static bool write_slot(nvs_handle_t handle, const char *key,
                       const devicesdk_trust_store_t *store, uint8_t *scratch,
                       size_t scratch_len) {
    size_t len = devicesdk_trust_store_serialize(store, scratch, scratch_len);
    if (len == 0) return false;
    esp_err_t err = nvs_set_blob(handle, key, scratch, len);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "nvs_set_blob(%s) failed: %s", key, esp_err_to_name(err));
        return false;
    }
    return true;
}

static bool same_state(const devicesdk_trust_store_t *a,
                       const devicesdk_trust_store_t *b) {
    if (a->trust_seq != b->trust_seq || a->n_keys != b->n_keys ||
        a->n_cas != b->n_cas) {
        return false;
    }
    for (uint8_t i = 0; i < a->n_keys; i++) {
        if (a->key_len[i] != b->key_len[i] ||
            memcmp(a->keys[i], b->keys[i], a->key_len[i]) != 0) {
            return false;
        }
    }
    for (uint8_t i = 0; i < a->n_cas; i++) {
        if (a->ca_len[i] != b->ca_len[i] ||
            memcmp(a->cas[i], b->cas[i], a->ca_len[i]) != 0) {
            return false;
        }
    }
    return true;
}

void devicesdk_trust_boot_init(void) {
    memset(&s_current, 0, sizeof(s_current));

    devicesdk_trust_store_t *slot_a = calloc(1, sizeof(*slot_a));
    devicesdk_trust_store_t *slot_b = calloc(1, sizeof(*slot_b));
    devicesdk_trust_store_t *block = calloc(1, sizeof(*block));
    uint8_t *scratch = malloc(DEVICESDK_TRUST_BLOCK_BYTES);
    if (!slot_a || !slot_b || !block || !scratch) {
        ESP_LOGW(TAG, "trust store boot buffers unavailable; empty trust store");
        free(slot_a);
        free(slot_b);
        free(block);
        free(scratch);
        return;
    }

    nvs_handle_t handle;
    bool opened = false;
    esp_err_t err = nvs_open(DEVICESDK_TRUST_NVS_NAMESPACE, NVS_READWRITE, &handle);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "nvs_open failed: %s; empty trust store", esp_err_to_name(err));
        goto cleanup;
    }
    opened = true;

    bool a_valid =
        load_slot(handle, DEVICESDK_TRUST_NVS_KEY_A, slot_a, scratch,
                  DEVICESDK_TRUST_BLOCK_BYTES);
    bool b_valid =
        load_slot(handle, DEVICESDK_TRUST_NVS_KEY_B, slot_b, scratch,
                  DEVICESDK_TRUST_BLOCK_BYTES);
    if (a_valid && b_valid) {
        if (slot_a->trust_seq >= slot_b->trust_seq) {
            s_current = *slot_a;
        } else {
            s_current = *slot_b;
        }
    } else if (a_valid) {
        s_current = *slot_a;
    } else if (b_valid) {
        s_current = *slot_b;
    }

    bool block_valid = devicesdk_trust_store_parse_padded(
        devicesdk_trust_block, sizeof(devicesdk_trust_block), block);
    if (!block_valid) {
        ESP_LOGW(TAG,
                 "configuration missing: TRUST_BLOCK is not provisioned; keeping NVS "
                 "trust_seq=%u",
                 (unsigned)s_current.trust_seq);
        goto cleanup;
    }

    uint8_t block_hash[32];
    uint8_t stored_hash[32];
    size_t stored_len = sizeof(stored_hash);
    bool has_hash = nvs_get_blob(handle, DEVICESDK_TRUST_NVS_KEY_HASH, stored_hash,
                                 &stored_len) == ESP_OK &&
                    stored_len == sizeof(stored_hash);
    devicesdk_sha256(devicesdk_trust_block, sizeof(devicesdk_trust_block), block_hash);
    bool hash_matches =
        has_hash && memcmp(block_hash, stored_hash, sizeof(block_hash)) == 0;

    uint8_t tries = 0;
    (void)nvs_get_u8(handle, DEVICESDK_TRUST_NVS_KEY_TRIES, &tries);
    uint8_t tries_hash[32];
    size_t tries_hash_len = sizeof(tries_hash);
    bool has_tries_hash =
        nvs_get_blob(handle, DEVICESDK_TRUST_NVS_KEY_TRIES_HASH, tries_hash,
                     &tries_hash_len) == ESP_OK &&
        tries_hash_len == sizeof(tries_hash);
    bool tries_for_this_block =
        has_tries_hash && memcmp(tries_hash, block_hash, sizeof(block_hash)) == 0;
    if (!tries_for_this_block) {
        /* A new TRUST_BLOCK (new USB image or rotation) gets a fresh budget. */
        tries = 0;
    }
    if (hash_matches) {
        if (tries != 0 || !tries_for_this_block) {
            (void)nvs_set_u8(handle, DEVICESDK_TRUST_NVS_KEY_TRIES, 0);
            (void)nvs_set_blob(handle, DEVICESDK_TRUST_NVS_KEY_TRIES_HASH,
                               block_hash, sizeof(block_hash));
            (void)nvs_commit(handle);
        }
        goto cleanup;
    }
    if (tries >= DEVICESDK_TRUST_SEED_MAX_TRIES) {
        ESP_LOGW(TAG,
                 "TRUST_BLOCK seeding disabled after %u failed cfg_hash writes; "
                 "keeping NVS trust_seq=%u",
                 (unsigned)tries, (unsigned)s_current.trust_seq);
        goto cleanup;
    }

    bool wrote_trust = false;
    if (s_current.trust_seq == 0 || block->trust_seq >= s_current.trust_seq) {
        if (!devicesdk_trust_store_fits(block, DEVICESDK_TRUST_NVS_MAX_KEYS,
                                        DEVICESDK_TRUST_NVS_MAX_CAS,
                                        DEVICESDK_TRUST_NVS_MAX_CA_BYTES)) {
            ESP_LOGW(TAG,
                     "TRUST_BLOCK does not fit the NVS profile (keys=%u cas=%u); "
                     "keeping NVS trust_seq=%u",
                     (unsigned)block->n_keys, (unsigned)block->n_cas,
                     (unsigned)s_current.trust_seq);
            goto cleanup;
        }
        block->trust_seq =
            devicesdk_trust_store_merged_seq(block->trust_seq, s_current.trust_seq);
        /* If NVS already holds the same state, only (re)write cfg_hash: a
         * failing hash write must not wear the trust blobs on every boot. */
        if (!same_state(block, &s_current)) {
            int slot = devicesdk_trust_store_seed_slot(
                a_valid, a_valid ? slot_a->trust_seq : 0, b_valid,
                b_valid ? slot_b->trust_seq : 0);
            const char *key =
                slot == 0 ? DEVICESDK_TRUST_NVS_KEY_A : DEVICESDK_TRUST_NVS_KEY_B;
            if (!write_slot(handle, key, block, scratch, DEVICESDK_TRUST_BLOCK_BYTES)) {
                goto cleanup;
            }
            wrote_trust = true;
        }
    }

    if (wrote_trust) {
        /* Commit the trust blob before cfg_hash: a cut between the two leaves
         * a valid store and only re-runs the idempotent hash write. */
        err = nvs_commit(handle);
        if (err != ESP_OK) {
            ESP_LOGW(TAG, "trust seed commit failed: %s", esp_err_to_name(err));
            goto seed_failed;
        }
        s_current = *block;
    }

    err = nvs_set_blob(handle, DEVICESDK_TRUST_NVS_KEY_HASH, block_hash,
                       sizeof(block_hash));
    if (err == ESP_OK) err = nvs_commit(handle);
    if (err == ESP_OK) {
        (void)nvs_set_u8(handle, DEVICESDK_TRUST_NVS_KEY_TRIES, 0);
        (void)nvs_set_blob(handle, DEVICESDK_TRUST_NVS_KEY_TRIES_HASH, block_hash,
                           sizeof(block_hash));
        (void)nvs_commit(handle);
        if (wrote_trust) {
            ESP_LOGI(TAG,
                     "seeded trust store from TRUST_BLOCK (seq=%u, keys=%u, cas=%u)",
                     (unsigned)block->trust_seq, (unsigned)block->n_keys,
                     (unsigned)block->n_cas);
        } else if (block->trust_seq < s_current.trust_seq) {
            ESP_LOGI(TAG,
                     "NVS trust_seq=%u is newer than TRUST_BLOCK seq=%u; keeping NVS",
                     (unsigned)s_current.trust_seq, (unsigned)block->trust_seq);
        }
    } else {
seed_failed:
        ESP_LOGW(TAG, "cfg_hash write failed (%s); seed attempt %u/%u",
                 esp_err_to_name(err), (unsigned)(tries + 1),
                 (unsigned)DEVICESDK_TRUST_SEED_MAX_TRIES);
        if (tries < UINT8_MAX) tries++;
        (void)nvs_set_u8(handle, DEVICESDK_TRUST_NVS_KEY_TRIES, tries);
        (void)nvs_set_blob(handle, DEVICESDK_TRUST_NVS_KEY_TRIES_HASH, block_hash,
                           sizeof(block_hash));
        (void)nvs_commit(handle);
    }

cleanup:
    if (opened) nvs_close(handle);
    free(slot_a);
    free(slot_b);
    free(block);
    free(scratch);
}

#endif /* ESP_PLATFORM */
