#ifndef JSON_GUARD_H
#define JSON_GUARD_H

#include <cstddef>

// picojson parses recursively, so a hostile or corrupt frame with thousands of
// nested arrays/objects can exhaust the small firmware stack before the parser
// returns an error. This pre-scan walks the raw bytes once (string- and
// escape-aware) and rejects documents that are deeper than `max_depth`,
// structurally unbalanced, or truncated mid-string. It costs one linear pass
// and no allocation.
enum class JsonGuardResult {
    Ok,
    TooDeep,            // nesting exceeds max_depth
    Malformed,          // unbalanced brackets/braces or empty input
    UnterminatedString, // ends inside a string (truncated frame)
};

// Default nesting limit for inbound command frames. Real commands nest at most
// 4 levels (payload -> array -> object -> array).
static constexpr size_t JSON_GUARD_MAX_DEPTH = 16;

JsonGuardResult json_guard_check(const char* data, size_t len,
                                 size_t max_depth = JSON_GUARD_MAX_DEPTH);

// Human-readable reason for logging / command_error messages.
const char* json_guard_reason(JsonGuardResult result);

#endif // JSON_GUARD_H
