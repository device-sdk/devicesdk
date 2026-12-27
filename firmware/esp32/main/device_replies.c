#include "device_replies.h"

#include <stdio.h>
#include <stdlib.h>
#include "deep_sleep.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "cJSON.h"

#include "command_queue.h"
#include "hal.h"
#include "response_queue.h"
#include "uart_listen.h"
#include "ws_link.h"

// Created in devicesdk_main.c.
extern QueueHandle_t response_queue;
extern QueueHandle_t gpio_notification_queue;

// Builds and sends a `command_error` frame, used by websocket_handler.c for
// messages that fail to parse so the caller gets the error instead of a 5 s
// timeout. `message_id` may be empty.
void devicesdk_ws_send_error(const char *message_id, const char *error) {
    cJSON *response = cJSON_CreateObject();
    cJSON *payload_obj = cJSON_CreateObject();
    cJSON_AddStringToObject(response, "type", "command_error");
    cJSON_AddStringToObject(payload_obj, "error", error);
    cJSON_AddItemToObject(response, "payload", payload_obj);
    if (message_id[0] != '\0') {
        cJSON_AddStringToObject(response, "id", message_id);
    }
    char *json_str = cJSON_PrintUnformatted(response);
    cJSON_Delete(response);
    if (json_str) {
        ws_link_send(json_str);
        free(json_str);
    }
}

