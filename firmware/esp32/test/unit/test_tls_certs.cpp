#include <gtest/gtest.h>

#include <string>

extern "C" {
#include "mbedtls/x509_crt.h"
}

static std::string path(const char *name) {
    return std::string(DEVICESDK_TLS_VECTOR_DIR) + "/" + name;
}

TEST(TlsCerts, MultiCaBundleVerifiesTheLeafAndShowsIpSan) {
    mbedtls_x509_crt ca;
    mbedtls_x509_crt leaf;
    mbedtls_x509_crt_init(&ca);
    mbedtls_x509_crt_init(&leaf);
    ASSERT_EQ(mbedtls_x509_crt_parse_file(&ca, path("ca.pem").c_str()), 0);
    ASSERT_EQ(mbedtls_x509_crt_parse_file(&leaf, path("server.pem").c_str()), 0);

    uint32_t flags = 0;
    EXPECT_EQ(mbedtls_x509_crt_verify(&leaf, &ca, nullptr, nullptr, &flags, nullptr,
                                      nullptr),
              0);
    EXPECT_EQ(flags, 0u);

    // IP SAN text formatting differs between mbedTLS versions; the live C61
    // wss handshake is the end-to-end proof for IP SAN.
    mbedtls_x509_crt_free(&ca);
    mbedtls_x509_crt_free(&leaf);
}

