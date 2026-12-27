#include "ota_client.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../../common/ota_manifest.h"
#include "../../common/ota_policy.h"
#include "boot_state_flash.h"
#include "flash_io.h"
#include "hardware/watchdog.h"
#include "mbedtls/sha256.h"
#include "ota_file.h"
#include "pico/stdlib.h"
#include "settings_flash.h"
#include "utils/hex.h"
#include "ws_client.h"

#include "flash_map.h"

namespace {

constexpr uint32_t kCommitMs = 10 * 60000;
constexpr uint32_t kSilenceMs = 30000;
constexpr size_t kHeadersMax = 1024;

struct offer_t {
    char manifest[320];
    char signature[161];
    char nonce[BOOT_STATE_NONCE_SIZE];
};

offer_t s_offer;
bool s_offered = false;
bool s_commit = false;
bool s_busy_nonce_pending = false;
char s_busy_nonce[BOOT_STATE_NONCE_SIZE];
const char* s_result = nullptr;  // code of an update that failed

bool s_trial = false;
char s_trial_nonce[BOOT_STATE_NONCE_SIZE + 1];
uint32_t s_confirmed_build = 0;

uint32_t now_ms() {
    return to_ms_since_boot(get_absolute_time());
}

const ota_flash_t kSlotFlash = {flash_io_erase, flash_io_program, flash_io_at};

// ------------------------------------------------------------------- offer

bool get_text(const picojson::object& payload, const char* key, char* out, size_t cap) {
    auto it = payload.find(key);
    if (it == payload.end() || !it->second.is<std::string>()) return false;
    const std::string& text = it->second.get<std::string>();
    if (text.empty() || text.size() >= cap || text.find('\0') != std::string::npos) return false;
    memcpy(out, text.c_str(), text.size() + 1);
    return true;
}

// The nonce goes into a JSON text and an HTTP header.
bool is_plain(const char* text) {
    for (; *text; text++) {
        const char c = *text;
        const bool ok = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') ||
                        (c >= 'A' && c <= 'Z') || c == '-' || c == '_';
        if (!ok) return false;
    }
    return true;
}

void on_begin(const picojson::object& payload) {
    char nonce[BOOT_STATE_NONCE_SIZE];
    if (!get_text(payload, "nonce", nonce, sizeof(nonce)) || !is_plain(nonce)) return;
    if (s_trial || s_offered) {
        memcpy(s_busy_nonce, nonce, sizeof(nonce));
        s_busy_nonce_pending = true;
        return;
    }
    if (!get_text(payload, "manifest", s_offer.manifest, sizeof(s_offer.manifest)) ||
        !get_text(payload, "signature", s_offer.signature, sizeof(s_offer.signature))) {
        printf("[OTA] The offer is not valid\n");
        return;
    }
    memcpy(s_offer.nonce, nonce, sizeof(nonce));
    s_offered = true;
}

// Only what the signature covers counts: the other fields of the offer repeat
// the manifest.
bool verify_offer(devicesdk_ota_manifest_t* manifest) {
    if (!devicesdk_ota_manifest_parse(s_offer.manifest, strlen(s_offer.manifest), manifest)) {
        printf("[OTA] The manifest is not valid\n");
        return false;
    }
    if (strcmp(manifest->target, DEVICESDK_DEVICE_TYPE) != 0) {
        printf("[OTA] The update is for another board: %s\n", manifest->target);
        return false;
    }
    uint8_t signature[80];
    const size_t signature_size = hex_to_bytes(s_offer.signature, signature, sizeof(signature));
    int key = -1;
    for (int i = 0; i < g_settings->key_count; i++) {
        char id[17];
        settings_key_id(g_settings, i, id);
        if (strcmp(id, manifest->key_id) == 0) key = i;
    }
    if (key < 0 || signature_size == 0 ||
        !devicesdk_ota_manifest_verify(manifest, g_settings->keys[key], g_settings->key_size[key],
                                       signature, signature_size)) {
        printf("[OTA] The signature is not valid\n");
        return false;
    }
    if (devicesdk_build_seq_check(DEVICESDK_BUILD_SEQ, manifest->build, s_confirmed_build,
                                  manifest->min_build) != DEVICESDK_BUILD_SEQ_ACCEPT) {
        printf("[OTA] Build %lu is not newer than build %lu\n", (unsigned long)manifest->build,
               (unsigned long)DEVICESDK_BUILD_SEQ);
        return false;
    }
    // Two images and a header.
    return manifest->size > OTA_FILE_HEADER && manifest->size <= OTA_FILE_HEADER + 2 * SLOT_SIZE + 4096;
}

// ---------------------------------------------------------------- download

// Waits for bytes. 0: the connection ended, or nothing came for too long.
size_t receive(WebsocketClient& client, uint8_t* out, size_t size) {
    const uint32_t start = now_ms();
    while (now_ms() - start < kSilenceMs) {
        watchdog_update();
        const size_t count = client.read(out, size);
        if (count > 0) return count;
        client.poll();
        if (!client.is_connected() && !client.is_connecting()) return 0;
        sleep_ms(1);
    }
    return 0;
}

// Reads the headers of the answer. What comes after them stays in `buffer`.
bool receive_headers(WebsocketClient& client, uint8_t* buffer, size_t cap, uint32_t size,
                     size_t* rest_at, size_t* used) {
    *used = 0;
    char* text = reinterpret_cast<char*>(buffer);
    while (*used < cap - 1) {
        const size_t count = receive(client, buffer + *used, cap - 1 - *used);
        if (count == 0) return false;
        *used += count;
        buffer[*used] = '\0';
        const char* end = strstr(text, "\r\n\r\n");
        if (!end) continue;
        *rest_at = (size_t)(end + 4 - text);
        const int status = strncmp(text, "HTTP/1.1 ", 9) == 0 ? atoi(text + 9) : 0;
        long length = -1;
        for (const char* line = strstr(text, "\r\n"); line && line < end; line = strstr(line + 2, "\r\n")) {
            if (strncasecmp(line + 2, "content-length:", 15) == 0) length = atol(line + 17);
        }
        if (status == 200 && length == (long)size) return true;
        printf("[OTA] The server answered HTTP %d with %ld bytes\n", status, length);
        return false;
    }
    return false;
}

bool receive_file(WebsocketClient& client, const devicesdk_ota_manifest_t* manifest, uint8_t slot) {
    static uint8_t buffer[kHeadersMax];
    static ota_file_t file;
    const uint32_t size = (uint32_t)manifest->size;
    size_t at = 0, used = 0;
    if (!receive_headers(client, buffer, sizeof(buffer), size, &at, &used)) return false;

    ota_file_begin(&file, &kSlotFlash, slot, SLOT_OFFSET(slot), SLOT_SIZE, size, manifest->build);
    mbedtls_sha256_context sha;
    mbedtls_sha256_init(&sha);
    bool ok = mbedtls_sha256_starts(&sha, 0) == 0;
    while (ok) {
        ok = mbedtls_sha256_update(&sha, buffer + at, used - at) == 0 &&
             ota_file_add(&file, buffer + at, used - at);
        if (!ok || ota_file_complete(&file)) break;
        at = 0;
        used = receive(client, buffer, sizeof(buffer));
        ok = used > 0;
    }
    uint8_t digest[32];
    char hex[65] = "";
    ok = ok && mbedtls_sha256_finish(&sha, digest) == 0;
    mbedtls_sha256_free(&sha);
    if (!ok) {
        printf("[OTA] The download failed after %lu bytes\n", (unsigned long)file.received);
        return false;
    }
    for (int i = 0; i < 32; i++) snprintf(hex + i * 2, 3, "%02x", digest[i]);
    if (strcmp(hex, manifest->sha256) != 0) {
        printf("[OTA] The file is damaged\n");
        return false;
    }
    return true;
}

bool install(WebsocketClient& client, const devicesdk_ota_manifest_t* manifest) {
    char path[160];
    if (!devicesdk_ota_build_path(g_settings->project_id, g_settings->device_id, manifest->build,
                                  path, sizeof(path))) {
        return false;
    }
    const uint8_t slot = 1 - DEVICESDK_SLOT;
    if (!boot_state_prepare_update(&boot_state_flash, DEVICESDK_SLOT)) {
        printf("[OTA] The boot state could not be written\n");
        return false;
    }
    std::string request = std::string("GET ") + path + " HTTP/1.1\r\nHost: " + g_settings->host +
                          "\r\nAuthorization: Bearer " + g_settings->token +
                          "\r\nX-OTA-Nonce: " + s_offer.nonce + "\r\nConnection: close\r\n\r\n";
    const bool ok = client.connect_stream(g_settings->host, request) &&
                    receive_file(client, manifest, slot);
    client.close_connection();
    return ok && boot_state_start_update(&boot_state_flash, slot, manifest->build, s_offer.nonce);
}

// ----------------------------------------------------------------- results

void send_result(WebsocketClient& client, const char* code, const char* nonce) {
    char failure[40] = "";
    if (code) snprintf(failure, sizeof(failure), "\"code\":\"%s\",", code);
    char json[256];
    snprintf(json, sizeof(json),
             "{\"type\":\"ota_result\",\"payload\":{\"ok\":%s,%s\"version\":\"%s\",\"build\":%lu,"
             "\"nonce\":\"%s\"}}",
             code ? "false" : "true", failure, DEVICESDK_BUILD_VERSION,
             (unsigned long)DEVICESDK_BUILD_SEQ, nonce);
    client.send_text(json);
}

bool poll_trial(WebsocketClient& client) {
    if (s_commit) {
        s_commit = false;
        if (boot_state_confirm(&boot_state_flash, DEVICESDK_SLOT)) {
            s_trial = false;
            s_confirmed_build = DEVICESDK_BUILD_SEQ;
            send_result(client, nullptr, s_trial_nonce);
            printf("[OTA] The server confirmed this firmware\n");
            return false;
        }
        printf("[OTA] The confirmation could not be written\n");
    }
    if (now_ms() < kCommitMs) return false;
    printf("[OTA] No confirmation from the server: back to the firmware before the update\n");
    return true;
}

}  // namespace

