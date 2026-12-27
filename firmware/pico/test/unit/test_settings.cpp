#include <gtest/gtest.h>

#include <cstring>
#include <memory>
#include <string>

#include "settings.h"

namespace {

settings_record_t g_flash[2];
int g_write_limit;  // bytes until the power fails; -1: it does not

const settings_record_t* at(int copy) { return &g_flash[copy]; }

bool write(int copy, const settings_record_t* record) {
    memset(&g_flash[copy], 0xFF, sizeof(g_flash[copy]));
    const size_t size = g_write_limit < 0 ? sizeof(*record) : (size_t)g_write_limit;
    memcpy(&g_flash[copy], record, size);
    return size == sizeof(*record);
}

const settings_io_t kIo = {at, write};

std::unique_ptr<settings_record_t> image(const char* ssid) {
    auto record = std::make_unique<settings_record_t>();
    strcpy(record->settings.ssid, ssid);
    strcpy(record->settings.token, "token");
    strcpy(record->settings.ca[1], "second CA");
    return record;
}

class Settings : public ::testing::Test {
protected:
    void SetUp() override {
        memset(g_flash, 0xFF, sizeof(g_flash));
        g_write_limit = -1;
    }
};

}  // namespace

TEST_F(Settings, AnImageFromTheServerIsStoredOnce) {
    const settings_record_t* chosen = settings_choose(&kIo, image("home").get(), true);
    ASSERT_NE(chosen, nullptr);
    EXPECT_STREQ(chosen->settings.ssid, "home");
    EXPECT_STREQ(chosen->settings.ca[1], "second CA");
    const uint32_t seq = chosen->seq;
    chosen = settings_choose(&kIo, image("home").get(), true);
    ASSERT_NE(chosen, nullptr);
    EXPECT_EQ(chosen->seq, seq);
}

TEST_F(Settings, AnUpdateKeepsThem) {
    settings_choose(&kIo, image("home").get(), true);
    const settings_record_t* chosen = settings_choose(&kIo, image("placeholder").get(), false);
    ASSERT_NE(chosen, nullptr);
    EXPECT_STREQ(chosen->settings.ssid, "home");
}

TEST_F(Settings, AnImageWithoutSettingsHasNone) {
    EXPECT_EQ(settings_choose(&kIo, image("placeholder").get(), false), nullptr);
    EXPECT_EQ(settings_newest(&kIo), nullptr);
}

TEST_F(Settings, WhatTheUserTypedStaysUntilANewImage) {
    const settings_record_t* stored = settings_choose(&kIo, image("home").get(), true);
    auto typed = std::make_unique<settings_record_t>(*stored);
    strcpy(typed->settings.ssid, "phone");
    ASSERT_TRUE(settings_store(&kIo, typed.get()));
    EXPECT_STREQ(settings_choose(&kIo, image("home").get(), true)->settings.ssid, "phone");
    EXPECT_STREQ(settings_choose(&kIo, image("office").get(), true)->settings.ssid, "office");
}

TEST_F(Settings, APowerCutKeepsTheOldOnes) {
    settings_choose(&kIo, image("home").get(), true);
    for (int limit : {0, 4, 100, 5000, 8191}) {
        g_write_limit = limit;
        auto next = image("office");
        EXPECT_FALSE(settings_store(&kIo, next.get()));
        ASSERT_NE(settings_newest(&kIo), nullptr);
        EXPECT_STREQ(settings_newest(&kIo)->settings.ssid, "home");
    }
}

TEST_F(Settings, TheNewestWinsAlsoAfterTheCounterWraps) {
    auto record = image("old");
    settings_store(&kIo, record.get());
    g_flash[0].seq = UINT32_MAX;
    auto next = image("new");
    ASSERT_TRUE(settings_store(&kIo, next.get()));
    EXPECT_EQ(next->seq, 0u);
    EXPECT_STREQ(settings_newest(&kIo)->settings.ssid, "new");
}

TEST_F(Settings, ReadsTheKeys) {
    uint8_t slot[256] = {2, 3, 0, 'a', 'b', 'c', 1, 0, 'x'};
    settings_t settings = {};
    settings_parse_keys(slot, sizeof(slot), &settings);
    ASSERT_EQ(settings.key_count, 2);
    EXPECT_EQ(settings.key_size[0], 3);
    EXPECT_EQ(memcmp(settings.keys[0], "abc", 3), 0);
    EXPECT_EQ(settings.key_size[1], 1);
    char id[17];
    settings_key_id(&settings, 0, id);
    EXPECT_STREQ(id, "ba7816bf8f01cfea");
}

TEST_F(Settings, RefusesKeysThatAreNotValid) {
    settings_t settings = {};
    uint8_t marker[256] = "PICO-KEYS\n";
    settings_parse_keys(marker, sizeof(marker), &settings);
    EXPECT_EQ(settings.key_count, 0);
    uint8_t long_key[256] = {1, SETTINGS_KEY_BYTES + 1, 0};
    settings_parse_keys(long_key, sizeof(long_key), &settings);
    EXPECT_EQ(settings.key_count, 0);
    uint8_t cut[4] = {1, 5, 0, 'a'};
    settings_parse_keys(cut, sizeof(cut), &settings);
    EXPECT_EQ(settings.key_count, 0);
}
