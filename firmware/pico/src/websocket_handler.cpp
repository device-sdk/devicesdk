#include "websocket_handler.h"
#include "device_capabilities.h"
#include "multicore/command_queue.h"
#include "multicore/response_queue.h"
#include "multicore/shared_buffers.h"
#include "multicore/core1_worker.h"
#include "commands/i2c_batch_write.h"
#include "commands/i2c_command_handler.h"
#include "commands/sensor_commands.h"
#include "base64.h"
#include "utils/display_segment.h"
#include "utils/hex.h"
#include "utils/json_guard.h"
#include "utils/pin_guard.h"
#include "ws_frame.h"
#include "pico/stdlib.h"
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <climits>

// The announced max_frame_bytes, the WS reassembly bound and the dispatcher
// cap must be the same number: the server sizes/splits frames from the
// handshake, so a mismatch would let it send frames this firmware rejects.
static_assert(MAX_WS_MESSAGE_SIZE == (int)WS_MAX_MESSAGE_BYTES,
              "MAX_WS_MESSAGE_SIZE must equal WS_MAX_MESSAGE_BYTES");

// Forward declarations for callbacks used by i2c_command_handler
static void send_response(const char* type, const picojson::value& data);
static void send_error(const char* message);

static send_response_fn g_send_response = nullptr;
static std::string g_current_message_id;
static uint32_t g_sequence_counter = 0;

void websocket_handler_init(send_response_fn send_fn, configure_gpio_input_fn gpio_fn) {
    g_send_response = send_fn;
    // gpio_fn no longer used - GPIO monitoring handled by Core 1
    (void)gpio_fn;
    // Initialize i2c_command_handler with our response/error callbacks so that
    // handle_i2c_batch_write can send responses via the WebSocket connection.
    i2c_commands_init(send_response, send_error, &g_current_message_id);
}

const std::string& get_current_message_id() {
    return g_current_message_id;
}

void set_current_message_id(const std::string& id) {
    g_current_message_id = id;
}

static void send_response(const char* type, const picojson::value& data) {
    if (!g_send_response) return;

    picojson::object response;
    response["type"] = picojson::value(type);
    response["payload"] = data;
    if (!g_current_message_id.empty()) {
        response["id"] = picojson::value(g_current_message_id);
    }

    std::string json = picojson::value(response).serialize();
    g_send_response(json.c_str());
}

static void send_error(const char* message) {
    picojson::object payload;
    payload["error"] = picojson::value(message);
    send_response("command_error", picojson::value(payload));
}

// Queue a command to Core 1
static bool queue_command(worker_command_t* cmd) {
    cmd->sequence_id = ++g_sequence_counter;
    strncpy(cmd->message_id, g_current_message_id.c_str(), MAX_MESSAGE_ID_LEN - 1);
    cmd->message_id[MAX_MESSAGE_ID_LEN - 1] = '\0';

    if (!queue_try_add(&g_command_queue, cmd)) {
        send_error("Command queue full");
        return false;
    }
    return true;
}

// Best-effort id extraction lives in utils/json_guard.cpp so the host tests can
// exercise it: only a top-level "id" key counts and JSON escapes are decoded.
void websocket_error_for_raw_payload(const char* data, size_t len, const char* message) {
    if (!g_send_response) return;

    picojson::object response;
    picojson::object payload;
    response["type"] = picojson::value("command_error");
    payload["error"] = picojson::value(message ? message : "Invalid message");
    response["payload"] = picojson::value(payload);
    std::string id = (data && len) ? json_extract_top_level_id(data, len) : std::string();
    if (!id.empty()) {
        response["id"] = picojson::value(id);
    }
    std::string json = picojson::value(response).serialize();
    g_send_response(json.c_str());
}

// --- Frame ring: CYW43 recv callback (producer) -> main loop (consumer) -----
// Four slots (three usable) so several commands can share one TCP segment or
// TLS record without overflow. No heap: the callback must never malloc while
// the main loop may be inside malloc.
static WsFrameRing<4> s_frame_ring;

bool ws_frame_ring_push(uint8_t opcode, bool fin, const char* data, size_t len) {
    return s_frame_ring.push(opcode, fin, data, len);
}

bool ws_frame_ring_peek(ws_frame_t* out) {
    return s_frame_ring.peek(out);
}

void ws_frame_ring_pop() {
    s_frame_ring.pop();
}

void ws_frame_ring_clear() {
    s_frame_ring.clear();
}

bool ws_frame_ring_take_overflow() {
    return s_frame_ring.take_overflow();
}

// Strict pin parsing: JSON numbers are doubles, so 4.5 must not be truncated
// to GP4. Pins follow the SDK validator (0..28, plus 99 for the onboard LED
// where the command supports it); GP23-25 (CYW43) and GP29 (VSYS sense) are
// rejected by pin_valid_for_peripheral().
static bool parse_pin_value(double value, bool allow_led, uint8_t* out) {
    if (value < 0 || value > 99) return false;
    if (value != (double)(long)value) return false;
    uint8_t pin = (uint8_t)value;
    if (pin == 99) return allow_led;
    return pin_valid_for_peripheral(pin);
}

// I2C/SPI/UART bus index: this firmware implements exactly two buses.
static bool parse_bus_value(double value, uint8_t* out) {
    if (value != 0.0 && value != 1.0) return false;
    *out = (uint8_t)value;
    return true;
}

// Parses a JSON byte array (hex strings and/or integer bytes). Rejects
// fractional, out-of-range and non-scalar elements instead of counting them as
// zero bytes. `error` receives a static message on failure.
static bool parse_byte_data(const picojson::array& arr, uint8_t* out, size_t cap,
                            size_t* out_len, const char** error) {
    size_t len = 0;
    for (const auto& item : arr) {
        uint8_t byte;
        if (item.is<std::string>()) {
            if (!parse_hex_byte(item.get<std::string>(), &byte)) {
                *error = "Invalid hex byte in data";
                return false;
            }
        } else if (item.is<double>()) {
            double v = item.get<double>();
            if (v < 0 || v > 255 || v != (double)(uint8_t)v) {
                *error = "Byte values must be integers 0-255";
                return false;
            }
            byte = (uint8_t)v;
        } else {
            *error = "Data elements must be hex strings or bytes";
            return false;
        }
        if (len >= cap) {
            *error = "Data too large";
            return false;
        }
        out[len++] = byte;
    }
    *out_len = len;
    return true;
}

// `out` gets the default when the field is not there.
static bool parse_optional_integer(const picojson::object& payload, const char* name, uint32_t min,
                                   uint32_t max, uint32_t default_value, uint32_t* out) {
    auto it = payload.find(name);
    *out = default_value;
    if (it == payload.end()) return true;
    if (!it->second.is<double>()) return false;
    double value = it->second.get<double>();
    if (value < min || value > max || value != (double)(uint32_t)value) return false;
    *out = (uint32_t)value;
    return true;
}

