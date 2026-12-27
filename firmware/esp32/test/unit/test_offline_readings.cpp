#include <gtest/gtest.h>
#include <string>
#include <vector>

extern "C" {
#include "offline_readings.h"
}

namespace {

uint8_t g_flash[READING_LOG_SIZE];
bool g_cut_power = false;  // The next write stops in the middle
int g_erases = 0;

bool flash_read(uint32_t offset, void *data, size_t size) {
    if (offset + size > sizeof(g_flash)) return false;
    memcpy(data, g_flash + offset, size);
    return true;
}
bool flash_write(uint32_t offset, const void *data, size_t size) {
    if (offset + size > sizeof(g_flash)) return false;
    if (g_cut_power) size /= 2;
    for (size_t i = 0; i < size; i++) g_flash[offset + i] &= static_cast<const uint8_t *>(data)[i];
    return true;
}
bool flash_erase(uint32_t offset) {
    memset(g_flash + offset, 0xFF, READING_LOG_SECTOR_SIZE);
    g_erases++;
    return true;
}
const reading_log_io_t kFlash = {flash_read, flash_write, flash_erase};
constexpr uint32_t kMagic = 0x12345678;

float g_value = 0;
std::vector<bool> g_again;
std::vector<std::string> g_sent;
offline_config_t g_saved;
int g_saves = 0;

bool read_sensor(const offline_reading_t *reading, bool again, float *value) {
    g_again.push_back(again);
    *value = g_value;
    return reading->pin != 13;
}
void send_message(const char *json) { g_sent.push_back(json); }
bool save_config(const offline_config_t *config) {
    g_saved = *config;
    g_saves++;
    return true;
}
const offline_io_t kIo = {read_sensor, send_message, save_config};

class OfflineReadingsTest : public ::testing::Test {
protected:
    offline_state_t state;
    uint32_t uptime = 0;
    uint32_t real_time = 1800000000;
    bool connected = false;

    void SetUp() override {
        memset(g_flash, 0xFF, sizeof(g_flash));
        g_cut_power = false;
        g_erases = g_saves = 0;
        g_value = 0;
        g_again.clear();
        g_sent.clear();
        memset(&g_saved, 0, sizeof(g_saved));
        offline_init(&state, nullptr, &kFlash, kMagic);
    }

    static offline_config_t config(uint32_t count, uint32_t every_s = 60) {
        offline_config_t config;
        memset(&config, 0, sizeof(config));
        config.every_s = every_s;
        config.count = count;
        for (uint32_t i = 0; i < count; i++) {
            snprintf(config.readings[i].entity_id, sizeof(config.readings[i].entity_id), "r%u", (unsigned)i);
            config.readings[i].scale = 1;
        }
        return config;
    }

    void run(uint32_t seconds) {
        for (uint32_t i = 0; i < seconds; i++) {
            offline_run(&state, &kIo, connected, uptime);
            uptime++;
            real_time++;
        }
    }

    void answer() { offline_answered(&state, &kIo, state.batch, real_time, uptime); }

    void connect() {
        connected = true;
        run(1);
    }

    // Everything that the server gets until the board has no more.
    std::string upload() {
        std::string all;
        for (int i = 0; i < 1000 && state.waiting; i++) {
            const std::string &json = g_sent.back();
            size_t start = json.find('[') + 1;
            std::string readings = json.substr(start, json.rfind(']') - start);
            if (!readings.empty()) all += (all.empty() ? "" : ",") + readings;
            answer();
            run(1);
        }
        return all;
    }

    void power_cut(uint32_t off_s) {
        real_time += off_s;
        uptime = 0;
        connected = false;
        offline_init(&state, &g_saved, &kFlash, kMagic);
    }

    void set_up_and_disconnect(uint32_t count = 1) {
        connect();
        offline_config_t c = config(count);
        ASSERT_TRUE(offline_configure(&state, &kIo, &c, uptime));
        run(1);
        upload();
        connected = false;
    }

