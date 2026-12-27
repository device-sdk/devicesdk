// Runs in the emulator, started by the real bootloader. The test writes what to
// do into the image, one letter for each start of this slot (see boot.test.mjs).

#include <stdio.h>
#include <string.h>

#include "boot_state_flash.h"
#include "flash_map.h"
#include "hardware/clocks.h"
#include "hardware/watchdog.h"
#include "pico/flash.h"
#include "pico/multicore.h"
#include "pico/stdlib.h"

__attribute__((used)) const volatile char plan[32] = "BOOT-TEST-PLAN:";

static void core1_main() {
    multicore_fifo_push_blocking(multicore_fifo_pop_blocking() + 1);
    while (true) __wfe();
}

[[noreturn]] static void restart() {
    uart_default_tx_wait_blocking();
    watchdog_reboot(0, 0, 0);
    while (true) tight_loop_contents();
}

[[noreturn]] static void stay() {
    printf("stays\n");
    while (true) {
        watchdog_update();
        sleep_ms(1000);
    }
}

int main() {
    bool trial_watchdog = (watchdog_hw->ctrl & WATCHDOG_CTRL_ENABLE_BITS) != 0;
    watchdog_enable(8000, true);  // before any watchdog_update()
    stdio_init_all();

    boot_state_t state;
    boot_state_read(&boot_state_flash, &state);
    // How often this slot ran since the power came on.
    uint32_t start = watchdog_hw->scratch[1 + DEVICESDK_SLOT]++;
    printf("slot %c trial %d watchdog %d caused %d\n", 'A' + DEVICESDK_SLOT,
           boot_state_is_trial(&state, DEVICESDK_SLOT), trial_watchdog, watchdog_caused_reboot());

    absolute_time_t before = get_absolute_time();
    sleep_ms(5);  // needs the timer, its interrupt and the clocks
    int64_t slept = absolute_time_diff_us(before, get_absolute_time());
    printf("clock %lu slept %d\n", (unsigned long)(clock_get_hz(clk_sys) / MHZ),
           slept >= 5000 && slept < 6000);

    switch (plan[15 + start]) {
        case 'C':  // the server commits
            printf("confirm %d\n", boot_state_confirm(&boot_state_flash, DEVICESDK_SLOT));
            stay();
        case 'U': {  // an update for the other slot is there
            printf("prepare %d\n", boot_state_prepare_update(&boot_state_flash, DEVICESDK_SLOT));
            printf("update %d\n",
                   boot_state_start_update(&boot_state_flash, 1 - DEVICESDK_SLOT, 7, "nonce"));
            restart();
        }
        case 'R':
            printf("restart\n");
            restart();
        case 'F':  // crash
            printf("fault\n");
            uart_default_tx_wait_blocking();
            __breakpoint();  // where an unhandled fault ends too
            stay();
        case 'H':  // hang with interrupts off
            printf("hang\n");
            uart_default_tx_wait_blocking();
            save_and_disable_interrupts();
            while (true) __wfi();
        case '1':  // the second core
            multicore_launch_core1(core1_main);
            multicore_fifo_push_blocking(41);
            printf("core1 %lu\n", (unsigned long)multicore_fifo_pop_blocking());
            stay();
        default:
            stay();
    }
}
