#include <gtest/gtest.h>
#include <cstring>
#include <string>

extern "C" {
#include "websocket_handler.h"
#include "command_queue.h"
#include "hal_mock.h"
#include "ws_json_guard.h"
}

// Since we compile with UNIT_TEST, queue_command is a no-op.
// We test that handle_websocket_message returns true/false correctly
// and doesn't crash on various inputs.

class WebSocketHandlerTest : public ::testing::Test {
protected:
    void SetUp() override {
        hal_mock_reset();
        websocket_handler_init(NULL);
    }
};

TEST_F(WebSocketHandlerTest, NullMessage) {
    EXPECT_FALSE(handle_websocket_message(NULL));
}

TEST_F(WebSocketHandlerTest, EmptyString) {
    EXPECT_FALSE(handle_websocket_message(""));
}

TEST_F(WebSocketHandlerTest, InvalidJson) {
    EXPECT_FALSE(handle_websocket_message("{invalid json"));
}

TEST_F(WebSocketHandlerTest, RejectsDeeplyNestedFrameBeforeParsing) {
    // 900 nested arrays would reach cJSON's recursion limit inside the 16 KB
    // WebSocket task. The guard must reject it up front.
    std::string bomb(900, '[');
    bomb.append(900, ']');
    EXPECT_FALSE(handle_websocket_message(bomb.c_str()));
}

TEST_F(WebSocketHandlerTest, DeepButLegalCommandStillWorks) {
    // 10 levels is deeper than any real command but under WS_JSON_MAX_DEPTH.
    std::string msg = "{\"type\":\"get_temperature\",\"payload\":{\"x\":";
    msg.append(10, '[');
    msg.append(10, ']');
    msg += "}}";
    EXPECT_TRUE(handle_websocket_message(msg.c_str()));
}

TEST_F(WebSocketHandlerTest, CommandAtTheMaximumDepthIsDispatched) {
    // Root object + payload object + 14 arrays = exactly WS_JSON_MAX_DEPTH.
    // The guard must accept it AND the command must reach the worker queue.
    std::string msg = "{\"type\":\"get_temperature\",\"payload\":{\"x\":";
    msg.append(WS_JSON_MAX_DEPTH - 2, '[');
    msg.append(WS_JSON_MAX_DEPTH - 2, ']');
    msg += "}}";
    test_reset_last_queued_command();
    EXPECT_TRUE(handle_websocket_message(msg.c_str()));
    const worker_command_t *queued = test_get_last_queued_command();
    ASSERT_NE(queued, nullptr);
    EXPECT_EQ(queued->type, CMD_GET_TEMPERATURE);
}

TEST_F(WebSocketHandlerTest, BracketsInsideStringsDoNotCountAsDepth) {
    // A payload string containing 500 '[' must not trip the depth guard.
    std::string msg = "{\"type\":\"get_temperature\",\"payload\":{\"x\":\"";
    msg.append(500, '[');
    msg += "\"}}";
    test_reset_last_queued_command();
    EXPECT_TRUE(handle_websocket_message(msg.c_str()));
    EXPECT_NE(test_get_last_queued_command(), nullptr);
}

TEST_F(WebSocketHandlerTest, MissingType) {
    EXPECT_FALSE(handle_websocket_message("{\"payload\":{}}"));
}

TEST_F(WebSocketHandlerTest, NonStringType) {
    EXPECT_FALSE(handle_websocket_message("{\"type\":123}"));
}

TEST_F(WebSocketHandlerTest, SetGpioState) {
    const char *msg = "{\"type\":\"set_gpio_state\",\"id\":\"msg-1\","
                      "\"payload\":{\"pin\":5,\"state\":\"high\"}}";
    EXPECT_TRUE(handle_websocket_message(msg));
}

TEST_F(WebSocketHandlerTest, SetGpioStateLow) {
    const char *msg = "{\"type\":\"set_gpio_state\",\"id\":\"msg-2\","
                      "\"payload\":{\"pin\":2,\"state\":\"low\"}}";
    EXPECT_TRUE(handle_websocket_message(msg));
}

