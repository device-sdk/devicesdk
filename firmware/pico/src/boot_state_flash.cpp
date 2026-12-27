#include "boot_state_flash.h"

#include <string.h>

#include "flash_io.h"
#include "flash_map.h"
#include "hardware/flash.h"

namespace {

static_assert(BOOT_STATE_SECTOR_SIZE == FLASH_SECTOR_SIZE);
static_assert(BOOT_STATE_PAGE_SIZE == FLASH_PAGE_SIZE);

bool read(uint32_t offset, void* data, size_t size) {
    memcpy(data, flash_io_at(BOOT_STATE_OFFSET + offset), size);
    return true;
}

bool erase(uint32_t offset) {
    return flash_io_erase(BOOT_STATE_OFFSET + offset);
}

// The data is copied to RAM: it can be a constant in the flash.
bool program(uint32_t offset, const uint8_t* page) {
    uint8_t copy[FLASH_PAGE_SIZE];
    memcpy(copy, page, sizeof(copy));
    return flash_io_program(BOOT_STATE_OFFSET + offset, copy);
}

}  // namespace

const boot_state_io_t boot_state_flash = {read, erase, program};
