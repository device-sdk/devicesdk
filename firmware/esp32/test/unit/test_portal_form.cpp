#include <gtest/gtest.h>

#include <string>
#include <vector>
extern "C" {
#include "portal_form.h"
}

static std::string field(const char *body, const char *key, size_t cap = 64) {
    std::vector<char> out(cap);
    return portal_form_get(body, key, out.data(), cap) ? out.data() : "<none>";
}

static std::string escape(const char *in, size_t cap = 200) {
    std::vector<char> out(cap);
    const bool ok = portal_html_escape(in, out.data(), cap);
    return ok ? out.data() : std::string("<cut>") + out.data();
}

TEST(PortalForm, ApNameFitsTheWifiLimit) {
    char name[PORTAL_AP_NAME_CAP];
    portal_ap_name("kitchen", name);
    EXPECT_STREQ(name, "DeviceSDK-kitchen");
    portal_ap_name("abcdefghijklmnopqrstuvwxyz0123456789", name);
    EXPECT_EQ(std::string(name).size(), 32U);
}

// The same vector is checked by apps/server/src/foundation/wifiSetup.test.ts.
TEST(PortalForm, PasswordMatchesTheServer) {
    char password[PORTAL_PASSWORD_CAP];
    portal_password("0123456789abcdef0123456789abcdef", password);
    EXPECT_STREQ(password, "4q9t9vfz8z");
}

TEST(PortalForm, DecodesFields) {
    const char *body = "ssid=My+Wi-Fi%21&pass=a%26b%3Dc%25&host=x.local%3A8080&empty=";
    EXPECT_EQ(field(body, "ssid"), "My Wi-Fi!");
    EXPECT_EQ(field(body, "pass"), "a&b=c%");
    EXPECT_EQ(field(body, "host"), "x.local:8080");
    EXPECT_EQ(field(body, "empty"), "");
    EXPECT_EQ(field("ssid=caf%C3%A9", "ssid"), "caf\xC3\xA9");
}

TEST(PortalForm, RejectsMissingMalformedAndLongFields) {
    EXPECT_EQ(field("myssid=a&b=ssid=", "ssid"), "<none>");
    EXPECT_EQ(field("", "ssid"), "<none>");
    for (const char *bad : {"ssid=%", "ssid=%4", "ssid=%zz", "ssid=a%00b"}) {
        EXPECT_EQ(field(bad, "ssid"), "<none>") << bad;
    }
    EXPECT_EQ(field("ssid=abc", "ssid", 4), "abc");
    EXPECT_EQ(field("ssid=abcd", "ssid", 4), "<none>");
}

TEST(PortalForm, EscapesNetworkNames) {
    EXPECT_EQ(escape("<script>\"'&"), "&lt;script&gt;&quot;&#39;&amp;");
    EXPECT_EQ(escape("caf\xC3\xA9"), "caf\xC3\xA9");
    // Never leaves half an entity behind.
    EXPECT_EQ(escape("ab<", 6), "<cut>ab");
}

TEST(PortalForm, ValidatesWhatTheUserTyped) {
    EXPECT_EQ(portal_validate("home", "12345678", "devicesdk.local:8080"), nullptr);
    EXPECT_EQ(portal_validate("home", "", "[fd00::1]:8080"), nullptr);
    EXPECT_NE(portal_validate("", "12345678", "a"), nullptr);
    EXPECT_NE(portal_validate("home", "short", "a"), nullptr);
    EXPECT_NE(portal_validate("home", "12345678", ""), nullptr);
    EXPECT_NE(portal_validate("home", "12345678", "https://a/b"), nullptr);
    EXPECT_NE(portal_validate("home", "12345678", "a\r\nX: y"), nullptr);
}

static std::vector<uint8_t> query(uint8_t type) {
    return {0x12, 0x34, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0,
            1,    'a',  2,    'p',  't', 0, 0, type, 0, 1};
}

TEST(PortalDns, AnswersEveryNameWithThePortal) {
    const auto q = query(1);
    const uint8_t ip_bytes[4] = {192, 168, 4, 1};
    uint32_t ip;
    memcpy(&ip, ip_bytes, 4);
    uint8_t out[64];
    const size_t n = portal_dns_reply(q.data(), q.size(), ip, out, sizeof(out));
    ASSERT_EQ(n, q.size() + 16);
    EXPECT_EQ(out[0], 0x12);
    EXPECT_EQ(out[2], 0x85);  // answer, authoritative, recursion desired
    EXPECT_EQ(out[7], 1);     // one answer
    EXPECT_EQ(memcmp(out + n - 4, ip_bytes, 4), 0);
}

TEST(PortalDns, HasNoRecordsOfOtherTypes) {
    const auto q = query(28);  // AAAA
    uint8_t out[64];
    EXPECT_EQ(portal_dns_reply(q.data(), q.size(), 1, out, sizeof(out)), q.size());
    EXPECT_EQ(out[7], 0);
}

TEST(PortalDns, IgnoresGarbage) {
    uint8_t out[64];
    const auto q = query(1);
    for (size_t n = 0; n < q.size(); n++) {
        EXPECT_EQ(portal_dns_reply(q.data(), n, 1, out, sizeof(out)), 0U) << n;
    }
    EXPECT_EQ(portal_dns_reply(q.data(), q.size(), 1, out, q.size() + 15), 0U);
    auto response = q;
    response[2] |= 0x80;
    EXPECT_EQ(portal_dns_reply(response.data(), response.size(), 1, out, sizeof(out)), 0U);
    auto pointer = q;
    pointer[12] = 0xC0;
    EXPECT_EQ(portal_dns_reply(pointer.data(), pointer.size(), 1, out, sizeof(out)), 0U);
}
