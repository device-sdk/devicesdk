#pragma once

#include <cstddef>

/*
 * Check a display segment against the framebuffer bounds before any cast.
 *
 * The segment offset arrives as a JSON double, so huge, negative, NaN and
 * infinite values must be rejected before converting to size_t (the cast is
 * undefined for NaN/out-of-range values and can wrap on 32-bit targets).
 * The length check is written as `length <= fb_size - offset` so it cannot
 * overflow.
 */
inline bool display_segment_range_valid(double offset, size_t length, size_t fb_size) {
    // NaN-safe comparisons: every comparison with NaN is false.
    if (!(offset >= 0.0) || !(offset <= static_cast<double>(fb_size))) {
        return false;
    }
    size_t off = static_cast<size_t>(offset);
    return length <= fb_size - off;
}
