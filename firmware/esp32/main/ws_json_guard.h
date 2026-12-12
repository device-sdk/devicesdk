#ifndef WS_JSON_GUARD_H
#define WS_JSON_GUARD_H

#include <stdbool.h>
#include <stddef.h>

/**
 * Deepest JSON nesting this firmware accepts from the server.
 *
 * cJSON parses recursively and deletes recursively, so a 4.6 KB frame made of
 * `[[[[...` reaches cJSON's own 1000-level limit and burns ~tens of KB of
 * stack on the WebSocket task. Real commands are at most ~6 levels deep
 * (envelope > payload > array > object > array), so rejecting anything deeper
 * than this keeps a hostile/oversized frame from crashing the device while
 * accepting every legal command. Keep in sync with the fuzz tests.
 */
#define WS_JSON_MAX_DEPTH 16

/**
 * Iteratively checks that the JSON text does not nest braces/brackets deeper
 * than max_depth. Braces inside strings (with backslash escapes) are ignored.
 * This runs before cJSON_Parse/cJSON_Delete, which are the recursive calls it
 * protects. Malformed input is not rejected here; cJSON handles that.
 */
static inline bool ws_json_depth_ok(const char *s, size_t len, int max_depth) {
    int depth = 0;
    bool in_string = false;
    bool escaped = false;

    for (size_t i = 0; i < len; i++) {
        char c = s[i];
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
        if (c == '"') {
            in_string = true;
        } else if (c == '{' || c == '[') {
            if (++depth > max_depth) return false;
        } else if (c == '}' || c == ']') {
            depth--;  // negative depth means malformed; cJSON rejects it
        }
    }
    return true;
}

#endif // WS_JSON_GUARD_H
