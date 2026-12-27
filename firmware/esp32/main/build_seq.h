#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#if defined(ESP_PLATFORM)
#include "esp_partition.h"
#endif

/**
 * Monotonic `build_seq` (plans/017 D3), deliberately NOT named `ota_seq`
 * (that name collides with the IDF otadata counter).
 *
 * The firmware version string is MAJOR.MINOR.PATCH+SSSSSSSSSS, where the
 * suffix is exactly ten decimal digits. The value lives in firmware/BUILD_SEQ
 * and is incremented by the release PR; CI refuses a value that is not greater
 * than the last firmware-esp32@v* tag.
 */

#define DEVICESDK_BUILD_SEQ_DIGITS 10

/** Parses `^\d+\.\d+\.\d+\+\d{10}$` and the uint32 suffix. */
bool devicesdk_build_version_parse(const char *version, uint32_t *build_seq);

/** build_seq of the running image (0 when the version does not parse). */
uint32_t devicesdk_build_seq_running(void);

#if defined(ESP_PLATFORM)
/** build_seq of an app image in a partition, without booting it. */
bool devicesdk_build_seq_partition(const esp_partition_t *partition,
                                   uint32_t *build_seq);
#endif

/** NVS floor; 0 when missing. It only rises on a committed OTA (P3). */
uint32_t devicesdk_build_seq_floor_load(void);
/** Raises the floor to max(floor, build_seq); commit only from an OTA commit. */
bool devicesdk_build_seq_floor_commit(uint32_t build_seq);

/** True when the signed manifest target matches "<device_type>-4mb" or "-8mb". */
bool devicesdk_ota_target_supported(const char *manifest_target,
                                    const char *device_type);

/** True when the unsigned offer fields exactly match the signed manifest. */
bool devicesdk_ota_offer_fields_match(const char *offer_target,
                                      uint32_t offer_build,
                                      uint32_t offer_size,
                                      const char *offer_sha256,
                                      const char *manifest_target,
                                      uint32_t manifest_build,
                                      uint32_t manifest_size,
                                      const char *manifest_sha256);

/** Build the OTA download path from trusted NVS identifiers. */
bool devicesdk_ota_build_path(const char *project_id, const char *device_id,
                              uint32_t build, char *out, size_t cap);

/** Pure policy helpers (host-tested, used by the OTA client in P3). */
uint32_t devicesdk_build_seq_floor_next(uint32_t floor, uint32_t build_seq);

typedef enum {
    DEVICESDK_BUILD_SEQ_ACCEPT = 0,
    DEVICESDK_BUILD_SEQ_REJECT_NOT_NEWER,
    DEVICESDK_BUILD_SEQ_REJECT_BELOW_FLOOR,
    DEVICESDK_BUILD_SEQ_REJECT_BELOW_MIN,
} devicesdk_build_seq_decision_t;

/**
 * Anti-downgrade decision before `esp_ota_set_boot_partition` (D3b):
 * candidate must be strictly newer than running and at least the NVS floor
 * and the manifest `min_build` (0 means absent).
 */
devicesdk_build_seq_decision_t devicesdk_build_seq_check(
    uint32_t running, uint32_t candidate, uint32_t floor, uint32_t min_build);
