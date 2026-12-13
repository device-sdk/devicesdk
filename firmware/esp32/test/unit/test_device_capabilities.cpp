#include <gtest/gtest.h>

#include <cstring>
#include <set>
#include <string>
#include <vector>

extern "C" {
#include "cJSON.h"
#include "device_capabilities.h"
#include "websocket_handler.h"
}

TEST(DeviceCapabilities, TableIsNotEmptyAndUnique) {
    ASSERT_GT(DEVICESDK_COMMAND_CAPABILITY_COUNT, 0u);
    std::set<std::string> seen;
    for (size_t i = 0; i < DEVICESDK_COMMAND_CAPABILITY_COUNT; i++) {
        const char *name = DEVICESDK_COMMAND_CAPABILITIES[i];
        ASSERT_NE(name, nullptr);
        EXPECT_TRUE(seen.insert(name).second) << "duplicate: " << name;
    }
}

TEST(DeviceCapabilities, CoversImplementedSurfaceAndExcludesMissingHandlers) {
    for (const char *required : {"reboot", "set_gpio_state", "get_pin_state",
                                 "i2c_scan", "onewire_search", "spi_read",
                                 "uart_read", "display_update"}) {
        EXPECT_TRUE(devicesdk_command_is_supported(required)) << required;
    }
    // No firmware implements set_pin_config yet. pio_ws2812_* is only present
    // when the addressable-LED build flag is set; the table is the source of
    // truth for both the handshake and the dispatcher gate.
    EXPECT_FALSE(devicesdk_command_is_supported("set_pin_config"));
#ifdef CONFIG_DEVICESDK_LED_IS_ADDRESSABLE
    EXPECT_TRUE(devicesdk_command_is_supported("pio_ws2812_configure"));
    EXPECT_TRUE(devicesdk_command_is_supported("pio_ws2812_update"));
#else
    EXPECT_FALSE(devicesdk_command_is_supported("pio_ws2812_configure"));
    EXPECT_FALSE(devicesdk_command_is_supported("pio_ws2812_update"));
#endif
    EXPECT_FALSE(devicesdk_command_is_supported("definitely_not_a_command"));
    EXPECT_FALSE(devicesdk_command_is_supported(NULL));
}

TEST(DeviceCapabilities, EveryCapabilityIsDispatched) {
    // The handshake must never advertise a command the dispatcher refuses.
    for (size_t i = 0; i < DEVICESDK_COMMAND_CAPABILITY_COUNT; i++) {
        const std::string message =
            std::string("{\"type\":\"") + DEVICESDK_COMMAND_CAPABILITIES[i] +
            "\",\"payload\":{}}";
        EXPECT_TRUE(handle_websocket_message(message.c_str()))
            << DEVICESDK_COMMAND_CAPABILITIES[i];
        EXPECT_FALSE(test_last_message_unknown())
            << "capability without dispatch branch: "
            << DEVICESDK_COMMAND_CAPABILITIES[i];
    }
}

TEST(DeviceCapabilities, UnknownCommandIsRejectedByTheGate) {
    EXPECT_TRUE(handle_websocket_message("{\"type\":\"not_a_command\",\"payload\":{}}"));
    EXPECT_TRUE(test_last_message_unknown());
}

