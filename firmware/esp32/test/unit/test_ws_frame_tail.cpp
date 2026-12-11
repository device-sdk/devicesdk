#include <gtest/gtest.h>

#include <algorithm>
#include <cstring>
#include <string>

#include "ws_frame_tail.h"

namespace {
void push_chunks(ws_frame_tail_t *tail, const std::string &payload, size_t chunk) {
    for (size_t i = 0; i < payload.size(); i += chunk) {
        ws_frame_tail_push(tail, payload.data() + i, std::min(chunk, payload.size() - i));
    }
}
}  // namespace

TEST(WsFrameTail, ExtractsIdAtEndOfOversizeFrame) {
    std::string payload =
        "{\"type\":\"display_update\",\"payload\":{\"data\":\"" + std::string(400, 'A') +
        "\"},\"id\":\"abc-123\"}";

    ws_frame_tail_t tail;
    ws_frame_tail_reset(&tail);
    push_chunks(&tail, payload, 97);

    char id[64];
    EXPECT_TRUE(ws_frame_tail_last_id(&tail, id, sizeof(id)));
    EXPECT_STREQ(id, "abc-123");
}

TEST(WsFrameTail, ExtractsIdSplitAcrossChunks) {
    std::string payload =
        "{\"type\":\"i2c_write\",\"payload\":{\"data\":\"" + std::string(400, 'B') +
        "\"},\"id\":\"split-id-42\"}";
    size_t split = payload.find("split-id") + 4;  // middle of the id value

    ws_frame_tail_t tail;
    ws_frame_tail_reset(&tail);
    ws_frame_tail_push(&tail, payload.data(), split);
    ws_frame_tail_push(&tail, payload.data() + split, payload.size() - split);

    char id[64];
    EXPECT_TRUE(ws_frame_tail_last_id(&tail, id, sizeof(id)));
    EXPECT_STREQ(id, "split-id-42");
}

TEST(WsFrameTail, UsesLastIdSoNestedPayloadIdDoesNotWin) {
    std::string payload =
        "{\"type\":\"x\",\"payload\":{\"id\":\"nested\"},\"id\":\"top-level\"}";

    ws_frame_tail_t tail;
    ws_frame_tail_reset(&tail);
    ws_frame_tail_push(&tail, payload.data(), payload.size());

    char id[64];
    EXPECT_TRUE(ws_frame_tail_last_id(&tail, id, sizeof(id)));
    EXPECT_STREQ(id, "top-level");
}

TEST(WsFrameTail, ReturnsFalseWithoutCompleteId) {
    const char *payload = "{\"type\":\"x\",\"payload\":{\"data\":\"abc\"}}";

    ws_frame_tail_t tail;
    ws_frame_tail_reset(&tail);
    ws_frame_tail_push(&tail, payload, strlen(payload));

    char id[64];
    EXPECT_FALSE(ws_frame_tail_last_id(&tail, id, sizeof(id)));
    EXPECT_STREQ(id, "");
}

TEST(WsFrameTail, ReturnsFalseWhenClosingQuoteWasNotRetained) {
    const char *payload = ",\"id\":\"truncated";

    ws_frame_tail_t tail;
    ws_frame_tail_reset(&tail);
    ws_frame_tail_push(&tail, payload, strlen(payload));

    char id[64];
    EXPECT_FALSE(ws_frame_tail_last_id(&tail, id, sizeof(id)));
}
