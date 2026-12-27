#ifndef FLASH_IO_H
#define FLASH_IO_H

#include <stdint.h>

// Writes in the flash while the other core waits. Offsets start at XIP_BASE.
// Core 1 must run already: it takes part in every write.

bool flash_io_erase(uint32_t offset);  // one sector
// One page, from RAM. A byte with 0xFF leaves the flash as it is.
bool flash_io_program(uint32_t offset, const uint8_t* page);
const uint8_t* flash_io_at(uint32_t offset);

#endif  // FLASH_IO_H