TEST(DeviceCapabilities, ConnectedMessageCarriesProtocolCapabilitiesAndLimits) {
    char buf[DEVICESDK_CONNECTED_MESSAGE_MAX_LEN];
    ASSERT_TRUE(devicesdk_build_connected_message("9.9.9", "esp32c61", nullptr, buf,
                                                  sizeof(buf)));

    cJSON *root = cJSON_Parse(buf);
    ASSERT_NE(root, nullptr);
    cJSON *type = cJSON_GetObjectItem(root, "type");
    ASSERT_TRUE(cJSON_IsString(type));
    EXPECT_STREQ(type->valuestring, "device_connected");

    cJSON *payload = cJSON_GetObjectItem(root, "payload");
    ASSERT_TRUE(cJSON_IsObject(payload));
    cJSON *protocol = cJSON_GetObjectItem(payload, "protocol");
    ASSERT_TRUE(cJSON_IsNumber(protocol));
    EXPECT_EQ(protocol->valueint, DEVICESDK_PROTOCOL_VERSION);
    EXPECT_STREQ(cJSON_GetObjectItem(payload, "firmware_version")->valuestring,
                 "9.9.9");
    EXPECT_STREQ(cJSON_GetObjectItem(payload, "device_type")->valuestring,
                 "esp32c61");

    cJSON *caps = cJSON_GetObjectItem(payload, "capabilities");
    ASSERT_TRUE(cJSON_IsArray(caps));
    EXPECT_EQ((size_t)cJSON_GetArraySize(caps), DEVICESDK_COMMAND_CAPABILITY_COUNT);

    cJSON *limits = cJSON_GetObjectItem(payload, "limits");
    ASSERT_TRUE(cJSON_IsObject(limits));
    EXPECT_EQ(cJSON_GetObjectItem(limits, "max_frame_bytes")->valueint,
              DEVICESDK_MAX_FRAME_BYTES);
    EXPECT_EQ(cJSON_GetObjectItem(limits, "max_command_payload_bytes")->valueint,
              DEVICESDK_MAX_COMMAND_PAYLOAD_BYTES);
    cJSON_Delete(root);
}

TEST(DeviceCapabilities, HandshakeWithAllCapabilitiesFitsTheFirmwareBuffer) {
    char buf[DEVICESDK_CONNECTED_MESSAGE_MAX_LEN];
    ASSERT_TRUE(devicesdk_build_connected_message("9.9.9", "esp32c61", nullptr, buf,
                                                  sizeof(buf)));
    EXPECT_LT(strlen(buf), sizeof(buf));
    EXPECT_LT(strlen(buf), DEVICESDK_CONNECTED_MESSAGE_MAX_LEN);
#ifdef CONFIG_DEVICESDK_LED_IS_ADDRESSABLE
    EXPECT_EQ(DEVICESDK_COMMAND_CAPABILITY_COUNT, 26u);
#else
    EXPECT_EQ(DEVICESDK_COMMAND_CAPABILITY_COUNT, 24u);
#endif

    cJSON *root = cJSON_Parse(buf);
    ASSERT_NE(root, nullptr);
    cJSON *payload = cJSON_GetObjectItem(root, "payload");
    ASSERT_TRUE(cJSON_IsObject(payload));
    cJSON *caps = cJSON_GetObjectItem(payload, "capabilities");
    ASSERT_TRUE(cJSON_IsArray(caps));
    EXPECT_EQ((size_t)cJSON_GetArraySize(caps), DEVICESDK_COMMAND_CAPABILITY_COUNT);
    cJSON_Delete(root);
}

TEST(DeviceCapabilities, ConnectedMessageCarriesOptionalTelemetry) {
    char buf[DEVICESDK_CONNECTED_MESSAGE_MAX_LEN];
    devicesdk_telemetry_t telemetry = {
        .uptime_ms = 123456,
        .free_heap_bytes = 98765,
        .largest_free_block_bytes = 54321,
        .has_rssi = true,
        .rssi_dbm = -61,
        .reset_reason = "command_reboot",
    };
    ASSERT_TRUE(devicesdk_build_connected_message("9.9.9", "esp32c61",
                                                  &telemetry, buf, sizeof(buf)));
    cJSON *root = cJSON_Parse(buf);
    ASSERT_NE(root, nullptr);
    cJSON *payload = cJSON_GetObjectItem(root, "payload");
    ASSERT_TRUE(cJSON_IsObject(payload));
    cJSON *t = cJSON_GetObjectItem(payload, "telemetry");
    ASSERT_TRUE(cJSON_IsObject(t));
    EXPECT_EQ(cJSON_GetObjectItem(t, "uptime_ms")->valuedouble, 123456.0);
    EXPECT_EQ(cJSON_GetObjectItem(t, "free_heap_bytes")->valuedouble, 98765.0);
    EXPECT_EQ(cJSON_GetObjectItem(t, "largest_free_block_bytes")->valuedouble,
              54321.0);
    EXPECT_EQ(cJSON_GetObjectItem(t, "rssi_dbm")->valueint, -61);
    EXPECT_STREQ(cJSON_GetObjectItem(t, "reset_reason")->valuestring,
                 "command_reboot");
    cJSON_Delete(root);
}