static bool parse_optional_ms(const picojson::object& payload, const char* name, uint32_t min,
                              uint32_t max, uint32_t default_ms, uint16_t* out) {
    uint32_t value;
    if (!parse_optional_integer(payload, name, min, max, default_ms, &value)) return false;
    *out = (uint16_t)value;
    return true;
}

static std::string parse_optional_string(const picojson::object& payload, const char* name) {
    auto it = payload.find(name);
    return it != payload.end() && it->second.is<std::string>() ? it->second.get<std::string>() : "";
}

static worker_gpio_pull_t parse_pull(const picojson::object& payload) {
    const std::string pull = parse_optional_string(payload, "pull");
    return pull == "down" ? WORKER_PULL_DOWN : pull == "none" ? WORKER_PULL_NONE : WORKER_PULL_UP;
}

// `out` is all zeros.
static bool parse_local_rule(const picojson::value& value, local_rule_t* out) {
    if (!value.is<picojson::object>()) return false;
    const picojson::value& when_value = value.get("when");
    const picojson::value& set_value = value.get("set");
    if (!when_value.is<picojson::object>() || !set_value.is<picojson::object>()) return false;
    const picojson::object& when = when_value.get<picojson::object>();
    const picojson::object& set = set_value.get<picojson::object>();
    auto when_pin = when.find("pin");
    auto set_pin = set.find("pin");
    if (when_pin == when.end() || !when_pin->second.is<double>() ||
        !parse_pin_value(when_pin->second.get<double>(), false, &out->when_pin) ||
        set_pin == set.end() || !set_pin->second.is<double>() ||
        !parse_pin_value(set_pin->second.get<double>(), true, &out->set_pin) ||
        !parse_optional_integer(set, "for_ms", 0, MAX_RULE_FOR_MS, 0, &out->for_ms)) {
        return false;
    }
    if (when.count("event")) {
        out->when = input_event_from_name(parse_optional_string(when, "event").c_str());
        out->pull = parse_pull(when);
    } else {
        const char* side = when.count("above") ? "above" : "below";
        uint32_t level;
        if (!when.count(side) || !parse_optional_integer(when, side, 0, 4095, 0, &level)) return false;
        out->when = when.count("above") ? RULE_WHEN_ABOVE : RULE_WHEN_BELOW;
        out->level = (uint16_t)level;
    }
    const std::string state = parse_optional_string(set, "state");
    if (state == "toggle") out->set_state = RULE_SET_TOGGLE;
    else if (state == "high") out->set_state = RULE_SET_HIGH;
    else if (state != "low") return false;
    const picojson::value& only_offline = value.get("only_offline");
    out->only_offline = only_offline.is<bool>() && only_offline.get<bool>();
    return out->when != 0;
}

static float parse_optional_float(const picojson::object& payload, const char* name, float default_value) {
    auto it = payload.find(name);
    return it != payload.end() && it->second.is<double>() ? (float)it->second.get<double>() : default_value;
}

// `out` is all zeros.
static bool parse_offline_reading(const picojson::value& value, offline_reading_t* out) {
    if (!value.is<picojson::object>()) return false;
    const picojson::object& reading = value.get<picojson::object>();
    if (!offline_set_entity_id(out, parse_optional_string(reading, "entity_id").c_str())) return false;
    out->source = offline_source_from_name(parse_optional_string(reading, "read").c_str());
    if (out->source == OFFLINE_SOURCES) return false;
    auto pin = reading.find("pin");
    if (out->source != OFFLINE_CHIP_TEMPERATURE &&
        (pin == reading.end() || !pin->second.is<double>() ||
         !parse_pin_value(pin->second.get<double>(), false, &out->pin))) {
        return false;
    }
    out->model = parse_optional_string(reading, "model") == "dht11" ? DHT_MODEL_DHT11 : DHT_MODEL_DHT22;
    out->has_rom = reading.count("rom") > 0;
    if (out->has_rom && !sensor_parse_rom_hex(parse_optional_string(reading, "rom"), out->rom)) return false;
    out->scale = parse_optional_float(reading, "scale", 1);
    out->offset = parse_optional_float(reading, "offset", 0);
    return true;
}

