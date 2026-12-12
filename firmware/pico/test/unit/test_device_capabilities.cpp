#include <gtest/gtest.h>

#include <string>

#include "device_capabilities.h"
#include "picojson.h"

TEST(DeviceCapabilities, AnnouncesProtocolIdentityLimitsAndCommands) {
    std::string frame = devicesdk_build_connected_message("0.6.2", "pico2-w");

    picojson::value v;
    ASSERT_TRUE(picojson::parse(v, frame).empty());
    ASSERT_TRUE(v.is<picojson::object>());
    const picojson::object& root = v.get<picojson::object>();
    ASSERT_TRUE(root.at("type").is<std::string>());
    EXPECT_EQ(root.at("type").get<std::string>(), "device_connected");

    const picojson::object& payload = root.at("payload").get<picojson::object>();
    EXPECT_EQ((int)payload.at("protocol").get<double>(), DEVICESDK_PROTOCOL_VERSION);
    EXPECT_EQ(payload.at("firmware_version").get<std::string>(), "0.6.2");
    EXPECT_EQ(payload.at("device_type").get<std::string>(), "pico2-w");

    const picojson::object& limits = payload.at("limits").get<picojson::object>();
    EXPECT_EQ((int)limits.at("max_frame_bytes").get<double>(), DEVICESDK_MAX_FRAME_BYTES);
    // Contract: the announced frame bound is the real command-frame cap
    // (4608 = 4096-byte payload + type/id envelope), matching the core default
    // used by buildDeviceConnectedFrame.
    EXPECT_EQ(DEVICESDK_MAX_FRAME_BYTES, 4608);
    EXPECT_EQ((int)limits.at("max_command_payload_bytes").get<double>(),
              DEVICESDK_MAX_COMMAND_PAYLOAD_BYTES);

    const picojson::array& caps = payload.at("capabilities").get<picojson::array>();
    EXPECT_EQ(caps.size(), DEVICESDK_COMMAND_CAPABILITY_COUNT);
    bool has_display = false;
    for (const auto& cap : caps) {
        if (cap.get<std::string>() == "display_update") has_display = true;
    }
    EXPECT_TRUE(has_display);

    // Telemetry is optional: absent unless the caller supplies it.
    EXPECT_EQ(payload.count("telemetry"), 0u);
}

TEST(DeviceCapabilities, IncludesOptionalTelemetryWithoutBreakingRequiredFields) {
    devicesdk_telemetry_t telemetry{};
    telemetry.present = true;
    telemetry.uptime_ms = 123456;
    telemetry.free_heap_bytes = 98765;
    telemetry.rssi_dbm = -61;
    telemetry.reset_reason = "watchdog";

    std::string frame =
        devicesdk_build_connected_message("0.6.2", "pico-w", &telemetry);
    picojson::value v;
    ASSERT_TRUE(picojson::parse(v, frame).empty());

    const picojson::object& payload =
        v.get<picojson::object>().at("payload").get<picojson::object>();
    const picojson::object& t = payload.at("telemetry").get<picojson::object>();
    EXPECT_EQ((long)t.at("uptime_ms").get<double>(), 123456L);
    EXPECT_EQ((long)t.at("free_heap_bytes").get<double>(), 98765L);
    EXPECT_EQ((int)t.at("rssi_dbm").get<double>(), -61);
    EXPECT_EQ(t.at("reset_reason").get<std::string>(), "watchdog");

    // Required handshake fields still present.
    EXPECT_TRUE(payload.count("capabilities") == 1);
    EXPECT_TRUE(payload.count("limits") == 1);
}

TEST(DeviceCapabilities, SupportsEveryAdvertisedCommand) {
    // The advertised list is the dispatcher's allow-list; spot-check the ones
    // added by the latest feature work.
    EXPECT_TRUE(devicesdk_command_is_supported("display_update"));
    EXPECT_TRUE(devicesdk_command_is_supported("pio_ws2812_update"));
    EXPECT_TRUE(devicesdk_command_is_supported("uart_configure"));
    EXPECT_FALSE(devicesdk_command_is_supported("set_pin_config"));
    EXPECT_FALSE(devicesdk_command_is_supported(nullptr));
    EXPECT_FALSE(devicesdk_command_is_supported(""));
}
