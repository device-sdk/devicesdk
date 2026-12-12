#include "json_guard.h"

#include <cstdint>

JsonGuardResult json_guard_check(const char* data, size_t len, size_t max_depth) {
    if (!data || len == 0) return JsonGuardResult::Malformed;

    size_t depth = 0;
    bool in_string = false;
    bool escaped = false;

    for (size_t i = 0; i < len; i++) {
        char c = data[i];
        if (in_string) {
            if (escaped) {
                escaped = false;
            } else if (c == '\\') {
                escaped = true;
            } else if (c == '"') {
                in_string = false;
            }
            continue;
        }

        switch (c) {
            case '"':
                in_string = true;
                break;
            case '{':
            case '[':
                depth++;
                if (depth > max_depth) return JsonGuardResult::TooDeep;
                break;
            case '}':
            case ']':
                if (depth == 0) return JsonGuardResult::Malformed;
                depth--;
                break;
            default:
                break;
        }
    }

    if (in_string) return JsonGuardResult::UnterminatedString;
    if (depth != 0) return JsonGuardResult::Malformed;
    return JsonGuardResult::Ok;
}

const char* json_guard_reason(JsonGuardResult result) {
    switch (result) {
        case JsonGuardResult::Ok:
            return "ok";
        case JsonGuardResult::TooDeep:
            return "JSON nesting too deep";
        case JsonGuardResult::Malformed:
            return "Malformed JSON";
        case JsonGuardResult::UnterminatedString:
            return "Truncated JSON";
    }
    return "Malformed JSON";
}

namespace {

int hex_nibble(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

// Parses a JSON string starting at data[*pos] == '"'. Decodes the common
// escapes (and \uXXXX to '?' outside ASCII). Stops at the closing quote or the
// end of the buffer; `out` is capped at max_len characters.
bool read_json_string(const char* data, size_t len, size_t* pos,
                      std::string* out, size_t max_len) {
    size_t i = *pos;
    if (i >= len || data[i] != '"') return false;
    i++;

    while (i < len) {
        char c = data[i++];
        if (c == '"') {
            *pos = i;
            return true;
        }
        if (c != '\\') {
            if (out->size() < max_len) out->push_back(c);
            continue;
        }
        if (i >= len) break;
        char esc = data[i++];
        char decoded;
        switch (esc) {
            case '"': decoded = '"'; break;
            case '\\': decoded = '\\'; break;
            case '/': decoded = '/'; break;
            case 'b': decoded = '\b'; break;
            case 'f': decoded = '\f'; break;
            case 'n': decoded = '\n'; break;
            case 'r': decoded = '\r'; break;
            case 't': decoded = '\t'; break;
            case 'u': {
                // \uXXXX: keep ASCII code points, otherwise a placeholder.
                if (i + 4 > len) { *pos = len; return false; }
                int v = 0;
                for (int k = 0; k < 4; k++) {
                    int nib = hex_nibble(data[i + k]);
                    if (nib < 0) { *pos = len; return false; }
                    v = (v << 4) | nib;
                }
                i += 4;
                decoded = (v > 0 && v < 0x80) ? (char)v : '?';
                break;
            }
            default:
                decoded = esc;
                break;
        }
        if (out->size() < max_len) out->push_back(decoded);
    }
    *pos = i;
    return false;
}

}  // namespace

std::string json_extract_top_level_id(const char* data, size_t len, size_t max_len) {
    if (!data || len == 0) return "";

    size_t depth = 0;
    bool in_string = false;
    bool escaped = false;

    for (size_t i = 0; i < len; i++) {
        char c = data[i];
        if (in_string) {
            if (escaped) escaped = false;
            else if (c == '\\') escaped = true;
            else if (c == '"') in_string = false;
            continue;
        }

        if (c == '"') {
            if (depth == 1) {
                std::string key;
                size_t key_end = i;
                if (!read_json_string(data, len, &key_end, &key, max_len)) {
                    return "";
                }
                if (key == "id") {
                    size_t p = key_end;
                    while (p < len && (data[p] == ' ' || data[p] == '\t' ||
                                       data[p] == '\r' || data[p] == '\n')) {
                        p++;
                    }
                    if (p < len && data[p] == ':') {
                        p++;
                        while (p < len && (data[p] == ' ' || data[p] == '\t' ||
                                           data[p] == '\r' || data[p] == '\n')) {
                            p++;
                        }
                        std::string value;
                        if (read_json_string(data, len, &p, &value, max_len)) {
                            return value;
                        }
                        return "";
                    }
                    // Not the key (e.g. a string value that happens to be "id").
                }
                i = key_end - 1;  // continue after the scanned string
            } else {
                in_string = true;
            }
        } else if (c == '{' || c == '[') {
            depth++;
        } else if (c == '}' || c == ']') {
            if (depth > 0) depth--;
        }
    }
    return "";
}