void handle_websocket_message(const picojson::value& v) {
    if (!v.is<picojson::object>()) return;
    const picojson::object& obj = v.get<picojson::object>();

    auto type_it = obj.find("type");
    if (type_it == obj.end() || !type_it->second.is<std::string>()) return;
    const std::string& type = type_it->second.get<std::string>();

    // Extract message ID if present
    g_current_message_id.clear();
    auto id_it = obj.find("id");
    if (id_it != obj.end() && id_it->second.is<std::string>()) {
        g_current_message_id = id_it->second.get<std::string>();
    }

    // Get payload (may be empty for some commands)
    picojson::object payload;
    auto payload_it = obj.find("payload");
    if (payload_it != obj.end() && payload_it->second.is<picojson::object>()) {
        payload = payload_it->second.get<picojson::object>();
    }

    // Fail closed on anything the capability table does not list. The table is
    // also what the device_connected handshake advertises, so a client is
    // never told "supported" for a command this dispatcher would silently drop.
    if (type != "offline_readings_ack" && !devicesdk_command_is_supported(type.c_str())) {
        send_error("Unknown command type");
        return;
    }

    static worker_command_t cmd;  // Too big for the stack: more than 4 KB
    memset(&cmd, 0, sizeof(cmd));

    // === REBOOT ===
    if (type == "reboot") {
        cmd.type = CMD_REBOOT;
        queue_command(&cmd);
    }
    // === SET GPIO STATE ===
    else if (type == "set_gpio_state") {
        auto pin_it = payload.find("pin");
        auto state_it = payload.find("state");

        if (pin_it != payload.end() && pin_it->second.is<double>() &&
            state_it != payload.end() && state_it->second.is<std::string>()) {

            double pin_val = pin_it->second.get<double>();
            uint8_t pin;
            if (!parse_pin_value(pin_val, true, &pin)) {
                send_error("Pin not usable on this board");
                return;
            }

            cmd.type = CMD_GPIO_SET;
            cmd.payload.gpio.pin = pin;

            const std::string& state_str = state_it->second.get<std::string>();
            if (state_str == "high") {
                cmd.payload.gpio.state = WORKER_GPIO_HIGH;
            } else if (state_str == "low") {
                cmd.payload.gpio.state = WORKER_GPIO_LOW;
            } else {
                send_error("Invalid state value");
                return;
            }

            queue_command(&cmd);
        } else {
            send_error("Missing pin or state parameter");
        }
    }
    // === SET PWM STATE ===
    else if (type == "set_pwm_state") {
        auto pin_it = payload.find("pin");
        auto freq_it = payload.find("frequency");
        auto duty_it = payload.find("duty_cycle");

        if (pin_it != payload.end() && pin_it->second.is<double>() &&
            freq_it != payload.end() && freq_it->second.is<double>() &&
            duty_it != payload.end() && duty_it->second.is<double>()) {

            double pin_val = pin_it->second.get<double>();
            uint8_t pin;
            if (!parse_pin_value(pin_val, false, &pin)) {
                send_error("Pin not usable for PWM on this board");
                return;
            }
            double freq_val = freq_it->second.get<double>();
            if (freq_val <= 0 || freq_val > 62500000.0) {
                send_error("Invalid frequency (must be 1-62500000 Hz)");
                return;
            }
            double duty_val = duty_it->second.get<double>();
            if (!(duty_val >= 0.0 && duty_val <= 1.0)) {
                send_error("Invalid duty_cycle (must be 0.0-1.0)");
                return;
            }

            cmd.type = CMD_PWM_SET;
            cmd.payload.pwm.pin = pin;
            cmd.payload.pwm.frequency = (uint32_t)freq_val;
            cmd.payload.pwm.duty_cycle = (float)duty_val;

            queue_command(&cmd);
        } else {
            send_error("Missing pin, frequency, or duty_cycle parameter");
        }
    }
    // === GET PIN STATE ===
    else if (type == "get_pin_state") {
        auto pin_it = payload.find("pin");
        auto mode_it = payload.find("mode");

        if (pin_it != payload.end() && pin_it->second.is<double>() &&
            mode_it != payload.end() && mode_it->second.is<std::string>()) {

            double pin_val = pin_it->second.get<double>();
            uint8_t pin;
            if (!parse_pin_value(pin_val, true, &pin)) {
                send_error("Pin not usable on this board");
                return;
            }
            const std::string& mode = mode_it->second.get<std::string>();

            if (mode == "digital") {
                cmd.type = CMD_GPIO_GET_DIGITAL;
            } else if (mode == "analog") {
                cmd.type = CMD_GPIO_GET_ANALOG;
            } else {
                send_error("Invalid mode (use 'digital' or 'analog')");
                return;
            }

            cmd.payload.gpio.pin = pin;
            queue_command(&cmd);
        } else {
            send_error("Missing pin or mode parameter");
        }
    }
    // === CONFIGURE GPIO INPUT MONITORING, CONFIGURE BUTTON ===
    else if (type == "configure_gpio_input_monitoring" || type == "configure_button") {
        bool button = type == "configure_button";
        auto pin_it = payload.find("pin");
        auto enable_it = payload.find("enable");
        bool has_enable = enable_it != payload.end() && enable_it->second.is<bool>();
        if (pin_it == payload.end() || !pin_it->second.is<double>() || (!button && !has_enable)) {
            send_error("Invalid pin or enable parameter");
            return;
        }
        uint8_t pin;
        // The onboard LED (99) is no input.
        if (!parse_pin_value(pin_it->second.get<double>(), false, &pin)) {
            send_error("Pin not usable on this board");
            return;
        }
        if (!button && !enable_it->second.get<bool>()) {
            cmd.type = CMD_GPIO_DISABLE_MONITORING;
            cmd.payload.gpio.pin = pin;
            queue_command(&cmd);
            return;
        }

        input_payload_t* input = &cmd.payload.input;
        input->config = {};
        input->config.pin = pin;
        input->config.events = button ? INPUT_BUTTON_EVENTS : INPUT_LEVEL_EVENTS;
        if (!parse_optional_ms(payload, "debounce_ms", 0, MAX_DEBOUNCE_MS, DEFAULT_DEBOUNCE_MS,
                               &input->config.debounce_ms) ||
            !parse_optional_ms(payload, "double_click_ms", 0, MAX_DOUBLE_CLICK_MS,
                               DEFAULT_DOUBLE_CLICK_MS, &input->config.double_click_ms) ||
            !parse_optional_ms(payload, "long_press_ms", MIN_LONG_PRESS_MS, MAX_LONG_PRESS_MS,
                               DEFAULT_LONG_PRESS_MS, &input->config.long_press_ms)) {
            send_error("Invalid debounce_ms, double_click_ms or long_press_ms");
            return;
        }
        const std::string pressed = parse_optional_string(payload, "pressed");
        input->pull = parse_pull(payload);
        input->config.pressed_high =
            pressed.empty() ? input->pull == WORKER_PULL_DOWN : pressed == "high";
        cmd.type = button ? CMD_BUTTON_CONFIGURE : CMD_GPIO_CONFIGURE_INPUT;
        queue_command(&cmd);
    }
    // === I2C CONFIGURE ===
    else if (type == "i2c_configure") {
        auto bus_it = payload.find("bus");
        auto sda_it = payload.find("sda_pin");
        auto scl_it = payload.find("scl_pin");
        auto freq_it = payload.find("frequency");

        if (bus_it != payload.end() && bus_it->second.is<double>() &&
            sda_it != payload.end() && sda_it->second.is<double>() &&
            scl_it != payload.end() && scl_it->second.is<double>()) {

            double bus_val = bus_it->second.get<double>();
            uint8_t bus;
            if (!parse_bus_value(bus_val, &bus)) { send_error("Invalid bus number (must be 0 or 1)"); return; }
            double sda_val = sda_it->second.get<double>();
            double scl_val = scl_it->second.get<double>();
            uint8_t sda_pin, scl_pin;
            if (!parse_pin_value(sda_val, false, &sda_pin)) {
                send_error("SDA pin not usable on this board");
                return;
            }
            if (!parse_pin_value(scl_val, false, &scl_pin)) {
                send_error("SCL pin not usable on this board");
                return;
            }

            uint32_t frequency = 100000;  // Default 100kHz
            if (freq_it != payload.end() && freq_it->second.is<double>()) {
                double freq_val = freq_it->second.get<double>();
                if (!(freq_val >= 1000.0 && freq_val <= 1000000.0) ||
                    freq_val != (double)(uint32_t)freq_val) {
                    send_error("Invalid I2C frequency (1000-1000000 Hz)");
                    return;
                }
                frequency = (uint32_t)freq_val;
            }

            cmd.type = CMD_I2C_CONFIGURE;
            cmd.payload.i2c_configure.bus = bus;
            cmd.payload.i2c_configure.sda_pin = sda_pin;
            cmd.payload.i2c_configure.scl_pin = scl_pin;
            cmd.payload.i2c_configure.frequency = frequency;

            queue_command(&cmd);
        } else {
            send_error("Missing bus, sda_pin, or scl_pin parameter");
        }
    }
    // === I2C SCAN ===
    else if (type == "i2c_scan") {
        auto bus_it = payload.find("bus");

        if (bus_it != payload.end() && bus_it->second.is<double>()) {
            double bus_val = bus_it->second.get<double>();
            uint8_t bus;
            if (!parse_bus_value(bus_val, &bus)) { send_error("Invalid bus number (must be 0 or 1)"); return; }

            cmd.type = CMD_I2C_SCAN;
            cmd.payload.i2c_scan.bus = bus;
            queue_command(&cmd);
        } else {
            send_error("Missing bus parameter");
        }
    }
    // === I2C WRITE ===
    else if (type == "i2c_write") {
        auto bus_it = payload.find("bus");
        auto addr_it = payload.find("address");
        auto data_it = payload.find("data");

        if (bus_it != payload.end() && bus_it->second.is<double>() &&
            addr_it != payload.end() && addr_it->second.is<std::string>() &&
            data_it != payload.end() && data_it->second.is<picojson::array>()) {

            double bus_val = bus_it->second.get<double>();
            uint8_t bus;
            if (!parse_bus_value(bus_val, &bus)) { send_error("Invalid bus number (must be 0 or 1)"); return; }

            cmd.type = CMD_I2C_WRITE;
            cmd.payload.i2c_write.bus = bus;

            std::string addr_str = addr_it->second.get<std::string>();
            uint8_t address;
            if (!parse_hex_byte(addr_str, &address)) {
                send_error("Invalid I2C address");
                return;
            }
            cmd.payload.i2c_write.address = address;

            // Parse data as an array of hex-string bytes (e.g. ["0xAE", "0x01"]),
            // matching the SDK contract and the spi/i2c_batch_write handlers.
            const picojson::array& data_arr = data_it->second.get<picojson::array>();
            size_t len = data_arr.size();
            if (len > MAX_I2C_DATA_LEN) {
                send_error("I2C data too large");
                return;
            }

            size_t data_len = 0;
            const char* parse_err = nullptr;
            if (!parse_byte_data(data_arr, cmd.payload.i2c_write.data,
                                 sizeof(cmd.payload.i2c_write.data), &data_len, &parse_err)) {
                send_error(parse_err);
                return;
            }
            cmd.payload.i2c_write.data_len = data_len;

            queue_command(&cmd);
        } else {
            send_error("Missing bus, address, or data parameter");
        }
    }
    // === I2C READ ===
    else if (type == "i2c_read") {
        auto bus_it = payload.find("bus");
        auto addr_it = payload.find("address");
        // SDK contract (core I2cReadCommand) sends "bytes_to_read" and an optional
        // hex-string "register_to_read" (e.g. "0xD0"), matching the standalone
        // handler in commands/i2c_read.cpp. The legacy "length"/"register" names
        // never matched any sender.
        auto len_it = payload.find("bytes_to_read");
        auto reg_it = payload.find("register_to_read");

        if (bus_it != payload.end() && bus_it->second.is<double>() &&
            addr_it != payload.end() && addr_it->second.is<std::string>() &&
            len_it != payload.end() && len_it->second.is<double>()) {

            double bus_val = bus_it->second.get<double>();
            uint8_t bus;
            if (!parse_bus_value(bus_val, &bus)) { send_error("Invalid bus number (must be 0 or 1)"); return; }
            double len_val = len_it->second.get<double>();
            if (len_val < 0 || len_val > MAX_I2C_DATA_LEN ||
                len_val != (double)(size_t)len_val) {
                send_error("I2C read length must be an integer 0-256");
                return;
            }

            cmd.type = CMD_I2C_READ;
            cmd.payload.i2c_read.bus = bus;

            std::string addr_str = addr_it->second.get<std::string>();
            uint8_t address;
            if (!parse_hex_byte(addr_str, &address)) {
                send_error("Invalid I2C address");
                return;
            }
            cmd.payload.i2c_read.address = address;

            cmd.payload.i2c_read.length = (size_t)len_val;
            if (reg_it != payload.end() && reg_it->second.is<std::string>()) {
                uint8_t reg;
                if (!parse_hex_byte(reg_it->second.get<std::string>(), &reg)) {
                    send_error("Invalid register_to_read");
                    return;
                }
                cmd.payload.i2c_read.reg = (int)reg;
            } else {
                cmd.payload.i2c_read.reg = -1;
            }

            queue_command(&cmd);
        } else {
            send_error("Missing bus, address, or bytes_to_read parameter");
        }
    }
    // === I2C BATCH WRITE ===
    // Handled directly (not via multicore queue) since the writes array is
    // variable-length and doesn't fit the fixed-size command_queue payload.
    else if (type == "i2c_batch_write") {
        handle_i2c_batch_write(payload);
    }
    // === GET TEMPERATURE ===
    else if (type == "get_temperature") {
        cmd.type = CMD_GET_TEMPERATURE;
        queue_command(&cmd);
    }
    // === WATCHDOG CONFIGURE ===
    else if (type == "watchdog_configure") {
        auto timeout_it = payload.find("timeout_ms");
        auto enable_it = payload.find("enable");

        if (timeout_it != payload.end() && timeout_it->second.is<double>() &&
            enable_it != payload.end() && enable_it->second.is<bool>()) {

            double timeout_val = timeout_it->second.get<double>();
            if (timeout_val < 0 || timeout_val > 10000 ||
                timeout_val != (double)(uint32_t)timeout_val) {
                send_error("Invalid timeout_ms (0-10000)");
                return;
            }

            cmd.type = CMD_WATCHDOG_CONFIGURE;
            cmd.payload.watchdog_configure.timeout_ms = (uint32_t)timeout_val;
            cmd.payload.watchdog_configure.enable = enable_it->second.get<bool>();

            queue_command(&cmd);
        } else {
            send_error("Missing timeout_ms or enable parameter");
        }
    }
    // === WATCHDOG FEED ===
    else if (type == "watchdog_feed") {
        cmd.type = CMD_WATCHDOG_FEED;
        queue_command(&cmd);
    }
    // === CONFIGURE FAILSAFE ===
    else if (type == "configure_failsafe") {
        auto timeout_it = payload.find("timeout_ms");
        auto outputs_it = payload.find("outputs");
        if (timeout_it == payload.end() || !timeout_it->second.is<double>() ||
            outputs_it == payload.end() || !outputs_it->second.is<picojson::array>()) {
            send_error("Missing timeout_ms or outputs parameter");
            return;
        }
        double timeout_val = timeout_it->second.get<double>();
        if (timeout_val < MIN_FAILSAFE_TIMEOUT_MS || timeout_val > MAX_FAILSAFE_TIMEOUT_MS ||
            timeout_val != (double)(uint32_t)timeout_val) {
            send_error("Invalid timeout_ms");
            return;
        }
        const picojson::array& outputs = outputs_it->second.get<picojson::array>();
        if (outputs.size() > MAX_FAILSAFE_OUTPUTS) {
            send_error("outputs must be a list of up to 16 pins");
            return;
        }
        cmd.type = CMD_FAILSAFE_CONFIGURE;
        cmd.payload.failsafe.timeout_ms = (uint32_t)timeout_val;
        cmd.payload.failsafe.count = (uint8_t)outputs.size();
        for (size_t i = 0; i < outputs.size(); i++) {
            if (!outputs[i].is<picojson::object>()) {
                send_error("Each output needs a pin and a state (high or low)");
                return;
            }
            const picojson::value& pin_val = outputs[i].get("pin");
            const picojson::value& state_val = outputs[i].get("state");
            std::string state = state_val.is<std::string>() ? state_val.get<std::string>() : "";
            uint8_t pin;
            if (!pin_val.is<double>() || !parse_pin_value(pin_val.get<double>(), true, &pin)) {
                send_error("Pin not usable on this board");
                return;
            }
            if (state != "high" && state != "low") {
                send_error("Each output needs a pin and a state (high or low)");
                return;
            }
            cmd.payload.failsafe.outputs[i].pin = pin;
            cmd.payload.failsafe.outputs[i].high = state == "high";
        }
        queue_command(&cmd);
    }
    // === CONFIGURE LOCAL RULES ===
    else if (type == "configure_local_rules") {
        auto rules_it = payload.find("rules");
        if (rules_it == payload.end() || !rules_it->second.is<picojson::array>() ||
            rules_it->second.get<picojson::array>().size() > MAX_LOCAL_RULES) {
            send_error("rules must be a list of up to 16 rules");
            return;
        }
        const picojson::array& rules = rules_it->second.get<picojson::array>();
        cmd.type = CMD_RULES_CONFIGURE;
        memset(&cmd.payload.rules, 0, sizeof(cmd.payload.rules));
        cmd.payload.rules.count = (uint32_t)rules.size();
        for (size_t i = 0; i < rules.size(); i++) {
            if (!parse_local_rule(rules[i], &cmd.payload.rules.rules[i])) {
                char error[40];
                snprintf(error, sizeof(error), "Rule %u is not valid", (unsigned)i);
                send_error(error);
                return;
            }
        }
        queue_command(&cmd);
    }
    // === CONFIGURE OFFLINE READINGS ===
    else if (type == "configure_offline_readings") {
        auto readings_it = payload.find("readings");
        uint32_t every_s;
        if (readings_it == payload.end() || !readings_it->second.is<picojson::array>() ||
            readings_it->second.get<picojson::array>().size() > MAX_OFFLINE_READINGS ||
            !parse_optional_integer(payload, "every_s", 1, MAX_OFFLINE_EVERY_S, 60, &every_s)) {
            send_error("Needs every_s and a list of up to 8 readings");
            return;
        }
        const picojson::array& readings = readings_it->second.get<picojson::array>();
        cmd.type = CMD_OFFLINE_CONFIGURE;
        cmd.payload.offline.every_s = every_s;
        cmd.payload.offline.count = (uint32_t)readings.size();
        for (size_t i = 0; i < readings.size(); i++) {
            if (!parse_offline_reading(readings[i], &cmd.payload.offline.readings[i])) {
                char error[40];
                snprintf(error, sizeof(error), "Reading %u is not valid", (unsigned)i);
                send_error(error);
                return;
            }
        }
        queue_command(&cmd);
    }
    // === ANSWER TO OFFLINE READINGS ===
    else if (type == "offline_readings_ack") {
        auto batch = payload.find("batch");
        auto now = payload.find("now");
        if (batch == payload.end() || !batch->second.is<double>() || now == payload.end() ||
            !now->second.is<double>()) {
            return;
        }
        cmd.type = CMD_OFFLINE_ANSWER;
        cmd.payload.offline_answer.batch = (uint32_t)batch->second.get<double>();
        cmd.payload.offline_answer.unix_s = (uint32_t)now->second.get<double>();
        queue_command(&cmd);
    }
    // === SPI CONFIGURE ===
    else if (type == "spi_configure") {
        auto bus_it = payload.find("bus");
        auto clk_it = payload.find("clk_pin");
        auto mosi_it = payload.find("mosi_pin");
        auto miso_it = payload.find("miso_pin");
        auto cs_it = payload.find("cs_pin");
        auto freq_it = payload.find("frequency");
        auto mode_it = payload.find("mode");

        if (bus_it != payload.end() && bus_it->second.is<double>() &&
            clk_it != payload.end() && clk_it->second.is<double>() &&
            mosi_it != payload.end() && mosi_it->second.is<double>() &&
            miso_it != payload.end() && miso_it->second.is<double>() &&
            cs_it != payload.end() && cs_it->second.is<double>()) {

            double bus_val = bus_it->second.get<double>();
            uint8_t bus;
            if (!parse_bus_value(bus_val, &bus)) { send_error("Invalid bus number (must be 0 or 1)"); return; }
            double clk_val = clk_it->second.get<double>();
            double mosi_val = mosi_it->second.get<double>();
            double miso_val = miso_it->second.get<double>();
            double cs_val = cs_it->second.get<double>();
            uint8_t clk_pin, mosi_pin, miso_pin, cs_pin;
            if (!parse_pin_value(clk_val, false, &clk_pin)) {
                send_error("CLK pin not usable on this board");
                return;
            }
            if (!parse_pin_value(mosi_val, false, &mosi_pin)) {
                send_error("MOSI pin not usable on this board");
                return;
            }
            if (!parse_pin_value(miso_val, false, &miso_pin)) {
                send_error("MISO pin not usable on this board");
                return;
            }
            if (!parse_pin_value(cs_val, false, &cs_pin)) {
                send_error("CS pin not usable on this board");
                return;
            }

            uint32_t frequency = 1000000;  // Default 1MHz
            if (freq_it != payload.end() && freq_it->second.is<double>()) {
                double freq_val = freq_it->second.get<double>();
                if (!(freq_val >= 1000.0 && freq_val <= 62500000.0) ||
                    freq_val != (double)(uint32_t)freq_val) {
                    send_error("Invalid SPI frequency (1000-62500000 Hz)");
                    return;
                }
                frequency = (uint32_t)freq_val;
            }

            uint8_t mode = 0;  // Default mode 0
            if (mode_it != payload.end() && mode_it->second.is<double>()) {
                double mode_val = mode_it->second.get<double>();
                if (mode_val < 0 || mode_val > 255) { send_error("Invalid mode"); return; }
                mode = (uint8_t)mode_val;
            }

            cmd.type = CMD_SPI_CONFIGURE;
            cmd.payload.spi_configure.bus = bus;
            cmd.payload.spi_configure.clk_pin = clk_pin;
            cmd.payload.spi_configure.mosi_pin = mosi_pin;
            cmd.payload.spi_configure.miso_pin = miso_pin;
            cmd.payload.spi_configure.cs_pin = cs_pin;
            cmd.payload.spi_configure.frequency = frequency;
            cmd.payload.spi_configure.mode = mode;

            queue_command(&cmd);
        } else {
            send_error("Missing bus, clk_pin, mosi_pin, miso_pin, or cs_pin parameter");
        }
    }
    // === SPI TRANSFER ===
    else if (type == "spi_transfer") {
        auto bus_it = payload.find("bus");
        auto data_it = payload.find("data");

        if (bus_it != payload.end() && bus_it->second.is<double>() &&
            data_it != payload.end() && data_it->second.is<picojson::array>()) {

            double bus_val = bus_it->second.get<double>();
            uint8_t bus;
            if (!parse_bus_value(bus_val, &bus)) { send_error("Invalid bus number (must be 0 or 1)"); return; }

            cmd.type = CMD_SPI_TRANSFER;
            cmd.payload.spi_transfer.bus = bus;

            const picojson::array& data_arr = data_it->second.get<picojson::array>();
            size_t len = data_arr.size();
            if (len > MAX_SPI_DATA_LEN) {
                send_error("SPI data too large");
                return;
            }

            size_t data_len = 0;
            const char* parse_err = nullptr;
            if (!parse_byte_data(data_arr, cmd.payload.spi_transfer.data,
                                 sizeof(cmd.payload.spi_transfer.data), &data_len, &parse_err)) {
                send_error(parse_err);
                return;
            }
            cmd.payload.spi_transfer.data_len = data_len;

            queue_command(&cmd);
        } else {
            send_error("Missing bus or data parameter");
        }
    }
    // === SPI WRITE ===
    else if (type == "spi_write") {
        auto bus_it = payload.find("bus");
        auto data_it = payload.find("data");

        if (bus_it != payload.end() && bus_it->second.is<double>() &&
            data_it != payload.end() && data_it->second.is<picojson::array>()) {

            double bus_val = bus_it->second.get<double>();
            uint8_t bus;
            if (!parse_bus_value(bus_val, &bus)) { send_error("Invalid bus number (must be 0 or 1)"); return; }

            cmd.type = CMD_SPI_WRITE;
            cmd.payload.spi_transfer.bus = bus;

            const picojson::array& data_arr = data_it->second.get<picojson::array>();
            size_t len = data_arr.size();
            if (len > MAX_SPI_DATA_LEN) {
                send_error("SPI data too large");
                return;
            }

            size_t data_len = 0;
            const char* parse_err = nullptr;
            if (!parse_byte_data(data_arr, cmd.payload.spi_transfer.data,
                                 sizeof(cmd.payload.spi_transfer.data), &data_len, &parse_err)) {
                send_error(parse_err);
                return;
            }
            cmd.payload.spi_transfer.data_len = data_len;

            queue_command(&cmd);
        } else {
            send_error("Missing bus or data parameter");
        }
    }
    // === SPI READ ===
    else if (type == "spi_read") {
        auto bus_it = payload.find("bus");
        // SDK contract (core SpiReadCommand) sends "bytes_to_read", not "length".
        auto len_it = payload.find("bytes_to_read");

        if (bus_it != payload.end() && bus_it->second.is<double>() &&
            len_it != payload.end() && len_it->second.is<double>()) {

            double bus_val = bus_it->second.get<double>();
            uint8_t bus;
            if (!parse_bus_value(bus_val, &bus)) { send_error("Invalid bus number (must be 0 or 1)"); return; }
            double len_val = len_it->second.get<double>();
            if (len_val < 0 || len_val > MAX_SPI_DATA_LEN ||
                len_val != (double)(size_t)len_val) {
                send_error("SPI read length must be an integer 0-4096");
                return;
            }

            cmd.type = CMD_SPI_READ;
            cmd.payload.spi_read.bus = bus;
            cmd.payload.spi_read.length = (size_t)len_val;

            queue_command(&cmd);
        } else {
            send_error("Missing bus or bytes_to_read parameter");
        }
    }
    // === UART CONFIGURE ===
    else if (type == "uart_configure") {
        auto port_it = payload.find("port");
        auto tx_it = payload.find("tx_pin");
        auto rx_it = payload.find("rx_pin");
        auto baud_it = payload.find("baud_rate");
        auto data_bits_it = payload.find("data_bits");
        auto stop_bits_it = payload.find("stop_bits");
        auto parity_it = payload.find("parity");

        if (port_it != payload.end() && port_it->second.is<double>() &&
            tx_it != payload.end() && tx_it->second.is<double>() &&
            rx_it != payload.end() && rx_it->second.is<double>()) {

            double port_val = port_it->second.get<double>();
            uint8_t port;
            if (!parse_bus_value(port_val, &port)) { send_error("Invalid port number (must be 0 or 1)"); return; }
            double tx_val = tx_it->second.get<double>();
            double rx_val = rx_it->second.get<double>();
            uint8_t tx_pin, rx_pin;
            if (!parse_pin_value(tx_val, false, &tx_pin)) {
                send_error("TX pin not usable on this board");
                return;
            }
            if (!parse_pin_value(rx_val, false, &rx_pin)) {
                send_error("RX pin not usable on this board");
                return;
            }

            uint32_t baud_rate = 115200;  // Default 115200
            if (baud_it != payload.end() && baud_it->second.is<double>()) {
                double baud_val = baud_it->second.get<double>();
                if (!(baud_val >= 300.0 && baud_val <= 4000000.0) ||
                    baud_val != (double)(uint32_t)baud_val) {
                    send_error("Invalid baud_rate (300-4000000)");
                    return;
                }
                baud_rate = (uint32_t)baud_val;
            }

            uint8_t data_bits = 8;  // Default 8 data bits
            if (data_bits_it != payload.end() && data_bits_it->second.is<double>()) {
                double db_val = data_bits_it->second.get<double>();
                if (db_val < 0 || db_val > 255) { send_error("Invalid data_bits"); return; }
                data_bits = (uint8_t)db_val;
            }

            uint8_t stop_bits = 1;  // Default 1 stop bit
            if (stop_bits_it != payload.end() && stop_bits_it->second.is<double>()) {
                double sb_val = stop_bits_it->second.get<double>();
                if (sb_val < 0 || sb_val > 255) { send_error("Invalid stop_bits"); return; }
                stop_bits = (uint8_t)sb_val;
            }

            uint8_t parity = 0;  // 0 = none, 1 = even, 2 = odd (hal_uart_configure)
            if (parity_it != payload.end()) {
                const std::string name = parity_it->second.is<std::string>()
                    ? parity_it->second.get<std::string>() : "";
                if (name == "even") parity = 1;
                else if (name == "odd") parity = 2;
                else if (name != "none") { send_error("Invalid parity"); return; }
            }

            cmd.type = CMD_UART_CONFIGURE;
            cmd.payload.uart_configure.port = port;
            cmd.payload.uart_configure.tx_pin = tx_pin;
            cmd.payload.uart_configure.rx_pin = rx_pin;
            cmd.payload.uart_configure.baud_rate = baud_rate;
            cmd.payload.uart_configure.data_bits = data_bits;
            cmd.payload.uart_configure.stop_bits = stop_bits;
            cmd.payload.uart_configure.parity = parity;

            queue_command(&cmd);
        } else {
            send_error("Missing port, tx_pin, or rx_pin parameter");
        }
    }
    // === UART WRITE ===
    else if (type == "uart_write") {
        auto port_it = payload.find("port");
        auto data_it = payload.find("data");

        if (port_it != payload.end() && port_it->second.is<double>() &&
            data_it != payload.end() && data_it->second.is<picojson::array>()) {

            double port_val = port_it->second.get<double>();
            uint8_t port;
            if (!parse_bus_value(port_val, &port)) { send_error("Invalid port number (must be 0 or 1)"); return; }

            cmd.type = CMD_UART_WRITE;
            cmd.payload.uart_write.port = port;

            const picojson::array& data_arr = data_it->second.get<picojson::array>();
            size_t len = data_arr.size();
            if (len > MAX_UART_DATA_LEN) {
                send_error("UART data too large");
                return;
            }

            size_t data_len = 0;
            const char* parse_err = nullptr;
            if (!parse_byte_data(data_arr, cmd.payload.uart_write.data,
                                 sizeof(cmd.payload.uart_write.data), &data_len, &parse_err)) {
                send_error(parse_err);
                return;
            }
            cmd.payload.uart_write.data_len = data_len;

            queue_command(&cmd);
        } else {
            send_error("Missing port or data parameter");
        }
    }
    // === UART READ ===
    else if (type == "uart_read") {
        auto port_it = payload.find("port");
        // SDK contract (core UartReadCommand) sends "bytes_to_read", not "length".
        auto len_it = payload.find("bytes_to_read");
        auto timeout_it = payload.find("timeout_ms");

        if (port_it != payload.end() && port_it->second.is<double>() &&
            len_it != payload.end() && len_it->second.is<double>()) {

            double port_val = port_it->second.get<double>();
            uint8_t port;
            if (!parse_bus_value(port_val, &port)) { send_error("Invalid port number (must be 0 or 1)"); return; }
            double len_val = len_it->second.get<double>();
            if (len_val < 0 || len_val > MAX_UART_DATA_LEN ||
                len_val != (double)(size_t)len_val) {
                send_error("UART read length must be an integer 0-4096");
                return;
            }

            uint32_t timeout_ms = 1000;  // Default 1 second timeout
            if (timeout_it != payload.end() && timeout_it->second.is<double>()) {
                double timeout_val = timeout_it->second.get<double>();
                if (timeout_val < 0 || timeout_val > 10000 ||
                    timeout_val != (double)(uint32_t)timeout_val) {
                    send_error("Invalid timeout_ms (0-10000)");
                    return;
                }
                timeout_ms = (uint32_t)timeout_val;
            }

            cmd.type = CMD_UART_READ;
            cmd.payload.uart_read.port = port;
            cmd.payload.uart_read.bytes_to_read = (size_t)len_val;
            cmd.payload.uart_read.timeout_ms = timeout_ms;

            queue_command(&cmd);
        } else {
            send_error("Missing port or bytes_to_read parameter");
        }
    }
    // === UART LISTEN ===
    else if (type == "uart_listen") {
        auto port_it = payload.find("port");
        auto enable_it = payload.find("enable");
        uart_listen_payload_t& listen = cmd.payload.uart_listen;
        memset(&listen, 0, sizeof(listen));
        if (port_it == payload.end() || !port_it->second.is<double>() ||
            !parse_bus_value(port_it->second.get<double>(), &listen.port) ||
            enable_it == payload.end() || !enable_it->second.is<bool>()) {
            send_error("Missing or invalid port or enable parameter");
            return;
        }
        listen.enable = enable_it->second.get<bool>();
        auto end_it = payload.find("end");
        if (end_it != payload.end()) {
            size_t end_len = 0;
            const char* parse_err = nullptr;
            if (!end_it->second.is<picojson::array>() ||
                !parse_byte_data(end_it->second.get<picojson::array>(), listen.config.end, UART_END_MAX,
                                 &end_len, &parse_err)) {
                send_error("Invalid end (up to 4 hex bytes)");
                return;
            }
            listen.config.end_len = (uint8_t)end_len;
        }
        uint32_t idle_ms;
        if (!parse_optional_integer(payload, "idle_ms", UART_IDLE_MIN_MS, UART_IDLE_MAX_MS, 0, &idle_ms)) {
            send_error("Invalid idle_ms (5-10000)");
            return;
        }
        listen.config.idle_ms = (uint16_t)idle_ms;
        if (listen.enable && listen.config.end_len == 0 && idle_ms == 0) {
            send_error("Missing end or idle_ms parameter");
            return;
        }
        cmd.type = CMD_UART_LISTEN;
        queue_command(&cmd);
    }
    // === ONEWIRE / DHT SENSORS AND COUNTERS ===
    // Parsing lives in commands/sensor_commands.cpp so the host unit tests can
    // reach it without the Pico SDK.
    else if (type == "onewire_search" || type == "onewire_read_temp" ||
             type == "dht_read" || type == "counter_configure" || type == "counter_read") {
        std::string parse_error;
        bool parsed = (type == "onewire_search")
            ? parse_onewire_search(payload, &cmd, &parse_error)
            : (type == "onewire_read_temp")
                ? parse_onewire_read_temp(payload, &cmd, &parse_error)
            : (type == "counter_configure")
                ? parse_counter_configure(payload, &cmd, &parse_error)
            : (type == "counter_read")
                ? parse_counter_read(payload, &cmd, &parse_error)
                : parse_dht_read(payload, &cmd, &parse_error);

        if (!parsed) {
            send_error(parse_error.c_str());
            return;
        }
        queue_command(&cmd);
    }
    // === PIO WS2812 CONFIGURE ===
    else if (type == "pio_ws2812_configure") {
        auto pin_it = payload.find("pin");
        auto num_leds_it = payload.find("num_leds");

        if (pin_it != payload.end() && pin_it->second.is<double>() &&
            num_leds_it != payload.end() && num_leds_it->second.is<double>()) {

            double pin_val = pin_it->second.get<double>();
            uint8_t pin;
            if (!parse_pin_value(pin_val, false, &pin)) {
                send_error("Pin not usable for WS2812 on this board");
                return;
            }
            double num_val = num_leds_it->second.get<double>();
            if (num_val < 0 || num_val > MAX_WS2812_LEDS ||
                num_val != (double)(uint16_t)num_val) {
                send_error("Invalid num_leds (integer 0-256)");
                return;
            }

            cmd.type = CMD_PIO_WS2812_CONFIGURE;
            cmd.payload.pio_ws2812_configure.pin = pin;
            cmd.payload.pio_ws2812_configure.num_leds = (uint16_t)num_val;

            queue_command(&cmd);
        } else {
            send_error("Missing pin or num_leds parameter");
        }
    }
    // === PIO WS2812 UPDATE ===
    else if (type == "pio_ws2812_update") {
        auto pixels_it = payload.find("pixels");

        if (pixels_it != payload.end() && pixels_it->second.is<picojson::array>()) {
            const picojson::array& pixels = pixels_it->second.get<picojson::array>();

            size_t num_pixels = pixels.size();
            if (num_pixels > MAX_WS2812_LEDS) {
                send_error("Too many pixels");
                return;
            }

            uint8_t pixel_data[MAX_WS2812_BUFFER_SIZE];
            size_t pixel_len = 0;

            for (size_t i = 0; i < num_pixels; i++) {
                if (!pixels[i].is<picojson::array>()) {
                    send_error("Each pixel must be an [r,g,b] array");
                    return;
                }
                const picojson::array& rgb = pixels[i].get<picojson::array>();
                if (rgb.size() < 3) {
                    send_error("Each pixel must be an [r,g,b] array");
                    return;
                }
                uint8_t rgb_bytes[3];
                for (int c = 0; c < 3; c++) {
                    if (!rgb[c].is<double>()) {
                        send_error("Pixel components must be integers 0-255");
                        return;
                    }
                    double v = rgb[c].get<double>();
                    if (v < 0 || v > 255 || v != (double)(uint8_t)v) {
                        send_error("Pixel components must be integers 0-255");
                        return;
                    }
                    rgb_bytes[c] = (uint8_t)v;
                }
                if (pixel_len + 3 > sizeof(pixel_data)) {
                    send_error("Too many pixels");
                    return;
                }
                pixel_data[pixel_len++] = rgb_bytes[0];
                pixel_data[pixel_len++] = rgb_bytes[1];
                pixel_data[pixel_len++] = rgb_bytes[2];
            }

            // Write pixel data to shared buffer
            if (!shared_ws2812_buffer_write(pixel_data, pixel_len)) {
                send_error("Failed to write WS2812 pixel buffer");
                return;
            }

            cmd.type = CMD_PIO_WS2812_UPDATE;
            queue_command(&cmd);
        } else {
            send_error("Missing pixels parameter");
        }
    }
    // === DISPLAY UPDATE ===
    else if (type == "display_update") {
        auto bus_it = payload.find("bus");
        auto addr_it = payload.find("address");
        auto controller_it = payload.find("controller");
        auto width_it = payload.find("width");
        auto height_it = payload.find("height");
        auto segments_it = payload.find("segments");
        auto init_it = payload.find("init");
        auto col_off_it = payload.find("columnOffset");
        auto page_off_it = payload.find("pageOffset");

        if (bus_it == payload.end() || !bus_it->second.is<double>() ||
            addr_it == payload.end() || !addr_it->second.is<std::string>() ||
            controller_it == payload.end() || !controller_it->second.is<std::string>() ||
            width_it == payload.end() || !width_it->second.is<double>() ||
            height_it == payload.end() || !height_it->second.is<double>() ||
            segments_it == payload.end() || !segments_it->second.is<picojson::array>()) {
            send_error("Missing required parameters for display_update");
            return;
        }

        double bus_val = bus_it->second.get<double>();
        uint8_t bus;
        if (!parse_bus_value(bus_val, &bus)) {
            send_error("Invalid bus number (must be 0 or 1)");
            return;
        }
        std::string addr_str = addr_it->second.get<std::string>();
        std::string controller = controller_it->second.get<std::string>();
        double width_val = width_it->second.get<double>();
        if (width_val <= 0 || width_val > 128) { send_error("Invalid width (must be 1-128)"); return; }
        uint8_t width = (uint8_t)width_val;
        double height_val = height_it->second.get<double>();
        if (height_val <= 0 || height_val > 64 || ((uint32_t)height_val % 8) != 0) {
            send_error("Invalid height (must be 1-64 and a multiple of 8)");
            return;
        }
        uint8_t height = (uint8_t)height_val;
        const picojson::array& segments = segments_it->second.get<picojson::array>();

        uint8_t col_offset = 0;
        uint8_t page_offset = 0;
        if (col_off_it != payload.end() && col_off_it->second.is<double>()) {
            double v = col_off_it->second.get<double>();
            if (v < 0 || v > 127) { send_error("Invalid columnOffset (must be 0-127)"); return; }
            col_offset = (uint8_t)v;
        }
        if (page_off_it != payload.end() && page_off_it->second.is<double>()) {
            double v = page_off_it->second.get<double>();
            if (v < 0 || v > 7) { send_error("Invalid pageOffset (must be 0-7)"); return; }
            page_offset = (uint8_t)v;
        }
        if ((uint32_t)col_offset + width > 128) {
            send_error("columnOffset + width exceeds 128");
            return;
        }
        if ((uint32_t)page_offset + (height / 8) > 8) {
            send_error("pageOffset + height/8 exceeds 8");
            return;
        }

        if (bus > 1) {
            send_error("Invalid bus number");
            return;
        }

        uint8_t address;
        if (!parse_hex_byte(addr_str, &address)) {
            send_error("Invalid display address");
            return;
        }

        bool is_ssd1306 = (controller == "ssd1306");
        bool is_sh1106 = (controller == "sh1106");
        if (!is_ssd1306 && !is_sh1106) {
            send_error("Invalid controller type");
            return;
        }

        // Prepare framebuffer data for shared buffer
        size_t fb_size = (size_t)width * height / 8;
        if (fb_size > MAX_DISPLAY_BUFFER_SIZE) {
            send_error("Framebuffer too large");
            return;
        }

        uint8_t fb_data[MAX_DISPLAY_BUFFER_SIZE] = {0};
        display_segment_t seg_info[MAX_DISPLAY_SEGMENTS];
        size_t seg_count = 0;

        if (segments.size() > MAX_DISPLAY_SEGMENTS) {
            send_error("Too many display segments");
            return;
        }

        // Decode and accumulate segments
        for (size_t i = 0; i < segments.size() && seg_count < MAX_DISPLAY_SEGMENTS; i++) {
            if (!segments[i].is<picojson::object>()) continue;
            const picojson::object& seg = segments[i].get<picojson::object>();

            auto offset_it = seg.find("offset");
            auto data_it = seg.find("data");

            if (offset_it == seg.end() || !offset_it->second.is<double>() ||
                data_it == seg.end() || !data_it->second.is<std::string>()) {
                continue;
            }

            const std::string& data_b64 = data_it->second.get<std::string>();
            std::vector<uint8_t> data = base64_decode(data_b64);

            if (display_segment_range_valid(offset_it->second.get<double>(), data.size(), fb_size)) {
                size_t offset = (size_t)offset_it->second.get<double>();
                memcpy(&fb_data[offset], data.data(), data.size());
                seg_info[seg_count].offset = offset;
                seg_info[seg_count].length = data.size();
                seg_count++;
            }
        }

        // Write to shared buffer
        if (!shared_display_buffer_write(fb_data, fb_size, seg_info, seg_count)) {
            send_error("Failed to write display buffer");
            return;
        }

        // Queue command
        cmd.type = CMD_DISPLAY_UPDATE;
        cmd.payload.display.bus = bus;
        cmd.payload.display.address = address;
        cmd.payload.display.width = width;
        cmd.payload.display.height = height;
        cmd.payload.display.controller = is_ssd1306 ? 0 : 1;
        cmd.payload.display.col_offset = col_offset;
        cmd.payload.display.page_offset = page_offset;
        cmd.payload.display.init = init_it != payload.end() && init_it->second.is<bool>()
            ? init_it->second.get<bool>()
            : false;

        queue_command(&cmd);
    }
    else {
        printf("Unknown command type: %s\n", type.c_str());
        send_error("Unknown command type");
    }
}
