#include <gtest/gtest.h>

#include <cstring>
#include <string>

#include "utils/json_guard.h"

TEST(JsonGuard, AcceptsRealisticCommandFrames) {
    const char* frame =
        "{\"id\":\"abc\",\"type\":\"display_update\",\"payload\":{"
        "\"bus\":0,\"address\":\"0x3C\",\"controller\":\"ssd1306\","
        "\"width\":128,\"height\":64,"
        "\"segments\":[{\"offset\":0,\"data\":\"AAEC\"}]}}";
    EXPECT_EQ(json_guard_check(frame, strlen(frame)), JsonGuardResult::Ok);
}

TEST(JsonGuard, AcceptsTopLevelScalarsButRejectsEmpty) {
    const char* scalar = "42";
    EXPECT_EQ(json_guard_check(scalar, strlen(scalar)), JsonGuardResult::Ok);
    EXPECT_EQ(json_guard_check("", 0), JsonGuardResult::Malformed);
    EXPECT_EQ(json_guard_check(nullptr, 10), JsonGuardResult::Malformed);
}

TEST(JsonGuard, RejectsDeepNestingBeforeTheParserRecurses) {
    std::string deep(64, '[');
    deep += "0";
    deep += std::string(64, ']');
    EXPECT_EQ(json_guard_check(deep.data(), deep.size()), JsonGuardResult::TooDeep);

    // Exactly at the limit is fine; one more is not.
    std::string at_limit(JSON_GUARD_MAX_DEPTH, '[');
    at_limit += "0";
    at_limit += std::string(JSON_GUARD_MAX_DEPTH, ']');
    EXPECT_EQ(json_guard_check(at_limit.data(), at_limit.size()), JsonGuardResult::Ok);

    std::string over_limit(JSON_GUARD_MAX_DEPTH + 1, '[');
    over_limit += "0";
    over_limit += std::string(JSON_GUARD_MAX_DEPTH + 1, ']');
    EXPECT_EQ(json_guard_check(over_limit.data(), over_limit.size()),
              JsonGuardResult::TooDeep);
}

TEST(JsonGuard, IgnoresBracketsInsideStrings) {
    const char* frame = "{\"type\":\"x\",\"payload\":{\"data\":\"[[[[[[{{{{{{]]]]]]\"}}";
    EXPECT_EQ(json_guard_check(frame, strlen(frame)), JsonGuardResult::Ok);
}

TEST(JsonGuard, HandlesEscapedQuotesInsideStrings) {
    const char* frame = "{\"type\":\"x\",\"payload\":{\"text\":\"a\\\"[[[[\"}}";
    EXPECT_EQ(json_guard_check(frame, strlen(frame)), JsonGuardResult::Ok);
}

TEST(JsonGuard, RejectsTruncatedDocuments) {
    const char* unterminated = "{\"type\":\"reboot\",\"id\":\"abc";
    EXPECT_EQ(json_guard_check(unterminated, strlen(unterminated)),
              JsonGuardResult::UnterminatedString);

    const char* unbalanced = "{\"type\":\"reboot\"";
    EXPECT_EQ(json_guard_check(unbalanced, strlen(unbalanced)),
              JsonGuardResult::Malformed);

    const char* extra_close = "{\"type\":\"reboot\"}}";
    EXPECT_EQ(json_guard_check(extra_close, strlen(extra_close)),
              JsonGuardResult::Malformed);
}

TEST(JsonGuard, ReasonStringsAreHumanReadable) {
    EXPECT_STREQ(json_guard_reason(JsonGuardResult::TooDeep), "JSON nesting too deep");
    EXPECT_STREQ(json_guard_reason(JsonGuardResult::Malformed), "Malformed JSON");
    EXPECT_STREQ(json_guard_reason(JsonGuardResult::UnterminatedString), "Truncated JSON");
}

TEST(JsonIdExtraction, ReturnsTopLevelId) {
    const char* frame = "{\"id\":\"abc-123\",\"type\":\"reboot\",\"payload\":{}}";
    EXPECT_EQ(json_extract_top_level_id(frame, strlen(frame)), "abc-123");
}

TEST(JsonIdExtraction, PrefersTopLevelOverNestedIds) {
    const char* frame =
        "{\"type\":\"set_gpio_state\",\"payload\":{\"id\":\"nested\"},\"id\":\"top\"}";
    EXPECT_EQ(json_extract_top_level_id(frame, strlen(frame)), "top");
}

TEST(JsonIdExtraction, IgnoresStringValueThatLooksLikeAnIdKey) {
    const char* frame = "{\"type\":\"id\",\"x\":\"id\",\"id\":\"real\"}";
    EXPECT_EQ(json_extract_top_level_id(frame, strlen(frame)), "real");
}

TEST(JsonIdExtraction, DecodesEscapes) {
    const char* frame = "{\"id\":\"a\\\"b\\\\c\\u0041\",\"type\":\"reboot\"}";
    EXPECT_EQ(json_extract_top_level_id(frame, strlen(frame)), "a\"b\\cA");
}

TEST(JsonIdExtraction, ReturnsEmptyWhenMissingOrTruncated) {
    EXPECT_EQ(json_extract_top_level_id("{\"type\":\"reboot\"}", 17), "");
    const char* truncated = "{\"id\":\"abc";
    EXPECT_EQ(json_extract_top_level_id(truncated, strlen(truncated)), "");
    EXPECT_EQ(json_extract_top_level_id("", 0), "");
    EXPECT_EQ(json_extract_top_level_id(nullptr, 10), "");
}

TEST(JsonIdExtraction, CapsTheIdLength) {
    const char* frame = "{\"id\":\"0123456789abcdef\",\"type\":\"reboot\"}";
    EXPECT_EQ(json_extract_top_level_id(frame, strlen(frame), 4).size(), 4u);
}
