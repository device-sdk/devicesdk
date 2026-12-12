#include "ws_frame.h"

#include <cstring>

WsFrameParseResult ws_parse_frame_header(const uint8_t* data, size_t len,
                                         WsFrameHeader* out) {
    if (!data || !out || len < 2) return WsFrameParseResult::NeedMore;

    bool fin = (data[0] & 0x80) != 0;
    uint8_t opcode = data[0] & 0x0F;
    bool masked = (data[1] & 0x80) != 0;
    size_t payload_len = data[1] & 0x7F;
    size_t header_len = 2;

    if (data[0] & 0x70) {
        // Reserved bits must be zero (no extensions negotiated).
        return WsFrameParseResult::ProtocolError;
    }

    if (payload_len == 126) {
        if (len < 4) return WsFrameParseResult::NeedMore;
        payload_len = ((size_t)data[2] << 8) | (size_t)data[3];
        header_len = 4;
    } else if (payload_len == 127) {
        // 64-bit lengths are not supported by this client.
        return WsFrameParseResult::ProtocolError;
    }

    if (masked) {
        if (len < header_len + 4) return WsFrameParseResult::NeedMore;
        header_len += 4;
    }

    bool is_control = (opcode & 0x08) != 0;
    if (is_control) {
        if (opcode != WS_OPCODE_CLOSE && opcode != WS_OPCODE_PING &&
            opcode != WS_OPCODE_PONG) {
            return WsFrameParseResult::ProtocolError;
        }
        // Control frames must not be fragmented and carry at most 125 bytes.
        if (!fin || payload_len > 125) return WsFrameParseResult::ProtocolError;
    } else if (opcode != WS_OPCODE_CONTINUATION && opcode != WS_OPCODE_TEXT &&
               opcode != WS_OPCODE_BINARY) {
        return WsFrameParseResult::ProtocolError;
    }

    // A single data frame larger than the message bound can never be
    // reassembled; reject it while only the header is in memory.
    if (!is_control && payload_len > WS_MAX_MESSAGE_BYTES) {
        return WsFrameParseResult::ProtocolError;
    }

    if (len < header_len) return WsFrameParseResult::NeedMore;

    out->fin = fin;
    out->opcode = opcode;
    out->masked = masked;
    if (masked) {
        // Masks follow the (possibly extended) length field.
        size_t mask_offset = header_len - 4;
        for (size_t i = 0; i < 4; i++) out->mask[i] = data[mask_offset + i];
    }
    out->payload_offset = header_len;
    out->payload_len = payload_len;
    out->frame_len = header_len + payload_len;

    if (len < out->frame_len) return WsFrameParseResult::NeedMore;
    return WsFrameParseResult::Ok;
}

void ws_unmask_payload(const uint8_t mask[4], uint8_t* data, size_t len) {
    if (!mask || !data) return;
    for (size_t i = 0; i < len; i++) data[i] ^= mask[i % 4];
}

void WsMessageAssembler::reset() {
    size_ = 0;
    fragmenting_ = false;
    opcode_ = 0;
    error_ = nullptr;
}

WsMessageAssembler::Result WsMessageAssembler::add(const WsFrameHeader& header,
                                                   const uint8_t* payload) {
    error_ = nullptr;

    if (header.opcode == WS_OPCODE_BINARY) {
        // This client speaks JSON text only.
        error_ = "binary frames unsupported";
        return Result::ProtocolError;
    }

    if (header.opcode == WS_OPCODE_CONTINUATION) {
        if (!fragmenting_) {
            error_ = "continuation without a fragmented message";
            return Result::ProtocolError;
        }
    } else {
        // TEXT (control frames are not fed here).
        if (fragmenting_) {
            error_ = "new data frame inside a fragmented message";
            return Result::ProtocolError;
        }
        size_ = 0;
        opcode_ = header.opcode;
        fragmenting_ = !header.fin;
    }

    if (header.payload_len > WS_MAX_MESSAGE_BYTES ||
        size_ + header.payload_len > WS_MAX_MESSAGE_BYTES) {
        error_ = "message exceeds size limit";
        return Result::ProtocolError;
    }

    if (payload && header.payload_len > 0) {
        memcpy(buffer_ + size_, payload, header.payload_len);
        size_ += header.payload_len;
    }

    if (header.fin) {
        fragmenting_ = false;
        return Result::Complete;
    }
    return Result::NeedMore;
}
