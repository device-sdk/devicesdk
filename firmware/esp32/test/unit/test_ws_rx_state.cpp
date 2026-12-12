#include <gtest/gtest.h>

#include <algorithm>
#include <string>

extern "C" {
#include "ws_rx_state.h"
}

namespace {
constexpr size_t kCap = 64;

struct Fixture {
    char buf[kCap + 1] = {0};
    ws_rx_state_t st;

    Fixture() { ws_rx_state_init(&st, buf, kCap); }

    ws_rx_event_t feed(const std::string &data, size_t offset, size_t total,
                       uint8_t opcode = WS_RX_OPCODE_TEXT, bool fin = true) {
        ws_rx_chunk_t chunk = {data.data(), data.size(), offset, total, opcode, fin};
        return ws_rx_state_feed(&st, &chunk);
    }
};

std::string json_of_size(size_t size, const std::string &id = "abc") {
    std::string head = "{\"type\":\"get_temperature\",\"payload\":{\"pad\":\"";
    std::string tail = "\"},\"id\":\"" + id + "\"}";
    size_t pad = size - head.size() - tail.size();
    return head + std::string(pad, 'A') + tail;
}
}  // namespace

TEST(WsRxState, SingleCompleteTextFrame) {
    Fixture f;
    const std::string msg = "{\"type\":\"ping\"}";
    EXPECT_EQ(f.feed(msg, 0, msg.size()), WS_RX_MESSAGE);
    EXPECT_EQ(f.st.len, msg.size());
    EXPECT_STREQ(f.buf, msg.c_str());
}

TEST(WsRxState, ChunkedSingleFrame) {
    Fixture f;
    const std::string msg = "{\"type\":\"get_temperature\"}";
    EXPECT_EQ(f.feed(msg.substr(0, 8), 0, msg.size()), WS_RX_NONE);
    EXPECT_EQ(f.feed(msg.substr(8, 8), 8, msg.size()), WS_RX_NONE);
    EXPECT_EQ(f.feed(msg.substr(16), 16, msg.size()), WS_RX_MESSAGE);
    EXPECT_STREQ(f.buf, msg.c_str());
}

TEST(WsRxState, ContinuationFramesWithoutFinDoNotDispatch) {
    Fixture f;
    EXPECT_EQ(f.feed("{\"type\":", 0, 8, WS_RX_OPCODE_TEXT, false), WS_RX_NONE);
    EXPECT_EQ(f.feed("\"get_temp", 0, 9, WS_RX_OPCODE_CONTINUATION, false), WS_RX_NONE);
    EXPECT_EQ(f.feed("erature\"}", 0, 9, WS_RX_OPCODE_CONTINUATION, true), WS_RX_MESSAGE);
    EXPECT_STREQ(f.buf, "{\"type\":\"get_temperature\"}");
}

TEST(WsRxState, EmptyFinalContinuationFinishesTheMessage) {
    Fixture f;
    EXPECT_EQ(f.feed("{\"type\":\"ping\"", 0, 13, WS_RX_OPCODE_TEXT, false), WS_RX_NONE);
    // FIN-only empty continuation, as some peers send for an empty last frame.
    EXPECT_EQ(f.feed("", 0, 0, WS_RX_OPCODE_CONTINUATION, true), WS_RX_MESSAGE);
    EXPECT_STREQ(f.buf, "{\"type\":\"ping\"");
}

TEST(WsRxState, ControlFramesAreIgnoredMidMessage) {
    Fixture f;
    EXPECT_EQ(f.feed("{\"type\":\"pi", 0, 11, WS_RX_OPCODE_TEXT, false), WS_RX_NONE);
    EXPECT_EQ(f.feed("\x89\x00", 0, 2, 0x9, true), WS_RX_NONE);   // PING
    EXPECT_EQ(f.feed("\x8a\x00", 0, 2, 0xa, true), WS_RX_NONE);   // PONG
    EXPECT_EQ(f.feed("ng\"}", 0, 4, WS_RX_OPCODE_CONTINUATION, true), WS_RX_MESSAGE);
    EXPECT_STREQ(f.buf, "{\"type\":\"ping\"}");
}

TEST(WsRxState, ContinuationWithoutTextIsIgnored) {
    Fixture f;
    EXPECT_EQ(f.feed("orphan", 0, 6, WS_RX_OPCODE_CONTINUATION, true), WS_RX_NONE);
    EXPECT_EQ(f.st.len, 0u);
}

TEST(WsRxState, AcceptsExactlyTheCapacity) {
    Fixture f;
    const std::string msg(kCap, 'A');
    EXPECT_EQ(f.feed(msg, 0, kCap), WS_RX_MESSAGE);
    EXPECT_EQ(f.st.len, kCap);
    EXPECT_EQ(f.buf[kCap], '\0');
}

TEST(WsRxState, OversizeDropsOnceAndKeepsTheIdTail) {
    Fixture f;
    // Build a frame of cap + 50 bytes whose id is at the end.
    const std::string msg = json_of_size(kCap + 50, "keep-me");
    size_t first = 40;
    EXPECT_EQ(f.feed(msg.substr(0, first), 0, msg.size()), WS_RX_NONE);
    size_t pos = first;
    ws_rx_event_t event = WS_RX_NONE;
    while (pos < msg.size()) {
        size_t take = std::min<size_t>(40, msg.size() - pos);
        event = f.feed(msg.substr(pos, take), pos, msg.size());
        pos += take;
    }
    ASSERT_EQ(event, WS_RX_DROPPED);
    EXPECT_EQ(f.st.drop_reason, WS_RX_DROP_OVERSIZE);

    char id[64];
    EXPECT_TRUE(ws_frame_tail_last_id(&f.st.tail, id, sizeof(id)));
    EXPECT_STREQ(id, "keep-me");
}

TEST(WsRxState, OutOfOrderChunkDropsTheMessage) {
    Fixture f;
    EXPECT_EQ(f.feed("0123456789", 0, 30), WS_RX_NONE);
    // Skips ahead (offset 15 while 10 bytes are buffered) and is not the last
    // chunk: the message is marked dropped and the event comes at the end.
    EXPECT_EQ(f.feed("0123456789", 15, 30), WS_RX_NONE);
    EXPECT_TRUE(f.st.dropped);
    EXPECT_EQ(f.feed("0123456789", 25, 30), WS_RX_DROPPED);
    EXPECT_EQ(f.st.drop_reason, WS_RX_DROP_OUT_OF_ORDER);
}

TEST(WsRxState, OutOfOrderFinalChunkDropsImmediately) {
    Fixture f;
    EXPECT_EQ(f.feed("0123456789", 0, 20), WS_RX_NONE);
    // Last chunk, wrong offset: dropped in this same call.
    EXPECT_EQ(f.feed("0123456789", 15, 20), WS_RX_DROPPED);
    EXPECT_EQ(f.st.drop_reason, WS_RX_DROP_OUT_OF_ORDER);
}

TEST(WsRxState, NewTextFrameAbandonsAPartialMessage) {
    Fixture f;
    EXPECT_EQ(f.feed("{\"partial\":", 0, 11, WS_RX_OPCODE_TEXT, false), WS_RX_NONE);
    EXPECT_EQ(f.feed("{\"type\":\"ping\"}", 0, 15, WS_RX_OPCODE_TEXT, true), WS_RX_MESSAGE);
    EXPECT_STREQ(f.buf, "{\"type\":\"ping\"}");
}

TEST(WsRxState, NullInputsAreSafe) {
    EXPECT_EQ(ws_rx_state_feed(nullptr, nullptr), WS_RX_NONE);
}
