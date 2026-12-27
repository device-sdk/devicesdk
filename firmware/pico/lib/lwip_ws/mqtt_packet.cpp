#include "mqtt_packet.h"

#include <cstring>

namespace {

/** Appends to a fixed buffer. After an overflow the length is 0. */
class Writer {
public:
    Writer(char* out, size_t cap) : out_(out), cap_(cap) {}

    void byte(uint8_t value) { raw((const char*)&value, 1); }

    void raw(const char* data, size_t len) {
        if (failed_ || len > cap_ - len_) {
            failed_ = true;
            return;
        }
        if (len > 0) memcpy(out_ + len_, data, len);
        len_ += len;
    }

    void u16(uint16_t value) {
        byte((uint8_t)(value >> 8));
        byte((uint8_t)value);
    }

    void string(const char* text) {
        size_t len = strlen(text);
        u16((uint16_t)len);
        raw(text, len);
    }

    /** First byte and "remaining length", 7 bits in each byte. */
    void header(uint8_t first, size_t remaining) {
        byte(first);
        do {
            uint8_t part = remaining & 0x7F;
            remaining >>= 7;
            byte(remaining > 0 ? (uint8_t)(part | 0x80) : part);
        } while (remaining > 0);
    }

    size_t size() const { return failed_ ? 0 : len_; }

private:
    char* out_;
    size_t cap_;
    size_t len_ = 0;
    bool failed_ = false;
};

}  // namespace

MqttParseResult mqtt_parse_packet(const uint8_t* data, size_t len, size_t max_len,
                                  MqttPacket* out) {
    if (len < 2) return MqttParseResult::NeedMore;

    size_t remaining = 0;
    size_t pos = 1;
    for (int shift = 0;; shift += 7) {
        if (shift > 21) return MqttParseResult::ProtocolError;
        if (pos >= len) return MqttParseResult::NeedMore;
        uint8_t part = data[pos++];
        remaining |= (size_t)(part & 0x7F) << shift;
        if ((part & 0x80) == 0) break;
    }
    if (pos + remaining > max_len) return MqttParseResult::ProtocolError;

    *out = MqttPacket();
    out->type = data[0] >> 4;
    out->packet_len = pos + remaining;
    const uint8_t flags = data[0] & 0x0F;

    switch (out->type) {
        case MQTT_CONNACK:
            if (remaining != 2) return MqttParseResult::ProtocolError;
            break;
        case MQTT_SUBACK:
            if (remaining != 3) return MqttParseResult::ProtocolError;
            break;
        case MQTT_PINGRESP:
            if (remaining != 0) return MqttParseResult::ProtocolError;
            break;
        case MQTT_PUBLISH:
            // The subscription has QoS 0: no other one can arrive.
            if ((flags & 0x06) != 0 || remaining < 2) return MqttParseResult::ProtocolError;
            break;
        default:
            return MqttParseResult::ProtocolError;
    }
    if (len < out->packet_len) return MqttParseResult::NeedMore;

    if (out->type == MQTT_PUBLISH) {
        size_t topic_len = ((size_t)data[pos] << 8) | data[pos + 1];
        if (2 + topic_len > remaining) return MqttParseResult::ProtocolError;
        out->payload_offset = pos + 2 + topic_len;
        out->payload_len = remaining - 2 - topic_len;
    } else if (remaining > 0) {
        out->code = data[pos + remaining - 1];
    }
    return MqttParseResult::Ok;
}

size_t mqtt_build_connect(char* out, size_t cap, const char* identity,
                          const char* password, uint16_t keepalive_s) {
    const size_t identity_len = strlen(identity);
    Writer packet(out, cap);
    packet.header(0x10, 10 + 2 * (2 + identity_len) + 2 + strlen(password));
    packet.string("MQTT");
    packet.byte(4);     // MQTT 3.1.1
    packet.byte(0xC2);  // user name, password, clean session
    packet.u16(keepalive_s);
    packet.string(identity);  // client id
    packet.string(identity);  // user name
    packet.string(password);
    return packet.size();
}

size_t mqtt_build_subscribe(char* out, size_t cap, const char* topic) {
    Writer packet(out, cap);
    packet.header(0x82, 2 + 2 + strlen(topic) + 1);
    packet.u16(1);  // packet id
    packet.string(topic);
    packet.byte(0);  // QoS 0
    return packet.size();
}

size_t mqtt_build_publish(char* out, size_t cap, const char* topic,
                          const char* payload, size_t payload_len) {
    Writer packet(out, cap);
    packet.header(0x30, 2 + strlen(topic) + payload_len);
    packet.string(topic);
    packet.raw(payload, payload_len);
    return packet.size();
}

size_t mqtt_build_pingreq(char* out, size_t cap) {
    Writer packet(out, cap);
    packet.header(0xC0, 0);
    return packet.size();
}
