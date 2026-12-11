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

enable_testing()

# Source files to test
set(TESTABLE_SOURCES
    ../main/backoff.c
    ../main/base64.c
    ../main/worker_task.c
    ../main/websocket_handler.c
    ../main/device_capabilities.c
    ../main/shared_buffers.c
    ../main/sensor_utils.c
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
    unit/test_websocket_handler.cpp
    unit/test_device_capabilities.cpp
    unit/test_display_segment.cpp
    unit/test_ws_frame_tail.cpp
    unit/test_sensor_utils.cpp
)

add_executable(run_tests
    ${TESTABLE_SOURCES}
    ${MOCK_SOURCES}
    ${TEST_SOURCES}
)

target_include_directories(run_tests PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/../main
    ${CMAKE_CURRENT_SOURCE_DIR}/mocks
    ${cjson_SOURCE_DIR}
)

# Define UNIT_TEST to enable mock implementations
target_compile_definitions(run_tests PRIVATE
    UNIT_TEST=1
)

target_link_libraries(run_tests
    gtest_main
    gmock
    cjson
)

include(GoogleTest)
gtest_discover_tests(run_tests)
