#ifndef SETTINGS_FLASH_H
#define SETTINGS_FLASH_H

#include "settings.h"

// The settings of this board, in the flash. Never nullptr: without settings
// (an image that did not come from a DeviceSDK server) all values are empty.
extern const settings_t* g_settings;

// Loads the settings, or takes them from a new image. Core 1 must run already.
void settings_load();

// Saves what the user typed in the Wi-Fi setup. Restart the board after it.
bool settings_save_network(const char* ssid, const char* password, const char* host);

#endif  // SETTINGS_FLASH_H
