#ifndef MQTT_PACKET_H
#define MQTT_PACKET_H

#include <cstddef>
#include <cstdint>

/**
 * The part of MQTT 3.1.1 that a board needs: log in, one subscription, and
 * messages with QoS 0. No allocation and no lwIP, so it runs in the callbacks
 * and in the host tests.
 */

enum : uint8_t {
    MQTT_CONNACK = 2,
    MQTT_PUBLISH = 3,
    MQTT_SUBACK = 9,
    MQTT_PINGRESP = 13,
};

// Return codes of CONNACK.
static constexpr uint8_t MQTT_BAD_USER_OR_PASSWORD = 4;
static constexpr uint8_t MQTT_NOT_AUTHORIZED = 5;
// Return code of SUBACK.
static constexpr uint8_t MQTT_SUBSCRIBE_FAILED = 0x80;

enum class MqttParseResult {
    NeedMore,       // wait for more bytes
    Ok,             // a complete packet
    ProtocolError,  // not MQTT, or more than `max_len` bytes
};

struct MqttPacket {
    uint8_t type = 0;
    uint8_t code = 0;            // CONNACK and SUBACK
    size_t payload_offset = 0;   // PUBLISH
    size_t payload_len = 0;      // PUBLISH
    size_t packet_len = 0;       // bytes to consume
};

/** Reads the packet at the start of `data`; `max_len` is the largest one. */
MqttParseResult mqtt_parse_packet(const uint8_t* data, size_t len, size_t max_len,
                                  MqttPacket* out);

// Each one writes a packet and returns its length, or 0 when it does not fit.
size_t mqtt_build_connect(char* out, size_t cap, const char* identity,
                          const char* password, uint16_t keepalive_s);
size_t mqtt_build_subscribe(char* out, size_t cap, const char* topic);
size_t mqtt_build_publish(char* out, size_t cap, const char* topic,
                          const char* payload, size_t payload_len);
size_t mqtt_build_pingreq(char* out, size_t cap);

#endif // MQTT_PACKET_H
