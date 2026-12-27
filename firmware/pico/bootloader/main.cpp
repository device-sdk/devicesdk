// The first program that runs: it chooses a slot and starts its application.
// No clocks, no interrupts, no peripherals: the application finds the chip as
// the boot ROM left it, so the start of the SDK works like after a reset.

#include <string.h>

#include "boot_state.h"
#include "flash_map.h"
#include "hardware/flash.h"
#include "hardware/structs/nvic.h"
#include "hardware/structs/scb.h"
#include "hardware/structs/systick.h"
#include "hardware/sync.h"
#include "hardware/watchdog.h"
#include "pico/bootrom.h"
#include "pico/platform/cpu_regs.h"

namespace {

// The longest period of the RP2040. The application must feed the watchdog.
constexpr uint32_t kTrialWatchdogMs = 8388;
// Clock cycles for one tick. The clock is the ring oscillator here, which can
// be slower than 12 MHz: then the period is longer, but never shorter. The
// application sets the right value when it starts its clocks.
constexpr uint32_t kTickCycles = 12;

// An image for the RP2040 starts with 256 bytes of boot2.
#if PICO_RP2040
constexpr uint32_t kVectorsInImage = 0x100;
#else
constexpr uint32_t kVectorsInImage = 0;
#endif

bool state_read(uint32_t offset, void* data, size_t size) {
    memcpy(data, reinterpret_cast<const uint8_t*>(XIP_BASE + BOOT_STATE_OFFSET + offset), size);
    return true;
}

bool state_program(uint32_t offset, const uint8_t* page) {
    uint8_t copy[FLASH_PAGE_SIZE];
    memcpy(copy, page, sizeof(copy));
    uint32_t interrupts = save_and_disable_interrupts();
    flash_range_program(BOOT_STATE_OFFSET + offset, copy, sizeof(copy));
    restore_interrupts(interrupts);
    return true;
}

// The bootloader never erases.
bool state_erase(uint32_t) {
    return false;
}

const boot_state_io_t kIo = {state_read, state_erase, state_program};

const uint32_t* slot_vectors(uint8_t slot) {
    return reinterpret_cast<const uint32_t*>(XIP_BASE + SLOT_OFFSET(slot) + kVectorsInImage);
}

// An erased or damaged slot does not have a stack in RAM and code in itself.
bool slot_can_start(uint8_t slot) {
    uint32_t stack = slot_vectors(slot)[0];
    uint32_t reset = slot_vectors(slot)[1];
    uint32_t first = reinterpret_cast<uint32_t>(slot_vectors(slot));
    uint32_t end = XIP_BASE + SLOT_OFFSET(slot) + SLOT_SIZE;
    return stack % 8 == 0 && stack > SRAM_BASE && stack <= SRAM_END &&
           (reset & 1) == 1 && reset > first && reset < end;
}

[[noreturn]] void start_slot(uint8_t slot) {
    const uint32_t* vectors = slot_vectors(slot);
    __asm volatile("cpsid i");
    systick_hw->csr = 0;
    scb_hw->icsr = ARM_CPU_PREFIXED(ICSR_PENDSTCLR_BITS) | ARM_CPU_PREFIXED(ICSR_PENDSVCLR_BITS);
#if PICO_RP2040
    nvic_hw->icer = 0xFFFFFFFFu;
    nvic_hw->icpr = 0xFFFFFFFFu;
#else
    for (uint32_t i = 0; i < count_of(nvic_hw->icer); i++) {
        nvic_hw->icer[i] = 0xFFFFFFFFu;
        nvic_hw->icpr[i] = 0xFFFFFFFFu;
    }
#endif
    scb_hw->vtor = reinterpret_cast<uint32_t>(vectors);
    __asm volatile(
        "dsb\n"
        "isb\n"
        "movs r3, #0\n"
        "msr control, r3\n"  // main stack, and no floating point state to save
        "isb\n"
#if !PICO_RP2040
        "msr msplim, r3\n"  // before the new stack, or it faults
        "msr psplim, r3\n"
        "msr basepri, r3\n"
        "msr faultmask, r3\n"
#endif
        "msr msp, %0\n"
        "cpsie i\n"  // the SDK expects them on, as after the boot ROM
        "bx %1\n"
        :
        : "l"(vectors[0]), "l"(vectors[1])
        : "r3", "memory");
    __builtin_unreachable();
}

}  // namespace

int main() {
    boot_choice_t choice = boot_state_choose(&kIo);
    if (!slot_can_start(choice.slot)) {
        choice.slot = 1 - choice.slot;
        choice.trial = false;
        if (!slot_can_start(choice.slot)) reset_usb_boot(0, 0);
    }
    if (choice.trial) {
        watchdog_start_tick(kTickCycles);
        watchdog_enable(kTrialWatchdogMs, true);
    }
    start_slot(choice.slot);
}
