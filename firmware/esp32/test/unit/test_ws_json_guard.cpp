#include <gtest/gtest.h>

#include <string>

extern "C" {
#include "ws_json_guard.h"
}

namespace {
std::string nested(int depth) {
    return std::string(depth, '[') + std::string(depth, ']');
}
}  // namespace

TEST(WsJsonGuard, AcceptsShallowCommands) {
    const std::string cmd =
        "{\"type\":\"i2c_batch_write\",\"payload\":{\"writes\":[[\"0xAE\"],[\"0x01\"]]}}";
    EXPECT_TRUE(ws_json_depth_ok(cmd.c_str(), cmd.size(), WS_JSON_MAX_DEPTH));
}

TEST(WsJsonGuard, AcceptsExactlyTheMaximumDepth) {
    const std::string js = nested(WS_JSON_MAX_DEPTH);
    EXPECT_TRUE(ws_json_depth_ok(js.c_str(), js.size(), WS_JSON_MAX_DEPTH));
}

TEST(WsJsonGuard, RejectsMaximumPlusOne) {
    const std::string js = nested(WS_JSON_MAX_DEPTH + 1);
    EXPECT_FALSE(ws_json_depth_ok(js.c_str(), js.size(), WS_JSON_MAX_DEPTH));
}

TEST(WsJsonGuard, RejectsACJsonBombBeforeParsing) {
    // 999 levels fit in a 2 KB frame and reach cJSON's own recursion limit,
    // which is what overflowed the WebSocket task stack.
    const std::string js = nested(999);
    EXPECT_LT(js.size(), 4608u);
    EXPECT_FALSE(ws_json_depth_ok(js.c_str(), js.size(), WS_JSON_MAX_DEPTH));
}

TEST(WsJsonGuard, IgnoresBracesInsideStrings) {
    const std::string js =
        "{\"payload\":{\"data\":\"[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[\"}}";
    EXPECT_TRUE(ws_json_depth_ok(js.c_str(), js.size(), WS_JSON_MAX_DEPTH));
}

TEST(WsJsonGuard, HandlesEscapedQuotesAndBackslashes) {
    const std::string js =
        "{\"payload\":{\"data\":\"a\\\"[[[[[[[[[[[[[[[[[[[[\\\"b\"}}";
    EXPECT_TRUE(ws_json_depth_ok(js.c_str(), js.size(), WS_JSON_MAX_DEPTH));
}
