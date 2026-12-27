#include "ota_file.h"

#include <string.h>

#include "../../common/ota_policy.h"

namespace {

constexpr uint32_t kPage = sizeof(ota_file_t::page);
constexpr uint32_t kSector = 4096;
constexpr char kMagic[] = "DSDKPICO";

uint32_t u32(const uint8_t* at) {
    return at[0] | (at[1] << 8) | (at[2] << 16) | ((uint32_t)at[3] << 24);
}

bool read_header(ota_file_t* file) {
    const uint8_t* header = file->header;
    if (memcmp(header, kMagic, 8) != 0 || u32(header + 8) != 1) return false;
    const uint32_t size_a = u32(header + 12), size_b = u32(header + 16), start_b = u32(header + 20);
    // Each comparison is safe because of the one before it.
    if (size_a == 0 || size_a > file->slot_size || size_b == 0 || size_b > file->slot_size ||
        start_b < OTA_FILE_HEADER + size_a || start_b > file->file_size ||
        size_b != file->file_size - start_b) {
        return false;
    }
    char version[33] = "";
    memcpy(version, header + 24, 32);
    uint32_t build = 0;
    if (!devicesdk_build_version_parse(version, &build) || build != file->build) return false;
    file->image_start = file->slot == 0 ? OTA_FILE_HEADER : start_b;
    file->image_size = file->slot == 0 ? size_a : size_b;
    return true;
}

bool write_page(ota_file_t* file, uint32_t at) {
    const uint32_t offset = file->slot_offset + at;
    return (at % kSector != 0 || file->flash->erase(offset)) &&
           file->flash->program(offset, file->page) &&
           memcmp(file->flash->at(offset), file->page, kPage) == 0;
}

// `at` is the position in the image.
bool add_to_image(ota_file_t* file, uint32_t at, const uint8_t* data, uint32_t size) {
    while (size > 0) {
        const uint32_t start = at % kPage;
        const uint32_t count = size < kPage - start ? size : kPage - start;
        if (start == 0) memset(file->page, 0xFF, kPage);
        memcpy(file->page + start, data, count);
        at += count;
        data += count;
        size -= count;
        const bool full = at % kPage == 0;
        if ((full || at == file->image_size) && !write_page(file, (at - 1) / kPage * kPage)) {
            return false;
        }
    }
    return true;
}

}  // namespace

void ota_file_begin(ota_file_t* file, const ota_flash_t* flash, uint8_t slot, uint32_t slot_offset,
                    uint32_t slot_size, uint32_t file_size, uint32_t build) {
    memset(file, 0, sizeof(*file));
    file->flash = flash;
    file->slot = slot;
    file->slot_offset = slot_offset;
    file->slot_size = slot_size;
    file->file_size = file_size;
    file->build = build;
}

bool ota_file_add(ota_file_t* file, const uint8_t* data, size_t size) {
    if (size > file->file_size - file->received) return false;
    while (size > 0 && file->received < OTA_FILE_HEADER) {
        file->header[file->received++] = *data++;
        size--;
        if (file->received == OTA_FILE_HEADER && !read_header(file)) return false;
    }
    // The part of these bytes that belongs to the image of the slot
    const uint32_t from = file->received, to = from + (uint32_t)size;
    const uint32_t image_end = file->image_start + file->image_size;
    const uint32_t first = from > file->image_start ? from : file->image_start;
    const uint32_t last = to < image_end ? to : image_end;
    file->received = to;
    return first >= last ||
           add_to_image(file, first - file->image_start, data + (first - from), last - first);
}

bool ota_file_complete(const ota_file_t* file) {
    return file->received == file->file_size && file->image_size > 0;
}
