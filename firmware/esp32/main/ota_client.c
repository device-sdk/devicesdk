#include "ota_client.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_app_desc.h"
#include "esp_heap_caps.h"
#include "esp_http_client.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_system.h"
#include "mbedtls/sha256.h"
#include "nvs_flash.h"

#include "build_seq.h"
#include "device_config.h"
#include "heap_guard.h"
#include "ota_canonical.h"
#include "trust_store.h"
#include "ws_link.h"

static const char *TAG = "DeviceSDK";

// The OTA image is unpatched; config/trust come from NVS. All validation
// happens before set_boot_partition, so a failed download leaves the running
// image untouched.
#define OTA_MAX_MANIFEST 512
#define OTA_MAX_SIG 160
#define OTA_MAX_PATH 192
#define OTA_MAX_NONCE 40
#define OTA_MAX_TARGET 32
#define OTA_MAX_SHA 65

static char s_ota_manifest[OTA_MAX_MANIFEST];
static char s_ota_sig[OTA_MAX_SIG];
static char s_ota_path[OTA_MAX_PATH];
static char s_ota_nonce[OTA_MAX_NONCE];
static char s_ota_target[OTA_MAX_TARGET];
static char s_ota_sha[OTA_MAX_SHA];
static uint32_t s_ota_build = 0;
static uint32_t s_ota_size = 0;
static volatile bool s_ota_begin_pending = false;
static volatile bool s_ota_commit_pending = false;
static bool s_ota_pending_verify = false;
static uint32_t s_ota_pending_since = 0;
static char s_ota_pending_nonce[OTA_MAX_NONCE];

static volatile bool s_ota_result_pending;
static char s_ota_result_code[64];
static char s_ota_result_nonce[40];

