#include <gtest/gtest.h>

#include <string>

extern "C" {
#include "ws_rx_frame.h"
}

TEST(WsRxFrame, AcceptsAFrameOfExactlyTheAdvertisedLimit) {
    const size_t cap = 4608;
    std::string buf(cap + 1, '\0');
    size_t len = 0;

    ASSERT_TRUE(ws_rx_frame_append(buf.data(), cap, &len, buf.data(), cap));
    EXPECT_EQ(len, cap);
    // The caller terminates at [len]; that index must stay inside the buffer.
    buf[len] = '\0';
    EXPECT_EQ(buf[cap], '\0');
}

TEST(WsRxFrame, RejectsOneByteOverTheLimit) {
    const size_t cap = 4608;
    std::string chunk(cap + 1, 'x');
    std::string buf(cap + 1, '\0');
    size_t len = 0;

    // Fill to the limit, then one more byte must be refused.
    ASSERT_TRUE(ws_rx_frame_append(buf.data(), cap, &len, chunk.data(), cap));
    EXPECT_FALSE(ws_rx_frame_append(buf.data(), cap, &len, chunk.data(), 1));
    EXPECT_EQ(len, cap);
}

TEST(WsRxFrame, ReassemblesChunksInOrder) {
    const size_t cap = 64;
    char buf[cap + 1] = {0};
    size_t len = 0;
    const char *chunks[] = {"{\"type\":", "\"ping\"", "}"};

    for (const char *chunk : chunks) {
        ASSERT_TRUE(ws_rx_frame_append(buf, cap, &len, chunk, std::string(chunk).size()));
    }
    buf[len] = '\0';
    EXPECT_STREQ(buf, "{\"type\":\"ping\"}");
    EXPECT_EQ(len, std::string("{\"type\":\"ping\"}").size());
}

TEST(WsRxFrame, RefusesWhenAccumulatorIsCorrupt) {
    char buf[8] = {0};
    size_t len = 9;  // impossible: > cap
    EXPECT_FALSE(ws_rx_frame_append(buf, 7, &len, "x", 1));
}

TEST(WsRxFrame, NullInputsAreRejected) {
    char buf[8] = {0};
    size_t len = 0;
    EXPECT_FALSE(ws_rx_frame_append(nullptr, 7, &len, "x", 1));
    EXPECT_FALSE(ws_rx_frame_append(buf, 7, nullptr, "x", 1));
    EXPECT_FALSE(ws_rx_frame_append(buf, 7, &len, nullptr, 1));
}