void device_replies_send_responses(void) {
    worker_response_t resp;

    while (xQueueReceive(response_queue, &resp, 0) == pdTRUE) {
        cJSON *response = cJSON_CreateObject();
        cJSON *payload_obj = cJSON_CreateObject();

        if (resp.status == RESPONSE_ERROR) {
            cJSON_AddStringToObject(response, "type", "command_error");
            cJSON_AddStringToObject(payload_obj, "error", resp.error_msg);
        } else {
            switch (resp.original_cmd) {
                case CMD_GPIO_SET:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "set_gpio_state");
                    cJSON_AddNumberToObject(payload_obj, "pin", resp.data.gpio.pin);
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_GPIO_GET_DIGITAL:
                    cJSON_AddStringToObject(response, "type", "pin_state_update");
                    cJSON_AddNumberToObject(payload_obj, "pin", resp.data.gpio.pin);
                    cJSON_AddStringToObject(payload_obj, "mode", "digital");
                    cJSON_AddStringToObject(payload_obj, "value", resp.data.gpio.digital_value ? "high" : "low");
                    break;

                case CMD_GPIO_GET_ANALOG:
                    cJSON_AddStringToObject(response, "type", "pin_state_update");
                    cJSON_AddNumberToObject(payload_obj, "pin", resp.data.gpio.pin);
                    cJSON_AddStringToObject(payload_obj, "mode", "analog");
                    cJSON_AddNumberToObject(payload_obj, "value", resp.data.gpio.analog_value);
                    break;

                case CMD_GPIO_CONFIGURE_INPUT:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "configure_gpio_input_monitoring");
                    cJSON_AddNumberToObject(payload_obj, "pin", resp.data.gpio.pin);
                    cJSON_AddStringToObject(payload_obj, "status", "monitoring_enabled");
                    break;

                case CMD_BUTTON_CONFIGURE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "configure_button");
                    cJSON_AddNumberToObject(payload_obj, "pin", resp.data.gpio.pin);
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_GPIO_DISABLE_MONITORING:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "configure_gpio_input_monitoring");
                    cJSON_AddNumberToObject(payload_obj, "pin", resp.data.gpio.pin);
                    cJSON_AddStringToObject(payload_obj, "status", "monitoring_disabled");
                    break;

                case CMD_PWM_SET:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "set_pwm_state");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_I2C_CONFIGURE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "i2c_configure");
                    cJSON_AddNumberToObject(payload_obj, "bus", resp.data.i2c_configure.bus);
                    cJSON_AddNumberToObject(payload_obj, "sda_pin", resp.data.i2c_configure.sda_pin);
                    cJSON_AddNumberToObject(payload_obj, "scl_pin", resp.data.i2c_configure.scl_pin);
                    cJSON_AddNumberToObject(payload_obj, "frequency", resp.data.i2c_configure.frequency);
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_I2C_SCAN: {
                    // Contract (responses.ts I2cScanResult) is { bus, addresses_found: string[] },
                    // matching the Pico firmware. The old "devices"/"count" shape was never read.
                    cJSON_AddStringToObject(response, "type", "i2c_scan_result");
                    cJSON_AddNumberToObject(payload_obj, "bus", resp.data.i2c_scan.bus);
                    cJSON *addresses_found = cJSON_CreateArray();
                    for (uint8_t i = 0; i < resp.data.i2c_scan.count; i++) {
                        char addr_str[8];
                        snprintf(addr_str, sizeof(addr_str), "0x%02X", resp.data.i2c_scan.addresses[i]);
                        cJSON_AddItemToArray(addresses_found, cJSON_CreateString(addr_str));
                    }
                    cJSON_AddItemToObject(payload_obj, "addresses_found", addresses_found);
                    break;
                }

                case CMD_I2C_WRITE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "i2c_write");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_I2C_READ: {
                    // Contract (responses.ts I2cReadResult) is { bus, address, data: string[] }
                    // of hex bytes, matching the Pico firmware and the spi/uart read results
                    // below. The old base64 string + "length" shape was never read correctly.
                    cJSON_AddStringToObject(response, "type", "i2c_read_result");
                    cJSON_AddNumberToObject(payload_obj, "bus", resp.data.i2c_read.bus);
                    char addr_str[8];
                    snprintf(addr_str, sizeof(addr_str), "0x%02X", resp.data.i2c_read.address);
                    cJSON_AddStringToObject(payload_obj, "address", addr_str);
                    cJSON *i2c_read_data = cJSON_CreateArray();
                    for (size_t i = 0; i < resp.data.i2c_read.data_len; i++) {
                        char hex_str[8];
                        snprintf(hex_str, sizeof(hex_str), "0x%02X", resp.data.i2c_read.data[i]);
                        cJSON_AddItemToArray(i2c_read_data, cJSON_CreateString(hex_str));
                    }
                    cJSON_AddItemToObject(payload_obj, "data", i2c_read_data);
                    break;
                }

                case CMD_GET_TEMPERATURE:
                    cJSON_AddStringToObject(response, "type", "temperature_result");
                    cJSON_AddNumberToObject(payload_obj, "celsius", resp.data.temperature.celsius);
                    break;

                case CMD_FAILSAFE_CONFIGURE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "configure_failsafe");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_OFFLINE_CONFIGURE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "configure_offline_readings");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_RULES_CONFIGURE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "configure_local_rules");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_WATCHDOG_CONFIGURE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "watchdog_configure");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_WATCHDOG_FEED:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "watchdog_feed");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_SPI_CONFIGURE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "spi_configure");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_SPI_TRANSFER: {
                    cJSON_AddStringToObject(response, "type", "spi_transfer_result");
                    cJSON_AddNumberToObject(payload_obj, "bus", resp.data.spi.bus);
                    cJSON *spi_data = cJSON_CreateArray();
                    for (size_t i = 0; i < resp.data.spi.data_len; i++) {
                        char hex_str[8];
                        snprintf(hex_str, sizeof(hex_str), "0x%02X", resp.data.spi.data[i]);
                        cJSON_AddItemToArray(spi_data, cJSON_CreateString(hex_str));
                    }
                    cJSON_AddItemToObject(payload_obj, "data", spi_data);
                    break;
                }

                case CMD_SPI_WRITE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "spi_write");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_SPI_READ: {
                    cJSON_AddStringToObject(response, "type", "spi_read_result");
                    cJSON_AddNumberToObject(payload_obj, "bus", resp.data.spi.bus);
                    cJSON *spi_read_data = cJSON_CreateArray();
                    for (size_t i = 0; i < resp.data.spi.data_len; i++) {
                        char hex_str[8];
                        snprintf(hex_str, sizeof(hex_str), "0x%02X", resp.data.spi.data[i]);
                        cJSON_AddItemToArray(spi_read_data, cJSON_CreateString(hex_str));
                    }
                    cJSON_AddItemToObject(payload_obj, "data", spi_read_data);
                    break;
                }

                case CMD_UART_CONFIGURE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "uart_configure");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_UART_WRITE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "uart_write");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_UART_LISTEN:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "uart_listen");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_UART_READ: {
                    cJSON_AddStringToObject(response, "type", "uart_read_result");
                    cJSON_AddNumberToObject(payload_obj, "port", resp.data.uart_read.port);
                    cJSON *uart_data = cJSON_CreateArray();
                    for (size_t i = 0; i < resp.data.uart_read.data_len; i++) {
                        char hex_str[8];
                        snprintf(hex_str, sizeof(hex_str), "0x%02X", resp.data.uart_read.data[i]);
                        cJSON_AddItemToArray(uart_data, cJSON_CreateString(hex_str));
                    }
                    cJSON_AddItemToObject(payload_obj, "data", uart_data);
                    cJSON_AddNumberToObject(payload_obj, "bytes_read", resp.data.uart_read.data_len);
                    break;
                }

                case CMD_ONEWIRE_SEARCH: {
                    cJSON_AddStringToObject(response, "type", "onewire_search_result");
                    cJSON_AddNumberToObject(payload_obj, "pin", resp.data.onewire_search.pin);
                    cJSON *roms = cJSON_CreateArray();
                    for (uint8_t i = 0; i < resp.data.onewire_search.count && i < MAX_ONEWIRE_ROMS; i++) {
                        char rom_hex[ONEWIRE_ROM_LEN * 2 + 1] = {0};
                        for (int b = 0; b < ONEWIRE_ROM_LEN; b++) {
                            snprintf(&rom_hex[b * 2], 3, "%02X", resp.data.onewire_search.roms[i][b]);
                        }
                        cJSON_AddItemToArray(roms, cJSON_CreateString(rom_hex));
                    }
                    cJSON_AddItemToObject(payload_obj, "roms", roms);
                    break;
                }

                case CMD_ONEWIRE_READ_TEMP: {
                    cJSON_AddStringToObject(response, "type", "onewire_temp_result");
                    cJSON_AddNumberToObject(payload_obj, "pin", resp.data.onewire_temp.pin);
                    // Skip ROM reads report an empty rom, per responses.ts.
                    char rom_hex[ONEWIRE_ROM_LEN * 2 + 1] = {0};
                    if (resp.data.onewire_temp.has_rom) {
                        for (int b = 0; b < ONEWIRE_ROM_LEN; b++) {
                            snprintf(&rom_hex[b * 2], 3, "%02X", resp.data.onewire_temp.rom[b]);
                        }
                    }
                    cJSON_AddStringToObject(payload_obj, "rom", rom_hex);
                    cJSON_AddNumberToObject(payload_obj, "celsius", resp.data.onewire_temp.celsius);
                    break;
                }

                case CMD_COUNTER_CONFIGURE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "counter_configure");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_COUNTER_READ:
                    cJSON_AddStringToObject(response, "type", "counter_read_result");
                    cJSON_AddNumberToObject(payload_obj, "pin", resp.data.counter.pin);
                    cJSON_AddNumberToObject(payload_obj, "count", resp.data.counter.count);
                    cJSON_AddNumberToObject(payload_obj, "elapsed_ms", resp.data.counter.elapsed_ms);
                    break;

                case CMD_DHT_READ:
                    cJSON_AddStringToObject(response, "type", "dht_read_result");
                    cJSON_AddNumberToObject(payload_obj, "pin", resp.data.dht.pin);
                    cJSON_AddNumberToObject(payload_obj, "celsius", resp.data.dht.celsius);
                    cJSON_AddNumberToObject(payload_obj, "humidity_pct", resp.data.dht.humidity_pct);
                    break;

                case CMD_DISPLAY_UPDATE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "display_update");
                    cJSON_AddStringToObject(payload_obj, "controller",
                        resp.data.display.controller ? resp.data.display.controller : "ssd1306");
                    cJSON_AddNumberToObject(payload_obj, "width", resp.data.display.width);
                    cJSON_AddNumberToObject(payload_obj, "height", resp.data.display.height);
                    cJSON_AddNumberToObject(payload_obj, "segments_count", resp.data.display.segments_count);
                    cJSON_AddNumberToObject(payload_obj, "bytes_written", resp.data.display.bytes_written);
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_LED_STRIP_CONFIGURE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "pio_ws2812_configure");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_LED_STRIP_UPDATE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "pio_ws2812_update");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_REBOOT:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "reboot");
                    cJSON_AddStringToObject(payload_obj, "status", "rebooting");
                    break;

                case CMD_DEEP_SLEEP:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "deep_sleep");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                default:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;
            }
        }

        cJSON_AddItemToObject(response, "payload", payload_obj);

        if (resp.message_id[0] != '\0') {
            cJSON_AddStringToObject(response, "id", resp.message_id);
        }

        char *json_str = cJSON_PrintUnformatted(response);
        if (json_str) {
            ws_link_send(json_str);
            free(json_str);
        }
        cJSON_Delete(response);

        // Handle reboot after sending response
        if (resp.original_cmd == CMD_REBOOT && resp.status == RESPONSE_SUCCESS) {
            vTaskDelay(100 / portTICK_PERIOD_MS);
            devicesdk_hal_reboot();
        }
        if (resp.original_cmd == CMD_DEEP_SLEEP && resp.status == RESPONSE_SUCCESS) {
            deep_sleep_request(resp.data.deep_sleep_seconds);
        }
    }
}