TEST_F(WebSocketHandlerTest, SetGpioStateMissingPayload) {
    const char *msg = "{\"type\":\"set_gpio_state\"}";
    EXPECT_TRUE(handle_websocket_message(msg));
    // Nothing may reach the worker for a malformed command: the error frame
    // (a no-op under UNIT_TEST) is what resolves the caller's promise.
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

TEST_F(WebSocketHandlerTest, SetGpioStateMissingPin) {
    const char *msg = "{\"type\":\"set_gpio_state\",\"payload\":{\"state\":\"high\"}}";
    EXPECT_TRUE(handle_websocket_message(msg));
}

TEST_F(WebSocketHandlerTest, GetPinStateDigital) {
    const char *msg = "{\"type\":\"get_pin_state\",\"id\":\"msg-3\","
                      "\"payload\":{\"pin\":10,\"mode\":\"digital\"}}";
    EXPECT_TRUE(handle_websocket_message(msg));
}

TEST_F(WebSocketHandlerTest, GetPinStateAnalog) {
    const char *msg = "{\"type\":\"get_pin_state\",\"id\":\"msg-4\","
                      "\"payload\":{\"pin\":34,\"mode\":\"analog\"}}";
    EXPECT_TRUE(handle_websocket_message(msg));
}

TEST_F(WebSocketHandlerTest, GetPinStateInvalidMode) {
    const char *msg = "{\"type\":\"get_pin_state\","
                      "\"payload\":{\"pin\":10,\"mode\":\"invalid\"}}";
    EXPECT_TRUE(handle_websocket_message(msg));
}

TEST_F(WebSocketHandlerTest, SetPwmState) {
    const char *msg = "{\"type\":\"set_pwm_state\",\"id\":\"msg-5\","
                      "\"payload\":{\"pin\":18,\"frequency\":1000,\"duty_cycle\":0.5}}";
    EXPECT_TRUE(handle_websocket_message(msg));
}

TEST_F(WebSocketHandlerTest, ConfigureGpioInputMonitoring) {
    const char *msg = "{\"type\":\"configure_gpio_input_monitoring\",\"id\":\"msg-6\","
                      "\"payload\":{\"pin\":15,\"enable\":true,\"pull\":\"up\"}}";
    EXPECT_TRUE(handle_websocket_message(msg));
}

TEST_F(WebSocketHandlerTest, ConfigureGpioInputMonitoringDisable) {
    const char *msg = "{\"type\":\"configure_gpio_input_monitoring\","
                      "\"payload\":{\"pin\":15,\"enable\":false}}";
    EXPECT_TRUE(handle_websocket_message(msg));
}

TEST_F(WebSocketHandlerTest, ConfigureGpioInputMonitoringPullDown) {
    const char *msg = "{\"type\":\"configure_gpio_input_monitoring\","
                      "\"payload\":{\"pin\":15,\"enable\":true,\"pull\":\"down\"}}";
    EXPECT_TRUE(handle_websocket_message(msg));
}

TEST_F(WebSocketHandlerTest, ConfigureButton) {
    test_reset_last_queued_command();
    handle_websocket_message("{\"type\":\"configure_button\",\"payload\":{\"pin\":15}}");
    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->type, CMD_BUTTON_CONFIGURE);
    EXPECT_EQ(last->payload.input.pull, WORKER_PULL_UP);
    EXPECT_FALSE(last->payload.input.config.pressed_high);
    EXPECT_EQ(last->payload.input.config.events, INPUT_BUTTON_EVENTS);
    EXPECT_EQ(last->payload.input.config.long_press_ms, DEFAULT_LONG_PRESS_MS);

    test_reset_last_queued_command();
    handle_websocket_message("{\"type\":\"configure_button\",\"payload\":{\"pin\":15,\"pull\":\"none\","
                             "\"pressed\":\"high\",\"double_click_ms\":0}}");
    last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->payload.input.pull, WORKER_PULL_NONE);
    EXPECT_TRUE(last->payload.input.config.pressed_high);
    EXPECT_EQ(last->payload.input.config.double_click_ms, 0);

    test_reset_last_queued_command();
    handle_websocket_message("{\"type\":\"configure_button\",\"payload\":{\"pin\":15,\"long_press_ms\":5}}");
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

TEST_F(WebSocketHandlerTest, ConfigureLocalRules) {
    test_reset_last_queued_command();
    handle_websocket_message(
        "{\"type\":\"configure_local_rules\",\"payload\":{\"rules\":["
        "{\"when\":{\"pin\":4,\"event\":\"click\"},\"set\":{\"pin\":5,\"state\":\"toggle\"}},"
        "{\"when\":{\"pin\":3,\"below\":900},\"set\":{\"pin\":6,\"state\":\"high\",\"for_ms\":60000},"
        "\"only_offline\":true}]}}");
    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    const local_rules_config_t *rules = &last->payload.rules;
    ASSERT_EQ(rules->count, 2u);
    EXPECT_EQ(rules->rules[0].when, INPUT_EVENT_CLICK);
    EXPECT_EQ(rules->rules[0].pull, WORKER_PULL_UP);
    EXPECT_EQ(rules->rules[0].set_state, RULE_SET_TOGGLE);
    EXPECT_EQ(rules->rules[1].when, RULE_WHEN_BELOW);
    EXPECT_EQ(rules->rules[1].level, 900);
    EXPECT_EQ(rules->rules[1].for_ms, 60000u);
    EXPECT_TRUE(rules->rules[1].only_offline);

    test_reset_last_queued_command();
    for (const char *rule : {"{}", "{\"when\":{\"pin\":4,\"event\":\"tap\"},\"set\":{\"pin\":5,\"state\":\"high\"}}",
                             "{\"when\":{\"pin\":4,\"event\":\"click\"},\"set\":{\"pin\":5,\"state\":\"on\"}}",
                             "{\"when\":{\"pin\":4},\"set\":{\"pin\":5,\"state\":\"low\"}}"}) {
        std::string message = "{\"type\":\"configure_local_rules\",\"payload\":{\"rules\":[";
        handle_websocket_message((message + rule + "]}}").c_str());
        EXPECT_EQ(test_get_last_queued_command(), nullptr) << rule;
    }
}

TEST_F(WebSocketHandlerTest, I2cConfigure) {
    const char *msg = "{\"type\":\"i2c_configure\",\"id\":\"msg-7\","
                      "\"payload\":{\"bus\":0,\"sda_pin\":21,\"scl_pin\":22,\"frequency\":400000}}";
    EXPECT_TRUE(handle_websocket_message(msg));
}

TEST_F(WebSocketHandlerTest, I2cConfigureDefaultFrequency) {
    const char *msg = "{\"type\":\"i2c_configure\","
                      "\"payload\":{\"bus\":0,\"sda_pin\":21,\"scl_pin\":22}}";
    EXPECT_TRUE(handle_websocket_message(msg));
}

TEST_F(WebSocketHandlerTest, I2cScan) {
    const char *msg = "{\"type\":\"i2c_scan\",\"id\":\"msg-8\","
                      "\"payload\":{\"bus\":0}}";
    EXPECT_TRUE(handle_websocket_message(msg));
}

