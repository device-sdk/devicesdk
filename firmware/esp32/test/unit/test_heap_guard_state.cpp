#include <gtest/gtest.h>

extern "C" {
#include "heap_guard_policy.h"
#include "heap_guard_state.h"
}

#include <map>
#include <string>

namespace {
struct FakeNvs {
    std::map<std::string, uint8_t> values;
    int sets = 0;
};

uint8_t fake_get(void *ctx, const char *key) {
    auto *nvs = static_cast<FakeNvs *>(ctx);
    auto it = nvs->values.find(key);
    return it == nvs->values.end() ? 0 : it->second;
}

void fake_set(void *ctx, const char *key, uint8_t value) {
    auto *nvs = static_cast<FakeNvs *>(ctx);
    nvs->sets++;
    nvs->values[key] = value;
}

devicesdk_heap_counters_t ops_for(FakeNvs *nvs) {
    devicesdk_heap_counters_t ops = {};
    ops.ctx = nvs;
    ops.get = fake_get;
    ops.set = fake_set;
    return ops;
}
}  // namespace

TEST(HeapGuardState, CounterIncrementIsSaturating) {
    FakeNvs nvs;
    const auto ops = ops_for(&nvs);
    EXPECT_EQ(devicesdk_heap_counter_get(&ops, "heap_frag"), 0);
    EXPECT_EQ(devicesdk_heap_counter_inc(&ops, "heap_frag"), 1);
    EXPECT_EQ(devicesdk_heap_counter_inc(&ops, "heap_frag"), 2);
    nvs.values["heap_frag"] = 255;
    EXPECT_EQ(devicesdk_heap_counter_inc(&ops, "heap_frag"), 255);
    EXPECT_EQ(nvs.values["heap_frag"], 255);
}

TEST(HeapGuardState, ResetClearsHeapLowAndFrag) {
    FakeNvs nvs;
    nvs.values["heap_low"] = 3;
    nvs.values["heap_frag"] = 2;
    const auto ops = ops_for(&nvs);
    devicesdk_heap_counters_reset(&ops);
    EXPECT_EQ(devicesdk_heap_counter_get(&ops, "heap_low"), 0);
    EXPECT_EQ(devicesdk_heap_counter_get(&ops, "heap_frag"), 0);
    EXPECT_EQ(nvs.sets, 2);
}

TEST(HeapGuardState, ReducedFailureGlueOnlyCountsActiveAttemptOnce) {
    FakeNvs nvs;
    const auto ops = ops_for(&nvs);
    volatile bool reduced = false;
    uint8_t count = 99;
    EXPECT_FALSE(devicesdk_heap_record_reduced_failure(&ops, &reduced, &count));
    EXPECT_EQ(devicesdk_heap_counter_get(&ops, "heap_frag"), 0);

    reduced = true;
    EXPECT_TRUE(devicesdk_heap_record_reduced_failure(&ops, &reduced, &count));
    EXPECT_FALSE(reduced);
    EXPECT_EQ(count, 1);
    EXPECT_EQ(devicesdk_heap_counter_get(&ops, "heap_frag"), 1);
    // A second link-down event for the same attempt must not double count.
    EXPECT_FALSE(devicesdk_heap_record_reduced_failure(&ops, &reduced, &count));
    EXPECT_EQ(devicesdk_heap_counter_get(&ops, "heap_frag"), 1);

    reduced = true;
    EXPECT_TRUE(devicesdk_heap_record_reduced_failure(&ops, &reduced, &count));
    EXPECT_EQ(count, 2);
    EXPECT_EQ(devicesdk_heap_counter_get(&ops, "heap_frag"), 2);
}

