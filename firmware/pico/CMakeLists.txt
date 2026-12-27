# Generated Cmake Pico project file

cmake_minimum_required(VERSION 3.13)

set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

# Initialise pico_sdk from installed location
# (note this can come from environment, CMake cache etc)

# == DO NOT EDIT THE FOLLOWING LINES for the Raspberry Pi Pico VS Code Extension to work ==
if(WIN32)
    set(USERHOME $ENV{USERPROFILE})
else()
    set(USERHOME $ENV{HOME})
endif()
set(sdkVersion 2.1.1)
set(toolchainVersion 14_2_Rel1)
set(picotoolVersion 2.1.1)
set(picoVscode ${USERHOME}/.pico-sdk/cmake/pico-vscode.cmake)
if (EXISTS ${picoVscode})
    include(${picoVscode})
endif()
# ====================================================================================
if(DEFINED ENV{DEVICESDK_BOARD})
    set(PICO_BOARD "$ENV{DEVICESDK_BOARD}" CACHE STRING "Board type")
    message(STATUS "Using DEVICESDK_BOARD from environment: $ENV{DEVICESDK_BOARD}")
else()
    set(PICO_BOARD pico2_w CACHE STRING "Board type")
    message(STATUS "DEVICESDK_BOARD not set, defaulting to pico2_w.")
endif()

# Device type string reported in the device_connected handshake.
if(PICO_BOARD STREQUAL "pico_w")
    set(DEVICESDK_DEVICE_TYPE "pico-w")
else()
    set(DEVICESDK_DEVICE_TYPE "pico2-w")
endif()

# Pull in Raspberry Pi Pico SDK (must be before project)
include(pico_sdk_import.cmake)

project(devicesdk-client C CXX ASM)

set(PICO_CXX_ENABLE_EXCEPTIONS 1)

# Initialise the Raspberry Pi Pico SDK
pico_sdk_init()

set(DEVICESDK_SOURCES
    main.cpp
    lib/lwip_ws/ws_client.cpp
    lib/lwip_ws/ws_frame.cpp
    lib/lwip_ws/mqtt_packet.cpp
    src/backoff.cpp
    src/boot_state.cpp
    src/boot_state_flash.cpp
    src/ca_bundle.cpp
    src/flash_io.cpp
    src/image_settings.cpp
    src/ota_client.cpp
    src/ota_file.cpp
    src/settings.cpp
    src/settings_flash.cpp
    src/wifi_link.cpp
    src/worker_replies.cpp
    src/portal/dhcp_server.cpp
    src/portal/http_request.cpp
    src/portal/portal_server.cpp
    ../common/config_seed.c
    ../common/ota_manifest.c
    ../common/ota_policy.c
    ../common/portal_form.c
    ../common/portal_page.c
    ../common/sha256.c
    src/websocket_handler.cpp
    src/device_capabilities.cpp
    src/hal.cpp
    src/hal_onewire_dht.cpp
    src/hal_pulse.cpp
    src/utils/base64.cpp
    src/utils/hex.cpp
    src/utils/json_guard.cpp
    src/utils/pin_guard.cpp
    src/multicore/shared_buffers.cpp
    src/multicore/core1_worker.cpp
    src/multicore/input_watch.cpp
    src/multicore/rule_engine.cpp
    src/multicore/uart_listen.cpp
    src/multicore/saved_config.cpp
    src/multicore/offline_store.cpp
    src/commands/i2c_command_handler.cpp
    src/commands/i2c_batch_write.cpp
    src/commands/sensor_commands.cpp
)

# Bake the firmware release version (from package.json) into the binary so the
# device can report it in the device_connected handshake. The version matches
# the CI release tag for this firmware.
file(READ "${CMAKE_CURRENT_LIST_DIR}/package.json" DEVICESDK_PACKAGE_JSON)
# CMake regex only supports escape-sequence whitespace ([ \t\r\n]), not POSIX
# character classes like [[:space:]] - reusing the class silently fell back to
# 0.0.0-dev on every device. Failure is fatal so a broken extraction can never
# ship a placeholder version again.
if(DEVICESDK_PACKAGE_JSON MATCHES "\"version\"[ \t\r\n]*:[ \t\r\n]*\"([^\"]+)\"")
    set(DEVICESDK_FIRMWARE_VERSION "${CMAKE_MATCH_1}")
else()
    message(FATAL_ERROR "Could not extract the firmware version from package.json")
endif()

# firmware/BUILD_SEQ grows with each release, so that an old release cannot
# replace a newer one. The same number and format as in the ESP32 firmware.
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS
    ${CMAKE_CURRENT_LIST_DIR}/package.json ${CMAKE_CURRENT_LIST_DIR}/../BUILD_SEQ)
file(READ "${CMAKE_CURRENT_LIST_DIR}/../BUILD_SEQ" DEVICESDK_BUILD_SEQ)
string(STRIP "${DEVICESDK_BUILD_SEQ}" DEVICESDK_BUILD_SEQ)
if(NOT DEVICESDK_BUILD_SEQ MATCHES "^[1-9][0-9]*$")
    message(FATAL_ERROR "firmware/BUILD_SEQ is not a number: ${DEVICESDK_BUILD_SEQ}")
