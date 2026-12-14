#include <gtest/gtest.h>

#include <cstring>
#include <string>
#include <vector>

extern "C" {
#include "sha256.h"
#include "trust_store.h"
}

namespace {

void fill_store(devicesdk_trust_store_t &store, uint32_t seq, uint8_t key_byte,
                uint8_t ca_byte) {
    std::memset(&store, 0, sizeof(store));
    store.trust_seq = seq;
    store.n_keys = 1;
    store.key_len[0] = 8;
    std::memset(store.keys[0], key_byte, store.key_len[0]);
    store.n_cas = 1;
    store.ca_len[0] = 12;
    std::memset(store.cas[0], ca_byte, store.ca_len[0]);
}

std::vector<uint8_t> serialize(const devicesdk_trust_store_t &store) {
    std::vector<uint8_t> buf(DEVICESDK_TRUST_RECORD_MAX_BYTES);
    size_t len = devicesdk_trust_store_serialize(&store, buf.data(), buf.size());
    EXPECT_GT(len, 0u);
    buf.resize(len);
    return buf;
}

}  // namespace

TEST(TrustStore, Crc32MatchesTheStandardVector) {
    const char *input = "123456789";
    EXPECT_EQ(devicesdk_trust_crc32(input, 9), 0xCBF43926u);
}

TEST(TrustStore, Sha256MatchesKnownVectors) {
    uint8_t digest[32];
    devicesdk_sha256("abc", 3, digest);
    static const uint8_t expected[32] = {
        0xba, 0x78, 0x16, 0xbf, 0x8f, 0x01, 0xcf, 0xea,
        0x41, 0x41, 0x40, 0xde, 0x5d, 0xae, 0x22, 0x23,
        0xb0, 0x03, 0x61, 0xa3, 0x96, 0x17, 0x7a, 0x9c,
        0xb4, 0x10, 0xff, 0x61, 0xf2, 0x00, 0x15, 0xad,
    };
    EXPECT_EQ(std::memcmp(digest, expected, sizeof(expected)), 0);
}

TEST(TrustStore, Sha256HandlesTwoBlocksAndTheWholeTrustBlock) {
    uint8_t digest[32];
    const std::string two_blocks(56, 'a');
    devicesdk_sha256(two_blocks.data(), two_blocks.size(), digest);
    static const uint8_t expected_two[32] = {
        0xb3, 0x54, 0x39, 0xa4, 0xac, 0x6f, 0x09, 0x48,
        0xb6, 0xd6, 0xf9, 0xe3, 0xc6, 0xaf, 0x0f, 0x5f,
        0x59, 0x0c, 0xe2, 0x0f, 0x1b, 0xde, 0x70, 0x90,
        0xef, 0x79, 0x70, 0x68, 0x6e, 0xc6, 0x73, 0x8a,
    };
    EXPECT_EQ(std::memcmp(digest, expected_two, 32), 0);

    std::vector<uint8_t> block(DEVICESDK_TRUST_BLOCK_BYTES);
    for (size_t i = 0; i < block.size(); i++) block[i] = (uint8_t)(i & 0xff);
    devicesdk_sha256(block.data(), block.size(), digest);
    static const uint8_t expected_block[32] = {
        0x25, 0xc9, 0xdb, 0x06, 0x41, 0x1c, 0x47, 0x0a,
        0x76, 0xdb, 0x3d, 0x22, 0xcf, 0xf1, 0x68, 0x7f,
        0x2e, 0xe2, 0x49, 0xd7, 0xec, 0x65, 0xd7, 0xb7,
        0x9f, 0x0e, 0xc7, 0x87, 0xe2, 0x14, 0x1e, 0xaf,
    };
    EXPECT_EQ(std::memcmp(digest, expected_block, 32), 0);
}

TEST(TrustStore, RoundTripsTheCanonicalRecord) {
    devicesdk_trust_store_t store;
    fill_store(store, 7, 0xA5, 0x5A);
    auto bytes = serialize(store);
    EXPECT_EQ(bytes.size(), 16u + 2u + 8u + 2u + 12u + 4u);

    devicesdk_trust_store_t decoded;
    ASSERT_TRUE(devicesdk_trust_store_parse(bytes.data(), bytes.size(), &decoded));
    EXPECT_EQ(decoded.trust_seq, 7u);
    EXPECT_EQ(decoded.n_keys, 1u);
    EXPECT_EQ(decoded.n_cas, 1u);
    EXPECT_EQ(decoded.key_len[0], 8u);
    EXPECT_EQ(decoded.ca_len[0], 12u);
    EXPECT_EQ(decoded.keys[0][0], 0xA5);
    EXPECT_EQ(decoded.cas[0][0], 0x5A);
}

