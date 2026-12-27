#include <gtest/gtest.h>
#include <string>
#include <vector>

extern "C" {
#include "uart_framer.h"
}

class UartFramerTest : public ::testing::Test {
protected:
    uart_framer_t framer;
    uint32_t now = 1000;
    std::vector<std::string> messages;

    void listen(const std::string &end, uint16_t idle_ms = 0) {
        uart_listen_config_t config = {};
        config.end_len = end.size();
        memcpy(config.end, end.data(), end.size());
        config.idle_ms = idle_ms;
        memset(&framer, 0, sizeof(framer));
        uart_framer_start(&framer, &config);
    }

    void take() {
        messages.emplace_back((const char *)framer.data, framer.len);
        framer.len = 0;
    }

    void receive(const std::string &bytes) {
        for (char byte : bytes) {
            if (uart_framer_push(&framer, byte, now)) take();
        }
    }

    void wait(uint32_t ms) {
        now += ms;
        if (uart_framer_idle(&framer, now)) take();
    }
};

using Messages = std::vector<std::string>;

TEST_F(UartFramerTest, CutsLines) {
    listen("\n");
    receive("$GPGGA,1\r\n\n$GP");
    wait(5000);
    receive("RMC,2\n");
    EXPECT_EQ(messages, (Messages{"$GPGGA,1\r", "$GPRMC,2"}));
}

TEST_F(UartFramerTest, EndMarkerCanHaveMoreBytes) {
    listen("\xFF\xFF\xFF");
    receive("\x65\xFF\x01\xFF\xFF\xFF" "a\xFF\xFF\xFF");
    EXPECT_EQ(messages, (Messages{"\x65\xFF\x01", "a"}));
}

TEST_F(UartFramerTest, SilenceEndsMessage) {
    listen("", 20);
    receive("ab");
    wait(19);
    receive("c");
    wait(19);
    EXPECT_TRUE(messages.empty());
    wait(1);
    wait(100);
    EXPECT_EQ(messages, (Messages{"abc"}));
}

TEST_F(UartFramerTest, FullMessageIsCut) {
    listen("\n");
    receive(std::string(300, 'x') + "\n");
    ASSERT_EQ(messages.size(), 2u);
    EXPECT_EQ(messages[0].size(), (size_t)UART_MESSAGE_MAX);
    EXPECT_EQ(messages[1].size(), 300u - UART_MESSAGE_MAX);
}

TEST_F(UartFramerTest, BuildsJson) {
    char json[UART_MESSAGE_JSON_MAX];
    const uint8_t data[UART_MESSAGE_MAX] = {0x01, 0xAF};
    uart_message_to_json(json, 1, data, 2);
    EXPECT_STREQ(json, "{\"type\":\"uart_data\",\"payload\":{\"port\":1,\"data\":[\"0x01\",\"0xAF\"]}}");
    uart_message_to_json(json, 255, data, UART_MESSAGE_MAX);
    EXPECT_LT(strlen(json), sizeof(json));
}
