#include <gtest/gtest.h>

extern "C" {
#include "boot_reason.h"
}

TEST(BootReason, MatchesThePicoVocabulary) {
    EXPECT_STREQ(devicesdk_reset_reason_name(DEVICESDK_RST_POWERON, false), "power_on");
    EXPECT_STREQ(devicesdk_reset_reason_name(DEVICESDK_RST_WDT, false), "watchdog");
    EXPECT_STREQ(devicesdk_reset_reason_name(DEVICESDK_RST_INT_WDT, false), "watchdog");
    EXPECT_STREQ(devicesdk_reset_reason_name(DEVICESDK_RST_SW, true), "command_reboot");
}

TEST(BootReason, EspSpecificReasons) {
    EXPECT_STREQ(devicesdk_reset_reason_name(DEVICESDK_RST_PANIC, false), "panic");
    EXPECT_STREQ(devicesdk_reset_reason_name(DEVICESDK_RST_TASK_WDT, false), "task_wdt");
    EXPECT_STREQ(devicesdk_reset_reason_name(DEVICESDK_RST_BROWNOUT, false), "brownout");
    EXPECT_STREQ(devicesdk_reset_reason_name(DEVICESDK_RST_DEEPSLEEP, false), "deepsleep");
    EXPECT_STREQ(devicesdk_reset_reason_name(DEVICESDK_RST_EXT, false), "external");
    EXPECT_STREQ(devicesdk_reset_reason_name(DEVICESDK_RST_SDIO, false), "sdio");
    EXPECT_STREQ(devicesdk_reset_reason_name(DEVICESDK_RST_SW, false), "software");
    EXPECT_STREQ(devicesdk_reset_reason_name(DEVICESDK_RST_UNKNOWN, false), "unknown");
    EXPECT_STREQ(devicesdk_reset_reason_name(42, false), "unknown");
}

TEST(BootReason, StaleMarkerDoesNotMaskAPowerOn) {
    // A command marker left by a failed reboot must not turn a real power-on
    // into "command_reboot".
    EXPECT_STREQ(devicesdk_reset_reason_name(DEVICESDK_RST_POWERON, true), "power_on");
    EXPECT_STREQ(devicesdk_reset_reason_name(DEVICESDK_RST_BROWNOUT, true), "brownout");
}
