#include "build_seq.h"

#if defined(ESP_PLATFORM)
#include "esp_app_desc.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "nvs.h"

static const char *TAG = "build_seq";
#define DEVICESDK_CFG_NVS_NAMESPACE "devcfg"
#define DEVICESDK_BUILD_FLOOR_KEY "build_floor"
#endif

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