TEST(TrustStore, RejectsCorruptedCrcAndInvalidMagic) {
    devicesdk_trust_store_t store;
    fill_store(store, 3, 0x11, 0x22);
    auto bytes = serialize(store);

    auto bad_crc = bytes;
    bad_crc[bad_crc.size() - 1] ^= 0xFF;
    devicesdk_trust_store_t decoded;
    EXPECT_FALSE(
        devicesdk_trust_store_parse(bad_crc.data(), bad_crc.size(), &decoded));

    auto bad_magic = bytes;
    bad_magic[0] = 0x00;
    EXPECT_FALSE(
        devicesdk_trust_store_parse(bad_magic.data(), bad_magic.size(), &decoded));

    auto bad_version = bytes;
    bad_version[4] = 2;
    EXPECT_FALSE(
        devicesdk_trust_store_parse(bad_version.data(), bad_version.size(), &decoded));

    // Reserved fields must stay zero even when the CRC is recomputed: they are
    // part of the on-flash contract, not padding we silently accept.
    auto bad_reserved = bytes;
    bad_reserved[6] = 1;
    uint32_t crc = devicesdk_trust_crc32(bad_reserved.data(), bad_reserved.size() - 4);
    std::memcpy(bad_reserved.data() + bad_reserved.size() - 4, &crc, sizeof(crc));
    EXPECT_FALSE(devicesdk_trust_store_parse(bad_reserved.data(), bad_reserved.size(),
                                             &decoded));
}

TEST(TrustStore, RejectsTruncatedRecordsAtEveryCut) {
    devicesdk_trust_store_t store;
    fill_store(store, 3, 0x11, 0x22);
    auto bytes = serialize(store);
    devicesdk_trust_store_t decoded;
    for (size_t cut = 0; cut < bytes.size(); cut++) {
        EXPECT_FALSE(devicesdk_trust_store_parse(bytes.data(), cut, &decoded))
            << "cut=" << cut;
    }
}

TEST(TrustStore, RejectsOversizedCountsAndLengths) {
    devicesdk_trust_store_t store;
    fill_store(store, 1, 0x01, 0x02);
    auto bytes = serialize(store);

    auto too_many_keys = bytes;
    too_many_keys[12] = DEVICESDK_TRUST_MAX_KEYS + 1;
    devicesdk_trust_store_t decoded;
    EXPECT_FALSE(devicesdk_trust_store_parse(too_many_keys.data(),
                                             too_many_keys.size(), &decoded));

    auto too_long_key = bytes;
    too_long_key[16] = 0xFF;  // key length low byte -> 255 > 96
    too_long_key[17] = 0x00;
    EXPECT_FALSE(devicesdk_trust_store_parse(too_long_key.data(), too_long_key.size(),
                                             &decoded));
}

TEST(TrustStore, SelectsTheHigherTrustSeqAndPrefersAOnTie) {
    devicesdk_trust_store_t a;
    devicesdk_trust_store_t b;
    fill_store(a, 9, 0xA1, 0xA2);
    fill_store(b, 4, 0xB1, 0xB2);
    auto a_bytes = serialize(a);
    auto b_bytes = serialize(b);

    devicesdk_trust_store_t selected;
    ASSERT_TRUE(devicesdk_trust_store_select(a_bytes.data(), a_bytes.size(),
                                             b_bytes.data(), b_bytes.size(),
                                             &selected));
    EXPECT_EQ(selected.trust_seq, 9u);
    EXPECT_EQ(selected.keys[0][0], 0xA1);

    devicesdk_trust_store_t tie;
    fill_store(tie, 9, 0xC1, 0xC2);
    auto tie_bytes = serialize(tie);
    ASSERT_TRUE(devicesdk_trust_store_select(a_bytes.data(), a_bytes.size(),
                                             tie_bytes.data(), tie_bytes.size(),
                                             &selected));
    EXPECT_EQ(selected.keys[0][0], 0xA1);

    EXPECT_FALSE(devicesdk_trust_store_select(nullptr, 0, nullptr, 0, &selected));
}

TEST(TrustStore, SeedsTheLowerSlotAndNeverDowngradesTheSequence) {
    EXPECT_EQ(devicesdk_trust_store_seed_slot(false, 0, false, 0), 0);
    EXPECT_EQ(devicesdk_trust_store_seed_slot(true, 4, false, 0), 1);
    EXPECT_EQ(devicesdk_trust_store_seed_slot(false, 0, true, 4), 0);
    EXPECT_EQ(devicesdk_trust_store_seed_slot(true, 5, true, 5), 1);
    EXPECT_EQ(devicesdk_trust_store_seed_slot(true, 3, true, 5), 1);
    EXPECT_EQ(devicesdk_trust_store_seed_slot(true, 5, true, 3), 0);

    EXPECT_EQ(devicesdk_trust_store_merged_seq(0, 7), 7u);
    EXPECT_EQ(devicesdk_trust_store_merged_seq(7, 3), 7u);
    EXPECT_EQ(devicesdk_trust_store_merged_seq(8, 3), 8u);
}

