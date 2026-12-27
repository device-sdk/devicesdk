#include "uart_listen.h"

#include "hal.h"

#define UART_PORTS 3

static uart_framer_t s_framers[UART_PORTS];

bool uart_listen_is_on(uint8_t port) {
    return port < UART_PORTS && s_framers[port].listening;
}

#ifdef UNIT_TEST

bool uart_listen_set(uint8_t port, const uart_listen_config_t *config) {
    if (port >= UART_PORTS) return false;
    s_framers[port].listening = false;
    if (config) uart_framer_start(&s_framers[port], config);
    return true;
}

#else

#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"

#define QUEUE_LENGTH 12

static const char *TAG = "UartListen";
// Created with the first port, so that other devices do not pay its memory.
static QueueHandle_t s_queue = NULL;

bool uart_listen_set(uint8_t port, const uart_listen_config_t *config) {
    if (port >= UART_PORTS) return false;
    s_framers[port].listening = false;
    if (!config) return true;
    if (!devicesdk_hal_uart_is_configured(port)) return false;
    if (!s_queue) s_queue = xQueueCreate(QUEUE_LENGTH, sizeof(uart_message_t));
    if (!s_queue) return false;
    uart_framer_start(&s_framers[port], config);
    return true;
}

static void send_message(uint8_t port) {
    static uart_message_t message;  // Too big for the stack of the worker
    uart_framer_t *framer = &s_framers[port];
    message.port = port;
    message.len = framer->len;
    memcpy(message.data, framer->data, framer->len);
    framer->len = 0;
    if (xQueueSend(s_queue, &message, 0) != pdTRUE) {
        ESP_LOGW(TAG, "Port %d is faster than the network, dropping a message", port);
    }
}

void uart_listen_poll(uint32_t now_ms) {
    for (uint8_t port = 0; port < UART_PORTS; port++) {
        uart_framer_t *framer = &s_framers[port];
        if (!framer->listening) continue;
        uint8_t bytes[64];
        size_t count;
        // Bounded, so that a port that never stops does not stop the commands.
        for (int i = 0; i < 16; i++) {
            count = devicesdk_hal_uart_receive(port, bytes, sizeof(bytes));
            for (size_t b = 0; b < count; b++) {
                if (uart_framer_push(framer, bytes[b], now_ms)) send_message(port);
            }
            if (count < sizeof(bytes)) break;
        }
        if (uart_framer_idle(framer, now_ms)) send_message(port);
    }
}

bool uart_listen_take(uart_message_t *message) {
    return s_queue && xQueueReceive(s_queue, message, 0) == pdTRUE;
}

#endif
