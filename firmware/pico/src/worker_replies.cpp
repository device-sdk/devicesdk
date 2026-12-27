#include "worker_replies.h"

#include <cstdio>

#include "picojson.h"

std::string worker_reply_to_json(const worker_response_t& resp) {
    picojson::object response;
    picojson::object payload;

    // Set message ID if present
    std::string msg_id = resp.message_id;

    if (resp.status == RESPONSE_ERROR) {
        response["type"] = picojson::value("command_error");
        payload["error"] = picojson::value(resp.error_msg);
    } else {
        switch (resp.original_cmd) {
            case CMD_GPIO_SET: {
                response["type"] = picojson::value("command_ack");
                payload["command"] = picojson::value("set_gpio_state");
                payload["pin"] = picojson::value((double)resp.data.gpio.pin);
                payload["status"] = picojson::value("success");
                break;
            }
            case CMD_GPIO_GET_DIGITAL: {
                response["type"] = picojson::value("pin_state_update");
                payload["pin"] = picojson::value((double)resp.data.gpio.pin);
                payload["mode"] = picojson::value("digital");
                payload["value"] = picojson::value(resp.data.gpio.digital_value ? "high" : "low");
                break;
            }
            case CMD_GPIO_GET_ANALOG: {
                response["type"] = picojson::value("pin_state_update");
                payload["pin"] = picojson::value((double)resp.data.gpio.pin);
                payload["mode"] = picojson::value("analog");
                payload["value"] = picojson::value((double)resp.data.gpio.analog_value);
                break;
            }
            case CMD_GPIO_CONFIGURE_INPUT:
            case CMD_GPIO_DISABLE_MONITORING: {
                response["type"] = picojson::value("command_ack");
                payload["command"] = picojson::value("configure_gpio_input_monitoring");
                payload["pin"] = picojson::value((double)resp.data.gpio.pin);
                payload["status"] = picojson::value(
                    resp.original_cmd == CMD_GPIO_DISABLE_MONITORING ? "monitoring_disabled" : "monitoring_enabled");
                break;
            }
            case CMD_BUTTON_CONFIGURE: {
                response["type"] = picojson::value("command_ack");
                payload["command"] = picojson::value("configure_button");
                payload["pin"] = picojson::value((double)resp.data.gpio.pin);
                payload["status"] = picojson::value("success");
                break;
            }
            case CMD_PWM_SET: {
                response["type"] = picojson::value("command_ack");
                payload["command"] = picojson::value("set_pwm_state");
                payload["status"] = picojson::value("success");
                break;
            }
            case CMD_I2C_CONFIGURE: {
                response["type"] = picojson::value("command_ack");
                payload["command"] = picojson::value("i2c_configure");
                payload["bus"] = picojson::value((double)resp.data.i2c_configure.bus);
                payload["sda_pin"] = picojson::value((double)resp.data.i2c_configure.sda_pin);
                payload["scl_pin"] = picojson::value((double)resp.data.i2c_configure.scl_pin);
                payload["frequency"] = picojson::value((double)resp.data.i2c_configure.frequency);
                payload["status"] = picojson::value("success");
                break;
            }
            case CMD_I2C_SCAN: {
                // Contract (responses.ts I2cScanResult): { bus, addresses_found: string[] }
                response["type"] = picojson::value("i2c_scan_result");
                payload["bus"] = picojson::value((double)resp.data.i2c_scan.bus);
                picojson::array addresses_found;
                for (uint8_t i = 0; i < resp.data.i2c_scan.count; i++) {
                    char addr[8];
                    snprintf(addr, sizeof(addr), "0x%02X", resp.data.i2c_scan.addresses[i]);
                    addresses_found.push_back(picojson::value(addr));
                }
                payload["addresses_found"] = picojson::value(addresses_found);
                break;
            }
            case CMD_I2C_WRITE: {
                response["type"] = picojson::value("command_ack");
                payload["command"] = picojson::value("i2c_write");
                payload["status"] = picojson::value("success");
                break;
            }
            case CMD_I2C_READ: {
                // Contract (responses.ts I2cReadResult): { bus, address, data: string[] }
                // of hex bytes, as in the i2c_scan, spi and uart results.
                response["type"] = picojson::value("i2c_read_result");
                payload["bus"] = picojson::value((double)resp.data.i2c_read.bus);
                char addr[8];
                snprintf(addr, sizeof(addr), "0x%02X", resp.data.i2c_read.address);
                payload["address"] = picojson::value(addr);
                picojson::array data_arr;
                for (size_t i = 0; i < resp.data.i2c_read.data_len; i++) {
                    char hex[8];
                    snprintf(hex, sizeof(hex), "0x%02X", resp.data.i2c_read.data[i]);
                    data_arr.push_back(picojson::value(hex));
                }
                payload["data"] = picojson::value(data_arr);
                break;
            }
            case CMD_GET_TEMPERATURE: {
                response["type"] = picojson::value("temperature_result");
                payload["celsius"] = picojson::value((double)resp.data.temperature.celsius);
                break;
            }
            case CMD_ONEWIRE_SEARCH: {
                response["type"] = picojson::value("onewire_search_result");
                payload["pin"] = picojson::value((double)resp.data.onewire_search.pin);
                picojson::array roms;
                for (uint8_t i = 0; i < resp.data.onewire_search.count && i < MAX_ONEWIRE_ROMS; i++) {
                    char rom_hex[ONEWIRE_ROM_LEN * 2 + 1] = {0};
                    for (int b = 0; b < ONEWIRE_ROM_LEN; b++) {
                        snprintf(&rom_hex[b * 2], 3, "%02X", resp.data.onewire_search.roms[i][b]);
                    }
                    roms.push_back(picojson::value(rom_hex));
                }
                payload["roms"] = picojson::value(roms);
                break;
            }
            case CMD_ONEWIRE_READ_TEMP: {
                response["type"] = picojson::value("onewire_temp_result");
                payload["pin"] = picojson::value((double)resp.data.onewire_temp.pin);
                // Skip ROM reads report an empty rom, per responses.ts.
                char rom_hex[ONEWIRE_ROM_LEN * 2 + 1] = {0};
                if (resp.data.onewire_temp.has_rom) {
                    for (int b = 0; b < ONEWIRE_ROM_LEN; b++) {
                        snprintf(&rom_hex[b * 2], 3, "%02X", resp.data.onewire_temp.rom[b]);
                    }
                }
                payload["rom"] = picojson::value(rom_hex);
                payload["celsius"] = picojson::value((double)resp.data.onewire_temp.celsius);
                break;
            }
            case CMD_COUNTER_CONFIGURE: {
                response["type"] = picojson::value("command_ack");
                payload["command"] = picojson::value("counter_configure");
                payload["status"] = picojson::value("success");
                break;
            }
            case CMD_COUNTER_READ: {
                response["type"] = picojson::value("counter_read_result");
                payload["pin"] = picojson::value((double)resp.data.counter.pin);
                payload["count"] = picojson::value((double)resp.data.counter.count);
                payload["elapsed_ms"] = picojson::value((double)resp.data.counter.elapsed_ms);
                break;
            }
            case CMD_DHT_READ: {
                response["type"] = picojson::value("dht_read_result");
                payload["pin"] = picojson::value((double)resp.data.dht.pin);
                payload["celsius"] = picojson::value((double)resp.data.dht.celsius);
                payload["humidity_pct"] = picojson::value((double)resp.data.dht.humidity_pct);
                break;
            }
            case CMD_FAILSAFE_CONFIGURE: {
                response["type"] = picojson::value("command_ack");
                payload["command"] = picojson::value("configure_failsafe");
                payload["status"] = picojson::value("success");
                break;
            }
            case CMD_RULES_CONFIGURE: {
                response["type"] = picojson::value("command_ack");
                payload["command"] = picojson::value("configure_local_rules");
                payload["status"] = picojson::value("success");
                break;
            }
            case CMD_WATCHDOG_CONFIGURE: {
                response["type"] = picojson::value("command_ack");
                payload["command"] = picojson::value("watchdog_configure");
                payload["status"] = picojson::value("success");
                break;
            }
            case CMD_WATCHDOG_FEED: {
                response["type"] = picojson::value("command_ack");
                payload["command"] = picojson::value("watchdog_feed");
                payload["status"] = picojson::value("success");
                break;
            }
            case CMD_SPI_CONFIGURE: {
                response["type"] = picojson::value("command_ack");
                payload["command"] = picojson::value("spi_configure");
                payload["status"] = picojson::value("success");
                break;
            }
            case CMD_SPI_TRANSFER: {
                response["type"] = picojson::value("spi_transfer_result");
                picojson::array data_arr;
                for (size_t i = 0; i < resp.data.spi.data_len; i++) {
                    char hex[8];
                    snprintf(hex, sizeof(hex), "0x%02X", resp.data.spi.data[i]);
                    data_arr.push_back(picojson::value(hex));
                }
                payload["data"] = picojson::value(data_arr);
                payload["length"] = picojson::value((double)resp.data.spi.data_len);
                break;
            }
            case CMD_SPI_WRITE: {
                response["type"] = picojson::value("command_ack");
                payload["command"] = picojson::value("spi_write");
                payload["status"] = picojson::value("success");
                break;
            }
            case CMD_SPI_READ: {
                response["type"] = picojson::value("spi_read_result");
                picojson::array data_arr;
                for (size_t i = 0; i < resp.data.spi.data_len; i++) {
                    char hex[8];
                    snprintf(hex, sizeof(hex), "0x%02X", resp.data.spi.data[i]);
                    data_arr.push_back(picojson::value(hex));
                }
                payload["data"] = picojson::value(data_arr);
                payload["length"] = picojson::value((double)resp.data.spi.data_len);
                break;
            }
            case CMD_UART_CONFIGURE: {
                response["type"] = picojson::value("command_ack");
                payload["command"] = picojson::value("uart_configure");
                payload["status"] = picojson::value("success");
                break;
            }
            case CMD_UART_WRITE: {
                response["type"] = picojson::value("command_ack");
                payload["command"] = picojson::value("uart_write");
                payload["status"] = picojson::value("success");
                break;
            }
            case CMD_OFFLINE_CONFIGURE: {
                response["type"] = picojson::value("command_ack");
                payload["command"] = picojson::value("configure_offline_readings");
                payload["status"] = picojson::value("success");
                break;
            }
            case CMD_UART_LISTEN: {
                response["type"] = picojson::value("command_ack");
                payload["command"] = picojson::value("uart_listen");
                payload["status"] = picojson::value("success");
                break;
            }
            case CMD_UART_READ: {
                response["type"] = picojson::value("uart_read_result");
                picojson::array data_arr;
                for (size_t i = 0; i < resp.data.uart_read.data_len; i++) {
                    char hex[8];
                    snprintf(hex, sizeof(hex), "0x%02X", resp.data.uart_read.data[i]);
                    data_arr.push_back(picojson::value(hex));
                }
                payload["data"] = picojson::value(data_arr);
                payload["bytes_read"] = picojson::value((double)resp.data.uart_read.data_len);
                break;
            }
            case CMD_PIO_WS2812_CONFIGURE: {
                response["type"] = picojson::value("command_ack");
                payload["command"] = picojson::value("pio_ws2812_configure");
                payload["status"] = picojson::value("success");
                break;
            }
            case CMD_PIO_WS2812_UPDATE: {
                response["type"] = picojson::value("command_ack");
                payload["command"] = picojson::value("pio_ws2812_update");
                payload["status"] = picojson::value("success");
                break;
            }
            case CMD_DISPLAY_UPDATE: {
                response["type"] = picojson::value("command_ack");
                payload["command"] = picojson::value("display_update");
                payload["controller"] = picojson::value(resp.data.display.controller ? resp.data.display.controller : "ssd1306");
                payload["width"] = picojson::value((double)resp.data.display.width);
                payload["height"] = picojson::value((double)resp.data.display.height);
                payload["segments_count"] = picojson::value((double)resp.data.display.segments_count);
                payload["bytes_written"] = picojson::value((double)resp.data.display.bytes_written);
                payload["status"] = picojson::value("success");
                break;
            }
            case CMD_REBOOT: {
                response["type"] = picojson::value("command_ack");
                payload["command"] = picojson::value("reboot");
                payload["status"] = picojson::value("rebooting");
                break;
            }
            default: {
                response["type"] = picojson::value("command_ack");
                payload["status"] = picojson::value("success");
                break;
            }
        }
    }

    response["payload"] = picojson::value(payload);
    if (!msg_id.empty()) {
        response["id"] = picojson::value(msg_id);
    }
    return picojson::value(response).serialize();
}
