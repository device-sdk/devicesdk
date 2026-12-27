#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "ota_policy.h"

#if defined(ESP_PLATFORM)
#include "esp_partition.h"
#endif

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
