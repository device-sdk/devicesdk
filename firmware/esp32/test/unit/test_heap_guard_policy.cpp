#include <gtest/gtest.h>

extern "C" {
#include "heap_guard_policy.h"
}

namespace {
devicesdk_heap_guard_input_t base_input(void) {
    devicesdk_heap_guard_input_t in = {};
    in.stage = DEVICESDK_HEAP_STAGE_TLS_CONNECT;
    in.free_heap = 45000;
    in.largest = 29000;
    in.min_free = 32000;
    in.min_largest = 28000;
    in.ota_min_largest = 18432;
    in.tls_free_margin = 10000;
    in.max_reduced_failures = 3;
    in.reduced_failures = 0;
    in.heap_low_count = 0;
    in.max_low_restarts = 3;
    return in;
}
}  // namespace

TEST(HeapGuardPolicy, NormalThresholdsPass) {
    auto in = base_input();
    EXPECT_EQ(devicesdk_heap_guard_decide(&in), DEVICESDK_HEAP_OK);
}

TEST(HeapGuardPolicy, OtaDownloadUsesOtaThreshold) {
    auto in = base_input();
    in.largest = 19000;
    EXPECT_EQ(devicesdk_heap_guard_decide(&in), DEVICESDK_HEAP_ALLOW_REDUCED);
    in.stage = DEVICESDK_HEAP_STAGE_OTA_DOWNLOAD;
    EXPECT_EQ(devicesdk_heap_guard_decide(&in), DEVICESDK_HEAP_OK);
    in.free_heap = 31000;
    EXPECT_EQ(devicesdk_heap_guard_decide(&in), DEVICESDK_HEAP_RESTART);
}

TEST(HeapGuardPolicy, FragmentedTlsAllowsReducedThresholdThenRestarts) {
    auto in = base_input();
    in.largest = 18432;
    in.free_heap = 42000;
    for (uint32_t failures = 0; failures < 3; failures++) {
        in.reduced_failures = failures;
        EXPECT_EQ(devicesdk_heap_guard_decide(&in), DEVICESDK_HEAP_ALLOW_REDUCED)
            << "failure count " << failures;
    }
    in.reduced_failures = 3;
    EXPECT_EQ(devicesdk_heap_guard_decide(&in), DEVICESDK_HEAP_RESTART);
}

TEST(HeapGuardPolicy, ReducedPathRequiresFreeMarginAndOtaLargest) {
    auto in = base_input();
    in.largest = 18000;
    EXPECT_EQ(devicesdk_heap_guard_decide(&in), DEVICESDK_HEAP_RESTART);
    in = base_input();
    in.largest = 18432;
    in.free_heap = 41999;
    EXPECT_EQ(devicesdk_heap_guard_decide(&in), DEVICESDK_HEAP_RESTART);
    in.free_heap = 42000;
    EXPECT_EQ(devicesdk_heap_guard_decide(&in), DEVICESDK_HEAP_ALLOW_REDUCED);
}

TEST(HeapGuardPolicy, HeapLowCounterBoundsRestartCycle) {
    auto in = base_input();
    in.largest = 10000;
    in.free_heap = 20000;
    for (uint32_t low = 0; low < 3; low++) {
        in.heap_low_count = low;
        EXPECT_EQ(devicesdk_heap_guard_decide(&in), DEVICESDK_HEAP_RESTART)
            << "heap_low " << low;
    }
    in.heap_low_count = 3;
    EXPECT_EQ(devicesdk_heap_guard_decide(&in), DEVICESDK_HEAP_DEGRADED);
}

TEST(HeapGuardPolicy, ZeroReducedRetriesDisablesFallback) {
    auto in = base_input();
    in.largest = 20000;
    in.max_reduced_failures = 0;
    EXPECT_EQ(devicesdk_heap_guard_decide(&in), DEVICESDK_HEAP_RESTART);
}
