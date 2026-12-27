#ifndef SETTINGS_H
#define SETTINGS_H

// Wi-Fi, server and keys of this board. They are in their own flash sectors,
// so an update keeps them. The logic is pure (host-tested); settings_flash.cpp
// connects it to the flash and to the values in the image.

#include <stddef.h>
#include <stdint.h>

#define SETTINGS_MAX_KEYS 2
#define SETTINGS_KEY_BYTES 96  // P-256 SPKI DER is 91 bytes
#define SETTINGS_CA_SIZE 2048

struct settings_t {
    char ssid[33];
    char password[64];
    char token[33];
    char host[33];
    char project_id[33];
    char device_id[33];
    char transport[33];
    uint8_t key_count;
    uint16_t key_size[SETTINGS_MAX_KEYS];
    uint8_t keys[SETTINGS_MAX_KEYS][SETTINGS_KEY_BYTES];  // public OTA keys
    char ca[2][SETTINGS_CA_SIZE];                         // PEM, or empty
};

// One copy in the flash: two sectors. A later firmware reads what this one
// wrote, so new values go to `reserved`, which has zeros.
struct settings_record_t {
    uint32_t magic;
    uint32_t seq;
    uint8_t check[32];       // SHA-256 of all that follows
    uint8_t image_hash[32];  // SHA-256 of the settings that came over USB
    settings_t settings;
    uint8_t reserved[8192 - 72 - sizeof(settings_t)];
};
static_assert(sizeof(settings_record_t) == 8192);

#define SETTINGS_COPIES 2

// `copy` is 0 or 1. The write replaces the copy.
struct settings_io_t {
    const settings_record_t* (*at)(int copy);
    bool (*write)(int copy, const settings_record_t* record);
};

// The newest valid copy, or nullptr.
const settings_record_t* settings_newest(const settings_io_t* io);

// Writes over the older copy, so that a power cut leaves the other one. Fills
// magic, seq and check of `record`.
bool settings_store(const settings_io_t* io, settings_record_t* record);

// Chooses between the settings in the flash and those of the image. `record`
// has the ones of the image, with zeros in all the rest; it is only memory to
// work with after the call. nullptr: there are none, or the flash failed.
const settings_record_t* settings_choose(const settings_io_t* io, settings_record_t* record,
                                         bool image_is_patched);

// Reads the keys that the server wrote into the image: a count, and for each
// key its size (u16, little endian) and its bytes. Invalid data: no keys.
void settings_parse_keys(const uint8_t* slot, size_t size, settings_t* settings);

// First 8 bytes of the SHA-256 of a key or a certificate, as hex.
void settings_key_id(const settings_t* settings, int index, char out[17]);

#endif  // SETTINGS_H
