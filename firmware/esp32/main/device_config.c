#include "device_config.h"

#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include "esp_log.h"
#include "nvs_flash.h"

#include "config.h"
#include "config_seed.h"
#include "config_store.h"
#include "../../common/server_address.h"
#include "sha256.h"

static const char *TAG = "DeviceSDK";

// Strip null padding from binary-patched credentials (matching Pico main.cpp:186-194)
static void sanitize_credential(const char* src, size_t src_len, char* dest, size_t dest_size) {
    size_t out = 0;
    for (size_t i = 0; i < src_len && (out + 1) < dest_size; ++i) {
        if (src[i] != '\0') {
            dest[out++] = src[i];
        }
    }
    dest[out] = '\0';
}

// Raw credential arrays (may contain null padding from binary patching)
static const char RAW_SSID[] = DEVICESDK_WIFI_SSID;
static const char RAW_PASSWORD[] = DEVICESDK_WIFI_PASSWORD;
static const char RAW_TOKEN[] = DEVICESDK_API_TOKEN;
static const char RAW_HOST[] = DEVICESDK_API_HOST;
static const char RAW_PROJECT_ID[] = DEVICESDK_PROJECT_ID;
static const char RAW_DEVICE_ID[] = DEVICESDK_DEVICE_ID;
static const char RAW_TRANSPORT[] = DEVICESDK_TRANSPORT;
static const char CFG_MARKER[] = DEVICESDK_CFG_MARKER;

// Sanitized credential buffers
static char wifi_ssid[sizeof(RAW_SSID)];
static char wifi_password[sizeof(RAW_PASSWORD)];
static char api_token[sizeof(RAW_TOKEN)];
static char api_host[sizeof(RAW_HOST)];
static char project_id[sizeof(RAW_PROJECT_ID)];
static char device_id[sizeof(RAW_DEVICE_ID)];
static char transport[sizeof(RAW_TRANSPORT)];

device_config_t device_config = {
    .wifi_ssid = wifi_ssid,
    .wifi_password = wifi_password,
    .api_token = api_token,
    .api_host = api_host,
    .project_id = project_id,
    .device_id = device_id,
};

bool device_config_save_network(const char *ssid, const char *password, const char *host) {
    nvs_handle_t h;
    if (nvs_open("devcfg", NVS_READWRITE, &h) != ESP_OK) return false;
    const bool ok = nvs_set_str(h, "wifi_ssid", ssid) == ESP_OK &&
                    nvs_set_str(h, "wifi_pass", password) == ESP_OK &&
                    nvs_set_str(h, "api_host", host) == ESP_OK && nvs_commit(h) == ESP_OK;
    nvs_close(h);
    return ok;
}

static bool nvs_read_str(nvs_handle_t h, const char *key, char *out, size_t cap) {
    size_t len = 0;
    if (nvs_get_str(h, key, NULL, &len) != ESP_OK || len == 0 || len > cap) return false;
    return nvs_get_str(h, key, out, &len) == ESP_OK;
}

// Config lives in NVS after the first patched USB boot. OTA images are
// unpatched, so they must recover Wi-Fi/token/host/IDs from NVS (plans/017 D1).
static int cfg_nvs_set_str(void *ctx, const char *key, const char *value) {
    return nvs_set_str(*(nvs_handle_t *)ctx, key, value) == ESP_OK ? 0 : 1;
}

static int cfg_nvs_set_blob(void *ctx, const char *key, const void *data, size_t len) {
    return nvs_set_blob(*(nvs_handle_t *)ctx, key, data, len) == ESP_OK ? 0 : 1;
}

static int cfg_nvs_erase(void *ctx, const char *key) {
    return nvs_erase_key(*(nvs_handle_t *)ctx, key) == ESP_OK ? 0 : 1;
}

static int cfg_nvs_commit(void *ctx) {
    return nvs_commit(*(nvs_handle_t *)ctx) == ESP_OK ? 0 : 1;
}

static const devicesdk_config_store_ops_t CFG_NVS_OPS = {
    cfg_nvs_set_str, cfg_nvs_set_blob, cfg_nvs_erase, cfg_nvs_commit};

