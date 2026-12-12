#include <gtest/gtest.h>

#include <cstdint>
#include <string>
#include <vector>

#include "ws_frame.h"

namespace {

// Builds a single unmasked frame with an 8-bit or 16-bit length.
std::vector<uint8_t> make_frame(uint8_t opcode, const std::string& payload,
                                bool fin = true, bool masked = false,
                                const uint8_t mask[4] = nullptr) {
    std::vector<uint8_t> out;
    out.push_back((uint8_t)((fin ? 0x80 : 0x00) | opcode));
    uint8_t mask_bit = masked ? 0x80 : 0x00;
    if (payload.size() < 126) {
        out.push_back((uint8_t)(mask_bit | payload.size()));
    } else {
        out.push_back((uint8_t)(mask_bit | 126));
        out.push_back((uint8_t)((payload.size() >> 8) & 0xFF));
        out.push_back((uint8_t)(payload.size() & 0xFF));
    }
    if (masked) {
        for (int i = 0; i < 4; i++) out.push_back(mask[i]);
        for (size_t i = 0; i < payload.size(); i++) {
            out.push_back((uint8_t)(payload[i] ^ mask[i % 4]));
        }
    } else {
        out.insert(out.end(), payload.begin(), payload.end());
    }
    return out;
}

WsFrameHeader header_of(uint8_t opcode, size_t payload_len, bool fin = true) {
    WsFrameHeader h;
    h.fin = fin;
    h.opcode = opcode;
    h.payload_len = payload_len;
    h.frame_len = 2 + payload_len;
    return h;
}

}  // namespace

TEST(WsFrameHeader, ParsesSmallUnmaskedTextFrame) {
    auto bytes = make_frame(WS_OPCODE_TEXT, "hello");
    WsFrameHeader h;
    ASSERT_EQ(ws_parse_frame_header(bytes.data(), bytes.size(), &h),
              WsFrameParseResult::Ok);
    EXPECT_TRUE(h.fin);
    EXPECT_EQ(h.opcode, WS_OPCODE_TEXT);
    EXPECT_FALSE(h.masked);
    EXPECT_EQ(h.payload_len, 5u);
    EXPECT_EQ(h.payload_offset, 2u);
    EXPECT_EQ(h.frame_len, bytes.size());
}

TEST(WsFrameHeader, WaitsForIncompleteHeaderAndPayload) {
    auto bytes = make_frame(WS_OPCODE_TEXT, "hello");
    WsFrameHeader h;
    EXPECT_EQ(ws_parse_frame_header(bytes.data(), 1, &h),
              WsFrameParseResult::NeedMore);
    EXPECT_EQ(ws_parse_frame_header(bytes.data(), 3, &h),
              WsFrameParseResult::NeedMore);
    EXPECT_EQ(ws_parse_frame_header(bytes.data(), bytes.size() - 1, &h),
              WsFrameParseResult::NeedMore);
}

TEST(WsFrameHeader, ParsesExtendedLengthAndUnmasks) {
    const uint8_t mask[4] = {1, 2, 3, 4};
    std::string payload(300, 'a');
    for (size_t i = 0; i < payload.size(); i++) {
        payload[i] = (char)('A' + (i % 26));
    }
    auto bytes = make_frame(WS_OPCODE_TEXT, payload, true, true, mask);

    WsFrameHeader h;
    ASSERT_EQ(ws_parse_frame_header(bytes.data(), bytes.size(), &h),
              WsFrameParseResult::Ok);
    EXPECT_TRUE(h.masked);
    EXPECT_EQ(h.payload_len, 300u);
    ASSERT_EQ(h.payload_offset, 8u);  // 2 + 2 extended + 4 mask
    EXPECT_EQ(h.frame_len, bytes.size());

    std::vector<uint8_t> got(bytes.begin() + h.payload_offset, bytes.end());
    ws_unmask_payload(h.mask, got.data(), got.size());
    EXPECT_EQ(std::string(got.begin(), got.end()), payload);
}

