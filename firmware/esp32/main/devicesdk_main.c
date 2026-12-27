#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include "sdkconfig.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "nvs_flash.h"

#include "boot_reason.h"
#include "build_seq.h"
#include "command_queue.h"
#include "deep_sleep.h"
#include "device_config.h"
#include "display.h"
#include "hal.h"
#include "ota_client.h"
#include "response_queue.h"
#include "shared_buffers.h"
#include "trust_store.h"
#include "websocket_handler.h"
#include "wifi_link.h"
#include "rule_engine.h"
#include "offline_store.h"
#include "worker_task.h"
#include "ws_link.h"

// The worker task is pinned to the last available core: APP_CPU on the
// dual-core ESP32, core 0 on single-core parts (ESP32-C3/C61). Do NOT hardcode
// a core here - xTaskCreatePinnedToCore asserts at runtime on an out-of-range
// core ID when configNUMBER_OF_CORES == 1 (ESP-IDF 5.5,
// freertos_tasks_c_additions.h:163), which crashed single-core targets on
// every boot. This static assert turns a regression into a compile error on
// the single-core CI builds instead of a runtime crash loop on hardware.
#define DEVICESDK_WORKER_CORE (configNUM_CORES - 1)
_Static_assert(DEVICESDK_WORKER_CORE >= 0 && DEVICESDK_WORKER_CORE < configNUM_CORES,
               "worker task core ID out of range on this target");

// Test-only OTA rollback fault injection (Kconfig, default n). These flags are
// only supported on the ESP32-C61 bench target and must never be enabled in
// release/CI builds (check-sdkconfig.py fails if any is active).
#if defined(CONFIG_DEVICESDK_FAULT_INJECT_PANIC_PENDING) || \
    defined(CONFIG_DEVICESDK_FAULT_INJECT_WDT_PENDING) || \
    defined(CONFIG_DEVICESDK_FAULT_INJECT_PANIC_AFTER_VALID) || \
    defined(CONFIG_DEVICESDK_FAULT_INJECT_HEAP_FRAG)
#if !defined(CONFIG_IDF_TARGET_ESP32C61)
#error "DEVICESDK_FAULT_INJECT_* is only supported on ESP32-C61 test builds"
#endif
#endif

static const char *TAG = "DeviceSDK";

// Global queues for inter-task communication
QueueHandle_t cmd_queue;
QueueHandle_t response_queue;
QueueHandle_t gpio_notification_queue;

// Diagnostics: handles for the stack high-water marks in the heartbeat log.
static TaskHandle_t s_ws_task_handle = NULL;
static TaskHandle_t s_worker_task_handle = NULL;

// Boot diagnostics for the handshake telemetry (see boot_reason.h).
static char s_reset_reason[24] = "unknown";

#if CONFIG_DEVICESDK_HEARTBEAT_INTERVAL_S > 0
// Periodic heap/stack/connection snapshot for long reliability soaks. Off by
// default (Kconfig); enable it for diagnostic builds only. No secrets here:
// sizes, counters and the reset reason only.
static void heartbeat_cb(void *arg) {
    (void)arg;
    uint32_t stack_ws = s_ws_task_handle ? (uint32_t)uxTaskGetStackHighWaterMark(s_ws_task_handle) : 0;
    uint32_t stack_worker = s_worker_task_handle ? (uint32_t)uxTaskGetStackHighWaterMark(s_worker_task_handle) : 0;
    ws_link_stats_t link;
    ws_link_get_stats(&link);
    ESP_LOGI("Heartbeat",
             "up=%llds free=%u min_free=%u largest=%u rx_over=%lu rx_ooo=%lu "
             "resp_drop=%lu ws_conn=%d ws_retry=%lu auth_fail=%d "
             "ws_stack_free=%lu worker_stack_free=%lu",
             (long long)(esp_timer_get_time() / 1000000),
             (unsigned)esp_get_free_heap_size(),
             (unsigned)esp_get_minimum_free_heap_size(),
             (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_DEFAULT),
             (unsigned long)link.oversize_drops,
             (unsigned long)link.out_of_order_drops,
             (unsigned long)worker_response_queue_drops(),
             (int)link.connected,
             (unsigned long)link.retries,
             link.auth_failures,
             (unsigned long)stack_ws,
             (unsigned long)stack_worker);
}
#endif

