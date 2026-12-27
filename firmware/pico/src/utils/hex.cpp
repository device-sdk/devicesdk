#include "hex.h"
#include <cstdlib>
#include <cerrno>
#include <cstring>

bool parse_hex_byte(const std::string& s, uint8_t* out) {
    if (s.empty()) return false;
    errno = 0;
    char* end = nullptr;
    long v = std::strtol(s.c_str(), &end, 16);
    if (end == s.c_str() || *end != '\0' || errno == ERANGE || v < 0 || v > 0xFF) {
        return false;
    }
    *out = (uint8_t)v;
    return true;
}

size_t hex_to_bytes(const char* text, uint8_t* out, size_t cap) {
    const size_t length = strlen(text);
    if (length % 2 != 0 || length / 2 > cap) return 0;
    for (size_t i = 0; i < length / 2; i++) {
        if (!parse_hex_byte(std::string(text + i * 2, 2), &out[i])) return 0;
    }
    return length / 2;
}