TEST(TrustStore, AppliesThe4MbProfile) {
    devicesdk_trust_store_t store;
    fill_store(store, 1, 0x01, 0x02);
    EXPECT_TRUE(devicesdk_trust_store_fits(&store, 1, 2, 1024));

    store.n_keys = 2;
    store.key_len[1] = 8;
    EXPECT_FALSE(devicesdk_trust_store_fits(&store, 1, 2, 1024));
    EXPECT_TRUE(devicesdk_trust_store_fits(&store, 2, 3, 1536));

    store.n_keys = 1;
    store.ca_len[0] = 1025;
    EXPECT_FALSE(devicesdk_trust_store_fits(&store, 1, 2, 1024));
    EXPECT_TRUE(devicesdk_trust_store_fits(&store, 2, 3, 1536));
}

TEST(TrustStore, DerivesStableKeyAndCaIds) {
    devicesdk_trust_store_t store;
    std::memset(&store, 0, sizeof(store));
    store.n_keys = 1;
    store.key_len[0] = 3;
    std::memcpy(store.keys[0], "abc", 3);
    store.n_cas = 1;
    store.ca_len[0] = 3;
    std::memcpy(store.cas[0], "abc", 3);

    char id[17];
    ASSERT_TRUE(devicesdk_trust_store_key_id(&store, 0, id));
    EXPECT_STREQ(id, "ba7816bf8f01cfea");
    ASSERT_TRUE(devicesdk_trust_store_ca_id(&store, 0, id));
    EXPECT_STREQ(id, "ba7816bf8f01cfea");
    EXPECT_FALSE(devicesdk_trust_store_key_id(&store, 1, id));
}

TEST(TrustStore, CompiledBlockIsInactiveAndUnauthenticatedUntilPatched) {
    EXPECT_EQ(devicesdk_trust_compiled_block_size(), DEVICESDK_TRUST_BLOCK_BYTES);
    const uint8_t *block = devicesdk_trust_compiled_block();
    EXPECT_EQ(block[0], 0x54);
    EXPECT_EQ(block[1], 0x52);
    EXPECT_EQ(block[2], 0x53);
    EXPECT_EQ(block[3], 0x54);
    EXPECT_EQ(block[4], DEVICESDK_TRUST_VERSION);
    EXPECT_EQ(block[12], 0);  // n_keys
    EXPECT_EQ(block[13], 0);  // n_cas

    devicesdk_trust_store_t decoded;
    // CRC is zero in the binary: an unpatched OTA image must never reseed NVS.
    EXPECT_FALSE(devicesdk_trust_store_parse_padded(
        block, devicesdk_trust_compiled_block_size(), &decoded));
}

TEST(TrustStore, BuildsAPemBundleFromAllCaSlots) {
    devicesdk_trust_store_t store;
    std::memset(&store, 0, sizeof(store));
    store.n_cas = 2;
    store.ca_len[0] = 3;
    std::memcpy(store.cas[0], "abc", 3);
    store.ca_len[1] = 4;
    std::memcpy(store.cas[1], "defg", 4);
    size_t len = 0;
    char *pem = devicesdk_trust_build_ca_pem(&store, &len);
    ASSERT_NE(pem, nullptr);
    EXPECT_GT(len, 0u);
    const std::string text(pem, len);
    EXPECT_EQ(text.find("-----BEGIN CERTIFICATE-----"), 0u);
    EXPECT_NE(text.find("-----END CERTIFICATE-----"), std::string::npos);
    EXPECT_NE(text.find("-----BEGIN CERTIFICATE-----", 1),
              std::string::npos);
    free(pem);
}

TEST(TrustStore, PaddedParserAcceptsZeroTailAndRejectsOtherTailBytes) {
    devicesdk_trust_store_t store;
    fill_store(store, 2, 0x33, 0x44);
    auto bytes = serialize(store);

    std::vector<uint8_t> padded(DEVICESDK_TRUST_BLOCK_BYTES, 0);
    std::memcpy(padded.data(), bytes.data(), bytes.size());
    devicesdk_trust_store_t decoded;
    EXPECT_TRUE(devicesdk_trust_store_parse_padded(padded.data(), padded.size(),
                                                   &decoded));

    padded[bytes.size()] = 1;
    EXPECT_FALSE(devicesdk_trust_store_parse_padded(padded.data(), padded.size(),
                                                    &decoded));
}
