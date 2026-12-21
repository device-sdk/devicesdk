#include <gtest/gtest.h>

extern "C" {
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
