#ifndef SAVED_CONFIG_H
#define SAVED_CONFIG_H

#include <stddef.h>
#include <stdint.h>

// Keeps a small configuration in its own flash sector. A reflash keeps these
// sectors, so each one also has its owner: the project and the device.

// Sectors from the end of the flash. Not the last one: the RP2350 tools can
// write a marker there.
enum saved_config_place_t : uint32_t { SAVED_LOCAL_RULES = 2, SAVED_OFFLINE_READINGS = 3 };

// Call it first.
void saved_config_init(const char* project_id, const char* device_id);
uint32_t saved_config_owner(void);

// `magic` changes with the layout of the data. False: there is nothing.
bool saved_config_load(saved_config_place_t place, uint32_t magic, void* data, size_t size);
bool saved_config_save(saved_config_place_t place, uint32_t magic, const void* data, size_t size);

#endif
