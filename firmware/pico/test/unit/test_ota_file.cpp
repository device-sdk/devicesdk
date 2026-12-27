#include <gtest/gtest.h>

#include <cstring>
#include <string>
#include <vector>

#include "ota_file.h"

namespace {

constexpr uint32_t kSlotSize = 16 * 1024;
constexpr uint32_t kSlotB = kSlotSize;
uint8_t g_flash[2 * kSlotSize];
int g_bad_page;  // this program call writes wrong data

bool erase(uint32_t offset) {
    EXPECT_EQ(offset % 4096, 0u);
    memset(g_flash + offset, 0xFF, 4096);
    return true;
}
bool program(uint32_t offset, const uint8_t* page) {
    EXPECT_EQ(offset % 256, 0u);
    for (int i = 0; i < 256; i++) g_flash[offset + i] &= page[i];
    if (g_bad_page-- == 0) g_flash[offset + 7] ^= 1;
    return true;
}
const uint8_t* at(uint32_t offset) { return g_flash + offset; }
const ota_flash_t kFlash = {erase, program, at};

void put32(std::string& out, uint32_t value) {
    for (int i = 0; i < 4; i++) out += (char)(value >> (8 * i));
}

std::string image(size_t size, uint8_t seed) {
    std::string out;
    for (size_t i = 0; i < size; i++) out += (char)(i * 31 + i / 256 + seed);
    return out;
}

std::string make_file(const std::string& a, const std::string& b, size_t gap = 0,
                      const char* version = "1.1.0+0000000007") {
    std::string out = "DSDKPICO";
    put32(out, 1);
    put32(out, (uint32_t)a.size());
    put32(out, (uint32_t)b.size());
    put32(out, (uint32_t)(64 + a.size() + gap));
    out += version;
    out.resize(64);
    return out + a + std::string(gap, '\0') + b;
}

bool install(const std::string& bytes, uint8_t slot, size_t chunk, uint32_t build = 7) {
    static ota_file_t file;
    memset(g_flash, 0x55, sizeof(g_flash));
    ota_file_begin(&file, &kFlash, slot, slot * kSlotB, kSlotSize, (uint32_t)bytes.size(), build);
    for (size_t i = 0; i < bytes.size(); i += chunk) {
        const size_t count = std::min(chunk, bytes.size() - i);
        if (!ota_file_add(&file, (const uint8_t*)bytes.data() + i, count)) return false;
    }
    return ota_file_complete(&file);
}

class OtaFile : public ::testing::Test {
protected:
    void SetUp() override { g_bad_page = -1; }
    std::string a = image(9000, 1), b = image(8192, 2);
};

}  // namespace

TEST_F(OtaFile, WritesOnlyTheImageOfTheSlot) {
    for (size_t gap : {0, 5, 300}) {
        const std::string file = make_file(a, b, gap);
        for (size_t chunk : {1, 63, 64, 65, 256, 1000, 1460, 100000}) {
            ASSERT_TRUE(install(file, 0, chunk)) << chunk;
            EXPECT_EQ(memcmp(g_flash, a.data(), a.size()), 0);
            EXPECT_EQ(g_flash[a.size()], 0xFF);
            EXPECT_EQ(g_flash[kSlotB], 0x55);
            ASSERT_TRUE(install(file, 1, chunk)) << chunk;
            EXPECT_EQ(memcmp(g_flash + kSlotB, b.data(), b.size()), 0);
            EXPECT_EQ(g_flash[0], 0x55);
        }
    }
}

TEST_F(OtaFile, RefusesAFileThatIsNotValid) {
    const std::string good = make_file(a, b);
    EXPECT_FALSE(install(good, 0, 500, 8));  // another build than the manifest
    EXPECT_FALSE(install(make_file(a, b, 0, "1.1.0"), 0, 500));
    EXPECT_FALSE(install(make_file(image(kSlotSize + 1, 1), b), 1, 500));
    EXPECT_FALSE(install(make_file(a, image(kSlotSize + 1, 1)), 0, 500));
    for (size_t byte : {0, 8, 12, 16, 20}) {
        std::string bad = good;
        bad[byte + (byte > 8 ? 3 : 0)] ^= 0x40;
        EXPECT_FALSE(install(bad, 0, 500)) << byte;
        EXPECT_EQ(g_flash[0], 0x55) << "nothing is written";
    }
    EXPECT_FALSE(install(good.substr(0, 40), 0, 500));
}

TEST_F(OtaFile, StopsWhenTheFlashHasOtherData) {
    g_bad_page = 20;
    EXPECT_FALSE(install(make_file(a, b), 0, 500));
}
