cmake_minimum_required(VERSION 3.13)

project(devicesdk-esp32-tests CXX C)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)

# Fetch Google Test
include(FetchContent)
FetchContent_Declare(
    googletest
    URL https://github.com/google/googletest/archive/refs/tags/v1.14.0.tar.gz
    URL_HASH SHA256=8ad598c73ad796e0d8280b082cebd82a630d73e73cd3c70057938a6501bba5d7
    DOWNLOAD_EXTRACT_TIMESTAMP TRUE
)
set(gtest_force_shared_crt ON CACHE BOOL "" FORCE)
FetchContent_MakeAvailable(googletest)

# Fetch cJSON (needed for websocket_handler.c)
FetchContent_Declare(
    cjson
    URL https://github.com/DaveGamble/cJSON/archive/refs/tags/v1.7.18.tar.gz
    URL_HASH SHA256=3aa806844a03442c00769b83e99970be70fbef03735ff898f4811dd03b9f5ee5
    DOWNLOAD_EXTRACT_TIMESTAMP TRUE
)
FetchContent_MakeAvailable(cjson)

# Host-side mbedTLS so the shared signature vectors are verified with the same
# library the firmware uses (the IDF build links its own copy).
set(ENABLE_PROGRAMS OFF CACHE BOOL "" FORCE)
set(ENABLE_TESTING OFF CACHE BOOL "" FORCE)
FetchContent_Declare(
    mbedtls
    URL https://github.com/Mbed-TLS/mbedtls/releases/download/mbedtls-3.6.2/mbedtls-3.6.2.tar.bz2
    DOWNLOAD_EXTRACT_TIMESTAMP TRUE
)
FetchContent_MakeAvailable(mbedtls)

# GCC 15 adds -Wunterminated-string-initialization, which mbedTLS 3.6.2 trips
# under its own -Werror. Downgrade it only for third-party FetchContent targets,
# never for the DeviceSDK test targets. Older compilers do not know the warning
# option, so probe support first.
include(CheckCCompilerFlag)
check_c_compiler_flag(
    "-Wno-error=unterminated-string-initialization"
    HAVE_NO_ERROR_UNTERMINATED_STRING_C
)
include(CheckCXXCompilerFlag)
check_cxx_compiler_flag(
    "-Wno-error=unterminated-string-initialization"
    HAVE_NO_ERROR_UNTERMINATED_STRING_CXX
)
if(HAVE_NO_ERROR_UNTERMINATED_STRING_C AND HAVE_NO_ERROR_UNTERMINATED_STRING_CXX)
    foreach(third_party_target
        mbedtls mbedx509 mbedcrypto
        cjson
        gtest gmock gtest_main gmock_main
    )
        if(TARGET ${third_party_target})
            target_compile_options(${third_party_target} PRIVATE
                "-Wno-error=unterminated-string-initialization")
        endif()
    endforeach()
endif()

enable_testing()

# Source files to test
set(TESTABLE_SOURCES
    ../main/backoff.c
    ../main/base64.c
    ../main/worker_task.c
    ../main/input_watch.c
    ../main/rule_engine.c
    ../main/uart_listen.c
    ../main/offline_store.c
    ../main/websocket_handler.c
    ../main/device_capabilities.c
    ../main/shared_buffers.c
    ../main/sensor_utils.c
    ../main/ws_rx_state.c
    ../main/ws_reconnect.c
    ../main/boot_reason.c
    ../main/build_seq.c
    ../main/trust_store.c
    ../../common/sha256.c
    ../main/ota_canonical.c
    ../../common/config_seed.c
    ../main/config_store.c
    ../main/heap_guard_policy.c
    ../main/heap_guard_state.c
    ../../common/portal_form.c
    ../../common/portal_page.c
    ../../common/ota_manifest.c
    ../../common/ota_policy.c
)

# Mock sources
set(MOCK_SOURCES
    mocks/hal_mock.c
)

# Test sources (C++ for gtest)
set(TEST_SOURCES
    unit/test_backoff.cpp
    unit/test_base64.cpp
    unit/test_worker_commands.cpp
    unit/test_failsafe.cpp
    unit/test_gpio_input.cpp
    unit/test_uart_framer.cpp
    unit/test_offline_readings.cpp
    unit/test_local_rules.cpp
    unit/test_pulse_counter.cpp
    unit/test_websocket_handler.cpp
    unit/test_device_capabilities.cpp
    unit/test_display_segment.cpp
    unit/test_ws_frame_tail.cpp
    unit/test_ws_rx_frame.cpp
    unit/test_ws_rx_state.cpp
    unit/test_ws_json_guard.cpp
    unit/test_ws_rate_limit.cpp
    unit/test_ws_reconnect.cpp
    unit/test_boot_reason.cpp
    unit/test_sensor_utils.cpp
    unit/test_build_seq.cpp
    unit/test_trust_store.cpp
    unit/test_ota_canonical.cpp
    unit/test_tls_certs.cpp
    unit/test_config_seed.cpp
    unit/test_config_store.cpp
    unit/test_heap_guard_policy.cpp
    unit/test_heap_guard_state.cpp
    unit/test_portal_form.cpp
)

function(add_devicesdk_test_target target_name)
    add_executable(${target_name}
        ${TESTABLE_SOURCES}
        ${MOCK_SOURCES}
        ${TEST_SOURCES}
    )

    target_include_directories(${target_name} PRIVATE
        ${CMAKE_CURRENT_SOURCE_DIR}/../main
        ${CMAKE_CURRENT_SOURCE_DIR}/../../common
        ${CMAKE_CURRENT_SOURCE_DIR}/mocks
        ${cjson_SOURCE_DIR}
        ${mbedtls_SOURCE_DIR}/include
    )

    # Define UNIT_TEST to enable mock implementations. The second target also
    # enables the addressable-LED branch so the capability table, handshake and
    # command dispatch are exercised with CONFIG_DEVICESDK_LED_IS_ADDRESSABLE.
    target_compile_definitions(${target_name} PRIVATE
        UNIT_TEST=1
        DEVICESDK_HOST_MBEDTLS=1
        DEVICESDK_OTA_VECTORS="${CMAKE_CURRENT_SOURCE_DIR}/vectors/ota_signing_vectors.json"
        DEVICESDK_TLS_VECTOR_DIR="${CMAKE_CURRENT_SOURCE_DIR}/vectors/tls"
        ${ARGN}
    )

    target_link_libraries(${target_name}
        gtest_main
        gmock
        cjson
        mbedtls
        mbedx509
        mbedcrypto
    )
endfunction()

add_devicesdk_test_target(run_tests)
add_devicesdk_test_target(run_tests_addressable CONFIG_DEVICESDK_LED_IS_ADDRESSABLE=1)

include(GoogleTest)
gtest_discover_tests(run_tests)
gtest_discover_tests(run_tests_addressable)
