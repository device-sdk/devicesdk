#include "http_request.h"

#include <stdlib.h>
#include <string.h>
#include <strings.h>

namespace {

constexpr char kContentLength[] = "content-length:";

HttpRead first_line(http_request_t* request) {
    const char* path;
    if (strncmp(request->line, "GET ", 4) == 0) {
        path = request->line + 4;
    } else if (strncmp(request->line, "POST ", 5) == 0) {
        path = request->line + 5;
        request->is_post = true;
    } else {
        return HttpRead::Invalid;
    }
    const size_t length = strcspn(path, " ?");
    if (length >= sizeof(request->path)) {
        strcpy(request->path, "/other");
    } else {
        memcpy(request->path, path, length);
    }
    request->first_line_done = true;
    return HttpRead::More;
}

HttpRead end_of_line(http_request_t* request) {
    size_t& size = request->line_size;
    if (size > 0 && request->line[size - 1] == '\r') size--;
    request->line[size] = '\0';
    const bool empty = size == 0;
    size = 0;
    if (!request->first_line_done) return empty ? HttpRead::More : first_line(request);
    if (empty) {
        request->in_body = true;
        return request->content_length == 0 ? HttpRead::Done : HttpRead::More;
    }
    if (strncasecmp(request->line, kContentLength, sizeof(kContentLength) - 1) == 0) {
        const long length = strtol(request->line + sizeof(kContentLength) - 1, nullptr, 10);
        if (length < 0 || length > HTTP_BODY_MAX) return HttpRead::Invalid;
        request->content_length = (size_t)length;
    }
    return HttpRead::More;
}

}  // namespace

void http_request_reset(http_request_t* request) {
    memset(request, 0, sizeof(*request));
    request->state = HttpRead::More;
}

HttpRead http_request_add(http_request_t* request, const char* data, size_t size) {
    for (size_t i = 0; i < size && request->state == HttpRead::More; i++) {
        if (request->in_body) {
            request->body[request->body_size++] = data[i];
            if (request->body_size == request->content_length) request->state = HttpRead::Done;
        } else if (data[i] == '\n') {
            request->state = end_of_line(request);
        } else if (request->line_size < sizeof(request->line) - 1) {
            request->line[request->line_size++] = data[i];
        }
    }
    return request->state;
}
