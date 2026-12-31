#include "wifi_link.h"

#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "freertos/task.h"
#include "esp_event.h"
#include "esp_log.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "esp_wifi.h"

#include "backoff.h"
#include "deep_sleep.h"
#include "device_config.h"
#include "display.h"
#include "hal.h"
#include "ota_client.h"
#include "wifi_portal.h"

static const char *TAG = "DeviceSDK";

static EventGroupHandle_t wifi_event_group;
static const int WIFI_CONNECTED_BIT = BIT0;
static const int WIFI_FAIL_BIT = BIT1;
static esp_timer_handle_t wifi_reconnect_timer = NULL;
static esp_timer_handle_t wifi_lost_timer = NULL;
static volatile bool wifi_was_connected = false;
static uint32_t wifi_retry_count = 0;
static volatile int wifi_last_failure = 0;

// How long the known network has to answer after boot before the setup portal
// opens. A router that restarts together with the device needs longer; the
// station keeps trying while the portal is open.
#define WIFI_PORTAL_AFTER_MS 60000
// A running board waits longer: a router that restarts or updates itself comes
// back within a few minutes.
#define WIFI_PORTAL_AFTER_LOSS_MS (5 * 60000)
// Slower retries while the portal is open: every attempt scans all channels
// and interrupts the device's own network.
#define WIFI_PORTAL_RETRY_MS 20000

// One-shot esp_timer callback that performs the actual WiFi reconnect. The
// DISCONNECTED handler schedules this instead of calling esp_wifi_connect()
// directly so the WiFi event-loop task is never blocked by a retry delay.
static void wifi_reconnect_timer_cb(void *arg) {
    if (wifi_portal_has_client()) {
        esp_timer_start_once(wifi_reconnect_timer, (uint64_t)WIFI_PORTAL_RETRY_MS * 1000);
        return;
    }
    ESP_LOGI(TAG, "retrying wifi connection (attempt %lu)",
             (unsigned long)wifi_retry_count);
    esp_wifi_connect();
}

static bool wifi_is_connected(void) {
    return (xEventGroupGetBits(wifi_event_group) & WIFI_CONNECTED_BIT) != 0;
}

static int wifi_get_last_failure(void) { return wifi_last_failure; }

static void run_portal(void) {
    const wifi_portal_config_t portal = {
        .device_id = device_config.device_id,
        .token = device_config.api_token,
        .ssid = device_config.wifi_ssid,
        .host = device_config.api_host,
        .connected = wifi_is_connected,
        .last_failure = wifi_get_last_failure,
        .save = device_config_save_network,
    };
    wifi_portal_run(&portal);
}

static void lost_portal_task(void *arg) {
    (void)arg;
    if (!wifi_is_connected()) run_portal();
    vTaskDelete(NULL);
}

// Runs in the esp_timer task, so the portal gets a task of its own. It exists
// only while the portal is open.
static void wifi_lost_timer_cb(void *arg) {
    (void)arg;
    if (wifi_is_connected() || wifi_portal_active() || deep_sleep_woke()) return;
    if (ota_client_awaits_commit() ||
        xTaskCreate(lost_portal_task, "wifi_setup", 5120, NULL, 3, NULL) != pdPASS) {
        esp_timer_start_once(wifi_lost_timer, (uint64_t)WIFI_PORTAL_AFTER_MS * 1000);
    }
}

static void wifi_event_handler(void* arg, esp_event_base_t event_base,
                          int32_t event_id, void* event_data) {
    if (event_base == WIFI_EVENT && event_id == WIFI_EVENT_STA_START) {
        if (device_config.wifi_ssid[0]) esp_wifi_connect();
    } else if (event_base == WIFI_EVENT && event_id == WIFI_EVENT_STA_DISCONNECTED) {
        xEventGroupClearBits(wifi_event_group, WIFI_CONNECTED_BIT);
        xEventGroupSetBits(wifi_event_group, WIFI_FAIL_BIT);
        wifi_event_sta_disconnected_t *disconn = (wifi_event_sta_disconnected_t *)event_data;
        int reason = disconn ? (int)disconn->reason : -1;
        // Leaving on purpose (portal scan) says nothing about the network.
        if (reason != WIFI_REASON_ASSOC_LEAVE) wifi_last_failure = reason;
        if (device_config.wifi_ssid[0] == '\0') return;
        if (wifi_was_connected) {
            wifi_was_connected = false;
            esp_timer_start_once(wifi_lost_timer, (uint64_t)WIFI_PORTAL_AFTER_LOSS_MS * 1000);
        }
        uint32_t delay_ms = wifi_backoff_delay_ms(wifi_retry_count, esp_random());
        if (wifi_portal_active() && delay_ms < WIFI_PORTAL_RETRY_MS) {
            delay_ms = WIFI_PORTAL_RETRY_MS;
        }
        ESP_LOGI(TAG, "wifi disconnected, reason=%d, retry in %lums (attempt %lu)",
                 reason, (unsigned long)delay_ms, (unsigned long)(wifi_retry_count + 1));
        if (wifi_reconnect_timer) {
            esp_timer_stop(wifi_reconnect_timer);
            esp_timer_start_once(wifi_reconnect_timer, (uint64_t)delay_ms * 1000);
        }
        wifi_retry_count++;
    } else if (event_base == IP_EVENT && event_id == IP_EVENT_STA_GOT_IP) {
        ip_event_got_ip_t* event = (ip_event_got_ip_t*) event_data;
        ESP_LOGI(TAG, "got ip:" IPSTR, IP2STR(&event->ip_info.ip));
        wifi_ap_record_t ap_info;
        if (esp_wifi_sta_get_ap_info(&ap_info) == ESP_OK) {
            ESP_LOGI(TAG, "connected to AP \"%.32s\" (channel %u, RSSI %d dBm)",
                     (const char *)ap_info.ssid, ap_info.primary, ap_info.rssi);
        }
        if (wifi_reconnect_timer) {
            esp_timer_stop(wifi_reconnect_timer);
        }
        esp_timer_stop(wifi_lost_timer);
        wifi_was_connected = true;
        wifi_retry_count = 0;
        xEventGroupClearBits(wifi_event_group, WIFI_FAIL_BIT);
        xEventGroupSetBits(wifi_event_group, WIFI_CONNECTED_BIT);
    }
}

