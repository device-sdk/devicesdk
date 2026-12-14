#include <gtest/gtest.h>
#include <cstring>
#include <string>
extern "C" {
#include "ca_bundle.h"
#include "ca_cert.h"
}

TEST(CaBundle, ConcatenatesBothSlotsWithTrailingNul) {
    char out[PICO_CA_SLOT_SIZE * 2 + 1];
    size_t len = pico_build_ca_bundle(pico_ca_slot0, sizeof(pico_ca_slot0),
                                      pico_ca_slot1, sizeof(pico_ca_slot1),
                                      out, sizeof(out));
    ASSERT_GT(len, 0u);
    EXPECT_EQ(out[len - 1], '\0');
    std::string text(out, len - 1);
    EXPECT_NE(text.find("PICO-CA0"), std::string::npos);
    EXPECT_NE(text.find("PICO-CA1"), std::string::npos);
    EXPECT_LT(text.find("PICO-CA0"), text.find("PICO-CA1"));
}

TEST(CaBundle, RefusesAnUndersizedOutputBuffer) {
    char small[4];
    EXPECT_EQ(pico_build_ca_bundle(pico_ca_slot0, sizeof(pico_ca_slot0),
                                   pico_ca_slot1, sizeof(pico_ca_slot1), small,
                                   sizeof(small)),
              0u);
}
