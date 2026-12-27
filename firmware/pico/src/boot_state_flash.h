#ifndef BOOT_STATE_FLASH_H
#define BOOT_STATE_FLASH_H

#include "boot_state.h"

// The boot state in the flash of the board, for the application. Both cores
// must have called flash_safe_execute_core_init() (or core 1 does not run yet).
extern const boot_state_io_t boot_state_flash;

#endif  // BOOT_STATE_FLASH_H
