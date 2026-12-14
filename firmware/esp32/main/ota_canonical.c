#include "ota_canonical.h"

#include <math.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>

#include "base64.h"
#include "cJSON.h"

#if defined(ESP_PLATFORM) || defined(DEVICESDK_HOST_MBEDTLS)
#include "mbedtls/pk.h"
#include "mbedtls/sha256.h"
#include "mbedtls/version.h"
#endif

static bool is_hex(const char *s, size_t len, bool lowercase_only) {
    if (!s || strlen(s) != len) return false;
    for (size_t i = 0; i < len; i++) {
        char c = s[i];
        if (c >= '0' && c <= '9') continue;
        if (c >= 'a' && c <= 'f') continue;
        if (!lowercase_only && c >= 'A' && c <= 'F') continue;
        return false;
    }
    return true;
}

static bool number_u32(const cJSON *item, uint32_t *out) {
    if (!cJSON_IsNumber(item) || item->valuedouble < 0 ||
        item->valuedouble > 4294967295.0) {
        return false;
    }
    double integral = 0;
    if (modf(item->valuedouble, &integral) != 0) return false;
    *out = (uint32_t)item->valuedouble;
    return true;
}

bool devicesdk_ota_manifest_parse(
    const char *json, size_t len, devicesdk_ota_manifest_t *out) {
    if (!json || !out || len == 0 || len >= sizeof(out->canonical)) return false;
    cJSON *root = cJSON_ParseWithLength(json, len);
    if (!root || !cJSON_IsObject(root)) {
        cJSON_Delete(root);
        return false;
    }
    bool ok = false;
    do {
        if (cJSON_GetArraySize(root) != 8) break;
        cJSON *format = cJSON_GetObjectItemCaseSensitive(root, "format");
        cJSON *type = cJSON_GetObjectItemCaseSensitive(root, "type");
        cJSON *key_id = cJSON_GetObjectItemCaseSensitive(root, "key_id");
        cJSON *target = cJSON_GetObjectItemCaseSensitive(root, "target");
        cJSON *build = cJSON_GetObjectItemCaseSensitive(root, "build");
        cJSON *min_build = cJSON_GetObjectItemCaseSensitive(root, "min_build");
        cJSON *sha = cJSON_GetObjectItemCaseSensitive(root, "sha256");
        cJSON *size = cJSON_GetObjectItemCaseSensitive(root, "size");
        if (!cJSON_IsNumber(format) || format->valueint != 1) break;
        if (!cJSON_IsString(type) || strcmp(type->valuestring, "ota_manifest") != 0) {
            break;
        }
        if (!cJSON_IsString(key_id) || !is_hex(key_id->valuestring, 16, true)) break;
        if (!cJSON_IsString(target) || strlen(target->valuestring) > 32) break;
        if (!number_u32(build, &out->build) || out->build == 0) break;
        if (!number_u32(min_build, &out->min_build)) break;
        if (out->min_build > out->build) break;
        if (!cJSON_IsString(sha) || !is_hex(sha->valuestring, 64, true)) break;
        if (!cJSON_IsNumber(size) || size->valuedouble < 0 ||
            size->valuedouble > 9007199254740991.0) {
            break;
        }
        out->size = (uint64_t)size->valuedouble;

        snprintf(out->key_id, sizeof(out->key_id), "%s", key_id->valuestring);
        snprintf(out->target, sizeof(out->target), "%s", target->valuestring);
        snprintf(out->sha256, sizeof(out->sha256), "%s", sha->valuestring);
        int wrote = snprintf(
            out->canonical, sizeof(out->canonical),
            "{\"format\":1,\"type\":\"ota_manifest\",\"key_id\":\"%s\","
            "\"target\":\"%s\",\"build\":%lu,\"min_build\":%lu,"
            "\"sha256\":\"%s\",\"size\":%llu}",
            out->key_id, out->target, (unsigned long)out->build,
            (unsigned long)out->min_build, out->sha256,
            (unsigned long long)out->size);
        if (wrote <= 0 || (size_t)wrote >= sizeof(out->canonical)) break;
        out->canonical_len = (size_t)wrote;
        if (len != out->canonical_len ||
            memcmp(json, out->canonical, out->canonical_len) != 0) {
            break;
        }
        ok = true;
    } while (0);
    cJSON_Delete(root);
    return ok;
}

static bool verify_message(const char *message, size_t message_len,
                           const uint8_t *spki_der, size_t spki_len,
                           const uint8_t *sig_der, size_t sig_len) {
#if defined(ESP_PLATFORM) || defined(DEVICESDK_HOST_MBEDTLS)
    if (!message || !spki_der || !sig_der) return false;
    mbedtls_pk_context pk;
    mbedtls_pk_init(&pk);
    int ret = mbedtls_pk_parse_public_key(&pk, spki_der, spki_len);
    if (ret == 0) {
        unsigned char hash[32];
#if MBEDTLS_VERSION_MAJOR >= 3
        ret = mbedtls_sha256((const unsigned char *)message, message_len, hash, 0);
#else
        ret = mbedtls_sha256_ret((const unsigned char *)message, message_len, hash, 0);
#endif
        if (ret == 0) {
            ret = mbedtls_pk_verify(&pk, MBEDTLS_MD_SHA256, hash, sizeof(hash),
                                    sig_der, sig_len);
        }
    }
    mbedtls_pk_free(&pk);
    return ret == 0;
#else
    (void)message; (void)message_len; (void)spki_der; (void)spki_len;
    (void)sig_der; (void)sig_len;
    return false;
#endif
}

