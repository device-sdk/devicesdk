#include "saved_config.h"

#include <string.h>

#include "hardware/flash.h"
#include "pico/flash.h"
#include "pico/stdlib.h"

namespace {

constexpr size_t kPagesSize = 4 * FLASH_PAGE_SIZE;

struct header_t {
    uint32_t magic;
    uint32_t owner;
    uint32_t checksum;
};

struct write_t {
    uint32_t offset;
    const uint8_t* pages;
};

uint32_t s_owner = 0;

uint32_t hash(const void* data, size_t size, uint32_t seed = 2166136261u) {
    const uint8_t* bytes = static_cast<const uint8_t*>(data);
    for (size_t i = 0; i < size; i++) seed = (seed ^ bytes[i]) * 16777619u;
    return seed;
}

uint32_t flash_offset(saved_config_place_t place) {
    return PICO_FLASH_SIZE_BYTES - place * FLASH_SECTOR_SIZE;
}

void write_flash(void* param) {
    const write_t* write = static_cast<const write_t*>(param);
    flash_range_erase(write->offset, FLASH_SECTOR_SIZE);
    flash_range_program(write->offset, write->pages, kPagesSize);
}

}  // namespace

void saved_config_init(const char* project_id, const char* device_id) {
    s_owner = hash(device_id, strlen(device_id), hash(project_id, strlen(project_id) + 1));
}

uint32_t saved_config_owner(void) {
    return s_owner;
}

bool saved_config_load(saved_config_place_t place, uint32_t magic, void* data, size_t size) {
    const uint8_t* flash = reinterpret_cast<const uint8_t*>(XIP_BASE + flash_offset(place));
    header_t header;
    memcpy(&header, flash, sizeof(header));
    if (header.magic != magic || header.owner != s_owner ||
        header.checksum != hash(flash + sizeof(header), size)) {
        return false;
    }
    memcpy(data, flash + sizeof(header), size);
    return true;
}

bool saved_config_save(saved_config_place_t place, uint32_t magic, const void* data, size_t size) {
    alignas(4) static uint8_t pages[kPagesSize];
    header_t header = {magic, s_owner, hash(data, size)};
    if (sizeof(header) + size > sizeof(pages)) return false;
    memset(pages, 0xFF, sizeof(pages));
    memcpy(pages, &header, sizeof(header));
    memcpy(pages + sizeof(header), data, size);
    write_t write = {flash_offset(place), pages};
    return flash_safe_execute(write_flash, &write, 1000) == PICO_OK;
}