void app_main(void) {
    ESP_LOGI(TAG, "Starting DeviceSDK Client");

    esp_err_t ret = nvs_flash_init();
    if (ret == ESP_ERR_NVS_NO_FREE_PAGES || ret == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        ret = nvs_flash_init();
    }
    ESP_ERROR_CHECK(ret);
    device_config_load();
    ESP_LOGI("Heap", "app_main stack hwm=%u bytes",
             (unsigned)(uxTaskGetStackHighWaterMark(NULL) * sizeof(StackType_t)));

    // Declarative trust store (plans/017 D3c): load the A/B NVS blobs and seed
    // from the patched TRUST_BLOCK when needed. A missing/unpatched block is
    // logged and leaves an empty store; it never panics or reboot-loops.
    devicesdk_trust_boot_init();
    ws_link_load_ca();
    ota_client_init();
    ESP_LOGI(TAG, "Build sequence: %u (floor %u)",
             (unsigned)devicesdk_build_seq_running(),
             (unsigned)devicesdk_build_seq_floor_load());
#if defined(CONFIG_DEVICESDK_FAULT_INJECT_PANIC_PENDING)
    if (ota_client_awaits_commit()) {
        ESP_LOGE(TAG, "FAULT_INJECT: panic before mark_valid (build %u)",
                 (unsigned)devicesdk_build_seq_running());
        abort();
    }
#endif
#if defined(CONFIG_DEVICESDK_FAULT_INJECT_WDT_PENDING)
    if (ota_client_awaits_commit()) {
        ESP_LOGE(TAG, "FAULT_INJECT: blocking app_main for task WDT (build %u)",
                 (unsigned)devicesdk_build_seq_running());
        volatile uint32_t fault_spin = 0;
        while (1) {
            fault_spin++;
        }
    }
#endif

    // The mapping in boot_reason.c duplicates the esp_reset_reason_t values so
    // it can be host-tested; prove the numbers still match this IDF version.
    _Static_assert(ESP_RST_EXT == DEVICESDK_RST_EXT, "reset enum drift");
    _Static_assert(ESP_RST_POWERON == DEVICESDK_RST_POWERON, "reset enum drift");
    _Static_assert(ESP_RST_SW == DEVICESDK_RST_SW, "reset enum drift");
    _Static_assert(ESP_RST_PANIC == DEVICESDK_RST_PANIC, "reset enum drift");
    _Static_assert(ESP_RST_INT_WDT == DEVICESDK_RST_INT_WDT, "reset enum drift");
    _Static_assert(ESP_RST_TASK_WDT == DEVICESDK_RST_TASK_WDT, "reset enum drift");
    _Static_assert(ESP_RST_WDT == DEVICESDK_RST_WDT, "reset enum drift");
    _Static_assert(ESP_RST_DEEPSLEEP == DEVICESDK_RST_DEEPSLEEP, "reset enum drift");
    _Static_assert(ESP_RST_BROWNOUT == DEVICESDK_RST_BROWNOUT, "reset enum drift");
    _Static_assert(ESP_RST_SDIO == DEVICESDK_RST_SDIO, "reset enum drift");
    esp_reset_reason_t boot_reason = esp_reset_reason();
    bool command_reboot = devicesdk_hal_consume_command_reboot();
    snprintf(s_reset_reason, sizeof(s_reset_reason), "%s",
             devicesdk_reset_reason_name((int)boot_reason, command_reboot));
    ESP_LOGI(TAG, "reset reason: %s (code %d)", s_reset_reason, (int)boot_reason);

    devicesdk_hal_init();
    deep_sleep_init(boot_reason == ESP_RST_DEEPSLEEP);
    if (!deep_sleep_woke()) {
        // Probe + init the on-board OLED (FN4 / 0.42" boards). NACK on boards
        // without one (DevKitM-1) → boot text becomes a no-op for the rest of boot.
        display_boot_init();
        display_boot_text("Booting");
        devicesdk_hal_blink_led(1);
    }

    // Initialize inter-task queues
    cmd_queue = xQueueCreate(8, sizeof(worker_command_t));
    // 24 slots: a short burst of acks must not be dropped while the server is
    // reading slower than the script sends. Drops are counted and surfaced in
    // the heartbeat (worker_response_queue_drops).
    response_queue = xQueueCreate(24, sizeof(worker_response_t));
    gpio_notification_queue = xQueueCreate(32, sizeof(gpio_notification_t));

    // Initialize shared buffers and the WebSocket reassembly state machine
    shared_buffers_init();
    ws_link_init(s_reset_reason);

    // Initialize worker task state
    worker_task_init();

    // Initialize WebSocket handler with command queue
    websocket_handler_init(cmd_queue);

    // Before the Wi-Fi: the local rules work without it.
    rule_engine_init();
    offline_store_init();
    // Start worker task - 16 KB needed: handle_display_update puts a
    // 1 KB MAX_DISPLAY_BUFFER_SIZE fb_data[] + 192 B segments[] on stack
    // before recursing into the SSD1306/SH1106 driver + I2C writes.
    // Pinned to DEVICESDK_WORKER_CORE (see the static assert near the top).
    xTaskCreatePinnedToCore(worker_task_entry, "worker", 16384, NULL, 4,
                            &s_worker_task_handle, DEVICESDK_WORKER_CORE);

    wifi_link_start();
    wifi_link_wait_or_setup();

    // Start WebSocket task (higher priority)
    xTaskCreate(ws_link_task, "websocket", 8192, NULL, 5, &s_ws_task_handle);

#if CONFIG_DEVICESDK_HEARTBEAT_INTERVAL_S > 0
    esp_timer_handle_t heartbeat_timer = NULL;
    esp_timer_create_args_t heartbeat_args = {
        .callback = heartbeat_cb,
        .name = "heartbeat",
    };
    if (esp_timer_create(&heartbeat_args, &heartbeat_timer) == ESP_OK) {
        esp_timer_start_periodic(heartbeat_timer,
                                 (uint64_t)CONFIG_DEVICESDK_HEARTBEAT_INTERVAL_S * 1000000ULL);
        ESP_LOGI(TAG, "Diagnostic heartbeat every %d s", CONFIG_DEVICESDK_HEARTBEAT_INTERVAL_S);
    }
#endif
}