static int hex_nibble(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static bool hex_decode(const char *hex, uint8_t *out, size_t cap, size_t *out_len) {
    size_t len = strlen(hex);
    if (len == 0 || (len % 2) != 0 || len / 2 > cap) return false;
    for (size_t i = 0; i < len / 2; i++) {
        int hi = hex_nibble(hex[i * 2]), lo = hex_nibble(hex[i * 2 + 1]);
        if (hi < 0 || lo < 0) return false;
        out[i] = (uint8_t)((hi << 4) | lo);
    }
    *out_len = len / 2;
    return true;
}

static void ota_load_pending(void) {
    const esp_partition_t *running = esp_ota_get_running_partition();
    esp_ota_img_states_t state;
    if (running && esp_ota_get_state_partition(running, &state) == ESP_OK &&
        state == ESP_OTA_IMG_PENDING_VERIFY) {
        nvs_handle_t h;
        if (nvs_open("devcfg", NVS_READONLY, &h) == ESP_OK) {
            size_t len = sizeof(s_ota_pending_nonce);
            if (nvs_get_str(h, "ota_nonce", s_ota_pending_nonce, &len) == ESP_OK) {
                s_ota_pending_verify = true;
                s_ota_pending_since = xTaskGetTickCount() * portTICK_PERIOD_MS;
                ESP_LOGI(TAG, "OTA image is PENDING_VERIFY (nonce %s)", s_ota_pending_nonce);
            }
            nvs_close(h);
        }
    }
}

static void ota_log_boot_state(void) {
    const esp_partition_t *running = esp_ota_get_running_partition();
    esp_ota_img_states_t state = ESP_OTA_IMG_UNDEFINED;
    esp_err_t state_err = ESP_FAIL;
    if (running) {
        state_err = esp_ota_get_state_partition(running, &state);
    }
    bool can_rollback = esp_ota_check_rollback_is_possible();
    ESP_LOGI(TAG, "OTA boot state: partition=%s state=%d (err=%d) rollback_possible=%d",
             running ? running->label : "none", (int)state, (int)state_err,
             can_rollback ? 1 : 0);
}

void ota_client_handle_begin(const cJSON *payload) {
    if (s_ota_pending_verify || s_ota_begin_pending) {
        ESP_LOGW(TAG, "ota_begin ignored: another OTA is pending");
        const cJSON *nonce = payload ? cJSON_GetObjectItem(payload, "nonce") : NULL;
        if (cJSON_IsString(nonce)) {
            char result[192];
            snprintf(result, sizeof(result),
                     "{\"type\":\"ota_result\",\"payload\":{\"ok\":false,\"code\":\"busy\",\"nonce\":\"%s\"}}",
                     nonce->valuestring);
            ws_link_send(result);
        }
        return;
    }
    if (!payload || !cJSON_IsObject(payload)) return;
    const cJSON *manifest = cJSON_GetObjectItem(payload, "manifest");
    const cJSON *sig = cJSON_GetObjectItem(payload, "signature");
    const cJSON *nonce = cJSON_GetObjectItem(payload, "nonce");
    const cJSON *target = cJSON_GetObjectItem(payload, "target");
    const cJSON *sha = cJSON_GetObjectItem(payload, "sha256");
    const cJSON *build = cJSON_GetObjectItem(payload, "build");
    const cJSON *size = cJSON_GetObjectItem(payload, "size");
    if (!cJSON_IsString(manifest) || !cJSON_IsString(sig) ||
        !cJSON_IsString(nonce) || !cJSON_IsString(target) || !cJSON_IsString(sha) ||
        !cJSON_IsNumber(build) || !cJSON_IsNumber(size)) {
        ESP_LOGE(TAG, "ota_begin: malformed payload");
        return;
    }
    if (strlen(manifest->valuestring) >= sizeof(s_ota_manifest) ||
        strlen(sig->valuestring) >= sizeof(s_ota_sig) ||
        strlen(nonce->valuestring) >= sizeof(s_ota_nonce) ||
        strlen(target->valuestring) >= sizeof(s_ota_target) ||
        strlen(sha->valuestring) >= sizeof(s_ota_sha)) {
        ESP_LOGE(TAG, "ota_begin: field too large");
        return;
    }
    snprintf(s_ota_manifest, sizeof(s_ota_manifest), "%s", manifest->valuestring);
    snprintf(s_ota_sig, sizeof(s_ota_sig), "%s", sig->valuestring);
    snprintf(s_ota_nonce, sizeof(s_ota_nonce), "%s", nonce->valuestring);
    snprintf(s_ota_target, sizeof(s_ota_target), "%s", target->valuestring);
    snprintf(s_ota_sha, sizeof(s_ota_sha), "%s", sha->valuestring);
    s_ota_build = (uint32_t)build->valuedouble;
    s_ota_size = (uint32_t)size->valuedouble;
    s_ota_begin_pending = true;
    ESP_LOGI(TAG, "ota_begin: build=%u size=%u; closing WS for HTTPS download",
             (unsigned)s_ota_build, (unsigned)s_ota_size);
}

void ota_client_handle_commit(const cJSON *payload) {
    const cJSON *nonce = payload ? cJSON_GetObjectItem(payload, "nonce") : NULL;
    if (!cJSON_IsString(nonce) || !s_ota_pending_verify) return;
    if (strcmp(nonce->valuestring, s_ota_pending_nonce) != 0) {
        ESP_LOGW(TAG, "ota_commit: nonce mismatch");
        return;
    }
    s_ota_commit_pending = true;
}

static bool ota_verify_offer(void) {
    devicesdk_ota_manifest_t manifest;
    if (!devicesdk_ota_manifest_parse(s_ota_manifest, strlen(s_ota_manifest), &manifest)) {
        ESP_LOGE(TAG, "OTA manifest is not canonical");
        return false;
    }
    if (!devicesdk_ota_offer_fields_match(
            s_ota_target, s_ota_build, s_ota_size, s_ota_sha, manifest.target,
            manifest.build, manifest.size, manifest.sha256)) {
        ESP_LOGE(TAG, "OTA offer fields disagree with the manifest");
        return false;
    }
    if (!devicesdk_ota_target_supported(manifest.target, DEVICESDK_DEVICE_TYPE)) {
        ESP_LOGE(TAG, "OTA manifest targets another board");
        return false;
    }
    const devicesdk_trust_store_t *trust = devicesdk_trust_current();
    int slot = -1;
    for (uint8_t i = 0; i < trust->n_keys; i++) {
        char id[17];
        if (devicesdk_trust_store_key_id(trust, i, id) && strcmp(id, manifest.key_id) == 0) {
            slot = i;
            break;
        }
    }
    if (slot < 0) {
        ESP_LOGE(TAG, "OTA manifest key_id is not in a trust slot");
        return false;
    }
    uint8_t sig[OTA_MAX_SIG / 2];
    size_t sig_len = 0;
    if (!hex_decode(s_ota_sig, sig, sizeof(sig), &sig_len)) return false;
    if (!devicesdk_ota_manifest_verify(&manifest, trust->keys[slot],
                                       trust->key_len[slot], sig, sig_len)) {
        ESP_LOGE(TAG, "OTA manifest signature invalid");
        return false;
    }
    if (!devicesdk_ota_build_path(device_config.project_id, device_config.device_id, manifest.build,
                                  s_ota_path, sizeof(s_ota_path))) {
        ESP_LOGE(TAG, "OTA path identifiers are unsafe");
        return false;
    }
    uint32_t running = devicesdk_build_seq_running();
    uint32_t floor = devicesdk_build_seq_floor_load();
    if (devicesdk_build_seq_check(running, manifest.build, floor, manifest.min_build) !=
        DEVICESDK_BUILD_SEQ_ACCEPT) {
        ESP_LOGE(TAG, "OTA anti-downgrade refused build %u (running %u floor %u min %u)",
                 (unsigned)manifest.build, (unsigned)running, (unsigned)floor,
                 (unsigned)manifest.min_build);
        return false;
    }
    return true;
}

static bool ota_download_and_install(void) {
    const esp_partition_t *update = esp_ota_get_next_update_partition(NULL);
    size_t ca_len = 0;
    const char *ca_pem = ws_link_ca_pem(&ca_len);
    if (!update || !ca_pem) {
        ESP_LOGE(TAG, "OTA: no OTA partition or no pinned CA");
        return false;
    }
    // TLS + streaming SHA-256 need headroom; refuse before allocating the
    // HTTPS client instead of failing mid-handshake (guard may restart or
    // degrade according to its NVS counter).
    if (!heap_guard(DEVICESDK_HEAP_STAGE_OTA_DOWNLOAD)) return false;
    char url[320];
    snprintf(url, sizeof(url), "https://%s%s", device_config.api_host, s_ota_path);
    esp_http_client_config_t cfg = {
        .url = url,
        .cert_pem = ca_pem,
        .cert_len = ca_len + 1,
        .timeout_ms = 60000,
        .disable_auto_redirect = true,
    };
    esp_http_client_handle_t client = esp_http_client_init(&cfg);
    if (!client) return false;
    char auth[256];
    snprintf(auth, sizeof(auth), "Bearer %s", device_config.api_token);
    esp_http_client_set_header(client, "Authorization", auth);
    esp_http_client_set_header(client, "X-OTA-Nonce", s_ota_nonce);
    esp_ota_handle_t ota = 0;
    bool ok = false;
    mbedtls_sha256_context sha;
    mbedtls_sha256_init(&sha);
    uint8_t digest[32];
    uint32_t total = 0;
    if (esp_ota_begin(update, s_ota_size, &ota) != ESP_OK) goto done;
    if (mbedtls_sha256_starts(&sha, 0) != 0) goto abort;
    if (esp_http_client_open(client, 0) != ESP_OK) goto abort;
    int content_len = esp_http_client_fetch_headers(client);
    if (esp_http_client_get_status_code(client) != 200 || content_len != (int)s_ota_size) {
        ESP_LOGE(TAG, "OTA HTTP status/length invalid (%d/%d)",
                 esp_http_client_get_status_code(client), content_len);
        goto abort;
    }
    uint8_t buf[1024];
    while (true) {
        int n = esp_http_client_read(client, (char *)buf, sizeof(buf));
        if (n < 0) goto abort;
        if (n == 0) break;
        if (total + (uint32_t)n > s_ota_size) goto abort;
        if (mbedtls_sha256_update(&sha, buf, (size_t)n) != 0) goto abort;
        if (esp_ota_write(ota, buf, (size_t)n) != ESP_OK) goto abort;
        total += (uint32_t)n;
    }
    if (total != s_ota_size) goto abort;
    if (mbedtls_sha256_finish(&sha, digest) != 0) goto abort;
    char hex[65];
    for (unsigned i = 0; i < 32; i++) snprintf(hex + i * 2, 3, "%02x", digest[i]);
    if (strcmp(hex, s_ota_sha) != 0) {
        ESP_LOGE(TAG, "OTA sha256 mismatch");
        goto abort;
    }
    ESP_LOGI(TAG, "OTA download complete (%u bytes); validating image",
             (unsigned)total);
#if defined(CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS) && \
    CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS > 0
    ESP_LOGW(TAG, "FAULT_INJECT: delaying %d ms before esp_ota_end",
             CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS);
    vTaskDelay(pdMS_TO_TICKS(CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS));
#endif
    if (esp_ota_end(ota) != ESP_OK) { ota = 0; goto done; }
    ota = 0;
    ESP_LOGI(TAG, "OTA image validated (esp_ota_end ok)");
    esp_app_desc_t desc;
    uint32_t image_build = 0;
    if (esp_ota_get_partition_description(update, &desc) != ESP_OK ||
        !devicesdk_build_version_parse(desc.version, &image_build) ||
        image_build != s_ota_build ||
        devicesdk_build_seq_check(devicesdk_build_seq_running(), image_build,
                                  devicesdk_build_seq_floor_load(), 0) !=
            DEVICESDK_BUILD_SEQ_ACCEPT) {
        ESP_LOGE(TAG, "OTA image description/build validation failed");
        goto done;
    }
    nvs_handle_t h;
    if (nvs_open("devcfg", NVS_READWRITE, &h) != ESP_OK) goto done;
    if (nvs_set_str(h, "ota_nonce", s_ota_nonce) != ESP_OK ||
        nvs_commit(h) != ESP_OK) {
        nvs_close(h);
        ESP_LOGE(TAG, "OTA nonce persist failed; not touching boot partition");
        goto done;
    }
    nvs_close(h);
    if (esp_ota_set_boot_partition(update) != ESP_OK) goto done;
    ESP_LOGI(TAG, "OTA boot partition set; rebooting");
#if defined(CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS) && \
    CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS > 0
    ESP_LOGW(TAG, "FAULT_INJECT: delaying %d ms after set_boot_partition",
             CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS);
    vTaskDelay(pdMS_TO_TICKS(CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS));
#endif
    ok = true;
    goto done;
abort:
    if (ota) esp_ota_abort(ota);
done:
    mbedtls_sha256_free(&sha);
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return ok;
}

static void ota_run_pending(void) {
    if (!s_ota_begin_pending) return;
    s_ota_begin_pending = false;
    if (!ota_verify_offer()) {
        ESP_LOGE(TAG, "OTA offer refused");
        snprintf(s_ota_result_code, sizeof(s_ota_result_code), "manifest_invalid");
        snprintf(s_ota_result_nonce, sizeof(s_ota_result_nonce), "%s", s_ota_nonce);
        s_ota_result_pending = true;
        // The WS is still up on an offer-only rejection: close it so the
        // pending ota_result is flushed by the next handshake.
        ws_link_stop();
        ws_link_restart_in(2000);
        return;
    }
    ws_link_stop();
    vTaskDelay(pdMS_TO_TICKS(100));
    ESP_LOGI("Heap", "OTA download start: free=%u largest=%u stack_hwm=%u",
             (unsigned)esp_get_free_heap_size(),
             (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_DEFAULT),
             (unsigned)uxTaskGetStackHighWaterMark(NULL));
    bool ok = ota_download_and_install();
    if (ok) {
        ESP_LOGI(TAG, "OTA installed; rebooting");
        vTaskDelay(pdMS_TO_TICKS(200));
        esp_restart();
    }
    ESP_LOGE(TAG, "OTA failed; staying on the current image");
    snprintf(s_ota_result_code, sizeof(s_ota_result_code), "download_failed");
    snprintf(s_ota_result_nonce, sizeof(s_ota_result_nonce), "%s", s_ota_nonce);
    s_ota_result_pending = true;
    ws_link_restart_in(2000);
}

void ota_client_init(void) {
    ota_load_pending();
    ota_log_boot_state();
}

bool ota_client_awaits_commit(void) { return s_ota_pending_verify; }

void ota_client_report_result(void) {
    if (!s_ota_result_pending) return;
    char result[320];
    snprintf(result, sizeof(result),
             "{\"type\":\"ota_result\",\"payload\":{\"ok\":false,\"code\":\"%s\",\"version\":\"%s\",\"build\":%u,\"nonce\":\"%s\"}}",
             s_ota_result_code, DEVICESDK_FIRMWARE_VERSION,
             (unsigned)devicesdk_build_seq_running(),
             s_ota_result_nonce);
    ws_link_send(result);
    s_ota_result_pending = false;
}

/** Confirms the running image, or rolls it back when nobody asked in time. */
static void ota_run_commit(void) {
    if (!s_ota_pending_verify) return;
    if (s_ota_commit_pending) {
        s_ota_commit_pending = false;
        if (esp_ota_mark_app_valid_cancel_rollback() == ESP_OK) {
            if (!devicesdk_build_seq_floor_commit(devicesdk_build_seq_running())) {
                ESP_LOGE(TAG, "build floor commit failed after mark_valid");
            }
            nvs_handle_t h;
            if (nvs_open("devcfg", NVS_READWRITE, &h) == ESP_OK) {
                (void)nvs_erase_key(h, "ota_nonce");
                (void)nvs_commit(h);
                nvs_close(h);
            }
            char result[160];
            snprintf(result, sizeof(result),
                     "{\"type\":\"ota_result\",\"payload\":{\"ok\":true,\"version\":\"%s\",\"build\":%u,\"nonce\":\"%s\"}}",
                     DEVICESDK_FIRMWARE_VERSION,
                     (unsigned)devicesdk_build_seq_running(),
                     s_ota_pending_nonce);
            ws_link_send(result);
            s_ota_pending_verify = false;
            ESP_LOGI(TAG, "OTA commit accepted; build floor=%u",
                     (unsigned)devicesdk_build_seq_floor_load());
#if defined(CONFIG_DEVICESDK_FAULT_INJECT_PANIC_AFTER_VALID)
            ESP_LOGE(TAG, "FAULT_INJECT: panic after mark_valid (build %u)",
                     (unsigned)devicesdk_build_seq_running());
            vTaskDelay(pdMS_TO_TICKS(1000));
            abort();
#endif
        }
    }
    if (s_ota_pending_since != 0 &&
        (int32_t)(xTaskGetTickCount() * portTICK_PERIOD_MS - s_ota_pending_since) > 10 * 60 * 1000) {
        ESP_LOGE(TAG, "OTA commit timeout; rolling back");
        esp_ota_mark_app_invalid_rollback_and_reboot();
    }
}

void ota_client_poll(void) {
    ota_run_pending();
    ota_run_commit();
}
