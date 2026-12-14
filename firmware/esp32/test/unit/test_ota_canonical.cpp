#include <gtest/gtest.h>

#include <cstdio>
#include <cstring>
#include <fstream>
#include <vector>
#include <sstream>
#include <string>

extern "C" {
#include "cJSON.h"
#include "ota_canonical.h"
}

static std::string observed;

static std::vector<uint8_t> hexDecode(const std::string &input) {
    std::vector<uint8_t> out;
    for (size_t i = 0; i + 1 < input.size(); i += 2) {
        out.push_back((uint8_t)std::stoul(input.substr(i, 2), nullptr, 16));
    }
    return out;
}

static std::vector<uint8_t> base64Decode(const std::string &input) {
    static const std::string chars =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::vector<uint8_t> out;
    int value = 0;
    int bits = -8;
    for (unsigned char c : input) {
        if (c == '=') break;
        const size_t pos = chars.find((char)c);
        if (pos == std::string::npos) continue;
        value = (value << 6) | (int)pos;
        bits += 6;
        if (bits >= 0) {
            out.push_back((uint8_t)((value >> bits) & 0xff));
            bits -= 8;
        }
    }
    return out;
}

static std::string vectorField(const char *field) {
    if (observed.empty()) {
        std::ifstream input(DEVICESDK_OTA_VECTORS);
        std::stringstream buffer;
        buffer << input.rdbuf();
        observed = buffer.str();
    }
    cJSON *root = cJSON_Parse(observed.c_str());
    EXPECT_NE(root, nullptr);
    cJSON *item = cJSON_GetObjectItemCaseSensitive(root, field);
    EXPECT_TRUE(cJSON_IsString(item)) << field;
    std::string value = item && cJSON_IsString(item) ? item->valuestring : "";
    cJSON_Delete(root);
    return value;
}

TEST(OtaCanonical, AcceptsTheSharedSignedVector) {
    const std::string manifest = vectorField("manifest");
    devicesdk_ota_manifest_t parsed;
    ASSERT_TRUE(devicesdk_ota_manifest_parse(manifest.data(), manifest.size(), &parsed));
    EXPECT_STREQ(parsed.target, "esp32c61-8mb");
    EXPECT_EQ(parsed.build, 42u);
    EXPECT_EQ(parsed.min_build, 40u);
    EXPECT_STREQ(parsed.key_id, "213a78d2c00388e9");
    const auto spki = base64Decode(vectorField("public_spki_der_b64"));
    const auto signature = hexDecode(vectorField("manifest_signature"));
    EXPECT_TRUE(devicesdk_ota_manifest_verify(&parsed, spki.data(), spki.size(),
                                              signature.data(), signature.size()));
    devicesdk_ota_manifest_t swapped = parsed;
    std::string tampered = manifest;
    tampered.replace(tampered.find("ota_manifest"), 12, "trust_update");
    std::snprintf(swapped.canonical, sizeof(swapped.canonical), "%s", tampered.c_str());
    swapped.canonical_len = tampered.size();
    EXPECT_FALSE(devicesdk_ota_manifest_verify(&swapped, spki.data(), spki.size(),
                                               signature.data(), signature.size()));
    const auto other = base64Decode(vectorField("other_public_spki_der_b64"));
    EXPECT_FALSE(devicesdk_ota_manifest_verify(&parsed, other.data(), other.size(),
                                               signature.data(), signature.size()));
}

TEST(OtaCanonical, TrustUpdateVectorVerifiesAndRejectsMutations) {
    const std::string trust = vectorField("trust_update");
    const auto spki = base64Decode(vectorField("public_spki_der_b64"));
    const auto signature = hexDecode(vectorField("trust_signature"));
    EXPECT_TRUE(devicesdk_ota_trust_verify(trust.data(), trust.size(), spki.data(),
                                           spki.size(), signature.data(),
                                           signature.size()));
    std::string swapped = trust;
    swapped.replace(swapped.find("trust_update"), 12, "ota_manifest");
    EXPECT_FALSE(devicesdk_ota_trust_verify(swapped.data(), swapped.size(), spki.data(),
                                            spki.size(), signature.data(),
                                            signature.size()));
    std::string extra = trust;
    extra.insert(extra.size() - 1, ",\"extra\":1");
    EXPECT_FALSE(devicesdk_ota_trust_verify(extra.data(), extra.size(), spki.data(),
                                            spki.size(), signature.data(),
                                            signature.size()));
    const auto other = base64Decode(vectorField("other_public_spki_der_b64"));
    EXPECT_FALSE(devicesdk_ota_trust_verify(trust.data(), trust.size(), other.data(),
                                            other.size(), signature.data(),
                                            signature.size()));
}

TEST(OtaCanonical, RejectsTypeSwapExtraFieldAndFormatting) {
    const std::string manifest = vectorField("manifest");
    devicesdk_ota_manifest_t parsed;

    std::string swapped = manifest;
    swapped.replace(swapped.find("ota_manifest"), 12, "trust_update");
    EXPECT_FALSE(devicesdk_ota_manifest_parse(swapped.data(), swapped.size(), &parsed));

    std::string extra = manifest;
    extra.insert(extra.size() - 1, ",\"extra\":1");
    EXPECT_FALSE(devicesdk_ota_manifest_parse(extra.data(), extra.size(), &parsed));

    std::string spaced = manifest;
    spaced.insert(1, " ");
    EXPECT_FALSE(devicesdk_ota_manifest_parse(spaced.data(), spaced.size(), &parsed));
}