static void load_or_seed(void) {
    // Snapshot the compiled (possibly patched) values before touching NVS.
    char compiled_ssid[sizeof(wifi_ssid)];
    char compiled_pass[sizeof(wifi_password)];
    char compiled_token[sizeof(api_token)];
    char compiled_host[sizeof(api_host)];
    char compiled_project[sizeof(project_id)];
    char compiled_device[sizeof(device_id)];
    char compiled_transport[sizeof(transport)];
    snprintf(compiled_ssid, sizeof(compiled_ssid), "%s", wifi_ssid);
    snprintf(compiled_pass, sizeof(compiled_pass), "%s", wifi_password);
    snprintf(compiled_token, sizeof(compiled_token), "%s", api_token);
    snprintf(compiled_host, sizeof(compiled_host), "%s", api_host);
    snprintf(compiled_project, sizeof(compiled_project), "%s", project_id);
    snprintf(compiled_device, sizeof(compiled_device), "%s", device_id);
    snprintf(compiled_transport, sizeof(compiled_transport), "%s", transport);

    volatile const char *marker = CFG_MARKER;
    const bool looks_unpatched = *marker != '\0';

    uint8_t compiled_hash[32];
    char hash_input[512];
    snprintf(hash_input, sizeof(hash_input), "%s|%s|%s|%s|%s|%s|%s",
             compiled_ssid, compiled_pass, compiled_token, compiled_host,
             compiled_project, compiled_device, compiled_transport);
    devicesdk_sha256(hash_input, strlen(hash_input), compiled_hash);

    char nvs_ssid[sizeof(wifi_ssid)];
    char nvs_pass[sizeof(wifi_password)];
    char nvs_token[sizeof(api_token)];
    char nvs_host[sizeof(api_host)];
    char nvs_project[sizeof(project_id)];
    char nvs_device[sizeof(device_id)];
    // Not there on a board that was flashed before MQTT existed.
    char nvs_transport[sizeof(transport)] = "websocket";
    bool nvs_complete = false;
    bool has_hash = false;
    bool hash_matches = false;

    nvs_handle_t h = 0;
    const bool opened = nvs_open("devcfg", NVS_READWRITE, &h) == ESP_OK;
    if (!opened) {
        ESP_LOGW(TAG, "config: nvs_open failed; using compiled values");
        return;
    }
    {
        nvs_complete = nvs_read_str(h, "wifi_ssid", nvs_ssid, sizeof(nvs_ssid)) &&
                       nvs_read_str(h, "wifi_pass", nvs_pass, sizeof(nvs_pass)) &&
                       nvs_read_str(h, "api_token", nvs_token, sizeof(nvs_token)) &&
                       nvs_read_str(h, "api_host", nvs_host, sizeof(nvs_host)) &&
                       nvs_read_str(h, "project_id", nvs_project, sizeof(nvs_project)) &&
                       nvs_read_str(h, "device_id", nvs_device, sizeof(nvs_device));
        nvs_read_str(h, "transport", nvs_transport, sizeof(nvs_transport));
        uint8_t stored_hash[32];
        size_t stored_len = sizeof(stored_hash);
        has_hash = nvs_get_blob(h, "cfg_hash_usb", stored_hash, &stored_len) == ESP_OK &&
                   stored_len == sizeof(stored_hash);
        hash_matches = has_hash &&
                       memcmp(stored_hash, compiled_hash, sizeof(compiled_hash)) == 0;
    }

    const config_seed_action_t action = devicesdk_config_seed_decide(
        nvs_complete, looks_unpatched, has_hash, hash_matches);
    device_config.valid = true;
    if (action == CONFIG_USE_NVS) {
        snprintf(wifi_ssid, sizeof(wifi_ssid), "%s", nvs_ssid);
        snprintf(wifi_password, sizeof(wifi_password), "%s", nvs_pass);
        snprintf(api_token, sizeof(api_token), "%s", nvs_token);
        snprintf(api_host, sizeof(api_host), "%s", nvs_host);
        snprintf(project_id, sizeof(project_id), "%s", nvs_project);
        snprintf(device_id, sizeof(device_id), "%s", nvs_device);
        snprintf(transport, sizeof(transport), "%s", nvs_transport);
        ESP_LOGI(TAG, "config loaded from NVS");
    } else if (action == CONFIG_USE_COMPILED_UNPATCHED) {
        ESP_LOGE(TAG, "config missing: unpatched image; refusing to seed placeholders");
        device_config.valid = false;
    } else {
        if (action == CONFIG_REFRESH_FROM_COMPILED) {
            ESP_LOGI(TAG, "config refreshed from a new patched USB image");
        } else {
            ESP_LOGI(TAG, "config seeded from the compiled USB image");
        }
        const char *const fields[][2] = {
            {"wifi_ssid", compiled_ssid},
            {"wifi_pass", compiled_pass},
            {"api_token", compiled_token},
            {"api_host", compiled_host},
            {"project_id", compiled_project},
            {"device_id", compiled_device},
            {"transport", compiled_transport},
        };
        if (!devicesdk_config_store(&CFG_NVS_OPS, &h, fields, 7, compiled_hash)) {
            ESP_LOGE(TAG, "config: NVS seed/refresh failed; rolled back, retrying next boot");
        }
    }
    nvs_close(h);
}

void device_config_load(void) {
    // Sanitize binary-patched credentials (strip null padding)
    sanitize_credential(RAW_SSID, sizeof(RAW_SSID), wifi_ssid, sizeof(wifi_ssid));
    sanitize_credential(RAW_PASSWORD, sizeof(RAW_PASSWORD), wifi_password, sizeof(wifi_password));
    sanitize_credential(RAW_TOKEN, sizeof(RAW_TOKEN), api_token, sizeof(api_token));
    sanitize_credential(RAW_HOST, sizeof(RAW_HOST), api_host, sizeof(api_host));
    sanitize_credential(RAW_PROJECT_ID, sizeof(RAW_PROJECT_ID), project_id, sizeof(project_id));
    sanitize_credential(RAW_DEVICE_ID, sizeof(RAW_DEVICE_ID), device_id, sizeof(device_id));
    sanitize_credential(RAW_TRANSPORT, sizeof(RAW_TRANSPORT), transport, sizeof(transport));
    load_or_seed();
    device_config.mqtt_port = mqtt_port_of(transport);
}
