# The following lines of boilerplate have to be in your project's
# CMakeLists in this exact order for cmake to work correctly
cmake_minimum_required(VERSION 3.16)

# Firmware version reported in esp_app_desc_t (and therefore in the
# device_connected handshake): MAJOR.MINOR.PATCH+SSSSSSSSSS. PROJECT_VER must
# be set before project() or ESP-IDF falls back to git describe.
file(READ "${CMAKE_CURRENT_LIST_DIR}/package.json" DEVICESDK_PACKAGE_JSON)
if(DEVICESDK_PACKAGE_JSON MATCHES "\"version\"[ \t\r\n]*:[ \t\r\n]*\"([^\"]+)\"")
    set(DEVICESDK_PACKAGE_VERSION "${CMAKE_MATCH_1}")
else()
    message(FATAL_ERROR "Could not extract the firmware version from package.json")
endif()

# build_seq is a monotonic release counter (plans/017 D3), not a date and not
# the IDF otadata counter. CI rejects a value that did not advance past the
# last firmware-esp32@v* tag.
file(READ "${CMAKE_CURRENT_LIST_DIR}/../BUILD_SEQ" DEVICESDK_BUILD_SEQ_RAW)
string(STRIP "${DEVICESDK_BUILD_SEQ_RAW}" DEVICESDK_BUILD_SEQ)
if(NOT DEVICESDK_BUILD_SEQ MATCHES "^[0-9]+$")
    message(FATAL_ERROR "firmware/BUILD_SEQ must contain only decimal digits")
endif()
if(DEVICESDK_BUILD_SEQ GREATER 4294967295)
    message(FATAL_ERROR "firmware/BUILD_SEQ exceeds uint32")
endif()
set(DEVICESDK_BUILD_SEQ_PADDED "${DEVICESDK_BUILD_SEQ}")
while(TRUE)
    string(LENGTH "${DEVICESDK_BUILD_SEQ_PADDED}" _seq_len)
    if(_seq_len GREATER_EQUAL 10)
        break()
    endif()
    set(DEVICESDK_BUILD_SEQ_PADDED "0${DEVICESDK_BUILD_SEQ_PADDED}")
endwhile()
string(LENGTH "${DEVICESDK_BUILD_SEQ_PADDED}" _seq_padded_len)
if(NOT _seq_padded_len EQUAL 10)
    message(FATAL_ERROR "build_seq does not fit ten digits")
endif()

# Only plain release versions get the +build_seq suffix. A pre-release
# (0.3.3-rc.1) keeps its package version: the canonical parser deliberately
# rejects versions with both a pre-release and a build suffix.
if(DEVICESDK_PACKAGE_VERSION MATCHES "^[0-9]+\\.[0-9]+\\.[0-9]+$")
    set(PROJECT_VER "${DEVICESDK_PACKAGE_VERSION}+${DEVICESDK_BUILD_SEQ_PADDED}")
else()
    set(PROJECT_VER "${DEVICESDK_PACKAGE_VERSION}")
    message(WARNING
        "Pre-release firmware version '${PROJECT_VER}' has no build_seq suffix")
endif()
string(LENGTH "${PROJECT_VER}" _version_len)
if(_version_len GREATER 31)
    message(FATAL_ERROR
        "Firmware version '${PROJECT_VER}' is longer than the 31 bytes esp_app_desc_t allows")
endif()
message(STATUS "DeviceSDK firmware version: ${PROJECT_VER}")

include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(devicesdk-client)
