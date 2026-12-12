#ifndef WS_FRAME_RING_H
#define WS_FRAME_RING_H

#include <cstddef>
#include <cstdint>
#include <cstring>

#include "ws_frame.h"

// Memory barrier between the CYW43 interrupt-context producer and the main
// loop consumer. Host unit tests build without the Pico SDK.
#ifndef WS_FRAME_RING_BARRIER
#if defined(UNIT_TEST)
#define WS_FRAME_RING_BARRIER() ((void)0)
#else
// Full-system memory barrier (ARMv6-M/ARMv8-M). Inline asm keeps this header
// independent of the Pico SDK include order.
#define WS_FRAME_RING_BARRIER() __asm volatile("dmb" ::: "memory")
#endif
#endif

// One raw data frame handed from the lwIP recv callback to the main loop. The
// data points into the ring slot and is valid only until pop()/clear().
typedef struct {
    const char* data;
    size_t len;
    uint8_t opcode;  // WS_OPCODE_TEXT or WS_OPCODE_CONTINUATION
    bool fin;
} ws_frame_t;

/**
 * Fixed-slot single-producer/single-consumer ring. No heap, no locking: the
 * producer runs in the CYW43 recv callback, the consumer on the main loop.
 *
 * Capacity is Slots-1 (one slot is reserved so head==tail can mean empty
 * without a separate counter). Use 4 slots -> 3 frames of headroom, so two or
 * three commands delivered in the same TCP segment / TLS record do not
 * overflow. Each slot costs WS_MAX_MESSAGE_BYTES (4608) + 6 bytes: with
 * Slots=4 the ring is ~18.4 KB of BSS. Together with the client rx buffer
 * (4.6 KB) and the main-loop assembler (4.6 KB) the whole WS inbound path is
 * ~27.6 KB of static RAM, well inside the RP2040's 264 KB.
 */
template <size_t Slots>
class WsFrameRing {
    static_assert(Slots >= 2, "a ring needs at least two slots");

    struct Slot {
        volatile uint16_t len;
        volatile uint8_t opcode;
        volatile uint8_t fin;
        char data[WS_MAX_MESSAGE_BYTES];
    };

public:
    bool push(uint8_t opcode, bool fin, const char* data, size_t len) {
        if (len > WS_MAX_MESSAGE_BYTES) {
            overflow_ = true;
            return false;
        }
        uint32_t tail = tail_;
        uint32_t next = (tail + 1) % Slots;
        if (next == head_) {
            overflow_ = true;
            return false;
        }

        if (len > 0 && data) {
            memcpy(slots_[tail].data, data, len);
        }
        slots_[tail].len = (uint16_t)len;
        slots_[tail].opcode = opcode;
        slots_[tail].fin = fin ? 1 : 0;
        WS_FRAME_RING_BARRIER();
        tail_ = next;
        return true;
    }

    bool peek(ws_frame_t* out) const {
        if (!out) return false;
        uint32_t head = head_;
        if (head == tail_) return false;
        WS_FRAME_RING_BARRIER();
        out->data = slots_[head].data;
        out->len = slots_[head].len;
        out->opcode = slots_[head].opcode;
        out->fin = slots_[head].fin != 0;
        return true;
    }

    void pop() {
        WS_FRAME_RING_BARRIER();
        head_ = (head_ + 1) % Slots;
    }

    // Consumer only, after the producer has stopped (connection closed).
    void clear() {
        head_ = 0;
        tail_ = 0;
        overflow_ = false;
    }

    // True (and cleared) when the producer had to drop a frame. The consumer
    // reports a best-effort command_error while the connection is still up.
    bool take_overflow() {
        bool overflow = overflow_;
        overflow_ = false;
        return overflow;
    }

private:
    Slot slots_[Slots];
    volatile uint32_t head_ = 0;
    volatile uint32_t tail_ = 0;
    volatile bool overflow_ = false;
};

#endif // WS_FRAME_RING_H
