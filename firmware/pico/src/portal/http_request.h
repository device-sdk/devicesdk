#ifndef HTTP_REQUEST_H
#define HTTP_REQUEST_H

#include <stddef.h>
#include <stdint.h>

// Reads a request to the setup page, byte by byte: the headers of a phone do
// not fit in the memory that a board wants to keep for them.

#define HTTP_BODY_MAX 512

enum class HttpRead : uint8_t { More, Done, Invalid };

struct http_request_t {
    bool is_post;
    char path[32];  // cut when it is longer
    char body[HTTP_BODY_MAX + 1];

    // Position of the parser
    HttpRead state;
    bool first_line_done;
    bool in_body;
    char line[48];  // start of the current line
    size_t line_size;
    size_t body_size;
    size_t content_length;
};

void http_request_reset(http_request_t* request);
HttpRead http_request_add(http_request_t* request, const char* data, size_t size);

#endif  // HTTP_REQUEST_H