TEST_F(WebSocketHandlerTest, I2cWrite) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"i2c_write\",\"id\":\"msg-9\","
                      "\"payload\":{\"bus\":0,\"address\":\"0x3C\",\"data\":[\"0x01\",\"0x02\",\"0x03\"]}}";
    EXPECT_TRUE(handle_websocket_message(msg));

    // The hex-string array must be parsed into raw bytes and queued.
    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->type, CMD_I2C_WRITE);
    EXPECT_EQ(last->payload.i2c_write.bus, 0);
    EXPECT_EQ(last->payload.i2c_write.address, 0x3C);
    ASSERT_EQ(last->payload.i2c_write.data_len, 3u);
    EXPECT_EQ(last->payload.i2c_write.data[0], 0x01);
    EXPECT_EQ(last->payload.i2c_write.data[1], 0x02);
    EXPECT_EQ(last->payload.i2c_write.data[2], 0x03);
}

// The SDK contract sends "bytes_to_read" and an optional hex-string
// "register_to_read" (e.g. "0xD0"), matching the Pico firmware — not the old
// "length"/"register" numeric fields the firmware used to look for.
TEST_F(WebSocketHandlerTest, I2cRead) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"i2c_read\",\"id\":\"msg-10\","
                      "\"payload\":{\"bus\":0,\"address\":\"0x50\",\"bytes_to_read\":4,\"register_to_read\":\"0x10\"}}";
    EXPECT_TRUE(handle_websocket_message(msg));

    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->type, CMD_I2C_READ);
    EXPECT_EQ(last->payload.i2c_read.bus, 0);
    EXPECT_EQ(last->payload.i2c_read.address, 0x50);
    EXPECT_EQ(last->payload.i2c_read.length, 4u);
    EXPECT_EQ(last->payload.i2c_read.reg, 0x10);
}

TEST_F(WebSocketHandlerTest, I2cReadNoRegister) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"i2c_read\","
                      "\"payload\":{\"bus\":0,\"address\":\"0x50\",\"bytes_to_read\":4}}";
    EXPECT_TRUE(handle_websocket_message(msg));

    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->type, CMD_I2C_READ);
    EXPECT_EQ(last->payload.i2c_read.length, 4u);
    EXPECT_EQ(last->payload.i2c_read.reg, -1);  // no register
}

// Reject the legacy "length" field name so the contract can't silently regress.
TEST_F(WebSocketHandlerTest, I2cReadLegacyLengthFieldRejected) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"i2c_read\","
                      "\"payload\":{\"bus\":0,\"address\":\"0x50\",\"length\":4}}";
    EXPECT_TRUE(handle_websocket_message(msg));
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

TEST_F(WebSocketHandlerTest, SpiRead) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"spi_read\",\"id\":\"msg-sr\","
                      "\"payload\":{\"bus\":0,\"bytes_to_read\":8}}";
    EXPECT_TRUE(handle_websocket_message(msg));

    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->type, CMD_SPI_READ);
    EXPECT_EQ(last->payload.spi_read.bus, 0);
    EXPECT_EQ(last->payload.spi_read.length, 8u);
}

TEST_F(WebSocketHandlerTest, UartRead) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"uart_read\",\"id\":\"msg-ur\","
                      "\"payload\":{\"port\":1,\"bytes_to_read\":16,\"timeout_ms\":500}}";
    EXPECT_TRUE(handle_websocket_message(msg));

    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->type, CMD_UART_READ);
    EXPECT_EQ(last->payload.uart_read.port, 1);
    EXPECT_EQ(last->payload.uart_read.bytes_to_read, 16u);
    EXPECT_EQ(last->payload.uart_read.timeout_ms, 500u);
}

TEST_F(WebSocketHandlerTest, OfflineReadings) {
    test_reset_last_queued_command();
    EXPECT_TRUE(handle_websocket_message(
        "{\"type\":\"configure_offline_readings\",\"id\":\"or\",\"payload\":{\"every_s\":60,\"readings\":["
        "{\"entity_id\":\"room\",\"read\":\"dht_celsius\",\"pin\":4,\"model\":\"dht11\"},"
        "{\"entity_id\":\"tank\",\"read\":\"ds18b20\",\"pin\":5,\"rom\":\"28FF641F9316030A\"},"
        "{\"entity_id\":\"chip\",\"read\":\"chip_temperature\",\"scale\":1.8,\"offset\":32}]}}"));
    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    ASSERT_EQ(last->type, CMD_OFFLINE_CONFIGURE);
    const offline_config_t &config = last->payload.offline;
    EXPECT_EQ(config.every_s, 60u);
    ASSERT_EQ(config.count, 3u);
    EXPECT_STREQ(config.readings[0].entity_id, "room");
    EXPECT_EQ(config.readings[0].model, DHT_MODEL_DHT11);
    EXPECT_EQ(config.readings[0].scale, 1.0f);
    EXPECT_TRUE(config.readings[1].has_rom);
    EXPECT_EQ(config.readings[1].rom[1], 0xFF);
    EXPECT_EQ(config.readings[2].source, OFFLINE_CHIP_TEMPERATURE);
    EXPECT_EQ(config.readings[2].offset, 32.0f);

    for (const char *reading : {
             "{\"entity_id\":\"a\",\"read\":\"analog\"}",
             "{\"entity_id\":\"a\\\"b\",\"read\":\"analog\",\"pin\":4}",
             "{\"entity_id\":\"a\",\"read\":\"other\",\"pin\":4}",
             "{\"entity_id\":\"a\",\"read\":\"ds18b20\",\"pin\":4,\"rom\":\"28\"}",
         }) {
        test_reset_last_queued_command();
        std::string msg = std::string("{\"type\":\"configure_offline_readings\",\"payload\":{\"every_s\":60,"
                                      "\"readings\":[") + reading + "]}}";
        EXPECT_TRUE(handle_websocket_message(msg.c_str()));
        EXPECT_EQ(test_get_last_queued_command(), nullptr) << reading;
    }
}

TEST_F(WebSocketHandlerTest, OfflineReadingsAnswer) {
    test_reset_last_queued_command();
    EXPECT_TRUE(handle_websocket_message(
        "{\"type\":\"offline_readings_ack\",\"payload\":{\"batch\":3,\"now\":1800000000}}"));
    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->type, CMD_OFFLINE_ANSWER);
    EXPECT_EQ(last->payload.offline_answer.batch, 3u);
    EXPECT_EQ(last->payload.offline_answer.unix_s, 1800000000u);
}

