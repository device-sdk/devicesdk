#include "heap_guard.h"

#include <stdint.h>
#include "sdkconfig.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_system.h"
#include "nvs_flash.h"

#include "heap_guard_state.h"

static const char *TAG = "DeviceSDK";

#ifndef CONFIG_DEVICESDK_HEAP_MIN_FREE
#define CONFIG_DEVICESDK_HEAP_MIN_FREE 32000
#endif
#ifndef CONFIG_DEVICESDK_HEAP_MIN_LARGEST
#define CONFIG_DEVICESDK_HEAP_MIN_LARGEST 28000
#endif
#ifndef CONFIG_DEVICESDK_HEAP_OTA_MIN_LARGEST
#if defined(CONFIG_IDF_TARGET_ESP32C61)
#define CONFIG_DEVICESDK_HEAP_OTA_MIN_LARGEST 18432
#else
#define CONFIG_DEVICESDK_HEAP_OTA_MIN_LARGEST 16000
#endif
#endif
#ifndef CONFIG_DEVICESDK_HEAP_LOW_MAX_RESTARTS
#define CONFIG_DEVICESDK_HEAP_LOW_MAX_RESTARTS 3
#endif
#ifndef CONFIG_DEVICESDK_HEAP_FRAG_MAX_FAILURES
#define CONFIG_DEVICESDK_HEAP_FRAG_MAX_FAILURES 3
#endif
#ifndef CONFIG_DEVICESDK_HEAP_FRAG_FREE_MARGIN
#define CONFIG_DEVICESDK_HEAP_FRAG_FREE_MARGIN 10000u
#endif

// Set while the current TLS attempt was admitted by the reduced contiguous
// threshold (written from the WS event/worker tasks). A failed attempt
// increments heap_frag (persisted in NVS); a successful connection resets
// both heap_frag and heap_low.
static volatile bool s_heap_reduced_attempt = false;

static const char *heap_stage_name(devicesdk_heap_stage_t stage) {
    return stage == DEVICESDK_HEAP_STAGE_OTA_DOWNLOAD ? "OTA download"
                                                       : "TLS connect";
}

static uint8_t nvs_heap_counter_get(void *ctx, const char *key) {
    (void)ctx;
    uint8_t value = 0;
    nvs_handle_t handle;
    if (nvs_open("devcfg", NVS_READONLY, &handle) == ESP_OK) {
        (void)nvs_get_u8(handle, key, &value);
        nvs_close(handle);
    }
    return value;
}

static void nvs_heap_counter_set(void *ctx, const char *key, uint8_t value) {
    (void)ctx;
    nvs_handle_t handle;
    if (nvs_open("devcfg", NVS_READWRITE, &handle) != ESP_OK) return;
    (void)nvs_set_u8(handle, key, value);
    (void)nvs_commit(handle);
    nvs_close(handle);
}

static const devicesdk_heap_counters_t s_heap_counters = {
    .ctx = NULL,
    .get = nvs_heap_counter_get,
    .set = nvs_heap_counter_set,
};