endif()
string(LENGTH "${DEVICESDK_BUILD_SEQ}" DEVICESDK_DIGITS)
math(EXPR DEVICESDK_DIGITS "10 - ${DEVICESDK_DIGITS}")
string(REPEAT "0" ${DEVICESDK_DIGITS} DEVICESDK_ZEROS)
set(DEVICESDK_BUILD_VERSION
    "${DEVICESDK_FIRMWARE_VERSION}+${DEVICESDK_ZEROS}${DEVICESDK_BUILD_SEQ}")

option(PICO_ALLOW_PLAINTEXT "Development-only plaintext ws://" OFF)

include(bootloader/images.cmake)

# The application for one slot. Everything is compiled for each slot.
function(devicesdk_add_application target slot)
add_executable(${target} ${DEVICESDK_SOURCES})

target_compile_definitions(${target} PRIVATE
    DEVICESDK_SLOT=${slot}
    DEVICESDK_BUILD_SEQ=${DEVICESDK_BUILD_SEQ}
    DEVICESDK_BUILD_VERSION="${DEVICESDK_BUILD_VERSION}"
)

# Build-time patch placeholders - NOT real credentials.
# These fixed-length ASCII strings are baked into the compiled firmware binary.
# When a user downloads firmware via the DeviceSDK server, the server locates
# these exact byte sequences and replaces them with real credentials before
# streaming the binary. See apps/server/src/endpoints/devices/downloadFirmware.ts.
# IMPORTANT: Do NOT change the strings or their lengths - the patch logic depends
# on finding these exact byte patterns.
target_compile_definitions(${target} PRIVATE
    DEVICESDK_WIFI_SSID="8d477eda147344f8b9b8d3e3bef7505b"
    DEVICESDK_WIFI_PASSWORD="ebc8394548904aa583916609049d5ea527021de49780437a98915189223dcf8"
    DEVICESDK_API_TOKEN="e343ecb8036442e093a47718463c1716"
    DEVICESDK_API_HOST="3ed66c2c3ed1474382278f70ba01dc4c"
    DEVICESDK_PROJECT_ID="288f2d2493094af68ab37a96ef73a118"
    DEVICESDK_DEVICE_ID="d09f91a7729141eb8911d7a0f1e1595f"
    DEVICESDK_TRANSPORT="5b0c6f1e9a7d4c3286e1f0a9d8b7c6e5"
)

# Firmware version and device type reported in the device_connected handshake.
target_compile_definitions(${target} PRIVATE
    DEVICESDK_FIRMWARE_VERSION="${DEVICESDK_FIRMWARE_VERSION}"
    DEVICESDK_DEVICE_TYPE="${DEVICESDK_DEVICE_TYPE}"
)

# LwIP configuration
if(PICO_ALLOW_PLAINTEXT)
    target_compile_definitions(${target} PRIVATE PICO_ALLOW_PLAINTEXT=1)
endif()

target_compile_definitions(${target} PRIVATE
    NO_SYS=1
    LWIP_SOCKET=0
    LWIP_NETCONN=0
)

pico_set_program_name(${target} "devicesdk-client")
pico_set_program_version(${target} "${DEVICESDK_FIRMWARE_VERSION}")

# Modify the below lines to enable/disable output over UART/USB
pico_enable_stdio_uart(${target} 0)
pico_enable_stdio_usb(${target} 1)

# Add the standard library to the build
target_link_libraries(${target}
        pico_stdlib
)

# Add the standard include files to the build
target_include_directories(${target} PRIVATE
        ${CMAKE_CURRENT_LIST_DIR}
        ${CMAKE_CURRENT_LIST_DIR}/lib/lwip_ws
        ${CMAKE_CURRENT_LIST_DIR}/lib/picojson
        ${CMAKE_CURRENT_LIST_DIR}/src
        ${CMAKE_CURRENT_LIST_DIR}/src/commands
        ${CMAKE_CURRENT_LIST_DIR}/src/utils
        ${CMAKE_CURRENT_LIST_DIR}/src/multicore
)

# Add any user requested libraries
target_link_libraries(${target}
        pico_cyw43_arch_lwip_threadsafe_background
        pico_multicore
        pico_rand
        pico_lwip
        hardware_pwm
        hardware_adc
        hardware_i2c
        hardware_watchdog
        hardware_spi
        hardware_uart
        hardware_pio
        hardware_flash
        pico_flash
        pico_lwip_mbedtls
        pico_mbedtls
)

# Set the Wi-Fi country code
target_compile_definitions(${target} PRIVATE CYW43_COUNTRY_PT)

pico_generate_pio_header(${target} ${CMAKE_CURRENT_LIST_DIR}/src/ws2812.pio)

if(slot EQUAL 0)
    devicesdk_place_in_flash(${target} ${DEVICESDK_SLOT_A_OFFSET} ${DEVICESDK_SLOT_SIZE})
else()
    devicesdk_place_in_flash(${target} ${DEVICESDK_SLOT_B_OFFSET} ${DEVICESDK_SLOT_SIZE})
endif()
endfunction()

devicesdk_add_application(devicesdk-client-a 0)
devicesdk_add_application(devicesdk-client-b 1)
devicesdk_add_images(devicesdk-client devicesdk-client-a devicesdk-client-b
    devicesdk-client devicesdk-app.bin)

option(DEVICESDK_BOOT_TESTS "Build the test applications of test/emulator" OFF)
if(DEVICESDK_BOOT_TESTS)
    include(test/emulator/boot_test.cmake)
endif()
