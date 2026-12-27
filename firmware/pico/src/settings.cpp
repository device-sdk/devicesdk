#include "settings.h"

#include <stdio.h>
#include <string.h>

#include "../../common/config_seed.h"
#include "../../common/sha256.h"

namespace {

constexpr uint32_t kMagic = 0x54455331;  // "1SET"
constexpr size_t kCheckedFrom = offsetof(settings_record_t, image_hash);

void check_of(const settings_record_t* record, uint8_t out[32]) {
    devicesdk_sha256(reinterpret_cast<const uint8_t*>(record) + kCheckedFrom,
                     sizeof(*record) - kCheckedFrom, out);
}

bool is_valid(const settings_record_t* record) {
    if (record->magic != kMagic) return false;
    uint8_t check[32];
    check_of(record, check);
    return memcmp(check, record->check, sizeof(check)) == 0;
}

int newest_copy(const settings_io_t* io) {
    const bool valid[2] = {is_valid(io->at(0)), is_valid(io->at(1))};
    if (valid[0] && valid[1]) return (int32_t)(io->at(1)->seq - io->at(0)->seq) > 0 ? 1 : 0;
    return valid[0] ? 0 : valid[1] ? 1 : -1;
}

}  // namespace

const settings_record_t* settings_newest(const settings_io_t* io) {
    const int copy = newest_copy(io);
    return copy < 0 ? nullptr : io->at(copy);
}

bool settings_store(const settings_io_t* io, settings_record_t* record) {
    const int newest = newest_copy(io);
    const int copy = newest == 0 ? 1 : 0;
    record->magic = kMagic;
    record->seq = newest < 0 ? 1 : io->at(newest)->seq + 1;
    check_of(record, record->check);
    return io->write(copy, record) && memcmp(io->at(copy), record, sizeof(*record)) == 0;
}

const settings_record_t* settings_choose(const settings_io_t* io, settings_record_t* record,
                                         bool image_is_patched) {
    const settings_record_t* stored = settings_newest(io);
    devicesdk_sha256(&record->settings, sizeof(record->settings), record->image_hash);
    const bool same_image =
        stored && memcmp(stored->image_hash, record->image_hash, sizeof(record->image_hash)) == 0;
    switch (devicesdk_config_seed_decide(stored != nullptr, !image_is_patched, true, same_image)) {
        case CONFIG_USE_NVS:
            return stored;
        case CONFIG_USE_COMPILED_UNPATCHED:
            return nullptr;
        default:
            return settings_store(io, record) ? settings_newest(io) : nullptr;
    }
}

void settings_parse_keys(const uint8_t* slot, size_t size, settings_t* settings) {
    settings->key_count = 0;
    const uint8_t count = slot[0];
    if (count > SETTINGS_MAX_KEYS) return;
    size_t at = 1;
    for (uint8_t i = 0; i < count; i++) {
        if (at + 2 > size) return;
        const size_t length = slot[at] | (slot[at + 1] << 8);
        at += 2;
        if (length == 0 || length > SETTINGS_KEY_BYTES || length > size - at) return;
        memcpy(settings->keys[i], slot + at, length);
        settings->key_size[i] = (uint16_t)length;
        settings->key_count = i + 1;
        at += length;
    }
}

void settings_key_id(const settings_t* settings, int index, char out[17]) {
    uint8_t hash[32];
    devicesdk_sha256(settings->keys[index], settings->key_size[index], hash);
    for (int i = 0; i < 8; i++) snprintf(out + i * 2, 3, "%02x", hash[i]);
}
