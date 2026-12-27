cmake_minimum_required(VERSION 3.16)

# The Pico application (main.cpp, network, settings and updates) as two Linux
# programs, one for each slot. run.py uses them with a real server. Needs
# PICO_SDK_PATH and -DPICO_W_BUILD=<build directory of the pico_w firmware>.

project(devicesdk-pico-host C CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_BUILD_TYPE RelWithDebInfo)

set(PICO ${CMAKE_CURRENT_LIST_DIR}/../..)
set(LWIP $ENV{PICO_SDK_PATH}/lib/lwip)
set(MBEDTLS $ENV{PICO_SDK_PATH}/lib/mbedtls)

file(GLOB LIB_SOURCES
    ${LWIP}/src/core/*.c
    ${LWIP}/src/core/ipv4/*.c
    ${LWIP}/src/netif/ethernet.c
    ${LWIP}/src/apps/altcp_tls/altcp_tls_mbedtls_mem.c
    $ENV{PICO_SDK_PATH}/src/rp2_common/pico_lwip/altcp_tls_mbedtls.c
    ${LWIP}/contrib/ports/unix/port/netif/tapif.c
    ${MBEDTLS}/library/*.c)
add_library(network STATIC ${LIB_SOURCES})
target_include_directories(network PUBLIC
    ${LWIP}/src/include
    ${LWIP}/src/apps/altcp_tls
    ${LWIP}/contrib/ports/unix/port/include
    ${MBEDTLS}/include
    ${PICO})
target_compile_definitions(network PUBLIC
    MBEDTLS_CONFIG_FILE="${PICO}/mbedtls_config.h" MBEDTLS_ALLOW_PRIVATE_ACCESS=)

execute_process(
    COMMAND python3 ${CMAKE_CURRENT_LIST_DIR}/image_offsets.py ${PICO_W_BUILD}
    OUTPUT_FILE ${CMAKE_CURRENT_BINARY_DIR}/image_offsets.h
    COMMAND_ERROR_IS_FATAL ANY)

# The sources of the firmware, without the hardware.
file(READ ${PICO}/CMakeLists.txt FIRMWARE)
string(REGEX MATCH "set\\(DEVICESDK_SOURCES([^)]*)\\)" _ "${FIRMWARE}")
string(REGEX MATCHALL "[^ \t\r\n]+" SOURCES "${CMAKE_MATCH_1}")
list(FILTER SOURCES EXCLUDE REGEX "src/(hal|image_settings|multicore/[a-z0-9_]*|commands/sensor_[a-z]*)[a-z_]*\\.cpp")
list(APPEND SOURCES src/multicore/saved_config.cpp src/commands/sensor_commands.cpp)
list(TRANSFORM SOURCES PREPEND ${PICO}/)
set_source_files_properties(${PICO}/main.cpp PROPERTIES COMPILE_DEFINITIONS "main=firmware_main")

foreach(slot 0 1)
    math(EXPR build "${slot} + 1")
    add_executable(board-${slot} board.cpp ${SOURCES})
    target_link_libraries(board-${slot} network)
    target_include_directories(board-${slot} PRIVATE
        ${CMAKE_CURRENT_LIST_DIR}
        ${CMAKE_CURRENT_BINARY_DIR}
        ${LWIP}/contrib/ports/unix/port/include
        ${PICO}/lib/lwip_ws ${PICO}/lib/picojson ${PICO}/src ${PICO}/src/commands
        ${PICO}/src/utils ${PICO}/src/multicore)
    target_compile_definitions(board-${slot} PRIVATE
        PICO_FLASH_SIZE_BYTES=2097152
        DEVICESDK_SLOT=${slot}
        DEVICESDK_BUILD_SEQ=${build}
        DEVICESDK_BUILD_VERSION="1.1.0+000000000${build}"
        DEVICESDK_DEVICE_TYPE="pico-w")
endforeach()
