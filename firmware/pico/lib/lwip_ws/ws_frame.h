#ifndef WS_FRAME_H
#define WS_FRAME_H

#include <cstddef>
#include <cstdint>

/**
 * Largest inbound WebSocket *message* (after fragment reassembly) accepted by
 * the client, in bytes. This is the same number announced as
 * `limits.max_frame_bytes` in the device_connected handshake
 * (src/device_capabilities.h) and the command-frame size cap enforced by
 * src/websocket_handler.h; static_asserts keep the three in lockstep.
 *
 * 4608 = the server's max_command_payload_bytes (4096) plus the `type` (64)
 * and `id` (64) envelope fields and JSON punctuation.
 */
static constexpr size_t WS_MAX_MESSAGE_BYTES = 4608;

enum : uint8_t {
    WS_OPCODE_CONTINUATION = 0x0,
    WS_OPCODE_TEXT = 0x1,
    WS_OPCODE_BINARY = 0x2,
    WS_OPCODE_CLOSE = 0x8,
    WS_OPCODE_PING = 0x9,
    WS_OPCODE_PONG = 0xA,
};

enum class WsFrameParseResult {
    NeedMore,       // incomplete header or payload; wait for more bytes
    Ok,             // a complete frame header + payload is available
    ProtocolError,  // 64-bit length, unknown opcode, or invalid control frame
};

struct WsFrameHeader {
    bool fin = false;
    uint8_t opcode = 0;
    bool masked = false;
    uint8_t mask[4] = {0, 0, 0, 0};
    size_t payload_offset = 0;  // offset of the payload inside the input buffer
    size_t payload_len = 0;
    size_t frame_len = 0;  // header + payload, bytes to consume
};

// Parses one frame header from `data`. Pure: no lwIP, no allocation. Handles
// the 16-bit extended length and the mask key, rejects 64-bit lengths (larger
// than the message bound anyway), rejects fragmented or oversized control
// frames, and validates the opcode set.
WsFrameParseResult ws_parse_frame_header(const uint8_t* data, size_t len,
                                         WsFrameHeader* out);

// XOR-unmasks `len` payload bytes in place with a 4-byte masking key.
void ws_unmask_payload(const uint8_t mask[4], uint8_t* data, size_t len);

/**
 * Reassembles fragmented text messages (RFC 6455 5.4) and enforces the
 * message size bound. Storage is a fixed internal buffer: add() never
 * allocates and never throws, so the client can run it from the lwIP callback
 * (interrupt context) without touching the heap.
 *
 * Control frames (PING/PONG/CLOSE) must not be fed here; the caller handles
 * them immediately.
 */
class WsMessageAssembler {
public:
    enum class Result {
        NeedMore,       // fragment accepted, message not complete yet
        Complete,       // data()/size() hold the full payload
        ProtocolError,  // interleaved data frame, binary frame, or too large
    };

    void reset();

    // Feed the payload of one data frame (opcode TEXT, BINARY or CONTINUATION).
    Result add(const WsFrameHeader& header, const uint8_t* payload);

    const uint8_t* data() const { return buffer_; }
    size_t size() const { return size_; }
    uint8_t opcode() const { return opcode_; }
    bool fragmenting() const { return fragmenting_; }
    const char* error() const { return error_; }

private:
    uint8_t buffer_[WS_MAX_MESSAGE_BYTES];
    size_t size_ = 0;
    bool fragmenting_ = false;
    uint8_t opcode_ = 0;
    const char* error_ = nullptr;
};

#endif // WS_FRAME_H
