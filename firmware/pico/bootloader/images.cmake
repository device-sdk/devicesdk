# The images of the firmware: a bootloader and the same application for two
# slots. flash_map.h says where each one is.

find_package(Python3 REQUIRED COMPONENTS Interpreter)
set(DEVICESDK_FLASH_MAP ${CMAKE_CURRENT_LIST_DIR}/../src/flash_map.h)
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS
    ${DEVICESDK_FLASH_MAP} ${CMAKE_CURRENT_LIST_DIR}/flash_map_values.in)

execute_process(
    COMMAND ${CMAKE_C_COMPILER} -E -P -x c "-DPICO_FLASH_SIZE_BYTES=${PICO_FLASH_SIZE_BYTES}"
        -I ${CMAKE_CURRENT_LIST_DIR}/../src ${CMAKE_CURRENT_LIST_DIR}/flash_map_values.in
    OUTPUT_VARIABLE DEVICESDK_FLASH_VALUES
    COMMAND_ERROR_IS_FATAL ANY)
foreach(name BOOTLOADER_OFFSET BOOTLOADER_SIZE SLOT_A_OFFSET SLOT_B_OFFSET SLOT_SIZE)
    if(NOT DEVICESDK_FLASH_VALUES MATCHES "${name}_IS ([^\n]+)")
        message(FATAL_ERROR "Could not read ${name} from flash_map.h")
    endif()
    math(EXPR DEVICESDK_${name} "${CMAKE_MATCH_1}")
endforeach()

# Link the target for a part of the flash. The linker stops with "region `FLASH'
# overflowed" when the image does not fit.
function(devicesdk_place_in_flash target offset size)
    math(EXPR origin "0x10000000 + ${offset}" OUTPUT_FORMAT HEXADECIMAL)
    set(directory ${CMAKE_CURRENT_BINARY_DIR}/flash_region/${target})
    file(CONFIGURE OUTPUT ${directory}/pico_flash_region.ld
        CONTENT "FLASH(rx) : ORIGIN = ${origin}, LENGTH = ${size}\n")
    pico_add_linker_script_override_path(${target} ${directory} FILES pico_flash_region.ld)
    pico_add_bin_output(${target})
    pico_add_map_output(${target})
endfunction()

add_executable(devicesdk-bootloader
    ${CMAKE_CURRENT_LIST_DIR}/main.cpp
    ${CMAKE_CURRENT_LIST_DIR}/../src/boot_state.cpp)
target_include_directories(devicesdk-bootloader PRIVATE ${CMAKE_CURRENT_LIST_DIR}/../src)
target_link_libraries(devicesdk-bootloader
    pico_runtime hardware_flash hardware_sync hardware_watchdog pico_bootrom)
pico_minimize_runtime(devicesdk-bootloader)
# Leave the chip as the boot ROM does: see bootloader/main.cpp.
target_compile_definitions(devicesdk-bootloader PRIVATE
    PICO_RUNTIME_SKIP_INIT_EARLY_RESETS=1
    PICO_RUNTIME_SKIP_INIT_USB_POWER_DOWN=1
    PICO_RUNTIME_SKIP_INIT_CLOCKS=1
    PICO_RUNTIME_SKIP_INIT_POST_CLOCK_RESETS=1
    PICO_RUNTIME_SKIP_INIT_RP2040_GPIO_IE_DISABLE=1
    PICO_RUNTIME_SKIP_INIT_SPIN_LOCKS_RESET=1
    PICO_RUNTIME_SKIP_INIT_BOOT_LOCKS_RESET=1
    PICO_RUNTIME_SKIP_INIT_BOOTROM_LOCKING_ENABLE=1
    PICO_RUNTIME_SKIP_INIT_INSTALL_RAM_VECTOR_TABLE=1
    PICO_RUNTIME_SKIP_INIT_LOW_POWER_REBOOT_CHECK=1)
pico_set_program_name(devicesdk-bootloader "devicesdk-bootloader")
devicesdk_place_in_flash(devicesdk-bootloader
    ${DEVICESDK_BOOTLOADER_OFFSET} ${DEVICESDK_BOOTLOADER_SIZE})

# Makes <output>.uf2 for USB (bootloader, empty boot state and slot A) and
# <app_output> for an update (both slots).
function(devicesdk_add_images name slot_a slot_b output app_output)
    set(images ${CMAKE_CURRENT_BINARY_DIR}/${output}.bin ${CMAKE_CURRENT_BINARY_DIR}/${app_output})
    set(tool ${CMAKE_CURRENT_FUNCTION_LIST_DIR}/../../scripts/pico_app_image.py)
    add_custom_command(OUTPUT ${images}
        COMMAND ${Python3_EXECUTABLE} ${tool} build
            --target ${DEVICESDK_DEVICE_TYPE}
            --bootloader $<TARGET_FILE_DIR:devicesdk-bootloader>/devicesdk-bootloader.bin
            --slot-a $<TARGET_FILE_DIR:${slot_a}>/${slot_a}.bin
            --slot-b $<TARGET_FILE_DIR:${slot_b}>/${slot_b}.bin
            --slot-a-offset ${DEVICESDK_SLOT_A_OFFSET}
            --slot-size ${DEVICESDK_SLOT_SIZE}
            --version ${DEVICESDK_BUILD_VERSION}
            --flash-output ${output}.bin
            --app-output ${app_output}
        DEPENDS devicesdk-bootloader ${slot_a} ${slot_b} ${tool}
        VERBATIM)
    pico_init_picotool()
    set(uf2_args)
    if(PICO_PLATFORM MATCHES "^rp2350" AND PICO_RP2350_A2_SUPPORTED)
        set(uf2_args --abs-block)  # RP2350-E10
    endif()
    add_custom_command(OUTPUT ${CMAKE_CURRENT_BINARY_DIR}/${output}.uf2
        COMMAND picotool uf2 convert --quiet ${output}.bin ${output}.uf2 -o 0x10000000
            --family $<IF:$<STREQUAL:${PICO_PLATFORM},rp2040>,rp2040,rp2350-arm-s> ${uf2_args}
        DEPENDS ${CMAKE_CURRENT_BINARY_DIR}/${output}.bin
        VERBATIM)
    add_custom_target(${name} ALL DEPENDS ${CMAKE_CURRENT_BINARY_DIR}/${output}.uf2 ${images})
endfunction()