bool devicesdk_ota_manifest_verify(
    const devicesdk_ota_manifest_t *manifest,
    const uint8_t *spki_der,
    size_t spki_len,
    const uint8_t *sig_der,
    size_t sig_len) {
    if (!manifest) return false;
    return verify_message(manifest->canonical, manifest->canonical_len, spki_der,
                          spki_len, sig_der, sig_len);
}

bool devicesdk_ota_trust_verify(
    const char *json, size_t len, const uint8_t *spki_der, size_t spki_len,
    const uint8_t *sig_der, size_t sig_len) {
    cJSON *root = cJSON_ParseWithLength(json, len);
    if (!root || !cJSON_IsObject(root)) { cJSON_Delete(root); return false; }
    bool ok = false;
    char *canonical = NULL;
    do {
        if (cJSON_GetArraySize(root) != 6) break;
        cJSON *format = cJSON_GetObjectItemCaseSensitive(root, "format");
        cJSON *type = cJSON_GetObjectItemCaseSensitive(root, "type");
        cJSON *key_id = cJSON_GetObjectItemCaseSensitive(root, "key_id");
        cJSON *seq = cJSON_GetObjectItemCaseSensitive(root, "trust_seq");
        cJSON *keys = cJSON_GetObjectItemCaseSensitive(root, "ota_keys");
        cJSON *cas = cJSON_GetObjectItemCaseSensitive(root, "cas");
        if (!cJSON_IsNumber(format) || format->valueint != 1) break;
        if (!cJSON_IsString(type) || strcmp(type->valuestring, "trust_update") != 0) break;
        if (!cJSON_IsString(key_id) || !is_hex(key_id->valuestring, 16, true)) break;
        if (!cJSON_IsArray(keys) || !cJSON_IsArray(cas)) break;
        if (cJSON_GetArraySize(keys) < 1 || cJSON_GetArraySize(keys) > 2) break;
        if (cJSON_GetArraySize(cas) > 3) break;
        uint32_t trust_seq;
        if (!number_u32(seq, &trust_seq)) break;

        size_t cap = 8192;
        canonical = malloc(cap);
        if (!canonical) break;
        int n = snprintf(canonical, cap,
                         "{\"format\":1,\"type\":\"trust_update\",\"key_id\":\"%s\","
                         "\"trust_seq\":%lu,\"ota_keys\":[",
                         key_id->valuestring, (unsigned long)trust_seq);
        if (n < 0 || (size_t)n >= cap) break;
        size_t used = (size_t)n;
        cJSON *entry = NULL;
        cJSON_ArrayForEach(entry, keys) {
            if (!cJSON_IsString(entry)) { used = 0; break; }
            size_t decoded_len = 0;
            uint8_t *decoded = base64_decode(entry->valuestring, &decoded_len);
            if (!decoded) { used = 0; break; }
            char *reencoded = base64_encode(decoded, decoded_len);
            free(decoded);
            if (!reencoded) { used = 0; break; }
            bool same = strcmp(reencoded, entry->valuestring) == 0;
            free(reencoded);
            if (!same) { used = 0; break; }
            const char *sep = (used > 0 && entry != keys->child) ? "," : "";
            n = snprintf(canonical + used, cap - used, "%s\"%s\"", sep,
                         entry->valuestring);
            if (n < 0 || (size_t)n >= cap - used) { used = 0; break; }
            used += (size_t)n;
        }
        if (used == 0) break;
        n = snprintf(canonical + used, cap - used, "],\"cas\":[");
        if (n < 0 || (size_t)n >= cap - used) break;
        used += (size_t)n;
        cJSON_ArrayForEach(entry, cas) {
            if (!cJSON_IsString(entry)) { used = 0; break; }
            size_t decoded_len = 0;
            uint8_t *decoded = base64_decode(entry->valuestring, &decoded_len);
            if (!decoded) { used = 0; break; }
            char *reencoded = base64_encode(decoded, decoded_len);
            free(decoded);
            if (!reencoded) { used = 0; break; }
            bool same = strcmp(reencoded, entry->valuestring) == 0;
            free(reencoded);
            if (!same) { used = 0; break; }
            const char *sep = (entry != cas->child) ? "," : "";
            n = snprintf(canonical + used, cap - used, "%s\"%s\"", sep,
                         entry->valuestring);
            if (n < 0 || (size_t)n >= cap - used) { used = 0; break; }
            used += (size_t)n;
        }
        if (used == 0) break;
        n = snprintf(canonical + used, cap - used, "]}");
        if (n < 0 || (size_t)n >= cap - used) break;
        used += (size_t)n;
        if (len != used || memcmp(json, canonical, used) != 0) break;
        ok = verify_message(canonical, used, spki_der, spki_len, sig_der, sig_len);
    } while (0);
    free(canonical);
    cJSON_Delete(root);
    return ok;
}
