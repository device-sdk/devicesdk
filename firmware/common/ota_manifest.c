#include "ota_manifest.h"

#include <string.h>

#if !defined(DEVICESDK_NO_MBEDTLS)
#include "mbedtls/pk.h"
#include "mbedtls/sha256.h"
#include "mbedtls/version.h"
#endif

/** Reads `prefix`, then up to `cap - 1` characters of `allowed`, then `suffix`. */
static bool take(const char **at, const char *prefix, const char *allowed, char *out, size_t cap,
                 const char *suffix) {
    const size_t prefix_len = strlen(prefix), suffix_len = strlen(suffix);
    if (strncmp(*at, prefix, prefix_len) != 0) return false;
    *at += prefix_len;
    const size_t len = strspn(*at, allowed);
    if (len == 0 || len >= cap || strncmp(*at + len, suffix, suffix_len) != 0) return false;
    memcpy(out, *at, len);
    out[len] = '\0';
    *at += len + suffix_len;
    return true;
}

/** A number without leading zeros, so that each value has one form. */
static bool to_number(const char *text, uint64_t max, uint64_t *out) {
    if (text[0] == '0' && text[1] != '\0') return false;
    uint64_t value = 0;
    for (const char *p = text; *p; p++) {
        const uint64_t digit = (uint64_t)(*p - '0');
        if (value > (max - digit) / 10) return false;
        value = value * 10 + digit;
    }
    *out = value;
    return true;
}

bool devicesdk_ota_manifest_parse(const char *json, size_t len, devicesdk_ota_manifest_t *out) {
    static const char HEX[] = "0123456789abcdef";
    static const char DIGITS[] = "0123456789";
    static const char NAME[] = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.";
    if (!json || !out || len == 0 || len >= sizeof(out->canonical)) return false;
    memcpy(out->canonical, json, len);
    out->canonical[len] = '\0';
    out->canonical_len = len;
    if (strlen(out->canonical) != len) return false;

    char build[11], min_build[11], size[17];
    uint64_t build_n, min_build_n;
    const char *at = out->canonical;
    if (!take(&at, "{\"format\":1,\"type\":\"ota_manifest\",\"key_id\":\"", HEX, out->key_id,
              sizeof(out->key_id), "\",") ||
        !take(&at, "\"target\":\"", NAME, out->target, sizeof(out->target), "\",") ||
        !take(&at, "\"build\":", DIGITS, build, sizeof(build), ",") ||
        !take(&at, "\"min_build\":", DIGITS, min_build, sizeof(min_build), ",") ||
        !take(&at, "\"sha256\":\"", HEX, out->sha256, sizeof(out->sha256), "\",") ||
        !take(&at, "\"size\":", DIGITS, size, sizeof(size), "}")) {
        return false;
    }
    if (*at != '\0' || strlen(out->key_id) != 16 || strlen(out->sha256) != 64) return false;
    if (!to_number(build, UINT32_MAX, &build_n) || build_n == 0 ||
        !to_number(min_build, UINT32_MAX, &min_build_n) || min_build_n > build_n ||
        !to_number(size, 9007199254740991ULL, &out->size)) {
        return false;
    }
    out->build = (uint32_t)build_n;
    out->min_build = (uint32_t)min_build_n;
    return true;
}

bool devicesdk_ota_verify_message(const char *message, size_t message_len,
                           const uint8_t *spki_der, size_t spki_len,
                           const uint8_t *sig_der, size_t sig_len) {
#if !defined(DEVICESDK_NO_MBEDTLS)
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
    return devicesdk_ota_verify_message(manifest->canonical, manifest->canonical_len, spki_der,
                          spki_len, sig_der, sig_len);
}
