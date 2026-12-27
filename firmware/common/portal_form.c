#include "portal_form.h"

#include <stdio.h>
#include <string.h>

#include "sha256.h"

void portal_ap_name(const char *device_id, char out[PORTAL_AP_NAME_CAP]) {
    snprintf(out, PORTAL_AP_NAME_CAP, "DeviceSDK-%s", device_id);
}

void portal_password(const char *token, char out[PORTAL_PASSWORD_CAP]) {
    // No 0/o, 1/l/i: people read this on one screen and type it on another.
    static const char ALPHABET[] = "abcdefghjkmnpqrstuvwxyz23456789";
    char input[96];
    uint8_t hash[32];
    int len = snprintf(input, sizeof(input), "devicesdk-wifi-setup:%s", token);
    if (len >= (int)sizeof(input)) len = sizeof(input) - 1;
    devicesdk_sha256(input, (size_t)len, hash);
    for (int i = 0; i < PORTAL_PASSWORD_CAP - 1; i++) {
        out[i] = ALPHABET[hash[i] % (sizeof(ALPHABET) - 1)];
    }
    out[PORTAL_PASSWORD_CAP - 1] = '\0';
}

static int hex_value(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

bool portal_form_get(const char *body, const char *key, char *out, size_t cap) {
    const size_t key_len = strlen(key);
    const char *p = body;
    while (strncmp(p, key, key_len) != 0 || p[key_len] != '=') {
        p = strchr(p, '&');
        if (!p) return false;
        p++;
    }
    p += key_len + 1;
    size_t n = 0;
    while (*p && *p != '&') {
        char c = *p++;
        if (c == '+') {
            c = ' ';
        } else if (c == '%') {
            const int hi = hex_value(p[0]);
            const int lo = hi < 0 ? -1 : hex_value(p[1]);
            if (lo < 0) return false;
            c = (char)(hi * 16 + lo);
            if (c == '\0') return false;
            p += 2;
        }
        if (n + 1 >= cap) return false;
        out[n++] = c;
    }
    out[n] = '\0';
    return true;
}

bool portal_html_escape(const char *in, char *out, size_t cap) {
    size_t n = 0;
    out[0] = '\0';
    for (; *in; in++) {
        char plain[2] = {*in, '\0'};
        const char *text = plain;
        switch (*in) {
            case '&': text = "&amp;"; break;
            case '<': text = "&lt;"; break;
            case '>': text = "&gt;"; break;
            case '"': text = "&quot;"; break;
            case '\'': text = "&#39;"; break;
            default: break;
        }
        const size_t len = strlen(text);
        if (n + len >= cap) return false;
        memcpy(out + n, text, len + 1);
        n += len;
    }
    return true;
}

const char *portal_validate(const char *ssid, const char *password,
                            const char *host) {
    const size_t pass_len = strlen(password);
    if (ssid[0] == '\0' || strlen(ssid) > 32) return "Enter the Wi-Fi name.";
    if (pass_len != 0 && (pass_len < 8 || pass_len > 63)) {
        return "The Wi-Fi password must have 8 to 63 characters.";
    }
    if (host[0] == '\0' || strlen(host) > 32) return "Enter the server address.";
    for (const char *p = host; *p; p++) {
        const char c = *p;
        const bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
                        (c >= '0' && c <= '9') || strchr(".-:[]", c) != NULL;
        if (!ok) {
            return "The server address must look like devicesdk.local:8080.";
        }
    }
    return NULL;
}

size_t portal_dns_reply(const uint8_t *query, size_t len, uint32_t ip,
                        uint8_t *out, size_t cap) {
    enum { HEADER = 12, ANSWER = 16, TYPE_A = 1, CLASS_IN = 1 };
    // Only standard queries with one question.
    if (len < HEADER || (query[2] & 0xF8) != 0) return 0;
    if (query[4] != 0 || query[5] != 1) return 0;
    size_t end = HEADER;
    while (end < len && query[end] != 0) {
        if (query[end] > 63) return 0;
        end += query[end] + 1U;
    }
    end += 5;  // root label, type and class
    if (end > len || end + ANSWER > cap) return 0;

    const bool is_a = query[end - 4] == 0 && query[end - 3] == TYPE_A &&
                      query[end - 2] == 0 && query[end - 1] == CLASS_IN;
    memcpy(out, query, end);
    out[2] = 0x84 | (query[2] & 0x01);  // answer, authoritative, same RD
    out[3] = 0;
    out[7] = is_a ? 1 : 0;
    out[6] = out[8] = out[9] = out[10] = out[11] = 0;
    if (!is_a) return end;
    // Pointer to the name in the question, A, IN, TTL 60 s, 4 bytes.
    const uint8_t record[ANSWER - 4] = {0xC0, HEADER, 0, TYPE_A, 0, CLASS_IN,
                                        0,    0,      0, 60,     0, 4};
    memcpy(out + end, record, sizeof(record));
    memcpy(out + end + sizeof(record), &ip, 4);
    return end + ANSWER;
}