TEST_F(WebSocketHandlerTest, UartListen) {
    test_reset_last_queued_command();
    EXPECT_TRUE(handle_websocket_message(
        "{\"type\":\"uart_listen\",\"id\":\"ul\",\"payload\":"
        "{\"port\":1,\"enable\":true,\"end\":[\"0xFF\",\"0xFE\"],\"idle_ms\":50}}"));
    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->type, CMD_UART_LISTEN);
    EXPECT_TRUE(last->payload.uart_listen.enable);
    EXPECT_EQ(last->payload.uart_listen.config.end_len, 2);
    EXPECT_EQ(last->payload.uart_listen.config.end[1], 0xFE);
    EXPECT_EQ(last->payload.uart_listen.config.idle_ms, 50);

    for (const char *payload : {
             "{\"port\":1,\"enable\":true}",
             "{\"port\":1,\"enable\":true,\"idle_ms\":4}",
             "{\"port\":1,\"enable\":true,\"end\":[\"zz\"]}",
             "{\"port\":1,\"enable\":true,\"end\":[\"0x1\",\"0x2\",\"0x3\",\"0x4\",\"0x5\"]}",
             "{\"port\":1}",
         }) {
        test_reset_last_queued_command();
        std::string msg = std::string("{\"type\":\"uart_listen\",\"payload\":") + payload + "}";
        EXPECT_TRUE(handle_websocket_message(msg.c_str()));
        EXPECT_EQ(test_get_last_queued_command(), nullptr) << payload;
    }
}

TEST_F(WebSocketHandlerTest, Reboot) {
    const char *msg = "{\"type\":\"reboot\",\"id\":\"msg-11\"}";
    EXPECT_TRUE(handle_websocket_message(msg));
}

TEST_F(WebSocketHandlerTest, RebootNoPayload) {
    const char *msg = "{\"type\":\"reboot\"}";
    EXPECT_TRUE(handle_websocket_message(msg));
}

TEST_F(WebSocketHandlerTest, DisplayUpdate) {
    const char *msg = "{\"type\":\"display_update\",\"id\":\"msg-12\","
                      "\"payload\":{\"bus\":0,\"address\":\"0x3C\",\"controller\":\"ssd1306\","
                      "\"width\":128,\"height\":64,\"init\":true,"
                      "\"segments\":[{\"offset\":0,\"data\":\"AAAA\"}]}}";
    EXPECT_TRUE(handle_websocket_message(msg));
}

TEST_F(WebSocketHandlerTest, DisplayUpdateSH1106) {
    const char *msg = "{\"type\":\"display_update\","
                      "\"payload\":{\"bus\":0,\"address\":\"0x3C\",\"controller\":\"sh1106\","
                      "\"width\":128,\"height\":64,\"init\":false,"
                      "\"segments\":[{\"offset\":0,\"data\":\"AAAA\"}]}}";
    EXPECT_TRUE(handle_websocket_message(msg));
}

TEST_F(WebSocketHandlerTest, DisplayUpdateInvalidController) {
    const char *msg = "{\"type\":\"display_update\","
                      "\"payload\":{\"bus\":0,\"address\":\"0x3C\",\"controller\":\"invalid\","
                      "\"width\":128,\"height\":64,\"init\":false,"
                      "\"segments\":[{\"offset\":0,\"data\":\"AAAA\"}]}}";
    EXPECT_TRUE(handle_websocket_message(msg));
}

// 0.42" SSD1306 boards (e.g. ESP32-C3 0.42 OLED) use a 72x40 window offset to column 30.
// The parser must accept columnOffset / pageOffset and forward them into the queued command.
TEST_F(WebSocketHandlerTest, DisplayUpdate072x40WithOffset) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"display_update\","
                      "\"payload\":{\"bus\":0,\"address\":\"0x3C\",\"controller\":\"ssd1306\","
                      "\"width\":72,\"height\":40,\"columnOffset\":30,\"pageOffset\":0,"
                      "\"init\":true,"
                      "\"segments\":[{\"offset\":0,\"data\":\"AAAA\"}]}}";
    EXPECT_TRUE(handle_websocket_message(msg));

    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->type, CMD_DISPLAY_UPDATE);
    EXPECT_EQ(last->payload.display.width, 72);
    EXPECT_EQ(last->payload.display.height, 40);
    EXPECT_EQ(last->payload.display.controller, 0);  // ssd1306
    EXPECT_EQ(last->payload.display.col_offset, 30);
    EXPECT_EQ(last->payload.display.page_offset, 0);
    EXPECT_TRUE(last->payload.display.init);
}

// Default payload (no columnOffset/pageOffset fields) must queue with zero offsets —
// ensures the 128x64 common case is unchanged.
TEST_F(WebSocketHandlerTest, DisplayUpdate128x64DefaultsToZeroOffset) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"display_update\","
                      "\"payload\":{\"bus\":0,\"address\":\"0x3C\",\"controller\":\"ssd1306\","
                      "\"width\":128,\"height\":64,\"init\":false,"
                      "\"segments\":[{\"offset\":0,\"data\":\"AAAA\"}]}}";
    EXPECT_TRUE(handle_websocket_message(msg));

    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->payload.display.col_offset, 0);
    EXPECT_EQ(last->payload.display.page_offset, 0);
}

// Width > 128 must be rejected and no command queued.
TEST_F(WebSocketHandlerTest, DisplayUpdateOversizeWidthRejected) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"display_update\","
                      "\"payload\":{\"bus\":0,\"address\":\"0x3C\",\"controller\":\"ssd1306\","
                      "\"width\":200,\"height\":64,"
                      "\"segments\":[{\"offset\":0,\"data\":\"AAAA\"}]}}";
    EXPECT_TRUE(handle_websocket_message(msg));
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

