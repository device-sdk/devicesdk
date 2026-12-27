#ifndef DEVICE_CONFIG_H
#define DEVICE_CONFIG_H

#include <stdbool.h>
#include <stdint.h>
#include "sdkconfig.h"

// Device type reported in the device_connected handshake. Derived from the IDF
// target macros (sdkconfig.h is included above).
#if defined(CONFIG_IDF_TARGET_ESP32C3)
#define DEVICESDK_DEVICE_TYPE "esp32c3"
#elif defined(CONFIG_IDF_TARGET_ESP32C61)
#define DEVICESDK_DEVICE_TYPE "esp32c61"
#elif defined(CONFIG_IDF_TARGET_ESP32S3)
#define DEVICESDK_DEVICE_TYPE "esp32s3"
#else
#define DEVICESDK_DEVICE_TYPE "esp32"
#endif

/** Wi-Fi, server and identity of this device. The strings are never NULL. */
typedef struct {
    const char *wifi_ssid;
    const char *wifi_password;
    const char *api_token;
    const char *api_host;
    const char *project_id;
    const char *device_id;
    // Port of the MQTT broker; 0 when the board uses the WebSocket.
    uint16_t mqtt_port;
    // This image has real credentials (patched, or loaded from NVS).
    bool valid;
} device_config_t;

extern device_config_t device_config;

/** Fills `device_config` from the patched image or from NVS. Needs NVS. */
void device_config_load(void);

/**
 * Stores the settings of the setup portal. They go to NVS only; the USB image
 * hash stays, so they win until a new image is flashed over USB.
 */
bool device_config_save_network(const char *ssid, const char *password, const char *host);

#endif
