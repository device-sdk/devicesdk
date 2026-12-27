# A small application for the emulator tests of the bootloader, linked for both
# slots like the real one. Only with -DDEVICESDK_BOOT_TESTS=ON.
function(devicesdk_add_boot_test target slot offset)
    add_executable(${target}
        ${CMAKE_CURRENT_FUNCTION_LIST_DIR}/boot_test.cpp
        src/boot_state.cpp
        src/boot_state_flash.cpp
        src/flash_io.cpp)
    target_include_directories(${target} PRIVATE src)
    target_compile_definitions(${target} PRIVATE DEVICESDK_SLOT=${slot})
    target_link_libraries(${target}
        pico_stdlib pico_multicore pico_flash hardware_flash hardware_watchdog)
    pico_enable_stdio_uart(${target} 1)
    pico_enable_stdio_usb(${target} 0)
    devicesdk_place_in_flash(${target} ${offset} ${DEVICESDK_SLOT_SIZE})
endfunction()

devicesdk_add_boot_test(boot-test-a 0 ${DEVICESDK_SLOT_A_OFFSET})
devicesdk_add_boot_test(boot-test-b 1 ${DEVICESDK_SLOT_B_OFFSET})
devicesdk_add_images(boot-test-images boot-test-a boot-test-b boot-test boot-test-app.bin)