bool heap_guard(devicesdk_heap_stage_t stage) {
    const uint32_t actual_free = esp_get_free_heap_size();
    const uint32_t actual_largest = heap_caps_get_largest_free_block(MALLOC_CAP_DEFAULT);
    uint32_t free_heap = actual_free;
    uint32_t largest = actual_largest;
#if defined(CONFIG_DEVICESDK_FAULT_INJECT_HEAP_FRAG)
    // Test-only: force the fragmented TLS-connect window on the first boot
    // (heap_low still 0) so the reduced retry -> low-heap restart path can be
    // exercised without an OTA. The RESTART branch persists heap_low=1 before
    // rebooting, disabling the injection for the recovery boot.
    if (stage == DEVICESDK_HEAP_STAGE_TLS_CONNECT &&
        devicesdk_heap_counter_get(&s_heap_counters, "heap_low") == 0) {
        free_heap = CONFIG_DEVICESDK_HEAP_MIN_FREE +
                    CONFIG_DEVICESDK_HEAP_FRAG_FREE_MARGIN + 1000u;
        largest = CONFIG_DEVICESDK_HEAP_OTA_MIN_LARGEST + 3072u;
        ESP_LOGW(TAG, "FAULT_INJECT: forcing fragmented heap before TLS connect "
                 "(actual free=%u largest=%u -> free=%u largest=%u)",
                 (unsigned)actual_free, (unsigned)actual_largest,
                 (unsigned)free_heap, (unsigned)largest);
    }
#endif
    devicesdk_heap_guard_input_t in = {
        .stage = stage,
        .free_heap = free_heap,
        .largest = largest,
        .min_free = CONFIG_DEVICESDK_HEAP_MIN_FREE,
        .min_largest = CONFIG_DEVICESDK_HEAP_MIN_LARGEST,
        .ota_min_largest = CONFIG_DEVICESDK_HEAP_OTA_MIN_LARGEST,
        .tls_free_margin = CONFIG_DEVICESDK_HEAP_FRAG_FREE_MARGIN,
        .max_reduced_failures = CONFIG_DEVICESDK_HEAP_FRAG_MAX_FAILURES,
        .reduced_failures = devicesdk_heap_counter_get(&s_heap_counters, "heap_frag"),
        .heap_low_count = devicesdk_heap_counter_get(&s_heap_counters, "heap_low"),
        .max_low_restarts = CONFIG_DEVICESDK_HEAP_LOW_MAX_RESTARTS,
    };
    const devicesdk_heap_decision_t decision = devicesdk_heap_guard_decide(&in);
    if (decision == DEVICESDK_HEAP_OK) {
        s_heap_reduced_attempt = false;
        return true;
    }
    if (decision == DEVICESDK_HEAP_ALLOW_REDUCED) {
        ESP_LOGW(TAG, "fragmented heap before %s (free=%u largest=%u, "
                 "reduced_try=%u/%u); proceeding with reduced contiguous threshold",
                 heap_stage_name(stage), (unsigned)in.free_heap,
                 (unsigned)in.largest, (unsigned)in.reduced_failures + 1u,
                 (unsigned)in.max_reduced_failures);
        s_heap_reduced_attempt = true;
        return true;
    }

    if (decision == DEVICESDK_HEAP_RESTART) {
        const uint8_t next_low =
            devicesdk_heap_counter_inc(&s_heap_counters, "heap_low");
        ESP_LOGE(TAG, "heap too low before %s (free=%u largest=%u, tries=%u)",
                 heap_stage_name(stage), (unsigned)in.free_heap,
                 (unsigned)in.largest, (unsigned)next_low);
        vTaskDelay(pdMS_TO_TICKS(500));
        esp_restart();
        return false;
    }
    // Degraded mode: after the restart budget, keep trying instead of staying
    // offline forever. Do not increment heap_low on every retry (the guard runs
    // on each automatic reconnect); the retry loop backs off and the heap_low
    // counter plus the heartbeat heap log expose the condition.
    const uint8_t low_count =
        devicesdk_heap_counter_get(&s_heap_counters, "heap_low");
    ESP_LOGW(TAG, "heap still low after %u restarts; attempting %s in degraded mode "
             "(free=%u largest=%u)",
             (unsigned)low_count, heap_stage_name(stage),
             (unsigned)in.free_heap, (unsigned)in.largest);
    s_heap_reduced_attempt = false;
    return true;
}

void heap_guard_note_connect_failure(void) {
    uint8_t next = 0;
    if (!devicesdk_heap_record_reduced_failure(&s_heap_counters,
                                               &s_heap_reduced_attempt, &next)) {
        return;
    }
    ESP_LOGW(TAG, "TLS connect failed under reduced heap threshold "
             "(consecutive=%u/%u)", (unsigned)next,
             (unsigned)CONFIG_DEVICESDK_HEAP_FRAG_MAX_FAILURES);
}

void heap_guard_note_network_failure(void) {
    s_heap_reduced_attempt = false;
}

void heap_guard_reset(void) {
    devicesdk_heap_counters_reset(&s_heap_counters);
    s_heap_reduced_attempt = false;
}
