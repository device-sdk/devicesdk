#include "i2c_write.h"
#include "i2c_command_handler.h"
#include "hal.h"
#include "utils/hex.h"
#include <stdio.h>
#include <stdlib.h>

// Expected payload:
// {
//   "bus": 0,
//   "address": "0x3C",
//   "data": ["0x00", "0xAE"]
// }

void handle_i2c_write(const picojson::object& payload) {
    auto bus_it = payload.find("bus");
    auto addr_it = payload.find("address");
    auto data_it = payload.find("data");

    if (bus_it == payload.end() || !bus_it->second.is<double>() ||
        addr_it == payload.end() || !addr_it->second.is<std::string>() ||
        data_it == payload.end() || !data_it->second.is<picojson::array>()) {
        i2c_cmd_send_error("Missing required parameters: bus, address, data");
        return;
    }

    uint8_t bus = (uint8_t)bus_it->second.get<double>();
    std::string addr_str = addr_it->second.get<std::string>();
    const picojson::array& data_arr = data_it->second.get<picojson::array>();

    if (bus > 1) {
        i2c_cmd_send_error("Invalid bus number (must be 0 or 1)");
        return;
    }

    // Parse address (hex string like "0x50")
    uint8_t address;
    if (!parse_hex_byte(addr_str, &address)) {
        i2c_cmd_send_error("Invalid I2C address");
        return;
    }

    // Validate address range
    if (address < 0x08 || address > 0x77) {
        i2c_cmd_send_error("Invalid I2C address (must be 0x08-0x77)");
        return;
    }

    // Parse data array (hex strings)
    uint8_t data[128];
    size_t len = 0;
    // Same bound as the ESP32 client: 128 data bytes per write. Reject larger
    // arrays instead of silently truncating them.
    if (data_arr.size() > sizeof(data)) {
        i2c_cmd_send_error("I2C data too large (max 128 bytes)");
        return;
    }
    for (const auto& item : data_arr) {
        if (item.is<std::string>()) {
            uint8_t byte;
            if (!parse_hex_byte(item.get<std::string>(), &byte)) {
                i2c_cmd_send_error("Invalid hex byte in data");
                return;
            }
            data[len++] = byte;
        }
    }

    if (len == 0) {
        i2c_cmd_send_error("Data array is empty");
        return;
    }

    bool success = hal_i2c_write(bus, address, data, len);
    if (!success) {
        char error_msg[64];
        snprintf(error_msg, sizeof(error_msg), "I2C write failed to address %s", addr_str.c_str());
        i2c_cmd_send_error(error_msg);
        return;
    }

    picojson::object ack;
    ack["command"] = picojson::value("i2c_write");
    ack["bus"] = picojson::value((double)bus);
    ack["address"] = picojson::value(addr_str);
    ack["bytes_written"] = picojson::value((double)len);
    ack["status"] = picojson::value("success");
    i2c_cmd_send_response("command_ack", picojson::value(ack));
}