    static std::string reading(const char *name, const char *value, uint32_t at) {
        return std::string("{\"entity_id\":\"") + name + "\",\"value\":" + value + ",\"at\":" +
               std::to_string(at) + "}";
    }
};

TEST_F(OfflineReadingsTest, SilentWithoutConfiguration) {
    run(100);
    connect();
    run(100);
    EXPECT_TRUE(g_sent.empty());
    EXPECT_TRUE(g_again.empty());
}

TEST_F(OfflineReadingsTest, SendsWhatItReadWithTheTime) {
    set_up_and_disconnect(2);
    uint32_t start = real_time;
    g_value = 21.5;
    run(61);
    g_value = -3;
    run(60);
    connect();
    EXPECT_EQ(upload(), reading("r0", "21.5", start + 60) + "," + reading("r1", "21.5", start + 60) + "," +
                            reading("r0", "-3", start + 120) + "," + reading("r1", "-3", start + 120));
    EXPECT_EQ(state.log.waiting, 0u);
    size_t messages = g_sent.size();
    run(100);
    EXPECT_EQ(g_sent.size(), messages);
}

TEST_F(OfflineReadingsTest, ScaleAndSharedSensor) {
    connect();
    offline_config_t c = config(3);
    c.readings[0].source = OFFLINE_DHT_CELSIUS;
    c.readings[0].scale = 1.8f;
    c.readings[0].offset = 32;
    c.readings[1].source = OFFLINE_DHT_HUMIDITY;
    c.readings[2].pin = 13;  // Does not answer
    offline_configure(&state, &kIo, &c, uptime);
    run(1);
    upload();
    connected = false;
    g_value = 20;
    run(61);
    EXPECT_EQ(g_again, (std::vector<bool>{false, true, false}));
    uint32_t at = real_time - 1;
    connect();
    EXPECT_EQ(upload(), reading("r0", "68", at) + "," + reading("r1", "20", at));
}

TEST_F(OfflineReadingsTest, SurvivesPowerCutsAndCorrectsItsClock) {
    set_up_and_disconnect();
    uint32_t first = real_time + 60;
    run(61);
    power_cut(3600);
    // No server after the power cut: the board does not know how long it was off.
    uint32_t second = real_time + 60;
    run(61);
    connect();
    EXPECT_EQ(upload(), reading("r0", "0", first) + "," + reading("r0", "0", second));
}

TEST_F(OfflineReadingsTest, ReadingHalfWrittenIsSkipped) {
    set_up_and_disconnect();
    run(61);
    g_cut_power = true;
    run(60);
    g_cut_power = false;
    power_cut(1);
    EXPECT_EQ(state.log.waiting, 1u);
    run(61);
    EXPECT_EQ(state.log.waiting, 2u);
    power_cut(1);
    EXPECT_EQ(state.log.waiting, 2u);
}

TEST_F(OfflineReadingsTest, KeepsReadingsThatTheServerDidNotConfirm) {
    set_up_and_disconnect();
    run(20 * 60 + 1);
    ASSERT_EQ(state.log.waiting, 20u);
    connect();
    connected = false;  // Before the answer to the first 16
    run(1);
    EXPECT_EQ(state.log.waiting, 20u);
    power_cut(1);
    EXPECT_EQ(state.log.waiting, 20u);
    connect();
    answer();  // The time, after a restart
    run(1);
    answer();
    EXPECT_EQ(state.log.waiting, 4u);
    power_cut(1);
    EXPECT_EQ(state.log.waiting, 4u);
}

TEST_F(OfflineReadingsTest, WrongAnswersChangeNothing) {
    set_up_and_disconnect();
    run(61);
    connect();
    offline_answered(&state, &kIo, state.batch - 1, real_time, uptime);
    EXPECT_EQ(state.log.waiting, 1u);
}

TEST_F(OfflineReadingsTest, GivesUpWhenTheServerDoesNotAnswer) {
    set_up_and_disconnect();
    size_t before = g_sent.size();
    run(61);
    connect();
    run(200);
    EXPECT_EQ(g_sent.size() - before, (size_t)OFFLINE_TRIES);
    EXPECT_EQ(state.log.waiting, 1u);
}

TEST_F(OfflineReadingsTest, FullFlashDropsTheOldest) {
    set_up_and_disconnect(8);
    uint32_t readings = 0;
    while (g_erases < 30) {
        run(60);
        readings += 8;
        g_value++;
    }
    EXPECT_LT(state.log.waiting, readings);
    EXPECT_GE(state.log.waiting, (READING_LOG_SECTORS - 1) * READING_LOG_SLOTS - 8);
    uint32_t waiting = state.log.waiting;
    power_cut(1);
    EXPECT_EQ(state.log.waiting, waiting);

    std::vector<log_reading_t> all(waiting);
    ASSERT_EQ(reading_log_peek(&state.log, all.data(), waiting), waiting);
    for (size_t i = 1; i < all.size(); i++) EXPECT_GE(all[i].time_s, all[i - 1].time_s);
    EXPECT_EQ(all.back().value, g_value - 1);
    connect();
    upload();
    EXPECT_EQ(state.log.waiting, 0u);
}

TEST_F(OfflineReadingsTest, EveryFillLevelSurvivesARestart) {
    reading_log_t log;
    ASSERT_TRUE(reading_log_init(&log, &kFlash, kMagic));
    uint32_t added = 0;
    for (uint32_t i = 0; i < READING_LOG_SLOTS * 3 + 5; i++) {
        ASSERT_TRUE(reading_log_add(&log, i, 1, 0, (float)i, READING_WAITS));
        added++;
        if (i % 7 == 0) reading_log_sent(&log, 3);
        reading_log_t restarted;
        ASSERT_TRUE(reading_log_init(&restarted, &kFlash, kMagic));
        ASSERT_EQ(restarted.waiting, log.waiting) << i;
        log_reading_t a, b;
        ASSERT_EQ(reading_log_peek(&restarted, &a, 1), reading_log_peek(&log, &b, 1)) << i;
        if (log.waiting) {
            ASSERT_EQ(a.time_s, b.time_s) << i;
        }
        log = restarted;
    }
}

TEST_F(OfflineReadingsTest, NewConfigurationWaitsForOldReadings) {
    set_up_and_disconnect();
    run(61);
    connect();
    offline_config_t c = config(1, 30);
    strcpy(c.readings[0].entity_id, "other");
    g_saves = 0;
    EXPECT_TRUE(offline_configure(&state, &kIo, &c, uptime));
    EXPECT_EQ(g_saves, 0);
    EXPECT_NE(upload().find("\"r0\""), std::string::npos);
    EXPECT_EQ(g_saves, 1);
    EXPECT_STREQ(state.config.readings[0].entity_id, "other");
    // The same one again is not saved again.
    EXPECT_TRUE(offline_configure(&state, &kIo, &c, uptime));
    EXPECT_EQ(g_saves, 1);
}

TEST_F(OfflineReadingsTest, FlashOfAnotherDeviceIsIgnored) {
    set_up_and_disconnect();
    run(61);
    offline_init(&state, &g_saved, &kFlash, kMagic + 1);
    EXPECT_TRUE(state.log_works);
    EXPECT_EQ(state.log.waiting, 0u);
}

TEST_F(OfflineReadingsTest, LongestMessageFits) {
    connect();
    offline_config_t c = config(8);
    for (auto &r : c.readings) memset(r.entity_id, 'x', MAX_OFFLINE_NAME_LEN);
    offline_configure(&state, &kIo, &c, uptime);
    run(1);
    upload();
    connected = false;
    g_value = -1.2345678e-30f;
    run(200);
    connect();
    EXPECT_LT(g_sent.back().size(), (size_t)OFFLINE_MESSAGE_MAX);
    EXPECT_EQ(state.batch_count, OFFLINE_BATCH);
}

}  // namespace