TEST(WsFrameHeader, Rejects64BitLengths) {
    const uint8_t bytes[] = {0x81, 127, 0, 0, 0, 0, 0, 0, 0, 0};
    WsFrameHeader h;
    EXPECT_EQ(ws_parse_frame_header(bytes, sizeof(bytes), &h),
              WsFrameParseResult::ProtocolError);
}

TEST(WsFrameHeader, RejectsReservedBits) {
    const uint8_t bytes[] = {0xC1, 0x00};  // RSV1 set
    WsFrameHeader h;
    EXPECT_EQ(ws_parse_frame_header(bytes, sizeof(bytes), &h),
              WsFrameParseResult::ProtocolError);
}

TEST(WsFrameHeader, RejectsUnknownOpcodes) {
    const uint8_t bytes[] = {0x83, 0x00};  // opcode 0x3
    WsFrameHeader h;
    EXPECT_EQ(ws_parse_frame_header(bytes, sizeof(bytes), &h),
              WsFrameParseResult::ProtocolError);
}

TEST(WsFrameHeader, EnforcesControlFrameRules) {
    WsFrameHeader h;
    // Fragmented ping.
    const uint8_t fragmented_ping[] = {0x09, 0x00};
    EXPECT_EQ(ws_parse_frame_header(fragmented_ping, sizeof(fragmented_ping), &h),
              WsFrameParseResult::ProtocolError);

    // 126-byte ping payload (control frames are capped at 125).
    std::string big(126, 'p');
    auto big_ping = make_frame(WS_OPCODE_PING, big);
    EXPECT_EQ(ws_parse_frame_header(big_ping.data(), big_ping.size(), &h),
              WsFrameParseResult::ProtocolError);

    // 125 bytes is still valid.
    std::string max_ping(125, 'p');
    auto ok_ping = make_frame(WS_OPCODE_PING, max_ping);
    EXPECT_EQ(ws_parse_frame_header(ok_ping.data(), ok_ping.size(), &h),
              WsFrameParseResult::Ok);
}

TEST(WsFrameHeader, RejectsSingleDataFrameAboveMessageLimit) {
    // Header says 20000 bytes: cannot be reassembled, reject at the header.
    const uint8_t bytes[] = {0x81, 126, (uint8_t)(20000 >> 8), (uint8_t)(20000 & 0xFF)};
    WsFrameHeader h;
    EXPECT_EQ(ws_parse_frame_header(bytes, sizeof(bytes), &h),
              WsFrameParseResult::ProtocolError);
}

TEST(WsMessageAssembler, CompletesSingleFrameMessage) {
    WsMessageAssembler asm_;
    const char payload[] = "{\"type\":\"reboot\"}";
    auto r = asm_.add(header_of(WS_OPCODE_TEXT, sizeof(payload) - 1),
                      (const uint8_t*)payload);
    EXPECT_EQ(r, WsMessageAssembler::Result::Complete);
    EXPECT_EQ(asm_.size(), sizeof(payload) - 1);
    EXPECT_EQ(std::string((const char*)asm_.data(), asm_.size()), payload);
    EXPECT_FALSE(asm_.fragmenting());
}

TEST(WsMessageAssembler, ReassemblesContinuationFragments) {
    WsMessageAssembler asm_;
    const char part1[] = "{\"type\":";
    const char part2[] = "\"reboot\"}";

    EXPECT_EQ(asm_.add(header_of(WS_OPCODE_TEXT, sizeof(part1) - 1, false),
                       (const uint8_t*)part1),
              WsMessageAssembler::Result::NeedMore);
    EXPECT_TRUE(asm_.fragmenting());

    WsFrameHeader last = header_of(WS_OPCODE_CONTINUATION, sizeof(part2) - 1, true);
    EXPECT_EQ(asm_.add(last, (const uint8_t*)part2),
              WsMessageAssembler::Result::Complete);
    EXPECT_EQ(std::string((const char*)asm_.data(), asm_.size()),
              std::string(part1) + part2);
}

