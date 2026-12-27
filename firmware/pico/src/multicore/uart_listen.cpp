#include "uart_listen.h"

#include <stdio.h>
#include "hal.h"
#include "pico/util/queue.h"

#define UART_PORTS 2
#define QUEUE_LENGTH 12

static uart_framer_t s_framers[UART_PORTS];
static queue_t s_queue;

void uart_listen_init(void) {
    queue_init(&s_queue, sizeof(uart_message_t), QUEUE_LENGTH);
}

bool uart_listen_is_on(uint8_t port) {
    return port < UART_PORTS && s_framers[port].listening;
}

bool uart_listen_set(uint8_t port, const uart_listen_config_t* config) {
    if (port >= UART_PORTS) return false;
    s_framers[port].listening = false;
    if (!config) return true;
    if (!hal_uart_is_configured(port)) return false;
    uart_framer_start(&s_framers[port], config);
    return true;
}

static void send_message(uint8_t port) {
    static uart_message_t message;  // Too big for the stack of Core 1
    uart_framer_t& framer = s_framers[port];
    message.port = port;
    message.len = framer.len;
    memcpy(message.data, framer.data, framer.len);
    framer.len = 0;
    if (!queue_try_add(&s_queue, &message)) {
        printf("UART%d is faster than the network, dropping a message\n", port);
    }
}

void uart_listen_poll(uint32_t now_ms) {
    for (uint8_t port = 0; port < UART_PORTS; port++) {
        uart_framer_t& framer = s_framers[port];
        if (!framer.listening) continue;
        uint8_t bytes[64];
        size_t count = hal_uart_receive(port, bytes, sizeof(bytes));
        for (size_t i = 0; i < count; i++) {
            if (uart_framer_push(&framer, bytes[i], now_ms)) send_message(port);
        }
        if (uart_framer_idle(&framer, now_ms)) send_message(port);
    }
}

bool uart_listen_take(uart_message_t* message) {
    return queue_try_remove(&s_queue, message);
}
