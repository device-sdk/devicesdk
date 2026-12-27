#include "flash_io.h"

#include "hardware/flash.h"
#include "pico/flash.h"
#include "pico/stdlib.h"

namespace {

// An erase takes up to 400 ms, and the other core may be in one.
constexpr uint32_t kTimeoutMs = 1000;

struct program_t {
    uint32_t offset;
    const uint8_t* page;
};

void erase(void* param) {
    flash_range_erase(*static_cast<const uint32_t*>(param), FLASH_SECTOR_SIZE);
}

void program(void* param) {
    const program_t* write = static_cast<const program_t*>(param);
    flash_range_program(write->offset, write->page, FLASH_PAGE_SIZE);
}

}  // namespace

bool flash_io_erase(uint32_t offset) {
    return flash_safe_execute(erase, &offset, kTimeoutMs) == PICO_OK;
}

bool flash_io_program(uint32_t offset, const uint8_t* page) {
    program_t write = {offset, page};
    return flash_safe_execute(program, &write, kTimeoutMs) == PICO_OK;
}

const uint8_t* flash_io_at(uint32_t offset) {
    return reinterpret_cast<const uint8_t*>(XIP_BASE + offset);
}