TEST(WsMessageAssembler, EmptyFragmentIsAllowed) {
    WsMessageAssembler asm_;
    EXPECT_EQ(asm_.add(header_of(WS_OPCODE_TEXT, 0, false), nullptr),
              WsMessageAssembler::Result::NeedMore);
    EXPECT_EQ(asm_.add(header_of(WS_OPCODE_CONTINUATION, 0, true), nullptr),
              WsMessageAssembler::Result::Complete);
    EXPECT_EQ(asm_.size(), 0u);
}

TEST(WsMessageAssembler, RejectsContinuationWithoutStart) {
    WsMessageAssembler asm_;
    EXPECT_EQ(asm_.add(header_of(WS_OPCODE_CONTINUATION, 1, true),
                       (const uint8_t*)"x"),
              WsMessageAssembler::Result::ProtocolError);
    EXPECT_NE(asm_.error(), nullptr);
}

TEST(WsMessageAssembler, RejectsInterleavedDataFrame) {
    WsMessageAssembler asm_;
    EXPECT_EQ(asm_.add(header_of(WS_OPCODE_TEXT, 1, false), (const uint8_t*)"a"),
              WsMessageAssembler::Result::NeedMore);
    EXPECT_EQ(asm_.add(header_of(WS_OPCODE_TEXT, 1, true), (const uint8_t*)"b"),
              WsMessageAssembler::Result::ProtocolError);
}

TEST(WsMessageAssembler, RejectsBinaryFrames) {
    WsMessageAssembler asm_;
    EXPECT_EQ(asm_.add(header_of(WS_OPCODE_BINARY, 1, true), (const uint8_t*)"x"),
              WsMessageAssembler::Result::ProtocolError);
}

TEST(WsMessageAssembler, EnforcesMessageSizeAcrossFragments) {
    std::string chunk(WS_MAX_MESSAGE_BYTES / 2, 'a');

    WsMessageAssembler asm_;
    EXPECT_EQ(asm_.add(header_of(WS_OPCODE_TEXT, chunk.size(), false),
                       (const uint8_t*)chunk.data()),
              WsMessageAssembler::Result::NeedMore);
    EXPECT_EQ(asm_.add(header_of(WS_OPCODE_CONTINUATION, chunk.size(), false),
                       (const uint8_t*)chunk.data()),
              WsMessageAssembler::Result::NeedMore);
    // A third fragment would exceed the 4608-byte message bound.
    EXPECT_EQ(asm_.add(header_of(WS_OPCODE_CONTINUATION, 1, true),
                       (const uint8_t*)"a"),
              WsMessageAssembler::Result::ProtocolError);
}

TEST(WsMessageAssembler, AcceptsMessageExactlyAtLimit) {
    std::string payload(WS_MAX_MESSAGE_BYTES, 'a');
    WsMessageAssembler asm_;
    EXPECT_EQ(asm_.add(header_of(WS_OPCODE_TEXT, payload.size(), true),
                       (const uint8_t*)payload.data()),
              WsMessageAssembler::Result::Complete);
    EXPECT_EQ(asm_.size(), WS_MAX_MESSAGE_BYTES);
}

TEST(WsMessageAssembler, ResetClearsFragmentState) {
    WsMessageAssembler asm_;
    EXPECT_EQ(asm_.add(header_of(WS_OPCODE_TEXT, 1, false), (const uint8_t*)"a"),
              WsMessageAssembler::Result::NeedMore);
    asm_.reset();
    EXPECT_FALSE(asm_.fragmenting());
    EXPECT_EQ(asm_.size(), 0u);
    EXPECT_EQ(asm_.add(header_of(WS_OPCODE_TEXT, 1, true), (const uint8_t*)"b"),
              WsMessageAssembler::Result::Complete);
}
