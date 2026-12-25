#include "deep_sleep.h"

#include "esp_log.h"
#include "esp_sleep.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "nvs.h"

#include "ota_client.h"

static const char *TAG = "Sleep";

// In NVS because the ESP32-C61 has no memory that survives a deep sleep. It is
// written only when something changed.
#define NVS_NAMESPACE "devcfg"
#define NVS_KEY "sleep"
#define SECONDS_MASK 0xFFFFFFu  // the Wi-Fi channel is in the byte above

static uint32_t s_saved = 0;
static bool s_woke = false;
static uint32_t s_requested_seconds = 0;
static uint32_t s_requested_at_ms = 0;
static uint32_t s_last_online_ms = 0;

static uint32_t now_ms(void) { return (uint32_t)(esp_timer_get_time() / 1000); }

void deep_sleep_init(bool woke) {
    s_woke = woke;
    nvs_handle_t handle;
    if (nvs_open(NVS_NAMESPACE, NVS_READONLY, &handle) != ESP_OK) return;
    (void)nvs_get_u32(handle, NVS_KEY, &s_saved);
    nvs_close(handle);
}

bool deep_sleep_woke(void) { return s_woke; }

uint8_t deep_sleep_wifi_channel(void) { return s_woke ? (uint8_t)(s_saved >> 24) : 0; }

void deep_sleep_request(uint32_t seconds) {
    s_requested_seconds = seconds;
    s_requested_at_ms = now_ms();
}

static void save(uint32_t value) {
    if (value == s_saved) return;
    nvs_handle_t handle;
    if (nvs_open(NVS_NAMESPACE, NVS_READWRITE, &handle) != ESP_OK) return;
    if (nvs_set_u32(handle, NVS_KEY, value) == ESP_OK) (void)nvs_commit(handle);
    nvs_close(handle);
}

static void sleep_now(uint32_t seconds) {
    wifi_ap_record_t ap;
    uint32_t channel = esp_wifi_sta_get_ap_info(&ap) == ESP_OK ? ap.primary : s_saved >> 24;
    save(channel << 24 | seconds);
    ESP_LOGI(TAG, "sleeping %lu s after %lu ms awake", (unsigned long)seconds,
             (unsigned long)now_ms());
    esp_wifi_stop();
    esp_deep_sleep((uint64_t)seconds * 1000000);
}

void deep_sleep_poll(bool connected) {
    uint32_t now = now_ms();
    if (connected) s_last_online_ms = now;
    // A new firmware that was not confirmed yet would be rolled back.
    if (ota_client_awaits_commit()) return;
    if (s_requested_seconds != 0) {
        if (!connected || now - s_requested_at_ms > DEEP_SLEEP_CLOSE_MS) sleep_now(s_requested_seconds);
        return;
    }
    uint32_t seconds = s_saved & SECONDS_MASK;
    if (s_woke && seconds != 0 && now - s_last_online_ms > DEEP_SLEEP_OFFLINE_MS) {
        ESP_LOGW(TAG, "no server");
        sleep_now(seconds);
    }
}
