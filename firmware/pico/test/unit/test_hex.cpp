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

TEST(HexToBytes, DecodesWholeText) {
    uint8_t out[3];
    EXPECT_EQ(hex_to_bytes("0aFF10", out, sizeof(out)), 3u);
    EXPECT_EQ(out[0], 0x0A);
    EXPECT_EQ(out[1], 0xFF);
    EXPECT_EQ(out[2], 0x10);
    EXPECT_EQ(hex_to_bytes("0aFF1", out, sizeof(out)), 0u);
    EXPECT_EQ(hex_to_bytes("0aFF1001", out, sizeof(out)), 0u);
    EXPECT_EQ(hex_to_bytes("zz", out, sizeof(out)), 0u);
}
