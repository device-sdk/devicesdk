#ifndef FLASH_MAP_H
#define FLASH_MAP_H

// Where everything is in the flash, as offsets from XIP_BASE. CMake reads the
// numbers for the linker from here too (bootloader/flash_map_values.in), so it
// has only macros and the checks at the end. IMPLEMENTATIONS.md has a table.

#if !defined(PICO_FLASH_SIZE_BYTES) && defined(PICO_BOARD)
#include "pico.h"  // the header of the board has it
#endif
#ifndef PICO_FLASH_SIZE_BYTES
#error "PICO_FLASH_SIZE_BYTES is not defined"
#endif

#define FLASH_MAP_SECTOR 4096
#define FLASH_MAP_SIZE (PICO_FLASH_SIZE_BYTES)

#define BOOTLOADER_OFFSET 0x0
#define BOOTLOADER_SIZE 0x8000

// Two sectors that are written in turns, see boot_state.h
#define BOOT_STATE_OFFSET 0x8000
#define BOOT_STATE_SIZE 0x2000

// Two copies of the settings. The sectors after them belong to
// multicore/offline_store.cpp and multicore/saved_config.h.
#define SETTINGS_OFFSET (FLASH_MAP_SIZE - 19 * FLASH_MAP_SECTOR)
#define SETTINGS_SIZE (4 * FLASH_MAP_SECTOR)

#define SLOT_COUNT 2
#define SLOT_A_OFFSET 0xA000
#define SLOT_SIZE \
    ((SETTINGS_OFFSET - SLOT_A_OFFSET) / 2 / FLASH_MAP_SECTOR * FLASH_MAP_SECTOR)
#define SLOT_B_OFFSET (SLOT_A_OFFSET + SLOT_SIZE)
#define SLOT_OFFSET(slot) ((slot) == 0 ? SLOT_A_OFFSET : SLOT_B_OFFSET)

#ifndef FLASH_MAP_LINKER
#ifdef __cplusplus
#define FLASH_MAP_CHECK(condition, text) static_assert(condition, text)
#else
#define FLASH_MAP_CHECK(condition, text) _Static_assert(condition, text)
#endif
FLASH_MAP_CHECK(FLASH_MAP_SIZE % FLASH_MAP_SECTOR == 0, "flash size");
FLASH_MAP_CHECK(BOOTLOADER_OFFSET + BOOTLOADER_SIZE == BOOT_STATE_OFFSET, "bootloader");
FLASH_MAP_CHECK(BOOT_STATE_OFFSET + BOOT_STATE_SIZE == SLOT_A_OFFSET, "boot state");
FLASH_MAP_CHECK(BOOT_STATE_SIZE == 2 * FLASH_MAP_SECTOR, "boot state sectors");
FLASH_MAP_CHECK(SLOT_A_OFFSET % FLASH_MAP_SECTOR == 0, "slot A alignment");
FLASH_MAP_CHECK(SLOT_B_OFFSET % FLASH_MAP_SECTOR == 0, "slot B alignment");
FLASH_MAP_CHECK(SLOT_SIZE % FLASH_MAP_SECTOR == 0, "slot size");
FLASH_MAP_CHECK(SLOT_SIZE >= 900 * 1024, "the application does not fit");
FLASH_MAP_CHECK(SLOT_B_OFFSET + SLOT_SIZE <= SETTINGS_OFFSET, "slot B is over the settings");
FLASH_MAP_CHECK(SETTINGS_OFFSET % FLASH_MAP_SECTOR == 0, "settings alignment");
FLASH_MAP_CHECK(SETTINGS_OFFSET + SETTINGS_SIZE == FLASH_MAP_SIZE - 15 * FLASH_MAP_SECTOR,
                "settings are over the offline readings");
#endif

#endif  // FLASH_MAP_H