TEST(DeviceCapabilities, HandshakeWithTelemetryFitsTheBuffer) {
    char buf[DEVICESDK_CONNECTED_MESSAGE_MAX_LEN];
    devicesdk_telemetry_t telemetry = {
        .uptime_ms = 0xFFFFFFFFu,
        .free_heap_bytes = 0xFFFFFFFFu,
        .largest_free_block_bytes = 0xFFFFFFFFu,
        .has_rssi = true,
        .rssi_dbm = -127,
        .reset_reason = "command_reboot",
    };
    ASSERT_TRUE(devicesdk_build_connected_message("99.99.99", "esp32c61",
                                                  &telemetry, buf, sizeof(buf)));
    EXPECT_LT(strlen(buf), sizeof(buf));
    cJSON *root = cJSON_Parse(buf);
    ASSERT_NE(root, nullptr);
    cJSON *caps = cJSON_GetObjectItem(cJSON_GetObjectItem(root, "payload"),
                                      "capabilities");
    ASSERT_TRUE(cJSON_IsArray(caps));
    EXPECT_EQ((size_t)cJSON_GetArraySize(caps), DEVICESDK_COMMAND_CAPABILITY_COUNT);
    cJSON_Delete(root);
}

TEST(DeviceCapabilities, TelemetryOmitsRssiWhenNotAssociated) {
    char buf[DEVICESDK_CONNECTED_MESSAGE_MAX_LEN];
    devicesdk_telemetry_t telemetry = {
        .uptime_ms = 10,
        .free_heap_bytes = 20,
        .largest_free_block_bytes = 30,
        .has_rssi = false,
        .rssi_dbm = 0,
        .reset_reason = "power_on",
    };
    ASSERT_TRUE(devicesdk_build_connected_message("9.9.9", "esp32c61",
                                                  &telemetry, buf, sizeof(buf)));
    cJSON *root = cJSON_Parse(buf);
    ASSERT_NE(root, nullptr);
    cJSON *t = cJSON_GetObjectItem(cJSON_GetObjectItem(root, "payload"), "telemetry");
    ASSERT_TRUE(cJSON_IsObject(t));
    EXPECT_EQ(cJSON_GetObjectItem(t, "rssi_dbm"), nullptr);
    EXPECT_EQ(cJSON_GetObjectItem(t, "uptime_ms")->valuedouble, 10.0);
    cJSON_Delete(root);
}

TEST(DeviceCapabilities, ConnectedMessageOmitsTelemetryWhenNotSupplied) {
    char buf[DEVICESDK_CONNECTED_MESSAGE_MAX_LEN];
    ASSERT_TRUE(devicesdk_build_connected_message("9.9.9", "esp32c61", nullptr,
                                                  buf, sizeof(buf)));
    cJSON *root = cJSON_Parse(buf);
    ASSERT_NE(root, nullptr);
    cJSON *payload = cJSON_GetObjectItem(root, "payload");
    ASSERT_TRUE(cJSON_IsObject(payload));
    EXPECT_EQ(cJSON_GetObjectItem(payload, "telemetry"), nullptr);
    cJSON_Delete(root);
}

TEST(DeviceCapabilities, ConnectedMessageRefusesASmallBuffer) {
    char small[64];
    EXPECT_FALSE(devicesdk_build_connected_message("9.9.9", "esp32c61", nullptr, small,
                                                   sizeof(small)));
}
