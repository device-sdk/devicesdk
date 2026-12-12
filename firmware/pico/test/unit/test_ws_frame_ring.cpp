#include <gtest/gtest.h>

#include <cstring>
#include <string>

#include "ws_frame_ring.h"

// One ring instance for the whole suite: four slots cost ~18 KB, too big for a
// test stack frame.
static WsFrameRing<4> ring;

class WsFrameRingTest : public ::testing::Test {
protected:
    void SetUp() override { ring.clear(); }
};

TEST_F(WsFrameRingTest, PushesAndPopsSeveralFramesInOrder) {
    for (int i = 0; i < 3; i++) {
        std::string payload = "{\"type\":\"cmd" + std::to_string(i) + "\"}";
        ASSERT_TRUE(ring.push(WS_OPCODE_TEXT, true, payload.data(), payload.size()));
    }

    for (int i = 0; i < 3; i++) {
        ws_frame_t frame;
        ASSERT_TRUE(ring.peek(&frame));
        std::string expected = "{\"type\":\"cmd" + std::to_string(i) + "\"}";
        EXPECT_EQ(frame.len, expected.size());
        EXPECT_EQ(std::string(frame.data, frame.len), expected);
        EXPECT_EQ(frame.opcode, WS_OPCODE_TEXT);
        EXPECT_TRUE(frame.fin);
        ring.pop();
    }

    ws_frame_t empty;
    EXPECT_FALSE(ring.peek(&empty));
    EXPECT_FALSE(ring.take_overflow());
}

TEST_F(WsFrameRingTest, AcceptsThreeBackToBackFramesFromOneSegment) {
    // Regression: capacity used to be 1, so two commands in the same TCP
    // segment/TLS record overflowed and closed the connection.
    const char a[] = "{\"id\":\"a\"}";
    const char b[] = "{\"id\":\"b\"}";
    const char c[] = "{\"id\":\"c\"}";
    EXPECT_TRUE(ring.push(WS_OPCODE_TEXT, true, a, strlen(a)));
    EXPECT_TRUE(ring.push(WS_OPCODE_TEXT, true, b, strlen(b)));
    EXPECT_TRUE(ring.push(WS_OPCODE_TEXT, true, c, strlen(c)));
    EXPECT_FALSE(ring.take_overflow());
}

TEST_F(WsFrameRingTest, ReportsOverflowWhenAllUsableSlotsAreFull) {
    const char payload[] = "{}";
    for (int i = 0; i < 3; i++) {
        ASSERT_TRUE(ring.push(WS_OPCODE_TEXT, true, payload, strlen(payload)));
    }
    EXPECT_FALSE(ring.push(WS_OPCODE_TEXT, true, payload, strlen(payload)));
    EXPECT_TRUE(ring.take_overflow());
    // The flag is consume-once.
    EXPECT_FALSE(ring.take_overflow());

    // Popping one slot makes room again.
    ws_frame_t frame;
    ASSERT_TRUE(ring.peek(&frame));
    ring.pop();
    EXPECT_TRUE(ring.push(WS_OPCODE_TEXT, true, payload, strlen(payload)));
}

TEST_F(WsFrameRingTest, PreservesFragmentMetadata) {
    const char part[] = "{\"type\":";
    ASSERT_TRUE(ring.push(WS_OPCODE_TEXT, false, part, strlen(part)));
    ASSERT_TRUE(ring.push(WS_OPCODE_CONTINUATION, true, "1}", 2));

    ws_frame_t first;
    ASSERT_TRUE(ring.peek(&first));
    EXPECT_FALSE(first.fin);
    EXPECT_EQ(first.opcode, WS_OPCODE_TEXT);
    ring.pop();

    ws_frame_t second;
    ASSERT_TRUE(ring.peek(&second));
    EXPECT_TRUE(second.fin);
    EXPECT_EQ(second.opcode, WS_OPCODE_CONTINUATION);
    EXPECT_EQ(std::string(second.data, second.len), "1}");
    ring.pop();
}

TEST_F(WsFrameRingTest, ClearDropsBufferedFramesAndOverflowFlag) {
    const char payload[] = "{}";
    ASSERT_TRUE(ring.push(WS_OPCODE_TEXT, true, payload, strlen(payload)));
    ring.clear();
    ws_frame_t frame;
    EXPECT_FALSE(ring.peek(&frame));
    EXPECT_FALSE(ring.take_overflow());
}

TEST_F(WsFrameRingTest, RejectsFrameAboveMessageBound) {
    // Cannot allocate a 4609-byte frame on the test stack; the bound check
    // happens before any copy, so a bogus length pointer is enough.
    EXPECT_FALSE(ring.push(WS_OPCODE_TEXT, true, "", WS_MAX_MESSAGE_BYTES + 1));
    EXPECT_TRUE(ring.take_overflow());
}
