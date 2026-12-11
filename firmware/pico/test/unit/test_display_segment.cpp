#include <gtest/gtest.h>

#include <cmath>
#include <cstddef>
#include <limits>

#include "utils/display_segment.h"

TEST(DisplaySegmentRange, AcceptsNormalRange) {
    EXPECT_TRUE(display_segment_range_valid(0.0, 10, 100));
    EXPECT_TRUE(display_segment_range_valid(90.0, 10, 100));
    EXPECT_TRUE(display_segment_range_valid(99.0, 1, 100));
}

TEST(DisplaySegmentRange, AcceptsEmptySegmentInsideBuffer) {
    EXPECT_TRUE(display_segment_range_valid(0.0, 0, 100));
    EXPECT_TRUE(display_segment_range_valid(100.0, 0, 100));
}

TEST(DisplaySegmentRange, RejectsOffsetPastEnd) {
    EXPECT_FALSE(display_segment_range_valid(101.0, 0, 100));
    EXPECT_FALSE(display_segment_range_valid(100.0, 1, 100));
}

TEST(DisplaySegmentRange, RejectsNegativeOffset) {
    EXPECT_FALSE(display_segment_range_valid(-1.0, 1, 100));
    EXPECT_FALSE(display_segment_range_valid(-1e300, 1, 100));
}

TEST(DisplaySegmentRange, RejectsNonFiniteOffset) {
    EXPECT_FALSE(display_segment_range_valid(std::nan(""), 1, 100));
    EXPECT_FALSE(display_segment_range_valid(
        std::numeric_limits<double>::infinity(), 1, 100));
    EXPECT_FALSE(display_segment_range_valid(
        -std::numeric_limits<double>::infinity(), 1, 100));
}

TEST(DisplaySegmentRange, RejectsHugeOffsetBeforeCast) {
    EXPECT_FALSE(display_segment_range_valid(1e300, 1, 100));
}

TEST(DisplaySegmentRange, RejectsLengthPastBufferEndWithoutOverflow) {
    EXPECT_FALSE(display_segment_range_valid(50.0, 51, 100));
    EXPECT_FALSE(display_segment_range_valid(0.0, std::numeric_limits<size_t>::max(), 100));
}