namespace {
devicesdk_heap_guard_input_t guard_input(const FakeNvs &nvs, uint32_t free_heap,
                                         uint32_t largest) {
    devicesdk_heap_guard_input_t in = {};
    in.stage = DEVICESDK_HEAP_STAGE_TLS_CONNECT;
    in.free_heap = free_heap;
    in.largest = largest;
    in.min_free = 32000;
    in.min_largest = 28000;
    in.ota_min_largest = 18432;
    in.tls_free_margin = 10000;
    in.max_reduced_failures = 3;
    auto it_frag = nvs.values.find("heap_frag");
    in.reduced_failures = it_frag == nvs.values.end() ? 0 : it_frag->second;
    auto it_low = nvs.values.find("heap_low");
    in.heap_low_count = it_low == nvs.values.end() ? 0 : it_low->second;
    in.max_low_restarts = 3;
    return in;
}

devicesdk_heap_decision_t decide(const FakeNvs &nvs, uint32_t free_heap,
                                 uint32_t largest) {
    const auto in = guard_input(nvs, free_heap, largest);
    return devicesdk_heap_guard_decide(&in);
}
}  // namespace

TEST(HeapGuardState, AutoReconnectRetriesReenterGuardAndRestartAfterThree) {
    FakeNvs nvs;
    const auto ops = ops_for(&nvs);
    constexpr uint32_t kFree = 43000;
    constexpr uint32_t kFrag = 21504;

    volatile bool guard_done_on_start = false;
    // ws_client_start() admits attempt 1 with the reduced threshold.
    EXPECT_EQ(decide(nvs, kFree, kFrag), DEVICESDK_HEAP_ALLOW_REDUCED);
    devicesdk_ws_retry_guard_mark_start(&guard_done_on_start);
    // First BEFORE_CONNECT belongs to that same attempt: no duplicate guard.
    EXPECT_FALSE(devicesdk_ws_retry_guard_should_guard(&guard_done_on_start));
    volatile bool reduced = true;
    uint8_t count = 0;
    EXPECT_TRUE(devicesdk_heap_record_reduced_failure(&ops, &reduced, &count));
    EXPECT_EQ(count, 1);

    // Automatic retries must consume the guard again. Attempts 2 and 3 are
    // reduced; the next BEFORE_CONNECT sees heap_frag=3 and returns RESTART.
    int retry_guards = 0;
    devicesdk_heap_decision_t decision = DEVICESDK_HEAP_ALLOW_REDUCED;
    while (decision == DEVICESDK_HEAP_ALLOW_REDUCED) {
        ASSERT_TRUE(devicesdk_ws_retry_guard_should_guard(&guard_done_on_start));
        retry_guards++;
        decision = decide(nvs, kFree, kFrag);
        if (decision == DEVICESDK_HEAP_ALLOW_REDUCED) {
            reduced = true;
            EXPECT_TRUE(devicesdk_heap_record_reduced_failure(&ops, &reduced, &count));
        }
    }
    EXPECT_EQ(retry_guards, 3);
    EXPECT_EQ(decision, DEVICESDK_HEAP_RESTART);
    EXPECT_EQ(count, 3);
    EXPECT_EQ(fake_get(&nvs, "heap_frag"), 3);
    EXPECT_EQ(devicesdk_heap_counter_inc(&ops, "heap_low"), 1);

    // Recovery boot: heap is defragmented, server still down. Guard is OK on
    // every retry and does not restart again or touch the counters.
    constexpr uint32_t kOkFree = 40644;
    constexpr uint32_t kOkLargest = 38912;
    EXPECT_EQ(decide(nvs, kOkFree, kOkLargest), DEVICESDK_HEAP_OK);
    devicesdk_ws_retry_guard_mark_start(&guard_done_on_start);
    EXPECT_FALSE(devicesdk_ws_retry_guard_should_guard(&guard_done_on_start));
    reduced = false;
    EXPECT_FALSE(devicesdk_heap_record_reduced_failure(&ops, &reduced, &count));
    for (int i = 0; i < 5; i++) {
        ASSERT_TRUE(devicesdk_ws_retry_guard_should_guard(&guard_done_on_start));
        EXPECT_EQ(decide(nvs, kOkFree, kOkLargest), DEVICESDK_HEAP_OK);
        EXPECT_FALSE(devicesdk_heap_record_reduced_failure(&ops, &reduced, &count));
    }
    EXPECT_EQ(fake_get(&nvs, "heap_low"), 1);
    EXPECT_EQ(fake_get(&nvs, "heap_frag"), 3);

    // A successful connection resets both counters to zero, so the next
    // fragmented attempt starts again at reduced_try=1/3.
    devicesdk_heap_counters_reset(&ops);
    EXPECT_EQ(fake_get(&nvs, "heap_low"), 0);
    EXPECT_EQ(fake_get(&nvs, "heap_frag"), 0);
    EXPECT_EQ(decide(nvs, kFree, kFrag), DEVICESDK_HEAP_ALLOW_REDUCED);
}