// Height not a multiple of 8 must be rejected.
TEST_F(WebSocketHandlerTest, DisplayUpdateHeightNotMultipleOfEightRejected) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"display_update\","
                      "\"payload\":{\"bus\":0,\"address\":\"0x3C\",\"controller\":\"ssd1306\","
                      "\"width\":128,\"height\":33,"
                      "\"segments\":[{\"offset\":0,\"data\":\"AAAA\"}]}}";
    EXPECT_TRUE(handle_websocket_message(msg));
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

// columnOffset + width > 128 must be rejected (would write past controller RAM).
TEST_F(WebSocketHandlerTest, DisplayUpdateColOffsetPlusWidthExceedsRamRejected) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"display_update\","
                      "\"payload\":{\"bus\":0,\"address\":\"0x3C\",\"controller\":\"ssd1306\","
                      "\"width\":100,\"height\":32,\"columnOffset\":50,"
                      "\"segments\":[{\"offset\":0,\"data\":\"AAAA\"}]}}";
    EXPECT_TRUE(handle_websocket_message(msg));
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

TEST_F(WebSocketHandlerTest, UnknownCommandType) {
    const char *msg = "{\"type\":\"unknown_command\",\"payload\":{}}";
    EXPECT_TRUE(handle_websocket_message(msg));
}

TEST_F(WebSocketHandlerTest, MessageWithNoId) {
    const char *msg = "{\"type\":\"set_gpio_state\","
                      "\"payload\":{\"pin\":5,\"state\":\"high\"}}";
    EXPECT_TRUE(handle_websocket_message(msg));
}

// ==================== ONEWIRE / DHT PARSING ====================

TEST_F(WebSocketHandlerTest, OnewireSearchQueuesPin) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"onewire_search\",\"id\":\"msg-ow1\","
                      "\"payload\":{\"pin\":4}}";
    EXPECT_TRUE(handle_websocket_message(msg));

    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->type, CMD_ONEWIRE_SEARCH);
    EXPECT_EQ(last->payload.onewire_search.pin, 4);
}

TEST_F(WebSocketHandlerTest, OnewireSearchWithoutPinQueuesNothing) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"onewire_search\",\"payload\":{}}";
    handle_websocket_message(msg);
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

TEST_F(WebSocketHandlerTest, OnewireReadTempWithoutRomUsesSkipRom) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"onewire_read_temp\",\"id\":\"msg-ow2\","
                      "\"payload\":{\"pin\":4}}";
    EXPECT_TRUE(handle_websocket_message(msg));

    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->type, CMD_ONEWIRE_READ_TEMP);
    EXPECT_EQ(last->payload.onewire_read_temp.pin, 4);
    EXPECT_FALSE(last->payload.onewire_read_temp.has_rom);
}

TEST_F(WebSocketHandlerTest, OnewireReadTempDecodesRomFamilyCodeFirst) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"onewire_read_temp\",\"id\":\"msg-ow3\","
                      "\"payload\":{\"pin\":4,\"rom\":\"28FF641E8D3C4A41\"}}";
    EXPECT_TRUE(handle_websocket_message(msg));

    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_TRUE(last->payload.onewire_read_temp.has_rom);
    EXPECT_EQ(last->payload.onewire_read_temp.rom[0], 0x28);
    EXPECT_EQ(last->payload.onewire_read_temp.rom[1], 0xFF);
    EXPECT_EQ(last->payload.onewire_read_temp.rom[7], 0x41);
}

// A malformed rom must not silently degrade into a Skip ROM read: on a
// multi-drop bus that would return some other sensor's temperature.
TEST_F(WebSocketHandlerTest, OnewireReadTempRejectsMalformedRom) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"onewire_read_temp\","
                      "\"payload\":{\"pin\":4,\"rom\":\"28FF\"}}";
    handle_websocket_message(msg);
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

TEST_F(WebSocketHandlerTest, OnewireReadTempRejectsLowercaseRom) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"onewire_read_temp\","
                      "\"payload\":{\"pin\":4,\"rom\":\"28ff641e8d3c4a61\"}}";
    handle_websocket_message(msg);
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

TEST_F(WebSocketHandlerTest, DhtReadParsesModel) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"dht_read\",\"id\":\"msg-dht1\","
                      "\"payload\":{\"pin\":15,\"model\":\"dht22\"}}";
    EXPECT_TRUE(handle_websocket_message(msg));

    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->type, CMD_DHT_READ);
    EXPECT_EQ(last->payload.dht_read.pin, 15);
    EXPECT_EQ(last->payload.dht_read.model, DHT_MODEL_DHT22);
}

TEST_F(WebSocketHandlerTest, DhtReadParsesDht11) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"dht_read\","
                      "\"payload\":{\"pin\":15,\"model\":\"dht11\"}}";
    EXPECT_TRUE(handle_websocket_message(msg));

    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->payload.dht_read.model, DHT_MODEL_DHT11);
}

TEST_F(WebSocketHandlerTest, DhtReadRejectsUnknownModel) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"dht_read\","
                      "\"payload\":{\"pin\":15,\"model\":\"dht12\"}}";
    handle_websocket_message(msg);
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

