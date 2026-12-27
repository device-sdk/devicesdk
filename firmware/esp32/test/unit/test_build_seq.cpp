#include <gtest/gtest.h>

extern "C" {
#include "build_seq.h"
}

TEST(BuildSeq, ParsesTheVersionSuffix) {
    uint32_t seq = 0;
    ASSERT_TRUE(devicesdk_build_version_parse("0.3.3+0000000001", &seq));
    EXPECT_EQ(seq, 1u);
    ASSERT_TRUE(devicesdk_build_version_parse("1.2.3+4294967295", &seq));
    EXPECT_EQ(seq, 0xFFFFFFFFu);
    ASSERT_TRUE(devicesdk_build_version_parse("10.20.30+0000000042", &seq));
    EXPECT_EQ(seq, 42u);
}

TEST(BuildSeq, RejectsAnythingOutsideTheCanonicalFormat) {
    const char *invalid[] = {
        "",
        "0.3.3",
        "0.3.3+1",
        "0.3.3+000000001",      // 9 digits
        "0.3.3+00000000001",    // 11 digits
        "0.3.3+00000000a1",
        "0.3+0000000001",
        "0.3.3.4+0000000001",
        "a.3.3+0000000001",
        "+0000000001",
        " 0.3.3+0000000001",
        "0.3.3+0000000001 ",
        "0.3.3+4294967296",     // > uint32
    };
    uint32_t seq = 0;
    for (const char *version : invalid) {
        EXPECT_FALSE(devicesdk_build_version_parse(version, &seq)) << version;
    }
    EXPECT_FALSE(devicesdk_build_version_parse(nullptr, &seq));
}

TEST(BuildSeq, AntiDowngradePolicy) {
    EXPECT_EQ(devicesdk_build_seq_check(41, 42, 0, 0), DEVICESDK_BUILD_SEQ_ACCEPT);
    EXPECT_EQ(devicesdk_build_seq_check(42, 42, 0, 0),
              DEVICESDK_BUILD_SEQ_REJECT_NOT_NEWER);
    EXPECT_EQ(devicesdk_build_seq_check(42, 41, 0, 0),
              DEVICESDK_BUILD_SEQ_REJECT_NOT_NEWER);
    EXPECT_EQ(devicesdk_build_seq_check(41, 42, 50, 0),
              DEVICESDK_BUILD_SEQ_REJECT_BELOW_FLOOR);
    EXPECT_EQ(devicesdk_build_seq_check(41, 42, 0, 43),
              DEVICESDK_BUILD_SEQ_REJECT_BELOW_MIN);
    EXPECT_EQ(devicesdk_build_seq_check(41, 42, 42, 42),
              DEVICESDK_BUILD_SEQ_ACCEPT);
}

TEST(BuildSeq, OtaPathRejectsInjectionAndUsesSignedBuild) {
    char out[128];
    ASSERT_TRUE(devicesdk_ota_build_path("proj-1", "dev_2", 42, out, sizeof(out)));
    EXPECT_STREQ(out, "/v1/projects/proj-1/devices/dev_2/ota/42");
    EXPECT_FALSE(devicesdk_ota_build_path("proj/../x", "dev", 1, out, sizeof(out)));
    EXPECT_FALSE(devicesdk_ota_build_path("proj", "dev@evil", 1, out, sizeof(out)));
    EXPECT_FALSE(devicesdk_ota_build_path("proj", "dev\r\nX: y", 1, out, sizeof(out)));
}

TEST(BuildSeq, OtaOfferMatchesTheSignedManifest) {
    EXPECT_TRUE(devicesdk_ota_offer_fields_match(
        "esp32c61-8mb", 7, 1234, "abc", "esp32c61-8mb", 7, 1234, "abc"));
    EXPECT_FALSE(devicesdk_ota_offer_fields_match(
        "esp32c61-8mb", 8, 1234, "abc", "esp32c61-8mb", 7, 1234, "abc"));
    EXPECT_FALSE(devicesdk_ota_offer_fields_match(
        "esp32c61-8mb", 7, 1235, "abc", "esp32c61-8mb", 7, 1234, "abc"));
    EXPECT_FALSE(devicesdk_ota_offer_fields_match(
        "esp32c61-8mb", 7, 1234, "abd", "esp32c61-8mb", 7, 1234, "abc"));
    EXPECT_FALSE(devicesdk_ota_offer_fields_match(
        "esp32-8mb", 7, 1234, "abc", "esp32c61-8mb", 7, 1234, "abc"));
}

TEST(BuildSeq, OtaTargetMustMatchTheCompiledDeviceType) {
    EXPECT_TRUE(devicesdk_ota_target_supported("esp32c61-8mb", "esp32c61"));
    EXPECT_TRUE(devicesdk_ota_target_supported("esp32-4mb", "esp32"));
    EXPECT_FALSE(devicesdk_ota_target_supported("esp32c3-4mb", "esp32"));
    EXPECT_FALSE(devicesdk_ota_target_supported("esp32-16mb", "esp32"));
    EXPECT_FALSE(devicesdk_ota_target_supported("esp32-8mb", "esp32c61"));
    EXPECT_FALSE(devicesdk_ota_target_supported("esp32c61", "esp32c61"));
    EXPECT_FALSE(devicesdk_ota_target_supported("", "esp32c61"));
}

TEST(BuildSeq, FloorOnlyRises) {
    EXPECT_EQ(devicesdk_build_seq_floor_next(0, 7), 7u);
    EXPECT_EQ(devicesdk_build_seq_floor_next(7, 7), 7u);
    EXPECT_EQ(devicesdk_build_seq_floor_next(7, 3), 7u);
    EXPECT_EQ(devicesdk_build_seq_floor_next(7, 9), 9u);
}