TEST(HeapGuardState, CancelledStartGuardsTheNextBeforeConnect) {
    volatile bool guard_done_on_start = false;
    // A failed/duplicate start cancels the handoff; the next BEFORE_CONNECT
    // is a real attempt and must be guarded.
    devicesdk_ws_retry_guard_cancel_start(&guard_done_on_start);
    EXPECT_TRUE(devicesdk_ws_retry_guard_should_guard(&guard_done_on_start));
    EXPECT_TRUE(devicesdk_ws_retry_guard_should_guard(&guard_done_on_start));
}

TEST(HeapGuardState, NonReducedAttemptFragmentsBetweenRetries) {
    FakeNvs nvs;
    const auto ops = ops_for(&nvs);
    volatile bool guard_done_on_start = false;
    volatile bool reduced = false;
    uint8_t count = 0;

    // Attempt 1 was admitted with the normal threshold.
    EXPECT_EQ(decide(nvs, 45000, 38912), DEVICESDK_HEAP_OK);
    devicesdk_ws_retry_guard_mark_start(&guard_done_on_start);
    EXPECT_FALSE(devicesdk_ws_retry_guard_should_guard(&guard_done_on_start));
    EXPECT_FALSE(devicesdk_heap_record_reduced_failure(&ops, &reduced, &count));
    EXPECT_EQ(fake_get(&nvs, "heap_frag"), 0);

    // While the server is down the heap fragments; the next BEFORE_CONNECT
    // must re-enter the guard and admit the reduced path.
    ASSERT_TRUE(devicesdk_ws_retry_guard_should_guard(&guard_done_on_start));
    EXPECT_EQ(decide(nvs, 46000, 21504), DEVICESDK_HEAP_ALLOW_REDUCED);
    reduced = true;
    EXPECT_TRUE(devicesdk_heap_record_reduced_failure(&ops, &reduced, &count));
    EXPECT_EQ(count, 1);

    devicesdk_heap_decision_t decision = DEVICESDK_HEAP_ALLOW_REDUCED;
    while (decision == DEVICESDK_HEAP_ALLOW_REDUCED) {
        ASSERT_TRUE(devicesdk_ws_retry_guard_should_guard(&guard_done_on_start));
        decision = decide(nvs, 46000, 21504);
        if (decision == DEVICESDK_HEAP_ALLOW_REDUCED) {
            reduced = true;
            EXPECT_TRUE(devicesdk_heap_record_reduced_failure(&ops, &reduced, &count));
        }
    }
    EXPECT_EQ(decision, DEVICESDK_HEAP_RESTART);
    EXPECT_EQ(fake_get(&nvs, "heap_frag"), 3);
}

TEST(HeapGuardState, HeapLowBudgetKeepsDegradedRetriesBounded) {
    FakeNvs nvs;
    const auto ops = ops_for(&nvs);
    nvs.values["heap_frag"] = 3;
    nvs.values["heap_low"] = 3;
    volatile bool guard_done_on_start = false;
    for (int i = 0; i < 5; i++) {
        ASSERT_TRUE(devicesdk_ws_retry_guard_should_guard(&guard_done_on_start));
        EXPECT_EQ(decide(nvs, 43000, 21504), DEVICESDK_HEAP_DEGRADED);
    }
    EXPECT_EQ(fake_get(&nvs, "heap_low"), 3);
    EXPECT_EQ(fake_get(&nvs, "heap_frag"), 3);
}
