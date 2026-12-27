#include "build_seq.h"

#include <stdio.h>
#include <string.h>

#if defined(ESP_PLATFORM)
#include "esp_app_desc.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "nvs.h"

static const char *TAG = "build_seq";
#define DEVICESDK_CFG_NVS_NAMESPACE "devcfg"
#define DEVICESDK_BUILD_FLOOR_KEY "build_floor"
#endif

static bool parse_decimal(const char *s, size_t len, uint32_t *out) {
    if (!s || !out || len == 0) return false;
    uint64_t value = 0;
    for (size_t i = 0; i < len; i++) {
        if (s[i] < '0' || s[i] > '9') return false;
        value = value * 10u + (uint64_t)(s[i] - '0');
        if (value > UINT32_MAX) return false;
    }
    *out = (uint32_t)value;
    return true;
}

bool devicesdk_build_version_parse(const char *version, uint32_t *build_seq) {
    if (!version || !build_seq) return false;
    const char *plus = strchr(version, '+');
    if (!plus) return false;
    const char *dot1 = strchr(version, '.');
    if (!dot1 || dot1 > plus) return false;
    const char *dot2 = strchr(dot1 + 1, '.');
    if (!dot2 || dot2 > plus) return false;
    if (strchr(dot2 + 1, '.') && strchr(dot2 + 1, '.') < plus) return false;

    uint32_t ignored = 0;
    if (!parse_decimal(version, (size_t)(dot1 - version), &ignored)) return false;
    if (!parse_decimal(dot1 + 1, (size_t)(dot2 - dot1 - 1), &ignored)) return false;
    if (!parse_decimal(dot2 + 1, (size_t)(plus - dot2 - 1), &ignored)) return false;

    if (strlen(plus + 1) != DEVICESDK_BUILD_SEQ_DIGITS) return false;
    return parse_decimal(plus + 1, DEVICESDK_BUILD_SEQ_DIGITS, build_seq);
}

static bool safe_id(const char *value) {
    if (!value || *value == '\0') return false;
    for (const char *p = value; *p; p++) {
        if (!((*p >= 'a' && *p <= 'z') || (*p >= 'A' && *p <= 'Z') ||
              (*p >= '0' && *p <= '9') || *p == '-' || *p == '_')) {
            return false;
        }
    }
    return strlen(value) <= 64;
}

bool devicesdk_ota_target_supported(const char *manifest_target,
                                    const char *device_type) {
    if (!manifest_target || !device_type) return false;
    size_t len = strlen(device_type);
    if (len == 0 || strncmp(manifest_target, device_type, len) != 0) return false;
    // The size is the one of the release; the app itself runs on both layouts.
    const char *size = manifest_target + len;
    return strcmp(size, "-4mb") == 0 || strcmp(size, "-8mb") == 0;
}

bool devicesdk_ota_offer_fields_match(const char *offer_target,
                                      uint32_t offer_build,
                                      uint32_t offer_size,
                                      const char *offer_sha256,
                                      const char *manifest_target,
                                      uint32_t manifest_build,
                                      uint32_t manifest_size,
                                      const char *manifest_sha256) {
    return offer_target && offer_sha256 && manifest_target && manifest_sha256 &&
           offer_build == manifest_build && offer_size == manifest_size &&
           strcmp(offer_target, manifest_target) == 0 &&
           strcmp(offer_sha256, manifest_sha256) == 0;
}

bool devicesdk_ota_build_path(const char *project_id, const char *device_id,
                              uint32_t build, char *out, size_t cap) {
    if (!safe_id(project_id) || !safe_id(device_id) || !out || cap == 0) return false;
    int n = snprintf(out, cap, "/v1/projects/%s/devices/%s/ota/%lu",
                     project_id, device_id, (unsigned long)build);
    return n > 0 && (size_t)n < cap;
}

uint32_t devicesdk_build_seq_floor_next(uint32_t floor, uint32_t build_seq) {
    return build_seq > floor ? build_seq : floor;
}

devicesdk_build_seq_decision_t devicesdk_build_seq_check(
    uint32_t running, uint32_t candidate, uint32_t floor, uint32_t min_build) {
    if (candidate <= running) return DEVICESDK_BUILD_SEQ_REJECT_NOT_NEWER;
    if (candidate < floor) return DEVICESDK_BUILD_SEQ_REJECT_BELOW_FLOOR;
    if (min_build != 0 && candidate < min_build) {
        return DEVICESDK_BUILD_SEQ_REJECT_BELOW_MIN;
    }
    return DEVICESDK_BUILD_SEQ_ACCEPT;
}

#if defined(ESP_PLATFORM)

uint32_t devicesdk_build_seq_running(void) {
    const esp_app_desc_t *desc = esp_app_get_description();
    uint32_t seq = 0;
    if (!desc) return 0;
    if (!devicesdk_build_version_parse(desc->version, &seq)) {
        ESP_LOGW(TAG, "running version '%s' has no build_seq suffix", desc->version);
        return 0;
    }
    return seq;
}

bool devicesdk_build_seq_partition(const esp_partition_t *partition,
                                   uint32_t *build_seq) {
    if (!partition || !build_seq) return false;
    esp_app_desc_t desc;
    if (esp_ota_get_partition_description(partition, &desc) != ESP_OK) return false;
    return devicesdk_build_version_parse(desc.version, build_seq);
}

uint32_t devicesdk_build_seq_floor_load(void) {
    nvs_handle_t handle;
    uint32_t floor = 0;
    if (nvs_open(DEVICESDK_CFG_NVS_NAMESPACE, NVS_READONLY, &handle) != ESP_OK) {
        return 0;
    }
    (void)nvs_get_u32(handle, DEVICESDK_BUILD_FLOOR_KEY, &floor);
    nvs_close(handle);
    return floor;
}

bool devicesdk_build_seq_floor_commit(uint32_t build_seq) {
    nvs_handle_t handle;
    if (nvs_open(DEVICESDK_CFG_NVS_NAMESPACE, NVS_READWRITE, &handle) != ESP_OK) {
        return false;
    }
    uint32_t floor = 0;
    (void)nvs_get_u32(handle, DEVICESDK_BUILD_FLOOR_KEY, &floor);
    uint32_t next = devicesdk_build_seq_floor_next(floor, build_seq);
    esp_err_t err = nvs_set_u32(handle, DEVICESDK_BUILD_FLOOR_KEY, next);
    if (err == ESP_OK) err = nvs_commit(handle);
    nvs_close(handle);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "build floor commit failed: %s", esp_err_to_name(err));
    }
    return err == ESP_OK;
}

#else

uint32_t devicesdk_build_seq_running(void) { return 0; }
uint32_t devicesdk_build_seq_floor_load(void) { return 0; }
bool devicesdk_build_seq_floor_commit(uint32_t build_seq) {
    (void)build_seq;
    return false;
}

#endif /* ESP_PLATFORM */