// Advertise a DHCP hostname derived from the patched device slug so the
// router's client list shows a readable name instead of the Espressif default.
// The slug is validated at creation as [a-z][a-z0-9-]*, but sanitize and cap
// defensively anyway.
static void build_dhcp_hostname(char *out, size_t out_size) {
    size_t o = 0;
    for (size_t i = 0; device_config.device_id[i] != '\0' && o + 1 < out_size; ++i) {
        char ch = device_config.device_id[i];
        if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '-') {
            out[o++] = ch;
        }
    }
    while (o > 0 && out[o - 1] == '-') {
        o--;
    }
    out[o] = '\0';
    if (o == 0) {
        snprintf(out, out_size, "devicesdk");
    }
}

void wifi_link_wait_or_setup(void) {
    if (wifi_is_connected() || !device_config.valid) return;
    // Nobody waits for the setup network of a board that sleeps on a battery.
    // Reset the board to open it.
    if (deep_sleep_woke()) return;
    // A freshly installed OTA image must confirm itself or roll back; the
    // WebSocket task enforces that deadline, so do not hold it up here.
    if (ota_client_awaits_commit()) return;
    if (device_config.wifi_ssid[0]) {
        xEventGroupWaitBits(wifi_event_group, WIFI_CONNECTED_BIT, pdFALSE, pdFALSE,
                            pdMS_TO_TICKS(WIFI_PORTAL_AFTER_MS));
        if (wifi_is_connected()) return;
    }
    display_boot_text("Setup");
    run_portal();
}

void wifi_link_start(void) {
    wifi_event_group = xEventGroupCreate();
    // The event handler needs both timers.
    const esp_timer_create_args_t reconnect_args = {
        .callback = wifi_reconnect_timer_cb,
        .name = "wifi_reconnect",
    };
    ESP_ERROR_CHECK(esp_timer_create(&reconnect_args, &wifi_reconnect_timer));
    const esp_timer_create_args_t lost_args = {
        .callback = wifi_lost_timer_cb,
        .name = "wifi_lost",
    };
    ESP_ERROR_CHECK(esp_timer_create(&lost_args, &wifi_lost_timer));

    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    esp_netif_t *sta_netif = esp_netif_create_default_wifi_sta();

    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&cfg));

    esp_event_handler_instance_t instance_any_id;
    esp_event_handler_instance_t instance_got_ip;
    ESP_ERROR_CHECK(esp_event_handler_instance_register(WIFI_EVENT,
                                                        ESP_EVENT_ANY_ID,
                                                        &wifi_event_handler,
                                                        NULL,
                                                        &instance_any_id));
    ESP_ERROR_CHECK(esp_event_handler_instance_register(IP_EVENT,
                                                        IP_EVENT_STA_GOT_IP,
                                                        &wifi_event_handler,
                                                        NULL,
                                                        &instance_got_ip));

    // Set the DHCP hostname before starting WiFi so the router's client list
    // shows this device's name instead of the generic "espressif" default.
    char dhcp_hostname[32];
    build_dhcp_hostname(dhcp_hostname, sizeof(dhcp_hostname));
    ESP_ERROR_CHECK(esp_netif_set_hostname(sta_netif, dhcp_hostname));
    ESP_LOGI(TAG, "advertising DHCP hostname %s", dhcp_hostname);

    wifi_config_t wifi_config = {
        .sta = {
            .channel = deep_sleep_wifi_channel(),
            .threshold.authmode = device_config.wifi_password[0] ? WIFI_AUTH_WPA2_PSK : WIFI_AUTH_OPEN,
        },
    };
    // Copy sanitized credentials into wifi_config (can't use initializer for variable-length strings)
    strncpy((char *)wifi_config.sta.ssid, device_config.wifi_ssid, sizeof(wifi_config.sta.ssid));
    strncpy((char *)wifi_config.sta.password, device_config.wifi_password, sizeof(wifi_config.sta.password));

    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &wifi_config));
    ESP_ERROR_CHECK(esp_wifi_start());
    // With the modem asleep between beacons, a command or a button event takes
    // 100 to 400 ms. Boards on a battery use deep sleep instead.
    esp_wifi_set_ps(WIFI_PS_NONE);

    ESP_LOGI(TAG, "wifi started.");

    if (device_config.wifi_ssid[0] == '\0') return;
    EventBits_t bits = xEventGroupWaitBits(wifi_event_group,
            WIFI_CONNECTED_BIT | WIFI_FAIL_BIT,
            pdFALSE,
            pdFALSE,
            30000 / portTICK_PERIOD_MS);

    if (bits & WIFI_CONNECTED_BIT) {
        ESP_LOGI(TAG, "connected to ap SSID:%s", device_config.wifi_ssid);
        display_boot_text("WiFi");
        if (!deep_sleep_woke()) devicesdk_hal_blink_led(2);
    } else if (bits & WIFI_FAIL_BIT) {
        ESP_LOGI(TAG, "Failed to connect to SSID:%s", device_config.wifi_ssid);
    } else {
        ESP_LOGI(TAG, "UNEXPECTED EVENT");
    }
}