void ota_client_init() {
    boot_state_t state;
    boot_state_read(&boot_state_flash, &state);
    s_trial = boot_state_is_trial(&state, DEVICESDK_SLOT);
    if (s_trial) {
        memcpy(s_trial_nonce, state.nonce, BOOT_STATE_NONCE_SIZE);
        printf("[OTA] New firmware on trial\n");
    } else if (state.exists && state.confirmed) {
        s_confirmed_build = state.build;
    }
}

bool ota_client_awaits_commit() {
    return s_trial;
}

void ota_client_handle(const std::string& type, const picojson::object& payload) {
    if (type == "ota_begin") {
        on_begin(payload);
        return;
    }
    char nonce[BOOT_STATE_NONCE_SIZE + 1];
    if (s_trial && get_text(payload, "nonce", nonce, sizeof(nonce)) &&
        strcmp(nonce, s_trial_nonce) == 0) {
        s_commit = true;
    }
}

void ota_client_report_result(WebsocketClient& client) {
    if (!s_result) return;
    send_result(client, s_result, s_offer.nonce);
    s_result = nullptr;
}

bool ota_client_poll(WebsocketClient& client) {
    if (s_busy_nonce_pending) {
        s_busy_nonce_pending = false;
        send_result(client, "busy", s_busy_nonce);
    }
    if (s_trial) return poll_trial(client);
    if (!s_offered) return false;
    static devicesdk_ota_manifest_t manifest;
    if (!verify_offer(&manifest)) {
        send_result(client, "manifest_invalid", s_offer.nonce);
        s_offered = false;
        return false;
    }
    printf("[OTA] Downloading build %lu\n", (unsigned long)manifest.build);
    client.close_connection();
    const bool ok = install(client, &manifest);
    s_offered = false;
    if (!ok) s_result = "download_failed";
    return ok;
}
