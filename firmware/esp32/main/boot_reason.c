#include "boot_reason.h"

const char *devicesdk_reset_reason_name(int code, bool command_reboot) {
    if (command_reboot && code == DEVICESDK_RST_SW) return "command_reboot";
    switch (code) {
        case DEVICESDK_RST_POWERON: return "power_on";
        case DEVICESDK_RST_EXT: return "external";
        case DEVICESDK_RST_SW: return "software";
        case DEVICESDK_RST_PANIC: return "panic";
        case DEVICESDK_RST_INT_WDT: return "watchdog";
        case DEVICESDK_RST_TASK_WDT: return "task_wdt";
        case DEVICESDK_RST_WDT: return "watchdog";
        case DEVICESDK_RST_DEEPSLEEP: return "deepsleep";
        case DEVICESDK_RST_BROWNOUT: return "brownout";
        case DEVICESDK_RST_SDIO: return "sdio";
        default: return "unknown";
    }
}
