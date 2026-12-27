#include <gtest/gtest.h>
#include <cstring>
#include <string>

#include "mqtt_packet.h"
#include "../../../common/server_address.h"

static std::string bytes(std::initializer_list<int> list) {
    std::string out;
    for (int value : list) out.push_back((char)value);
    return out;
}

static MqttParseResult parse(const std::string& data, MqttPacket* packet, size_t max = 5000) {
    return mqtt_parse_packet((const uint8_t*)data.data(), data.size(), max, packet);
}

TEST(MqttPacket, BuildsConnectAsTheStandardSays) {
    char out[64];
    size_t len = mqtt_build_connect(out, sizeof(out), "p/d", "tok", 40);
    EXPECT_EQ(std::string(out, len),
              bytes({0x10, 25, 0, 4, 'M', 'Q', 'T', 'T', 4, 0xC2, 0, 40, 0, 3, 'p', '/', 'd',
                     0, 3, 'p', '/', 'd', 0, 3, 't', 'o', 'k'}));
}

TEST(MqttPacket, BuildsSubscribeAndPing) {
    char out[32];
    size_t len = mqtt_build_subscribe(out, sizeof(out), "a/b");
    EXPECT_EQ(std::string(out, len), bytes({0x82, 8, 0, 1, 0, 3, 'a', '/', 'b', 0}));
    len = mqtt_build_pingreq(out, sizeof(out));
    EXPECT_EQ(std::string(out, len), bytes({0xC0, 0}));
}

TEST(MqttPacket, PublishSurvivesARoundTripAtEverySizeOfTheLengthField) {
    for (size_t size : {0, 1, 100, 121, 122, 123, 124, 2000, 4608}) {
        std::string payload(size, 'x');
        char out[5000];
        size_t len = mqtt_build_publish(out, sizeof(out), "a/b", payload.data(), size);
        ASSERT_GT(len, size);
        MqttPacket packet;
        ASSERT_EQ(parse(std::string(out, len), &packet), MqttParseResult::Ok) << size;
        EXPECT_EQ(packet.type, MQTT_PUBLISH);
        EXPECT_EQ(packet.packet_len, len);
        EXPECT_EQ(std::string(out + packet.payload_offset, packet.payload_len), payload);
        // Every shorter piece asks for more.
        for (size_t part = 0; part < len; part++) {
            ASSERT_EQ(parse(std::string(out, part), &packet), MqttParseResult::NeedMore);
        }
    }
}

TEST(MqttPacket, DoesNotWritePastTheBuffer) {
    char out[16];
    memset(out, 7, sizeof(out));
    EXPECT_EQ(mqtt_build_publish(out, 8, "a/b", "0123456789", 10), 0u);
    EXPECT_EQ(mqtt_build_connect(out, 8, "p/d", "tok", 40), 0u);
    EXPECT_EQ(out[8], 7);
}

TEST(MqttPacket, ReadsTheAnswersOfTheBroker) {
    MqttPacket packet;
    ASSERT_EQ(parse(bytes({0x20, 2, 0, 5}), &packet), MqttParseResult::Ok);
    EXPECT_EQ(packet.type, MQTT_CONNACK);
    EXPECT_EQ(packet.code, MQTT_NOT_AUTHORIZED);
    ASSERT_EQ(parse(bytes({0x90, 3, 0, 1, 0x80}), &packet), MqttParseResult::Ok);
    EXPECT_EQ(packet.type, MQTT_SUBACK);
    EXPECT_EQ(packet.code, MQTT_SUBSCRIBE_FAILED);
    // Two packets together: only the first one is consumed.
    ASSERT_EQ(parse(bytes({0xD0, 0, 0x20, 2, 0, 0}), &packet), MqttParseResult::Ok);
    EXPECT_EQ(packet.type, MQTT_PINGRESP);
    EXPECT_EQ(packet.packet_len, 2u);
}

TEST(MqttPacket, RefusesWhatIsNotForABoard) {
    MqttPacket packet;
    EXPECT_EQ(parse("HTTP/1.1 400 Bad Request", &packet), MqttParseResult::ProtocolError);
    // More than the limit: refused before the rest arrives.
    EXPECT_EQ(parse(bytes({0x30, 0xFF, 0x7F}), &packet, 4700), MqttParseResult::ProtocolError);
    EXPECT_EQ(parse(bytes({0x30, 0xFF, 0xFF, 0xFF, 0xFF, 1}), &packet),
              MqttParseResult::ProtocolError);
    // A topic that is longer than its packet.
    EXPECT_EQ(parse(bytes({0x30, 3, 0, 9, 'a'}), &packet), MqttParseResult::ProtocolError);
    // QoS 1.
    EXPECT_EQ(parse(bytes({0x32, 3, 0, 1, 'a'}), &packet), MqttParseResult::ProtocolError);
}

TEST(ServerAddress, ReadsTheTransport) {
    EXPECT_EQ(mqtt_port_of("mqtt:8883"), 8883);
    EXPECT_EQ(mqtt_port_of("websocket"), 0);
    EXPECT_EQ(mqtt_port_of(""), 0);
    EXPECT_EQ(mqtt_port_of("mqtt:"), 0);
    EXPECT_EQ(mqtt_port_of("mqtt:70000"), 0);
    EXPECT_EQ(mqtt_port_of("mqtt:88x"), 0);
    // An image that the server did not fill in.
    EXPECT_EQ(mqtt_port_of("5b0c6f1e9a7d4c3286e1f0a9d8b7c6e5"), 0);
}

TEST(ServerAddress, RemovesThePort) {
    char host[20];
    ASSERT_TRUE(server_host_of("devicesdk.local:8080", host, sizeof(host)));
    EXPECT_STREQ(host, "devicesdk.local");
    ASSERT_TRUE(server_host_of("10.0.0.2", host, sizeof(host)));
    EXPECT_STREQ(host, "10.0.0.2");
    EXPECT_FALSE(server_host_of(":8080", host, sizeof(host)));
    EXPECT_FALSE(server_host_of("a-name-that-is-too-long.local", host, sizeof(host)));
}
