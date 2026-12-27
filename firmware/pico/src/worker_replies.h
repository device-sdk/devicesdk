#ifndef WORKER_REPLIES_H
#define WORKER_REPLIES_H

#include <string>

#include "multicore/response_queue.h"

// The message for the server with the result of a command.
std::string worker_reply_to_json(const worker_response_t& resp);

#endif  // WORKER_REPLIES_H
