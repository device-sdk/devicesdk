#include <gtest/gtest.h>
extern "C" {
#include "config_seed.h"
}

TEST(ConfigSeed, UnpatchedImageNeverOverwritesOrSeedsNvs) {
    EXPECT_EQ(devicesdk_config_seed_decide(false, true, false, false),
              CONFIG_USE_COMPILED_UNPATCHED);
    EXPECT_EQ(devicesdk_config_seed_decide(true, true, true, true),
              CONFIG_USE_NVS);
    EXPECT_EQ(devicesdk_config_seed_decide(true, true, false, false),
              CONFIG_USE_NVS);
}

TEST(ConfigSeed, PatchedImageSeedsEmptyOrPartialNvs) {
    EXPECT_EQ(devicesdk_config_seed_decide(false, false, false, false),
              CONFIG_SEED_FROM_COMPILED);
    EXPECT_EQ(devicesdk_config_seed_decide(false, false, true, true),
              CONFIG_SEED_FROM_COMPILED);
}

TEST(ConfigSeed, NewUsbConfigRefreshesOnAnyFieldChange) {
    EXPECT_EQ(devicesdk_config_seed_decide(true, false, false, false),
              CONFIG_REFRESH_FROM_COMPILED);
    EXPECT_EQ(devicesdk_config_seed_decide(true, false, true, false),
              CONFIG_REFRESH_FROM_COMPILED);
    EXPECT_EQ(devicesdk_config_seed_decide(true, false, true, true),
              CONFIG_USE_NVS);
}