TEST_F(WebSocketHandlerTest, CounterCommandsParse) {
    ASSERT_TRUE(handle_websocket_message(
        "{\"type\":\"counter_configure\",\"id\":\"c1\",\"payload\":{\"pin\":4,\"pin_b\":5,"
        "\"edge\":\"falling\",\"pull\":\"up\",\"debounce_us\":5000}}"));
    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_EQ(last->type, CMD_COUNTER_CONFIGURE);
    const pulse_counter_config_t &config = last->payload.counter_configure;
    EXPECT_EQ(config.pin, 4);
    EXPECT_EQ(config.pin_b, 5);
    EXPECT_TRUE(config.encoder);
    EXPECT_EQ(config.edge, PULSE_EDGE_FALLING);
    EXPECT_EQ(config.pull, WORKER_PULL_UP);
    EXPECT_EQ(config.debounce_us, 5000u);

    ASSERT_TRUE(handle_websocket_message(
        "{\"type\":\"counter_read\",\"id\":\"c2\",\"payload\":{\"pin\":4,\"reset\":true}}"));
    last = test_get_last_queued_command();
    ASSERT_EQ(last->type, CMD_COUNTER_READ);
    EXPECT_EQ(last->payload.counter_read.pin, 4);
    EXPECT_TRUE(last->payload.counter_read.reset);
}

TEST_F(WebSocketHandlerTest, DeepSleepParses) {
    ASSERT_TRUE(handle_websocket_message(
        "{\"type\":\"deep_sleep\",\"id\":\"s1\",\"payload\":{\"seconds\":600}}"));
    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->type, CMD_DEEP_SLEEP);
    EXPECT_EQ(last->payload.deep_sleep_seconds, 600u);
    for (const char *seconds : {"0", "604801", "1.5", "\"60\"", "null"}) {
        test_reset_last_queued_command();
        std::string message =
            std::string("{\"type\":\"deep_sleep\",\"payload\":{\"seconds\":") + seconds + "}}";
        handle_websocket_message(message.c_str());
        EXPECT_EQ(test_get_last_queued_command(), nullptr) << seconds;
    }
}

TEST_F(WebSocketHandlerTest, CounterConfigureRejectsBadPayloads) {
    for (const char *payload : {
             "{\"pin\":4,\"pin_b\":4,\"edge\":\"both\",\"pull\":\"up\",\"debounce_us\":0}",
             "{\"pin\":-1,\"edge\":\"both\",\"pull\":\"up\",\"debounce_us\":0}",
             "{\"pin\":4,\"edge\":\"both\",\"pull\":\"up\",\"debounce_us\":100001}",
             "{\"pin\":4,\"pull\":\"up\",\"debounce_us\":0}",
         }) {
        std::string message = std::string("{\"type\":\"counter_configure\",\"payload\":") + payload + "}";
        test_reset_last_queued_command();
        handle_websocket_message(message.c_str());
        EXPECT_EQ(test_get_last_queued_command(), nullptr) << payload;
    }
}

TEST_F(WebSocketHandlerTest, DhtReadRejectsMissingModel) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"dht_read\",\"payload\":{\"pin\":15}}";
    handle_websocket_message(msg);
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

// ==================== INPUT VALIDATION / RESPONSE CONTRACT ====================

TEST_F(WebSocketHandlerTest, SetGpioStateRejectsUnknownState) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"set_gpio_state\",\"id\":\"msg-st\","
                      "\"payload\":{\"pin\":5,\"state\":\"medium\"}}";
    EXPECT_TRUE(handle_websocket_message(msg));
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

TEST_F(WebSocketHandlerTest, ConfigureGpioInputDisableQueuesDisableCommand) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"configure_gpio_input_monitoring\",\"id\":\"msg-md\","
                      "\"payload\":{\"pin\":15,\"enable\":false}}";
    EXPECT_TRUE(handle_websocket_message(msg));

    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->type, CMD_GPIO_DISABLE_MONITORING);
    EXPECT_EQ(last->payload.gpio.pin, 15);
}

TEST_F(WebSocketHandlerTest, I2cWriteRejectsTrailingGarbageInAddress) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"i2c_write\","
                      "\"payload\":{\"bus\":0,\"address\":\"0x3Cgarbage\",\"data\":[\"0x01\"]}}";
    EXPECT_TRUE(handle_websocket_message(msg));
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

TEST_F(WebSocketHandlerTest, I2cWriteRejectsInvalidHexByte) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"i2c_write\","
                      "\"payload\":{\"bus\":0,\"address\":\"0x3C\",\"data\":[\"nope\"]}}";
    EXPECT_TRUE(handle_websocket_message(msg));
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

TEST_F(WebSocketHandlerTest, I2cBatchWriteRejectsOutOfRangeAddress) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"i2c_batch_write\","
                      "\"payload\":{\"bus\":0,\"address\":\"0x01\",\"writes\":[[\"0x01\"]]}}";
    EXPECT_TRUE(handle_websocket_message(msg));
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

TEST_F(WebSocketHandlerTest, I2cBatchWriteAcceptsSevenBitAddress) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"i2c_batch_write\","
                      "\"payload\":{\"bus\":0,\"address\":\"0x50\",\"writes\":[[\"0x01\"]]}}";
    EXPECT_TRUE(handle_websocket_message(msg));

    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->type, CMD_I2C_WRITE);
    EXPECT_EQ(last->payload.i2c_write.address, 0x50);
}

// The worker's response buffer is 256 bytes; larger reads can never succeed.
TEST_F(WebSocketHandlerTest, SpiReadRejectsRequestLargerThanResponseBuffer) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"spi_read\","
                      "\"payload\":{\"bus\":0,\"bytes_to_read\":257}}";
    EXPECT_TRUE(handle_websocket_message(msg));
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

TEST_F(WebSocketHandlerTest, SpiReadAcceptsMaxResponseBuffer) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"spi_read\","
                      "\"payload\":{\"bus\":0,\"bytes_to_read\":256}}";
    EXPECT_TRUE(handle_websocket_message(msg));

    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->type, CMD_SPI_READ);
    EXPECT_EQ(last->payload.spi_read.length, 256u);
}

TEST_F(WebSocketHandlerTest, UartReadRejectsRequestLargerThanResponseBuffer) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"uart_read\","
                      "\"payload\":{\"port\":1,\"bytes_to_read\":257}}";
    EXPECT_TRUE(handle_websocket_message(msg));
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

