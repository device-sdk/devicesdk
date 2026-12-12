#include "json_guard.h"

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
