#include <gtest/gtest.h>
extern "C" {
#include "config_store.h"
}

#include <cstring>
#include <string>
#include <vector>

namespace {
struct FakeNvs {
    bool fail_set = false;
    bool fail_blob = false;
    bool fail_commit = false;
    int calls = 0;
    int erases = 0;
    int commits = 0;
    bool blob_written = false;
    std::vector<std::string> erased;
};

int fake_set_str(void *ctx, const char *, const char *) {
    auto *nvs = static_cast<FakeNvs *>(ctx);
    nvs->calls++;
    return nvs->fail_set ? 1 : 0;
}
int fake_set_blob(void *ctx, const char *, const void *, size_t) {
    auto *nvs = static_cast<FakeNvs *>(ctx);
    nvs->blob_written = true;
    return nvs->fail_blob ? 1 : 0;
}
int fake_erase(void *ctx, const char *key) {
    auto *nvs = static_cast<FakeNvs *>(ctx);
    nvs->erases++;
    nvs->erased.emplace_back(key);
    return 0;
}
int fake_commit(void *ctx) {
    auto *nvs = static_cast<FakeNvs *>(ctx);
    nvs->commits++;
    return nvs->fail_commit ? 1 : 0;
}
const devicesdk_config_store_ops_t OPS = {fake_set_str, fake_set_blob, fake_erase,
                                          fake_commit};
const char *const FIELDS[][2] = {
    {"wifi_ssid", "s"},    {"wifi_pass", "p"}, {"api_token", "t"},
    {"api_host", "h"},     {"project_id", "j"}, {"device_id", "d"},
};
}  // namespace

TEST(ConfigStore, CommitsAllFieldsAndHash) {
    FakeNvs nvs;
    uint8_t hash[32] = {0};
    EXPECT_TRUE(devicesdk_config_store(&OPS, &nvs, FIELDS, 6, hash));
    EXPECT_EQ(nvs.calls, 6);
    EXPECT_TRUE(nvs.blob_written);
    EXPECT_EQ(nvs.commits, 1);
    EXPECT_EQ(nvs.erases, 0);
}

TEST(ConfigStore, FieldFailureSkipsHashAndRollsBack) {
    FakeNvs nvs;
    nvs.fail_set = true;
    uint8_t hash[32] = {0};
    EXPECT_FALSE(devicesdk_config_store(&OPS, &nvs, FIELDS, 6, hash));
    EXPECT_FALSE(nvs.blob_written);
    EXPECT_EQ(nvs.erases, 7);
    EXPECT_EQ(nvs.commits, 1);
}

TEST(ConfigStore, HashFailureRollsBackTheFields) {
    FakeNvs nvs;
    nvs.fail_blob = true;
    uint8_t hash[32] = {0};
    EXPECT_FALSE(devicesdk_config_store(&OPS, &nvs, FIELDS, 6, hash));
    EXPECT_EQ(nvs.erases, 7);
    EXPECT_EQ(nvs.commits, 1);
}

TEST(ConfigStore, CommitFailureIsReportedForTheNextBoot) {
    FakeNvs nvs;
    nvs.fail_commit = true;
    uint8_t hash[32] = {0};
    EXPECT_FALSE(devicesdk_config_store(&OPS, &nvs, FIELDS, 6, hash));
    EXPECT_TRUE(nvs.blob_written);
    EXPECT_GE(nvs.commits, 1);
}
