#include "settings_flash.h"

#include <stdio.h>
#include <string.h>

#include <memory>
#include <new>

#include "flash_io.h"
#include "hardware/flash.h"
#include "image_settings.h"
#include "pico/stdlib.h"

#include "flash_map.h"

namespace {

static_assert(SETTINGS_SIZE == SETTINGS_COPIES * sizeof(settings_record_t));

const settings_t kNoSettings = {};

uint32_t copy_offset(int copy) {
    return SETTINGS_OFFSET + copy * sizeof(settings_record_t);
}

const settings_record_t* copy_at(int copy) {
    return reinterpret_cast<const settings_record_t*>(flash_io_at(copy_offset(copy)));
}

bool write_copy(int copy, const settings_record_t* record) {
    const uint32_t offset = copy_offset(copy);
    for (uint32_t at = 0; at < sizeof(*record); at += FLASH_SECTOR_SIZE) {
        if (!flash_io_erase(offset + at)) return false;
    }
    const uint8_t* bytes = reinterpret_cast<const uint8_t*>(record);
    for (uint32_t at = 0; at < sizeof(*record); at += FLASH_PAGE_SIZE) {
        if (!flash_io_program(offset + at, bytes + at)) return false;
    }
    return true;
}

const settings_io_t kIo = {copy_at, write_copy};

std::unique_ptr<settings_record_t> new_record() {
    return std::unique_ptr<settings_record_t>(new (std::nothrow) settings_record_t());
}

void copy_text(char* out, const char* text, size_t size) {
    memcpy(out, text, strnlen(text, size - 1));
}

void read_image(settings_t* out) {
    copy_text(out->ssid, image_ssid, sizeof(out->ssid));
    copy_text(out->password, image_password, sizeof(out->password));
    copy_text(out->token, image_token, sizeof(out->token));
    copy_text(out->host, image_host, sizeof(out->host));
    copy_text(out->project_id, image_project_id, sizeof(out->project_id));
    copy_text(out->device_id, image_device_id, sizeof(out->device_id));
    copy_text(out->transport, image_transport, sizeof(out->transport));
    copy_text(out->ca[0], image_ca0, sizeof(out->ca[0]));
    copy_text(out->ca[1], image_ca1, sizeof(out->ca[1]));
    settings_parse_keys(reinterpret_cast<const uint8_t*>(image_keys), sizeof(image_keys), out);
}

}  // namespace

const settings_t* g_settings = &kNoSettings;

void settings_load() {
    std::unique_ptr<settings_record_t> record = new_record();
    if (!record) return;
    read_image(&record->settings);
    const bool image_is_patched = image_unpatched[0] == '\0';
    const settings_record_t* chosen = settings_choose(&kIo, record.get(), image_is_patched);
    if (chosen) {
        g_settings = &chosen->settings;
    } else if (image_is_patched) {
        printf("[Settings] The flash write failed: this start uses the settings of the image\n");
        g_settings = &record.release()->settings;
    } else {
        printf("[Settings] This board has no settings: flash it with `devicesdk flash`\n");
    }
}

bool settings_save_network(const char* ssid, const char* password, const char* host) {
    const settings_record_t* stored = settings_newest(&kIo);
    std::unique_ptr<settings_record_t> record = new_record();
    if (!stored || !record) return false;
    memcpy(record.get(), stored, sizeof(*stored));
    settings_t* settings = &record->settings;
    snprintf(settings->ssid, sizeof(settings->ssid), "%s", ssid);
    snprintf(settings->password, sizeof(settings->password), "%s", password);
    snprintf(settings->host, sizeof(settings->host), "%s", host);
    return settings_store(&kIo, record.get());
}
