#ifndef JSON_GUARD_H
#define JSON_GUARD_H

#include <cstddef>
#include <string>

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

/**
 * Best-effort extraction of the top-level `"id"` string from a raw frame whose
 * JSON may be malformed or truncated (used to attach an id to command_error).
 *
 * Only a key at depth 1 is considered (a nested or string-valued "id" is
 * ignored), and JSON escapes are decoded. Returns an empty string when no id
 * is found. Main-loop only: it allocates the returned std::string.
 */
std::string json_extract_top_level_id(const char* data, size_t len,
                                      size_t max_len = 63);

#endif // JSON_GUARD_H
