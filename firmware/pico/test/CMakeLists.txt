cmake_minimum_required(VERSION 3.13)

project(devicesdk-tests C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Fetch Google Test
include(FetchContent)
FetchContent_Declare(
    googletest
    URL https://github.com/google/googletest/archive/refs/tags/v1.14.0.tar.gz
    URL_HASH SHA256=8ad598c73ad796e0d8280b082cebd82a630d73e73cd3c70057938a6501bba5d7
)
# For Windows: Prevent overriding the parent project's compiler/linker settings
set(gtest_force_shared_crt ON CACHE BOOL "" FORCE)
FetchContent_MakeAvailable(googletest)

enable_testing()

# Source files to test (non-HAL dependencies)
set(TESTABLE_SOURCES
    ../src/backoff.cpp
    ../src/boot_state.cpp
    ../src/ca_bundle.cpp
    ../src/ota_file.cpp
    ../src/settings.cpp
    ../src/portal/dhcp_server.cpp
    ../src/portal/http_request.cpp
    ../../common/config_seed.c
    ../../common/ota_policy.c
    ../../common/sha256.c
    ../src/utils/base64.cpp
    ../src/utils/hex.cpp
    ../src/utils/json_guard.cpp
    ../src/utils/pin_guard.cpp
    ../src/device_capabilities.cpp
    ../lib/lwip_ws/ws_frame.cpp
    ../lib/lwip_ws/mqtt_packet.cpp
    ../src/commands/i2c_command_handler.cpp
    ../src/commands/i2c_configure.cpp
    ../src/commands/i2c_scan.cpp
    ../src/commands/i2c_write.cpp
    ../src/commands/i2c_read.cpp
    ../src/commands/i2c_batch_write.cpp
    ../src/commands/display_update.cpp
    ../src/commands/sensor_commands.cpp
)

# Mock sources
set(MOCK_SOURCES
    mocks/hal_mock.cpp
)

# Test sources
set(TEST_SOURCES
    unit/test_base64.cpp
    unit/test_hex.cpp
    unit/test_json_guard.cpp
    unit/test_pin_guard.cpp
    unit/test_ws_frame.cpp
    unit/test_ws_frame_ring.cpp
    unit/test_device_capabilities.cpp
    unit/test_i2c_configure.cpp
    unit/test_i2c_commands.cpp
    unit/test_display_update.cpp
    unit/test_display_segment.cpp
    unit/test_ws_client.cpp
    unit/test_mqtt_packet.cpp
    unit/test_sensor_commands.cpp
    unit/test_backoff.cpp
    unit/test_boot_state.cpp
    unit/test_failsafe.cpp
    unit/test_gpio_input.cpp
    unit/test_uart_framer.cpp
    unit/test_offline_readings.cpp
    unit/test_local_rules.cpp
    unit/test_pulse_counter.cpp
    unit/test_ca_bundle.cpp
    unit/test_settings.cpp
    unit/test_ota_file.cpp
    unit/test_portal_net.cpp
)

add_executable(run_tests
    ${TESTABLE_SOURCES}
    ${MOCK_SOURCES}
    ${TEST_SOURCES}
)

target_include_directories(run_tests PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/../
    ${CMAKE_CURRENT_SOURCE_DIR}/../src
    ${CMAKE_CURRENT_SOURCE_DIR}/../src/commands
    ${CMAKE_CURRENT_SOURCE_DIR}/../src/utils
    ${CMAKE_CURRENT_SOURCE_DIR}/../lib/picojson
    ${CMAKE_CURRENT_SOURCE_DIR}/../lib/lwip_ws
    ${CMAKE_CURRENT_SOURCE_DIR}/mocks
)

# Define UNIT_TEST to enable mock implementations
target_compile_definitions(run_tests PRIVATE
    UNIT_TEST=1
)

target_link_libraries(run_tests
    gtest_main
    gmock
)

include(GoogleTest)
gtest_discover_tests(run_tests)

# These two try some 100,000 power cuts.
set_source_files_properties(../src/boot_state.cpp unit/test_boot_state.cpp
    PROPERTIES COMPILE_OPTIONS -O2)
