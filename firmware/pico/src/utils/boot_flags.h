#ifndef BOOT_FLAGS_H
#define BOOT_FLAGS_H

#include <stdint.h>

// Scratch-register flag written immediately before an operator-requested
// reboot (CMD_REBOOT), so the next boot reports reset_reason "command_reboot"
// instead of "watchdog" (watchdog_caused_reboot() is true for both).
// Scratch registers survive a watchdog/reboot reset on RP2040/RP2350.
#define DEVICESDK_REBOOT_SCRATCH_MAGIC 0x5245424Fu  // "REBO"

#endif // BOOT_FLAGS_H
