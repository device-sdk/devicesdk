#ifndef OTA_FILE_H
#define OTA_FILE_H

#include <stddef.h>
#include <stdint.h>

// Writes one of the two images of an update file while it arrives. The file
// (firmware/scripts/pico_app_image.py) has a header of 64 bytes, the
// application linked for slot A, and the same one linked for slot B.

#define OTA_FILE_HEADER 64

struct ota_flash_t {
    bool (*erase)(uint32_t offset);
    bool (*program)(uint32_t offset, const uint8_t* page);  // 256 bytes
    const uint8_t* (*at)(uint32_t offset);
};

struct ota_file_t {
    const ota_flash_t* flash;
    uint8_t slot;
    uint32_t slot_offset;
    uint32_t slot_size;
    uint32_t file_size;
    uint32_t build;

    uint32_t received;
    uint8_t header[OTA_FILE_HEADER];
    // The image of `slot` in the file
    uint32_t image_start;
    uint32_t image_size;
    // Page that is not complete
    alignas(4) uint8_t page[256];
};

// `build`: the one in the signed manifest.
void ota_file_begin(ota_file_t* file, const ota_flash_t* flash, uint8_t slot, uint32_t slot_offset,
                    uint32_t slot_size, uint32_t file_size, uint32_t build);
// False: the file is not valid, or the flash failed. Give up.
bool ota_file_add(ota_file_t* file, const uint8_t* data, size_t size);
// True when the whole image is in the slot.
bool ota_file_complete(const ota_file_t* file);

#endif  // OTA_FILE_H
