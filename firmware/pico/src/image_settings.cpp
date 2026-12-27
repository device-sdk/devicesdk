#include "image_settings.h"

// `used` and one definition for each: the server refuses an image where a
// marker is missing.
#define PATCHED __attribute__((used))

PATCHED const char image_ssid[33] = DEVICESDK_WIFI_SSID;
PATCHED const char image_password[64] = DEVICESDK_WIFI_PASSWORD;
PATCHED const char image_token[33] = DEVICESDK_API_TOKEN;
PATCHED const char image_host[33] = DEVICESDK_API_HOST;
PATCHED const char image_project_id[33] = DEVICESDK_PROJECT_ID;
PATCHED const char image_device_id[33] = DEVICESDK_DEVICE_ID;
PATCHED const char image_transport[33] = DEVICESDK_TRANSPORT;
PATCHED const char image_unpatched[24] = "DEVICESDK_UNPATCHED_IMG";
PATCHED const char image_ca0[IMAGE_CA_SIZE] = "PICO-CA0\n";
PATCHED const char image_ca1[IMAGE_CA_SIZE] = "PICO-CA1\n";
PATCHED const char image_keys[IMAGE_KEYS_SIZE] = "PICO-KEYS\n";
