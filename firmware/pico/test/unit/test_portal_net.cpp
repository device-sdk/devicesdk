#include <gtest/gtest.h>

#include <cstring>
#include <string>
#include <vector>

#include "portal/dhcp_server.h"
#include "portal/http_request.h"

namespace {

using Bytes = std::vector<uint8_t>;

Bytes request(uint8_t type, uint8_t phone, Bytes options = {}) {
    Bytes out(240, 0);
    out[0] = 1, out[1] = 1, out[2] = 6;
    out[4] = 0xAA;
    out[10] = 0x80;
    for (int i = 0; i < 6; i++) out[28 + i] = (uint8_t)(0x10 + phone);
    out[236] = 99, out[237] = 130, out[238] = 83, out[239] = 99;
    out.insert(out.end(), {0, 53, 1, type});
    out.insert(out.end(), options.begin(), options.end());
    out.push_back(255);
    return out;
}

struct Dhcp : ::testing::Test {
    dhcp_server_t server = {};
    uint8_t out[DHCP_REPLY_MAX];

    void SetUp() override {
        const uint8_t ip[4] = {192, 168, 4, 1};
        memcpy(server.server_ip, ip, 4);
        server.portal_url = "http://192.168.4.1/";
    }
    size_t reply(const Bytes& message) {
        return dhcp_server_reply(&server, message.data(), message.size(), out);
    }
    int type() const { return out[242]; }
};

HttpRead add(http_request_t* r, const std::string& text) {
    return http_request_add(r, text.data(), text.size());
}

}  // namespace

TEST_F(Dhcp, OffersAndConfirmsAnAddress) {
    ASSERT_GE(reply(request(1, 1)), 300u);
    EXPECT_EQ(out[0], 2);
    EXPECT_EQ(out[4], 0xAA);
    EXPECT_EQ(out[10], 0x80);
    EXPECT_EQ(type(), 2);
    EXPECT_EQ(out[19], 2);  // 192.168.4.2
    const std::string text((char*)out, sizeof(out));
    EXPECT_NE(text.find("http://192.168.4.1/"), std::string::npos);

    ASSERT_GT(reply(request(3, 1, {54, 4, 192, 168, 4, 1, 50, 4, 192, 168, 4, 2})), 0u);
    EXPECT_EQ(type(), 5);
    ASSERT_GT(reply(request(1, 2)), 0u);
    EXPECT_EQ(out[19], 3);
    ASSERT_GT(reply(request(1, 1)), 0u);
    EXPECT_EQ(out[19], 2) << "the same phone, the same address";
}

TEST_F(Dhcp, RefusesTheAddressOfAnotherNetwork) {
    ASSERT_GT(reply(request(3, 1, {50, 4, 10, 0, 0, 9})), 0u);
    EXPECT_EQ(type(), 6);
    EXPECT_EQ(out[19], 0);
}

TEST_F(Dhcp, UsesOldLeasesAgain) {
    for (uint8_t phone = 0; phone < 20; phone++) {
        ASSERT_GT(reply(request(1, phone)), 0u);
        EXPECT_GE(out[19], 2);
        EXPECT_LE(out[19], 5);
    }
}

TEST_F(Dhcp, IgnoresWhatIsNotForIt) {
    EXPECT_EQ(reply(request(8, 1)), 0u);
    EXPECT_EQ(reply(request(3, 1, {54, 4, 192, 168, 4, 77})), 0u);
    EXPECT_EQ(reply(Bytes(100, 1)), 0u);
    Bytes cut = request(1, 1);
    cut.resize(243);  // the option says one byte more
    EXPECT_EQ(reply(cut), 0u);
    Bytes no_cookie = request(1, 1);
    no_cookie[236] = 0;
    EXPECT_EQ(reply(no_cookie), 0u);
}

TEST(HttpRequest, ReadsAGetInAnyPieces) {
    const std::string text = "GET /generate_204?x=1 HTTP/1.1\r\nHost: a\r\nCookie: " +
                             std::string(3000, 'c') + "\r\n\r\n";
    for (size_t piece : {1, 7, 100, 5000}) {
        http_request_t r;
        http_request_reset(&r);
        HttpRead state = HttpRead::More;
        for (size_t i = 0; i < text.size(); i += piece) {
            ASSERT_EQ(state, HttpRead::More);
            state = add(&r, text.substr(i, piece));
        }
        EXPECT_EQ(state, HttpRead::Done);
        EXPECT_FALSE(r.is_post);
        EXPECT_STREQ(r.path, "/generate_204");
    }
}

TEST(HttpRequest, ReadsAForm) {
    http_request_t r;
    http_request_reset(&r);
    EXPECT_EQ(add(&r, "POST /save HTTP/1.1\r\ncontent-LENGTH: 11\r\n\r\nssid=a"), HttpRead::More);
    EXPECT_EQ(add(&r, "&pass=extra"), HttpRead::Done);
    EXPECT_TRUE(r.is_post);
    EXPECT_STREQ(r.path, "/save");
    EXPECT_STREQ(r.body, "ssid=a&pass");
}

TEST(HttpRequest, RefusesBadRequests) {
    for (const char* text : {"PUT / HTTP/1.1\r\n", "\x16\x03\x01\x02\n",
                             "POST /save HTTP/1.1\r\nContent-Length: 513\r\n",
                             "POST /save HTTP/1.1\r\nContent-Length: -1\r\n"}) {
        http_request_t r;
        http_request_reset(&r);
        EXPECT_EQ(add(&r, text), HttpRead::Invalid) << text;
    }
    http_request_t r;
    http_request_reset(&r);
    EXPECT_EQ(add(&r, "GET /" + std::string(500, 'a') + " HTTP/1.1\r\n\r\n"), HttpRead::Done);
    EXPECT_STREQ(r.path, "/other");
}