// === Addressable LED (WS2812) ===
// The capability gate only admits pio_ws2812_* on addressable builds, so the
// success cases are compiled for run_tests_addressable. The rejection cases
// are harmless on both: the queue stays empty either way.
#ifdef CONFIG_DEVICESDK_LED_IS_ADDRESSABLE
TEST_F(WebSocketHandlerTest, Ws2812Configure) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"pio_ws2812_configure\",\"id\":\"led-1\","
                      "\"payload\":{\"pin\":8,\"num_leds\":1}}";
    EXPECT_TRUE(handle_websocket_message(msg));

    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->type, CMD_LED_STRIP_CONFIGURE);
    EXPECT_EQ(last->payload.led_strip_configure.pin, 8);
    EXPECT_EQ(last->payload.led_strip_configure.num_leds, 1);
}

TEST_F(WebSocketHandlerTest, Ws2812ConfigureAcceptsBoundaries) {
    test_reset_last_queued_command();
    const std::string msg =
        "{\"type\":\"pio_ws2812_configure\",\"payload\":{\"pin\":255,"
        "\"num_leds\":" + std::to_string(MAX_LED_STRIP_PIXELS) + "}}";
    EXPECT_TRUE(handle_websocket_message(msg.c_str()));

    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->type, CMD_LED_STRIP_CONFIGURE);
    EXPECT_EQ(last->payload.led_strip_configure.pin, 255);
    EXPECT_EQ(last->payload.led_strip_configure.num_leds, MAX_LED_STRIP_PIXELS);
}

TEST_F(WebSocketHandlerTest, Ws2812Update) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"pio_ws2812_update\",\"id\":\"led-2\","
                      "\"payload\":{\"pixels\":[[1,2,3],[4,5,6]]}}";
    EXPECT_TRUE(handle_websocket_message(msg));

    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->type, CMD_LED_STRIP_UPDATE);
    ASSERT_EQ(last->payload.led_strip_update.data_len, 6u);
    EXPECT_EQ(last->payload.led_strip_update.data[0], 1);
    EXPECT_EQ(last->payload.led_strip_update.data[1], 2);
    EXPECT_EQ(last->payload.led_strip_update.data[2], 3);
    EXPECT_EQ(last->payload.led_strip_update.data[3], 4);
    EXPECT_EQ(last->payload.led_strip_update.data[4], 5);
    EXPECT_EQ(last->payload.led_strip_update.data[5], 6);
}

TEST_F(WebSocketHandlerTest, Ws2812UpdateAcceptsMaximumPixelCount) {
    test_reset_last_queued_command();
    std::string pixels;
    for (int i = 0; i < MAX_LED_STRIP_PIXELS; i++) {
        if (i) pixels += ",";
        pixels += "[0,0,0]";
    }
    const std::string msg =
        "{\"type\":\"pio_ws2812_update\",\"payload\":{\"pixels\":[" + pixels + "]}}";
    EXPECT_TRUE(handle_websocket_message(msg.c_str()));

    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->type, CMD_LED_STRIP_UPDATE);
    EXPECT_EQ(last->payload.led_strip_update.data_len,
              (size_t)MAX_LED_STRIP_PIXELS * 3);
}
#endif // CONFIG_DEVICESDK_LED_IS_ADDRESSABLE

TEST_F(WebSocketHandlerTest, Ws2812ConfigureRejectsFractionalPin) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"pio_ws2812_configure\","
                      "\"payload\":{\"pin\":2.5,\"num_leds\":1}}";
    EXPECT_TRUE(handle_websocket_message(msg));
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

