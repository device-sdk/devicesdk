#include <gtest/gtest.h>

#include <cstdint>

#include "utils/hex.h"

TEST(ParseHexByte, AcceptsPlainAndPrefixed) {
    uint8_t out = 0;
    EXPECT_TRUE(parse_hex_byte("3C", &out));
    EXPECT_EQ(out, 0x3C);
    EXPECT_TRUE(parse_hex_byte("0x3c", &out));
    EXPECT_EQ(out, 0x3C);
    EXPECT_TRUE(parse_hex_byte("00", &out));
    EXPECT_EQ(out, 0x00);
    EXPECT_TRUE(parse_hex_byte("FF", &out));
    EXPECT_EQ(out, 0xFF);
}

TEST(ParseHexByte, RejectsEmptyAndGarbage) {
    uint8_t out = 0;
    EXPECT_FALSE(parse_hex_byte("", &out));
    EXPECT_FALSE(parse_hex_byte("0x", &out));
    EXPECT_FALSE(parse_hex_byte("0x70junk", &out));
    EXPECT_FALSE(parse_hex_byte("nope", &out));
}

TEST(ParseHexByte, RejectsOutOfRangeAndOverflow) {
    uint8_t out = 0;
    EXPECT_FALSE(parse_hex_byte("0x100", &out));
    EXPECT_FALSE(parse_hex_byte("-1", &out));
    EXPECT_FALSE(parse_hex_byte("FFFFFFFFFFFFFFFFFFFFFFFF", &out));
}