void device_replies_send_gpio_changes(void) {
    gpio_notification_t notification;

    while (xQueueReceive(gpio_notification_queue, &notification, 0) == pdTRUE) {
        cJSON *msg = cJSON_CreateObject();
        cJSON *payload_obj = cJSON_CreateObject();

        cJSON_AddStringToObject(msg, "type", input_message_type(notification.event));
        cJSON_AddNumberToObject(payload_obj, "pin", notification.pin);
        cJSON_AddStringToObject(payload_obj, input_message_field(notification.event),
                                input_event_name(notification.event));
        if (notification.event & (RULE_EVENT_LOW | RULE_EVENT_HIGH)) {
            cJSON_AddNumberToObject(payload_obj, "rule", notification.rule);
        }
        cJSON_AddItemToObject(msg, "payload", payload_obj);

        char *json_str = cJSON_PrintUnformatted(msg);
        if (json_str) {
            ws_link_send(json_str);
            free(json_str);
        }
        cJSON_Delete(msg);
    }
}

void device_replies_send_uart_data(void) {
    static uart_message_t message;  // Too big for the stack
    // A few at a time, so that the answers to commands do not wait.
    for (int i = 0; i < 2 && uart_listen_take(&message); i++) {
        char *json = malloc(UART_MESSAGE_JSON_MAX);
        if (!json) return;
        uart_message_to_json(json, message.port, message.data, message.len);
        ws_link_send(json);
        free(json);
    }
}

void device_replies_discard(void) {
    static uart_message_t message;
    while (uart_listen_take(&message)) { }
    worker_response_t response;
    while (xQueueReceive(response_queue, &response, 0) == pdTRUE) { }
    gpio_notification_t notification;
    while (xQueueReceive(gpio_notification_queue, &notification, 0) == pdTRUE) { }
}