TEST_F(WebSocketHandlerTest, Ws2812ConfigureRejectsOutOfRangePin) {
    test_reset_last_queued_command();
    const char *too_high = "{\"type\":\"pio_ws2812_configure\","
                           "\"payload\":{\"pin\":256,\"num_leds\":1}}";
    EXPECT_TRUE(handle_websocket_message(too_high));
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
    test_reset_last_queued_command();
    const char *negative = "{\"type\":\"pio_ws2812_configure\","
                           "\"payload\":{\"pin\":-1,\"num_leds\":1}}";
    EXPECT_TRUE(handle_websocket_message(negative));
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

TEST_F(WebSocketHandlerTest, Ws2812ConfigureRejectsNonFiniteNumbers) {
    test_reset_last_queued_command();
    const char *msg = "{\"type\":\"pio_ws2812_configure\","
                      "\"payload\":{\"pin\":1e999,\"num_leds\":1}}";
    handle_websocket_message(msg);
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
    test_reset_last_queued_command();
    const char *num = "{\"type\":\"pio_ws2812_configure\","
                      "\"payload\":{\"pin\":8,\"num_leds\":1e999}}";
    handle_websocket_message(num);
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

TEST_F(WebSocketHandlerTest, Ws2812ConfigureRejectsInvalidNumLeds) {
    const char *messages[] = {
        "{\"type\":\"pio_ws2812_configure\",\"payload\":{\"pin\":8,\"num_leds\":0}}",
        "{\"type\":\"pio_ws2812_configure\",\"payload\":{\"pin\":8,\"num_leds\":1.5}}",
        "{\"type\":\"pio_ws2812_configure\",\"payload\":{\"pin\":8,\"num_leds\":\"1\"}}",
    };
    for (const char *msg : messages) {
        test_reset_last_queued_command();
        EXPECT_TRUE(handle_websocket_message(msg));
        EXPECT_EQ(test_get_last_queued_command(), nullptr) << msg;
    }
    test_reset_last_queued_command();
    const std::string too_many =
        "{\"type\":\"pio_ws2812_configure\",\"payload\":{\"pin\":8,\"num_leds\":" +
        std::to_string(MAX_LED_STRIP_PIXELS + 1) + "}}";
    EXPECT_TRUE(handle_websocket_message(too_many.c_str()));
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

TEST_F(WebSocketHandlerTest, Ws2812UpdateRejectsMalformedPixels) {
    const char *messages[] = {
        "{\"type\":\"pio_ws2812_update\",\"payload\":{\"pixels\":5}}",
        "{\"type\":\"pio_ws2812_update\",\"payload\":{\"pixels\":[]}}",
        "{\"type\":\"pio_ws2812_update\",\"payload\":{\"pixels\":[[1,2]]}}",
        "{\"type\":\"pio_ws2812_update\",\"payload\":{\"pixels\":[[1,2,3,4]]}}",
        "{\"type\":\"pio_ws2812_update\",\"payload\":{\"pixels\":[[1,2,3.5]]}}",
        "{\"type\":\"pio_ws2812_update\",\"payload\":{\"pixels\":[[-1,0,0]]}}",
        "{\"type\":\"pio_ws2812_update\",\"payload\":{\"pixels\":[[0,0,256]]}}",
        "{\"type\":\"pio_ws2812_update\",\"payload\":{\"pixels\":[[\"1\",0,0]]}}",
    };
    for (const char *msg : messages) {
        test_reset_last_queued_command();
        EXPECT_TRUE(handle_websocket_message(msg));
        EXPECT_EQ(test_get_last_queued_command(), nullptr) << msg;
    }
}

TEST_F(WebSocketHandlerTest, Ws2812UpdateRejectsTooManyPixels) {
    test_reset_last_queued_command();
    std::string pixels;
    for (int i = 0; i <= MAX_LED_STRIP_PIXELS; i++) {
        if (i) pixels += ",";
        pixels += "[0,0,0]";
    }
    const std::string msg =
        "{\"type\":\"pio_ws2812_update\",\"payload\":{\"pixels\":[" + pixels + "]}}";
    handle_websocket_message(msg.c_str());
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}

#ifndef CONFIG_DEVICESDK_LED_IS_ADDRESSABLE
TEST_F(WebSocketHandlerTest, Ws2812CommandsRejectedWithoutAddressableBuild) {
    EXPECT_FALSE(devicesdk_command_is_supported("pio_ws2812_configure"));
    EXPECT_FALSE(devicesdk_command_is_supported("pio_ws2812_update"));
    EXPECT_TRUE(handle_websocket_message(
        "{\"type\":\"pio_ws2812_configure\",\"payload\":{\"pin\":8,\"num_leds\":1}}"));
    EXPECT_TRUE(test_last_message_unknown());
}
#endif

TEST_F(WebSocketHandlerTest, ConfigureFailsafe) {
    test_reset_last_queued_command();
    EXPECT_TRUE(handle_websocket_message(
        "{\"type\":\"configure_failsafe\",\"id\":\"f1\",\"payload\":{\"timeout_ms\":30000,"
        "\"outputs\":[{\"pin\":4,\"state\":\"low\"},{\"pin\":5,\"state\":\"high\"}]}}"));
    const worker_command_t *last = test_get_last_queued_command();
    ASSERT_NE(last, nullptr);
    EXPECT_EQ(last->type, CMD_FAILSAFE_CONFIGURE);
    EXPECT_EQ(last->payload.failsafe.timeout_ms, 30000u);
    ASSERT_EQ(last->payload.failsafe.count, 2);
    EXPECT_EQ(last->payload.failsafe.outputs[0].pin, 4);
    EXPECT_FALSE(last->payload.failsafe.outputs[0].high);
    EXPECT_TRUE(last->payload.failsafe.outputs[1].high);
}

TEST_F(WebSocketHandlerTest, ConfigureFailsafeRejectsBadPayloads) {
    std::string many;
    for (int i = 0; i < 17; i++) many += std::string(i ? "," : "") + "{\"pin\":4,\"state\":\"low\"}";
    for (const std::string &payload : {
             std::string("{\"timeout_ms\":30000}"),
             std::string("{\"timeout_ms\":999,\"outputs\":[]}"),
             std::string("{\"timeout_ms\":30000,\"outputs\":[{\"pin\":4}]}"),
             std::string("{\"timeout_ms\":30000,\"outputs\":[{\"pin\":4,\"state\":\"on\"}]}"),
             std::string("{\"timeout_ms\":30000,\"outputs\":[7]}"),
             std::string("{\"timeout_ms\":30000,\"outputs\":[") + many + "]}",
         }) {
        test_reset_last_queued_command();
        handle_websocket_message(
            ("{\"type\":\"configure_failsafe\",\"payload\":" + payload + "}").c_str());
        EXPECT_EQ(test_get_last_queued_command(), nullptr) << payload;
    }
}

TEST_F(WebSocketHandlerTest, UartParityIsReadAsText) {
    const struct { const char *json; int parity; } cases[] = {
        {"", WORKER_PARITY_NONE},
        {",\"parity\":\"none\"", WORKER_PARITY_NONE},
        {",\"parity\":\"even\"", WORKER_PARITY_EVEN},
        {",\"parity\":\"odd\"", WORKER_PARITY_ODD},
    };
    const std::string base =
        "{\"type\":\"uart_configure\",\"payload\":{\"port\":1,\"tx_pin\":4,\"rx_pin\":5,\"baud_rate\":9600";
    for (const auto &c : cases) {
        test_reset_last_queued_command();
        handle_websocket_message((base + c.json + "}}").c_str());
        const worker_command_t *queued = test_get_last_queued_command();
        ASSERT_NE(queued, nullptr) << c.json;
        EXPECT_EQ(queued->payload.uart_configure.parity, c.parity) << c.json;
    }
    test_reset_last_queued_command();
    handle_websocket_message((base + ",\"parity\":\"mark\"}}").c_str());
    EXPECT_EQ(test_get_last_queued_command(), nullptr);
}
