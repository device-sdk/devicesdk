#ifndef BOOT_REASON_H
#define BOOT_REASON_H

#include <stdbool.h>

/**
 * Reset-reason vocabulary shared with the Pico firmware.
 *
 * The handshake telemetry reports why the device last booted. The strings match
 * what the Pico emits for the same concepts ("power_on", "watchdog",
 * "command_reboot") plus the ESP32-specific ones; the field is free-form and
 * capped at 32 characters by the server schema.
 *
 * The codes are esp_reset_reason_t values. They are repeated here so the
 * mapping is a pure function testable on the host; devicesdk_main.c
 * static-asserts them against ESP_RST_*.
 */
#define DEVICESDK_RST_UNKNOWN 0
#define DEVICESDK_RST_POWERON 1
#define DEVICESDK_RST_EXT 2
#define DEVICESDK_RST_SW 3
#define DEVICESDK_RST_PANIC 4
#define DEVICESDK_RST_INT_WDT 5
#define DEVICESDK_RST_TASK_WDT 6
#define DEVICESDK_RST_WDT 7
#define DEVICESDK_RST_DEEPSLEEP 8
#define DEVICESDK_RST_BROWNOUT 9
#define DEVICESDK_RST_SDIO 10

/**
 * Human string for a reset reason. `command_reboot` wins only for a software
 * reset with the NVS marker set by an operator-requested reboot; a stale
 * marker after a power-on must not mask the real reason.
 */
const char *devicesdk_reset_reason_name(int code, bool command_reboot);

#endif // BOOT_REASON_H
