#ifndef UART_LISTEN_H
#define UART_LISTEN_H

#include "uart_framer.h"

// Sends what arrives at a UART port to the server, without a read command.
// All but uart_listen_init and uart_listen_take runs on Core 1.

typedef struct {
    uint8_t port;
    uint16_t len;
    uint8_t data[UART_MESSAGE_MAX];
} uart_message_t;

// Call it once, before Core 1 starts.
void uart_listen_init(void);

// Starts to listen, or stops when `config` is NULL.
bool uart_listen_set(uint8_t port, const uart_listen_config_t* config);
bool uart_listen_is_on(uint8_t port);

// Reads the ports. Call it often.
void uart_listen_poll(uint32_t now_ms);

// Takes the next message for the server. False when there is none.
bool uart_listen_take(uart_message_t* message);

#endif
