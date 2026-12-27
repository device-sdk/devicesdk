#include "websocket_handler.h"
#include "deep_sleep.h"
#include "device_capabilities.h"
#include "command_queue.h"
#include "response_queue.h"
#include "shared_buffers.h"
#include "base64.h"
#include "display_segment.h"
#include "ws_json_guard.h"
#include "cJSON.h"
#include <string.h>
#include <stdlib.h>
#include <stdio.h>
#include <limits.h>
#include <math.h>

#ifndef UNIT_TEST
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
static const char *TAG = "WSHandler";
#define LOG_I(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#define LOG_E(tag, fmt, ...) ESP_LOGE(tag, fmt, ##__VA_ARGS__)
#define LOG_W(tag, fmt, ...) ESP_LOGW(tag, fmt, ##__VA_ARGS__)
#else
#include <stdio.h>
static const char *TAG = "WSHandler";
#define LOG_I(tag, fmt, ...) (void)tag
#define LOG_E(tag, fmt, ...) (void)tag
#define LOG_W(tag, fmt, ...) (void)tag
#endif

static void *s_cmd_queue = NULL;
static uint32_t s_sequence_counter = 0;

#ifdef UNIT_TEST
static worker_command_t s_test_last_cmd;
static bool s_test_last_cmd_valid = false;
static bool s_test_last_message_unknown = false;

void test_reset_last_queued_command(void) {
    memset(&s_test_last_cmd, 0, sizeof(s_test_last_cmd));
    s_test_last_cmd_valid = false;
}

const worker_command_t *test_get_last_queued_command(void) {
    return s_test_last_cmd_valid ? &s_test_last_cmd : NULL;
}

bool test_last_message_unknown(void) {
    return s_test_last_message_unknown;
}
#endif

void websocket_handler_init(void *cmd_queue_handle) {
    s_cmd_queue = cmd_queue_handle;
    s_sequence_counter = 0;
#ifdef UNIT_TEST
    test_reset_last_queued_command();
#endif
}

// GP0..GP48 covers every ESP32 variant we ship; the per-chip range is checked
// by the GPIO driver itself when the command runs.
#define MAX_SENSOR_PIN 48

// Every command handler that needs a payload uses this instead of a bare
// `goto done`, so a malformed frame resolves the caller's promise with a
// command_error instead of letting it time out after 5 s.
#define REQUIRE_PAYLOAD()                                                    \
    do {                                                                     \
        if (!cJSON_IsObject(payload)) {                                      \
            send_command_error(msg_id, "Missing payload object");            \
            goto done;                                                       \
        }                                                                    \
    } while (0)

// Sends a `command_error` frame for a message that failed to parse, so the
// script's promise resolves (or rejects) with the error instead of timing out
// after 5 s. Under UNIT_TEST the host tests assert that nothing was queued, so
// this is a no-op there.
#ifndef UNIT_TEST
#include "device_replies.h"
#include "ws_link.h"
static void send_command_error(const char *msg_id, const char *error) {
    devicesdk_ws_send_error(msg_id, error);
}
#else
static void send_command_error(const char *msg_id, const char *error) {
    (void)msg_id;
    (void)error;
}
static void devicesdk_on_user_command(void) {}
#endif

// Parse a full hex byte string ("0x3C" or "3C"). Rejects trailing garbage and
// out-of-range values instead of silently truncating like bare strtol would.
static bool parse_hex_byte(const char *s, uint8_t *out) {
    if (!s || *s == '\0') return false;
    char *end = NULL;
    long v = strtol(s, &end, 16);
    if (end == s || *end != '\0' || v < 0 || v > 0xFF) return false;
    *out = (uint8_t)v;
    return true;
}

// Validates a sensor pin: an integer in 0..MAX_SENSOR_PIN, or -1. Rejects
// fractional pins - truncating 4.5 to 4 would read the wrong sensor.
static int parse_sensor_pin(const cJSON *pin_obj) {
    if (!cJSON_IsNumber(pin_obj)) return -1;
    double d = pin_obj->valuedouble;
    if (!isfinite(d)) return -1;
    if (d < 0 || d > MAX_SENSOR_PIN || d != (double)(int)d) return -1;
    return (int)d;
}

// Validates an integer JSON number in [min, max]. Fractions, NaN and
// infinities are rejected before the double->int cast (casting those is
// undefined), matching the validation style used for PWM/GPIO inputs.
static bool parse_json_integer(const cJSON *obj, int min, int max, int *out) {
    if (!cJSON_IsNumber(obj)) return false;
    double d = obj->valuedouble;
    if (!isfinite(d) || d < (double)min || d > (double)max) return false;
    int v = (int)d;
    if ((double)v != d) return false;
    *out = v;
    return true;
}

// Leaves `out` alone when the field is not there.
static bool parse_optional_integer(const cJSON *payload, const char *name, int min, int max, int *out) {
    const cJSON *obj = cJSON_GetObjectItem(payload, name);
    return obj == NULL || parse_json_integer(obj, min, max, out);
}

static worker_gpio_pull_t parse_pull(const cJSON *payload) {
    const char *pull = cJSON_GetStringValue(cJSON_GetObjectItem(payload, "pull"));
    if (pull && strcmp(pull, "down") == 0) return WORKER_PULL_DOWN;
    return pull && strcmp(pull, "none") == 0 ? WORKER_PULL_NONE : WORKER_PULL_UP;
}

// `out` is all zeros.
static bool parse_local_rule(const cJSON *rule, local_rule_t *out) {
    const cJSON *when = cJSON_GetObjectItem(rule, "when");
    const cJSON *set = cJSON_GetObjectItem(rule, "set");
    int when_pin, set_pin, for_ms = 0, level = 0;
    if (!parse_json_integer(cJSON_GetObjectItem(when, "pin"), 0, 255, &when_pin) ||
        !parse_json_integer(cJSON_GetObjectItem(set, "pin"), 0, 255, &set_pin) ||
        !parse_optional_integer(set, "for_ms", 0, MAX_RULE_FOR_MS, &for_ms)) {
        return false;
    }
    const char *event = cJSON_GetStringValue(cJSON_GetObjectItem(when, "event"));
    if (event) {
        out->when = input_event_from_name(event);
        out->pull = parse_pull(when);
    } else if (cJSON_GetObjectItem(when, "above")) {
        out->when = RULE_WHEN_ABOVE;
        if (!parse_json_integer(cJSON_GetObjectItem(when, "above"), 0, 4095, &level)) return false;
    } else {
        out->when = RULE_WHEN_BELOW;
        if (!parse_json_integer(cJSON_GetObjectItem(when, "below"), 0, 4095, &level)) return false;
    }
    const char *state = cJSON_GetStringValue(cJSON_GetObjectItem(set, "state"));
    if (!out->when || !state) return false;
    if (strcmp(state, "toggle") == 0) out->set_state = RULE_SET_TOGGLE;
    else if (strcmp(state, "high") == 0) out->set_state = RULE_SET_HIGH;
    else if (strcmp(state, "low") != 0) return false;
    out->level = (uint16_t)level;
    out->for_ms = (uint32_t)for_ms;
    out->when_pin = (uint8_t)when_pin;
    out->set_pin = (uint8_t)set_pin;
    out->only_offline = cJSON_IsTrue(cJSON_GetObjectItem(rule, "only_offline"));
    return true;
}

static int hex_nibble(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

// Decodes 16 uppercase hex characters into 8 ROM bytes, family code first.
static bool parse_rom_hex(const char *hex, uint8_t out[ONEWIRE_ROM_LEN]) {
    if (!hex || strlen(hex) != ONEWIRE_ROM_LEN * 2) return false;
    for (size_t i = 0; i < ONEWIRE_ROM_LEN; i++) {
        int hi = hex_nibble(hex[i * 2]);
        int lo = hex_nibble(hex[i * 2 + 1]);
        if (hi < 0 || lo < 0) return false;
        out[i] = (uint8_t)((hi << 4) | lo);
    }
    return true;
}

// `out` is all zeros.
static bool parse_offline_reading(cJSON *json, offline_reading_t *out) {
    const char *id = cJSON_GetStringValue(cJSON_GetObjectItem(json, "entity_id"));
    const char *source = cJSON_GetStringValue(cJSON_GetObjectItem(json, "read"));
    if (!id || !source || !offline_set_entity_id(out, id)) return false;
    out->source = offline_source_from_name(source);
    if (out->source == OFFLINE_SOURCES) return false;
    int pin = 0;
    if (out->source != OFFLINE_CHIP_TEMPERATURE &&
        !parse_json_integer(cJSON_GetObjectItem(json, "pin"), 0, 255, &pin)) {
        return false;
    }
    out->pin = (uint8_t)pin;
    const char *model = cJSON_GetStringValue(cJSON_GetObjectItem(json, "model"));
    out->model = model && strcmp(model, "dht11") == 0 ? DHT_MODEL_DHT11 : DHT_MODEL_DHT22;
    cJSON *rom = cJSON_GetObjectItem(json, "rom");
    if (rom && !parse_rom_hex(cJSON_GetStringValue(rom), out->rom)) return false;
    out->has_rom = rom != NULL;
    cJSON *scale = cJSON_GetObjectItem(json, "scale");
    cJSON *offset = cJSON_GetObjectItem(json, "offset");
    out->scale = cJSON_IsNumber(scale) ? (float)scale->valuedouble : 1.0f;
    out->offset = cJSON_IsNumber(offset) ? (float)offset->valuedouble : 0.0f;
    return true;
}

static bool queue_command(worker_command_t *cmd) {
    cmd->sequence_id = ++s_sequence_counter;

#ifndef UNIT_TEST
    if (!s_cmd_queue) {
        // No queue attached - the worker isn't running, so the server would
        // otherwise time out after 5s. Resolve immediately instead.
        send_command_error(cmd->message_id, "Command queue not initialized");
        return false;
    }
    if (xQueueSend((QueueHandle_t)s_cmd_queue, cmd, 0) != pdTRUE) {
        LOG_E(TAG, "Command queue full");
        send_command_error(cmd->message_id, "Command queue full");
        return false;
    }
#else
    (void)s_cmd_queue;
    memcpy(&s_test_last_cmd, cmd, sizeof(s_test_last_cmd));
    s_test_last_cmd_valid = true;
#endif
    return true;
}

bool handle_websocket_message(const char *message) {
    if (!message) {
        LOG_E(TAG, "Null message received");
        return false;
    }

    size_t len = strlen(message);
    if (!ws_json_depth_ok(message, len, WS_JSON_MAX_DEPTH)) {
        // cJSON_Parse/cJSON_Delete are recursive; a hostile frame could
        // overflow the WebSocket task stack before cJSON's own 1000-level
        // limit kicks in. Reject it before allocating anything.
        LOG_E(TAG, "Frame nesting exceeds %d levels, dropping", WS_JSON_MAX_DEPTH);
        return false;
    }

    cJSON *json = cJSON_Parse(message);
    if (!json) {
        // Truncate: a 4.6 KB frame dumped to the serial log is unreadable and
        // slow, and may contain partial credentials from a corrupted frame.
        LOG_E(TAG, "Failed to parse JSON: %.64s", message);
        return false;
    }

    bool ok = handle_websocket_message_json(json);
    cJSON_Delete(json);
    return ok;
}

bool handle_websocket_message_json(cJSON *json) {
    if (!json) return false;

    cJSON *type_obj = cJSON_GetObjectItem(json, "type");
    if (!cJSON_IsString(type_obj)) {
        LOG_E(TAG, "Message missing 'type' field");
        return false;
    }
#ifdef UNIT_TEST
    s_test_last_message_unknown = false;
#endif

    const char *type = type_obj->valuestring;

    // Extract message ID if present
    cJSON *id_obj = cJSON_GetObjectItem(json, "id");
    const char *msg_id = (cJSON_IsString(id_obj)) ? id_obj->valuestring : "";

    // Get payload (may be absent for some commands)
    cJSON *payload = cJSON_GetObjectItem(json, "payload");

    // Fail closed on anything the capability table does not list. The table is
    // also what the device_connected handshake advertises, so a client is
    // never told "supported" for a command this dispatcher would silently drop.
    bool offline_answer = strcmp(type, "offline_readings_ack") == 0;
    if (!offline_answer && !devicesdk_command_is_supported(type)) {
#ifdef UNIT_TEST
        s_test_last_message_unknown = true;
#endif
        send_command_error(msg_id, "Unknown command type");
        goto done;
    }

    // A real (supported) command is about to reach the worker: from now on the
    // user's script owns the pins/panel, so the firmware stops painting
    // decorative boot/connection messages on it.
    if (!offline_answer) devicesdk_on_user_command();

    worker_command_t cmd;
    memset(&cmd, 0, sizeof(cmd));
    strncpy(cmd.message_id, msg_id, MAX_MESSAGE_ID_LEN - 1);
    cmd.message_id[MAX_MESSAGE_ID_LEN - 1] = '\0';

    // === REBOOT ===
    if (strcmp(type, "reboot") == 0) {
        cmd.type = CMD_REBOOT;
        queue_command(&cmd);
    }
    // === SET GPIO STATE ===
    else if (strcmp(type, "set_gpio_state") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *pin_obj = cJSON_GetObjectItem(payload, "pin");
        cJSON *state_obj = cJSON_GetObjectItem(payload, "state");

        if (!cJSON_IsNumber(pin_obj) || !cJSON_IsString(state_obj)) {
            send_command_error(msg_id, "Missing pin or state parameter");
            goto done;
        }

        int pin = 0;
        if (!parse_json_integer(pin_obj, 0, 255, &pin)) {
            send_command_error(msg_id, "Invalid pin number");
            goto done;
        }
        cmd.type = CMD_GPIO_SET;
        cmd.payload.gpio.pin = (uint8_t)pin;

        if (strcmp(state_obj->valuestring, "high") == 0) {
            cmd.payload.gpio.state = WORKER_GPIO_HIGH;
        } else if (strcmp(state_obj->valuestring, "low") == 0) {
            cmd.payload.gpio.state = WORKER_GPIO_LOW;
        } else {
            send_command_error(msg_id, "Invalid state value");
            goto done;
        }
        queue_command(&cmd);
    }
    // === GET PIN STATE ===
    else if (strcmp(type, "get_pin_state") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *pin_obj = cJSON_GetObjectItem(payload, "pin");
        cJSON *mode_obj = cJSON_GetObjectItem(payload, "mode");

        if (!cJSON_IsNumber(pin_obj) || !cJSON_IsString(mode_obj)) {
            send_command_error(msg_id, "Missing pin or mode parameter");
            goto done;
        }

        int pin = 0;
        if (!parse_json_integer(pin_obj, 0, 255, &pin)) {
            send_command_error(msg_id, "Invalid pin number");
            goto done;
        }
        cmd.payload.gpio.pin = (uint8_t)pin;

        if (strcmp(mode_obj->valuestring, "digital") == 0) {
            cmd.type = CMD_GPIO_GET_DIGITAL;
        } else if (strcmp(mode_obj->valuestring, "analog") == 0) {
            cmd.type = CMD_GPIO_GET_ANALOG;
        } else {
            send_command_error(msg_id, "Invalid mode (use 'digital' or 'analog')");
            goto done;
        }
        queue_command(&cmd);
    }
    // === SET PWM STATE ===
    else if (strcmp(type, "set_pwm_state") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *pin_obj = cJSON_GetObjectItem(payload, "pin");
        cJSON *freq_obj = cJSON_GetObjectItem(payload, "frequency");
        cJSON *duty_obj = cJSON_GetObjectItem(payload, "duty_cycle");

        if (!cJSON_IsNumber(pin_obj) || !cJSON_IsNumber(freq_obj) || !cJSON_IsNumber(duty_obj)) {
            send_command_error(msg_id, "Missing pin, frequency, or duty_cycle parameter");
            goto done;
        }

        int pin = 0;
        if (!parse_json_integer(pin_obj, 0, 255, &pin)) {
            send_command_error(msg_id, "Invalid pin number");
            goto done;
        }
        if (freq_obj->valuedouble < 0 || freq_obj->valuedouble > UINT32_MAX) {
            send_command_error(msg_id, "Invalid frequency");
            goto done;
        }
        cmd.type = CMD_PWM_SET;
        cmd.payload.pwm.pin = (uint8_t)pin;
        cmd.payload.pwm.frequency = (uint32_t)freq_obj->valuedouble;
        cmd.payload.pwm.duty_cycle = (float)duty_obj->valuedouble;
        queue_command(&cmd);
    }
    // === CONFIGURE GPIO INPUT MONITORING, CONFIGURE BUTTON ===
    else if (strcmp(type, "configure_gpio_input_monitoring") == 0 ||
             strcmp(type, "configure_button") == 0) {
        REQUIRE_PAYLOAD();
        bool button = strcmp(type, "configure_button") == 0;
        cJSON *enable_obj = cJSON_GetObjectItem(payload, "enable");
        int pin = 0;
        if (!parse_json_integer(cJSON_GetObjectItem(payload, "pin"), 0, 255, &pin) ||
            (!button && !cJSON_IsBool(enable_obj))) {
            send_command_error(msg_id, "Invalid pin or enable parameter");
            goto done;
        }
        if (!button && !cJSON_IsTrue(enable_obj)) {
            cmd.type = CMD_GPIO_DISABLE_MONITORING;
            cmd.payload.gpio.pin = (uint8_t)pin;
            queue_command(&cmd);
            goto done;
        }

        const char *pressed = cJSON_GetStringValue(cJSON_GetObjectItem(payload, "pressed"));
        int debounce_ms = DEFAULT_DEBOUNCE_MS;
        int double_click_ms = DEFAULT_DOUBLE_CLICK_MS;
        int long_press_ms = DEFAULT_LONG_PRESS_MS;
        if (!parse_optional_integer(payload, "debounce_ms", 0, MAX_DEBOUNCE_MS, &debounce_ms) ||
            !parse_optional_integer(payload, "double_click_ms", 0, MAX_DOUBLE_CLICK_MS, &double_click_ms) ||
            !parse_optional_integer(payload, "long_press_ms", MIN_LONG_PRESS_MS, MAX_LONG_PRESS_MS,
                                    &long_press_ms)) {
            send_command_error(msg_id, "Invalid debounce_ms, double_click_ms or long_press_ms");
            goto done;
        }
        cmd.type = button ? CMD_BUTTON_CONFIGURE : CMD_GPIO_CONFIGURE_INPUT;
        cmd.payload.input.pull = parse_pull(payload);
        cmd.payload.input.config = (input_config_t){
            .pin = (uint8_t)pin,
            .events = button ? INPUT_BUTTON_EVENTS : INPUT_LEVEL_EVENTS,
            .pressed_high = pressed ? strcmp(pressed, "high") == 0
                                    : cmd.payload.input.pull == WORKER_PULL_DOWN,
            .debounce_ms = (uint16_t)debounce_ms,
            .double_click_ms = (uint16_t)double_click_ms,
            .long_press_ms = (uint16_t)long_press_ms,
        };
        queue_command(&cmd);
    }
    // === I2C CONFIGURE ===
    else if (strcmp(type, "i2c_configure") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *bus_obj = cJSON_GetObjectItem(payload, "bus");
        cJSON *sda_obj = cJSON_GetObjectItem(payload, "sda_pin");
        cJSON *scl_obj = cJSON_GetObjectItem(payload, "scl_pin");
        cJSON *freq_obj = cJSON_GetObjectItem(payload, "frequency");

        if (!cJSON_IsNumber(bus_obj) || !cJSON_IsNumber(sda_obj) || !cJSON_IsNumber(scl_obj)) {
            send_command_error(msg_id, "Missing bus, sda_pin, or scl_pin parameter");
            goto done;
        }

        if (bus_obj->valuedouble < 0 || bus_obj->valuedouble > 255) {
            send_command_error(msg_id, "Invalid bus number");
            goto done;
        }
        if (sda_obj->valuedouble < 0 || sda_obj->valuedouble > 255) {
            send_command_error(msg_id, "Invalid sda_pin number");
            goto done;
        }
        if (scl_obj->valuedouble < 0 || scl_obj->valuedouble > 255) {
            send_command_error(msg_id, "Invalid scl_pin number");
            goto done;
        }
        if (cJSON_IsNumber(freq_obj) && (freq_obj->valuedouble < 0 || freq_obj->valuedouble > UINT32_MAX)) {
            send_command_error(msg_id, "Invalid frequency");
            goto done;
        }
        cmd.type = CMD_I2C_CONFIGURE;
        cmd.payload.i2c_configure.bus = (uint8_t)bus_obj->valuedouble;
        cmd.payload.i2c_configure.sda_pin = (uint8_t)sda_obj->valuedouble;
        cmd.payload.i2c_configure.scl_pin = (uint8_t)scl_obj->valuedouble;
        cmd.payload.i2c_configure.frequency = cJSON_IsNumber(freq_obj)
            ? (uint32_t)freq_obj->valuedouble
            : 100000;
        queue_command(&cmd);
    }
    // === I2C SCAN ===
    else if (strcmp(type, "i2c_scan") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *bus_obj = cJSON_GetObjectItem(payload, "bus");
        if (!cJSON_IsNumber(bus_obj)) {
            send_command_error(msg_id, "Missing bus parameter");
            goto done;
        }

        if (bus_obj->valuedouble < 0 || bus_obj->valuedouble > 255) {
            send_command_error(msg_id, "Invalid bus number");
            goto done;
        }
        cmd.type = CMD_I2C_SCAN;
        cmd.payload.i2c_scan.bus = (uint8_t)bus_obj->valuedouble;
        queue_command(&cmd);
    }
    // === I2C WRITE ===
    else if (strcmp(type, "i2c_write") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *bus_obj = cJSON_GetObjectItem(payload, "bus");
        cJSON *addr_obj = cJSON_GetObjectItem(payload, "address");
        cJSON *data_obj = cJSON_GetObjectItem(payload, "data");

        if (!cJSON_IsNumber(bus_obj) || !cJSON_IsString(addr_obj) || !cJSON_IsArray(data_obj)) {
            send_command_error(msg_id, "Missing bus, address, or data parameter");
            goto done;
        }

        if (bus_obj->valuedouble < 0 || bus_obj->valuedouble > 255) {
            send_command_error(msg_id, "Invalid bus number");
            goto done;
        }
        cmd.type = CMD_I2C_WRITE;
        cmd.payload.i2c_write.bus = (uint8_t)bus_obj->valuedouble;
        uint8_t address;
        if (!parse_hex_byte(addr_obj->valuestring, &address)) {
            send_command_error(msg_id, "Invalid I2C address");
            goto done;
        }
        cmd.payload.i2c_write.address = address;

        // Parse data as an array of hex-string bytes (e.g. ["0xAE", "0x01"]),
        // matching the SDK contract and the i2c_batch_write handler below.
        int data_count = cJSON_GetArraySize(data_obj);
        if (data_count > MAX_I2C_DATA_LEN) {
            send_command_error(msg_id, "Too many data bytes");
            goto done;
        }
        size_t data_len = 0;
        for (int i = 0; i < data_count && data_len < MAX_I2C_DATA_LEN; i++) {
            cJSON *byte_obj = cJSON_GetArrayItem(data_obj, i);
            if (cJSON_IsString(byte_obj)) {
                uint8_t byte;
                if (!parse_hex_byte(byte_obj->valuestring, &byte)) {
                    send_command_error(msg_id, "Invalid hex byte in data");
                    goto done;
                }
                cmd.payload.i2c_write.data[data_len++] = byte;
            }
        }
        if (data_len == 0) {
            send_command_error(msg_id, "i2c_write: no data");
            goto done;
        }
        cmd.payload.i2c_write.data_len = data_len;
        queue_command(&cmd);
    }
    // === I2C READ ===
    else if (strcmp(type, "i2c_read") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *bus_obj = cJSON_GetObjectItem(payload, "bus");
        cJSON *addr_obj = cJSON_GetObjectItem(payload, "address");
        // SDK contract (core I2cReadCommand) sends "bytes_to_read"; the optional
        // "register_to_read" is a hex-string byte (e.g. "0xD0"), matching the Pico
        // firmware. The old "length"/"register" names never matched any sender.
        cJSON *len_obj = cJSON_GetObjectItem(payload, "bytes_to_read");
        cJSON *reg_obj = cJSON_GetObjectItem(payload, "register_to_read");

        if (!cJSON_IsNumber(bus_obj) || !cJSON_IsString(addr_obj) || !cJSON_IsNumber(len_obj)) {
            send_command_error(msg_id, "Missing bus, address, or bytes_to_read parameter");
            goto done;
        }

        if (bus_obj->valuedouble < 0 || bus_obj->valuedouble > 255) {
            send_command_error(msg_id, "Invalid bus number");
            goto done;
        }
        if (len_obj->valuedouble < 0 || len_obj->valuedouble > MAX_I2C_DATA_LEN) {
            send_command_error(msg_id, "I2C read length too large");
            goto done;
        }
        cmd.type = CMD_I2C_READ;
        cmd.payload.i2c_read.bus = (uint8_t)bus_obj->valuedouble;
        uint8_t address;
        if (!parse_hex_byte(addr_obj->valuestring, &address)) {
            send_command_error(msg_id, "Invalid I2C address");
            goto done;
        }
        cmd.payload.i2c_read.address = address;
        cmd.payload.i2c_read.length = (size_t)len_obj->valuedouble;
        if (cJSON_IsString(reg_obj)) {
            uint8_t reg;
            if (!parse_hex_byte(reg_obj->valuestring, &reg)) {
                send_command_error(msg_id, "Invalid register_to_read");
                goto done;
            }
            cmd.payload.i2c_read.reg = (int)reg;
        } else {
            cmd.payload.i2c_read.reg = -1;
        }
        queue_command(&cmd);
    }
    // === ONEWIRE SEARCH ===
    else if (strcmp(type, "onewire_search") == 0) {
        REQUIRE_PAYLOAD();
        int pin = parse_sensor_pin(cJSON_GetObjectItem(payload, "pin"));
        if (pin < 0) {
            LOG_E(TAG, "Invalid pin number");
            send_command_error(msg_id, "Invalid pin number");
            goto done;
        }
        cmd.type = CMD_ONEWIRE_SEARCH;
        cmd.payload.onewire_search.pin = (uint8_t)pin;
        queue_command(&cmd);
    }
    // === ONEWIRE READ TEMP ===
    else if (strcmp(type, "onewire_read_temp") == 0) {
        REQUIRE_PAYLOAD();
        int pin = parse_sensor_pin(cJSON_GetObjectItem(payload, "pin"));
        if (pin < 0) {
            LOG_E(TAG, "Invalid pin number");
            send_command_error(msg_id, "Invalid pin number");
            goto done;
        }

        cmd.type = CMD_ONEWIRE_READ_TEMP;
        cmd.payload.onewire_read_temp.pin = (uint8_t)pin;
        cmd.payload.onewire_read_temp.has_rom = false;
        memset(cmd.payload.onewire_read_temp.rom, 0, ONEWIRE_ROM_LEN);

        // `rom` is optional: absent means Skip ROM. Present but malformed
        // (including JSON null) is rejected rather than silently falling back,
        // which would read the wrong sensor on a multi-drop bus.
        cJSON *rom_obj = cJSON_GetObjectItem(payload, "rom");
        if (rom_obj != NULL) {
            if (!cJSON_IsString(rom_obj) ||
                !parse_rom_hex(rom_obj->valuestring, cmd.payload.onewire_read_temp.rom)) {
                LOG_E(TAG, "Invalid rom (expected 16 uppercase hex characters)");
                send_command_error(msg_id, "Invalid rom (expected 16 uppercase hex characters)");
                goto done;
            }
            cmd.payload.onewire_read_temp.has_rom = true;
        }
        queue_command(&cmd);
    }
    // === DHT READ ===
    else if (strcmp(type, "dht_read") == 0) {
        REQUIRE_PAYLOAD();
        int pin = parse_sensor_pin(cJSON_GetObjectItem(payload, "pin"));
        cJSON *model_obj = cJSON_GetObjectItem(payload, "model");
        if (pin < 0 || !cJSON_IsString(model_obj)) {
            LOG_E(TAG, "Invalid pin number or model");
            send_command_error(msg_id, "Invalid pin number or model");
            goto done;
        }

        uint8_t model;
        if (strcmp(model_obj->valuestring, "dht11") == 0) {
            model = DHT_MODEL_DHT11;
        } else if (strcmp(model_obj->valuestring, "dht22") == 0) {
            model = DHT_MODEL_DHT22;
        } else {
            LOG_E(TAG, "Invalid model (expected \"dht11\" or \"dht22\")");
            send_command_error(msg_id, "Invalid model (expected \"dht11\" or \"dht22\")");
            goto done;
        }

        cmd.type = CMD_DHT_READ;
        cmd.payload.dht_read.pin = (uint8_t)pin;
        cmd.payload.dht_read.model = model;
        queue_command(&cmd);
    }
    // === COUNTER CONFIGURE ===
    else if (strcmp(type, "counter_configure") == 0) {
        REQUIRE_PAYLOAD();
        pulse_counter_config_t *config = &cmd.payload.counter_configure;
        cJSON *pin_b_obj = cJSON_GetObjectItem(payload, "pin_b");
        int pin = 0;
        int pin_b = 0;
        if (!parse_json_integer(cJSON_GetObjectItem(payload, "pin"), 0, 255, &pin) ||
            (pin_b_obj && (!parse_json_integer(pin_b_obj, 0, 255, &pin_b) || pin_b == pin))) {
            send_command_error(msg_id, "Invalid pin number");
            goto done;
        }
        const char *edge = cJSON_GetStringValue(cJSON_GetObjectItem(payload, "edge"));
        const char *pull = cJSON_GetStringValue(cJSON_GetObjectItem(payload, "pull"));
        int debounce_us = 0;
        if (!edge || !pull ||
            !parse_json_integer(cJSON_GetObjectItem(payload, "debounce_us"), 0,
                                MAX_PULSE_DEBOUNCE_US, &debounce_us)) {
            send_command_error(msg_id, "Invalid edge, pull or debounce_us");
            goto done;
        }
        cmd.type = CMD_COUNTER_CONFIGURE;
        config->pin = (uint8_t)pin;
        config->pin_b = (uint8_t)pin_b;
        config->encoder = pin_b_obj != NULL;
        config->edge = strcmp(edge, "rising") == 0    ? PULSE_EDGE_RISING
                       : strcmp(edge, "falling") == 0 ? PULSE_EDGE_FALLING
                                                      : PULSE_EDGE_BOTH;
        config->pull = strcmp(pull, "up") == 0     ? WORKER_PULL_UP
                       : strcmp(pull, "down") == 0 ? WORKER_PULL_DOWN
                                                   : WORKER_PULL_NONE;
        config->debounce_us = (uint32_t)debounce_us;
        queue_command(&cmd);
    }
    // === COUNTER READ ===
    else if (strcmp(type, "counter_read") == 0) {
        REQUIRE_PAYLOAD();
        int pin = 0;
        if (!parse_json_integer(cJSON_GetObjectItem(payload, "pin"), 0, 255, &pin)) {
            send_command_error(msg_id, "Invalid pin number");
            goto done;
        }
        cmd.type = CMD_COUNTER_READ;
        cmd.payload.counter_read.pin = (uint8_t)pin;
        cmd.payload.counter_read.reset = cJSON_IsTrue(cJSON_GetObjectItem(payload, "reset"));
        queue_command(&cmd);
    }
    // === GET TEMPERATURE ===
    else if (strcmp(type, "get_temperature") == 0) {
        cmd.type = CMD_GET_TEMPERATURE;
        queue_command(&cmd);
    }
    // === I2C BATCH WRITE (inline — variable-length writes can't fit in fixed command) ===
    else if (strcmp(type, "i2c_batch_write") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *bus_obj = cJSON_GetObjectItem(payload, "bus");
        cJSON *addr_obj = cJSON_GetObjectItem(payload, "address");
        cJSON *writes_obj = cJSON_GetObjectItem(payload, "writes");

        if (!cJSON_IsNumber(bus_obj) || !cJSON_IsString(addr_obj) || !cJSON_IsArray(writes_obj)) {
            send_command_error(msg_id, "Missing required parameters: bus, address, writes");
            goto done;
        }

        if (bus_obj->valuedouble < 0 || bus_obj->valuedouble > 255) {
            send_command_error(msg_id, "Invalid bus number");
            goto done;
        }
        uint8_t bus = (uint8_t)bus_obj->valuedouble;

        if (bus > 1) {
            send_command_error(msg_id, "Invalid bus number (must be 0 or 1)");
            goto done;
        }

        uint8_t address;
        if (!parse_hex_byte(addr_obj->valuestring, &address)) {
            send_command_error(msg_id, "Invalid I2C address");
            goto done;
        }

        // Validate address range, matching the Pico firmware
        if (address < 0x08 || address > 0x77) {
            send_command_error(msg_id, "Invalid I2C address (must be 0x08-0x77)");
            goto done;
        }

        int writes_count = cJSON_GetArraySize(writes_obj);
        if (writes_count == 0) {
            send_command_error(msg_id, "i2c_batch_write: empty writes array");
            goto done;
        }

        // Execute each write operation
        for (int i = 0; i < writes_count; i++) {
            cJSON *write_op = cJSON_GetArrayItem(writes_obj, i);
            if (!cJSON_IsArray(write_op)) {
                char err_msg[64];
                snprintf(err_msg, sizeof(err_msg), "Write %d is not an array", i);
                send_command_error(msg_id, err_msg);
                goto done;
            }

            int data_count = cJSON_GetArraySize(write_op);
            if (data_count > 128) {
                char err_msg[64];
                snprintf(err_msg, sizeof(err_msg), "Write %d has too much data", i);
                send_command_error(msg_id, err_msg);
                goto done;
            }
            uint8_t data[128];
            size_t data_len = 0;

            for (int j = 0; j < data_count && data_len < sizeof(data); j++) {
                cJSON *byte_obj = cJSON_GetArrayItem(write_op, j);
                if (cJSON_IsString(byte_obj)) {
                    uint8_t byte;
                    if (!parse_hex_byte(byte_obj->valuestring, &byte)) {
                        send_command_error(msg_id, "Invalid hex byte in write data");
                        goto done;
                    }
                    data[data_len++] = byte;
                }
            }

            if (data_len == 0) {
                char err_msg[64];
                snprintf(err_msg, sizeof(err_msg), "Write %d has no data", i);
                send_command_error(msg_id, err_msg);
                goto done;
            }

            // Use the command queue for each individual write. `cmd` is reused:
            // a second one would not fit in the stack of the client task.
            cmd.type = CMD_I2C_WRITE;
            cmd.payload.i2c_write.bus = bus;
            cmd.payload.i2c_write.address = address;
            memcpy(cmd.payload.i2c_write.data, data, data_len);
            cmd.payload.i2c_write.data_len = data_len;

            if (!queue_command(&cmd)) {
                // queue_command already answered with a command_error
                // ("Command queue full" / "not initialized"); abort the batch.
                goto done;
            }
        }
    }
    // === WATCHDOG CONFIGURE ===
    else if (strcmp(type, "watchdog_configure") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *timeout_obj = cJSON_GetObjectItem(payload, "timeout_ms");
        cJSON *enable_obj = cJSON_GetObjectItem(payload, "enable");

        if (!cJSON_IsNumber(timeout_obj) || !cJSON_IsBool(enable_obj)) {
            send_command_error(msg_id, "Missing timeout_ms or enable parameter");
            goto done;
        }

        if (timeout_obj->valuedouble < 0 || timeout_obj->valuedouble > UINT32_MAX) {
            send_command_error(msg_id, "Invalid timeout_ms");
            goto done;
        }
        cmd.type = CMD_WATCHDOG_CONFIGURE;
        cmd.payload.watchdog_configure.timeout_ms = (uint32_t)timeout_obj->valuedouble;
        cmd.payload.watchdog_configure.enable = cJSON_IsTrue(enable_obj);
        queue_command(&cmd);
    }
    // === WATCHDOG FEED ===
    else if (strcmp(type, "watchdog_feed") == 0) {
        cmd.type = CMD_WATCHDOG_FEED;
        queue_command(&cmd);
    }
    // === DEEP SLEEP ===
    else if (strcmp(type, "deep_sleep") == 0) {
        REQUIRE_PAYLOAD();
        int seconds = 0;
        if (!parse_json_integer(cJSON_GetObjectItem(payload, "seconds"), 1, DEEP_SLEEP_MAX_SECONDS,
                                &seconds)) {
            send_command_error(msg_id, "seconds must be from 1 to 604800");
            goto done;
        }
        cmd.type = CMD_DEEP_SLEEP;
        cmd.payload.deep_sleep_seconds = (uint32_t)seconds;
        queue_command(&cmd);
    }
    // === CONFIGURE FAILSAFE ===
    else if (strcmp(type, "configure_failsafe") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *outputs = cJSON_GetObjectItem(payload, "outputs");
        int count = cJSON_GetArraySize(outputs);
        if (!cJSON_IsArray(outputs) || count > MAX_FAILSAFE_OUTPUTS) {
            send_command_error(msg_id, "outputs must be a list of up to 16 pins");
            goto done;
        }
        int timeout_ms = 0;
        if (!parse_json_integer(cJSON_GetObjectItem(payload, "timeout_ms"),
                                MIN_FAILSAFE_TIMEOUT_MS, MAX_FAILSAFE_TIMEOUT_MS, &timeout_ms)) {
            send_command_error(msg_id, "Invalid timeout_ms");
            goto done;
        }
        cmd.type = CMD_FAILSAFE_CONFIGURE;
        cmd.payload.failsafe.timeout_ms = (uint32_t)timeout_ms;
        cmd.payload.failsafe.count = (uint8_t)count;
        for (int i = 0; i < count; i++) {
            cJSON *output = cJSON_GetArrayItem(outputs, i);
            cJSON *state_obj = cJSON_GetObjectItem(output, "state");
            const char *state = cJSON_IsString(state_obj) ? state_obj->valuestring : "";
            bool high = strcmp(state, "high") == 0;
            int pin = 0;
            if (!parse_json_integer(cJSON_GetObjectItem(output, "pin"), 0, 255, &pin) ||
                (!high && strcmp(state, "low") != 0)) {
                send_command_error(msg_id, "Each output needs a pin and a state (high or low)");
                goto done;
            }
            cmd.payload.failsafe.outputs[i].pin = (uint8_t)pin;
            cmd.payload.failsafe.outputs[i].high = high;
        }
        queue_command(&cmd);
    }
    // === CONFIGURE LOCAL RULES ===
    else if (strcmp(type, "configure_local_rules") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *rules = cJSON_GetObjectItem(payload, "rules");
        int count = cJSON_GetArraySize(rules);
        if (!cJSON_IsArray(rules) || count > MAX_LOCAL_RULES) {
            send_command_error(msg_id, "rules must be a list of up to 16 rules");
            goto done;
        }
        cmd.type = CMD_RULES_CONFIGURE;
        cmd.payload.rules.count = (uint32_t)count;
        for (int i = 0; i < count; i++) {
            if (!parse_local_rule(cJSON_GetArrayItem(rules, i), &cmd.payload.rules.rules[i])) {
                char error[40];
                snprintf(error, sizeof(error), "Rule %d is not valid", i);
                send_command_error(msg_id, error);
                goto done;
            }
        }
        queue_command(&cmd);
    }
    // === CONFIGURE OFFLINE READINGS ===
    else if (strcmp(type, "configure_offline_readings") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *readings = cJSON_GetObjectItem(payload, "readings");
        int count = cJSON_GetArraySize(readings);
        int every_s = 0;
        if (!cJSON_IsArray(readings) || count > MAX_OFFLINE_READINGS ||
            !parse_json_integer(cJSON_GetObjectItem(payload, "every_s"), 1, MAX_OFFLINE_EVERY_S, &every_s)) {
            send_command_error(msg_id, "Needs every_s and a list of up to 8 readings");
            goto done;
        }
        cmd.type = CMD_OFFLINE_CONFIGURE;
        cmd.payload.offline.every_s = (uint32_t)every_s;
        cmd.payload.offline.count = (uint32_t)count;
        for (int i = 0; i < count; i++) {
            if (!parse_offline_reading(cJSON_GetArrayItem(readings, i), &cmd.payload.offline.readings[i])) {
                char error[40];
                snprintf(error, sizeof(error), "Reading %d is not valid", i);
                send_command_error(msg_id, error);
                goto done;
            }
        }
        queue_command(&cmd);
    }
    // === ANSWER TO OFFLINE READINGS ===
    else if (offline_answer) {
        cJSON *batch = cJSON_GetObjectItem(payload, "batch");
        cJSON *now = cJSON_GetObjectItem(payload, "now");
        if (!cJSON_IsNumber(batch) || !cJSON_IsNumber(now)) goto done;
        cmd.type = CMD_OFFLINE_ANSWER;
        cmd.payload.offline_answer.batch = (uint32_t)batch->valuedouble;
        cmd.payload.offline_answer.unix_s = (uint32_t)now->valuedouble;
        queue_command(&cmd);
    }
    // === SPI CONFIGURE ===
    else if (strcmp(type, "spi_configure") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *bus_obj = cJSON_GetObjectItem(payload, "bus");
        cJSON *clk_obj = cJSON_GetObjectItem(payload, "clk_pin");
        cJSON *mosi_obj = cJSON_GetObjectItem(payload, "mosi_pin");
        cJSON *miso_obj = cJSON_GetObjectItem(payload, "miso_pin");
        cJSON *cs_obj = cJSON_GetObjectItem(payload, "cs_pin");
        cJSON *freq_obj = cJSON_GetObjectItem(payload, "frequency");
        cJSON *mode_obj = cJSON_GetObjectItem(payload, "mode");

        if (!cJSON_IsNumber(bus_obj) || !cJSON_IsNumber(clk_obj) ||
            !cJSON_IsNumber(mosi_obj) || !cJSON_IsNumber(miso_obj) ||
            !cJSON_IsNumber(cs_obj)) {
            send_command_error(msg_id, "Missing bus, clk_pin, mosi_pin, miso_pin, or cs_pin parameter");
            goto done;
        }

        if (bus_obj->valuedouble < 0 || bus_obj->valuedouble > 255) {
            send_command_error(msg_id, "Invalid bus number");
            goto done;
        }
        if (clk_obj->valuedouble < 0 || clk_obj->valuedouble > 255) {
            send_command_error(msg_id, "Invalid clk_pin number");
            goto done;
        }
        if (mosi_obj->valuedouble < 0 || mosi_obj->valuedouble > 255) {
            send_command_error(msg_id, "Invalid mosi_pin number");
            goto done;
        }
        if (miso_obj->valuedouble < 0 || miso_obj->valuedouble > 255) {
            send_command_error(msg_id, "Invalid miso_pin number");
            goto done;
        }
        if (cs_obj->valuedouble < 0 || cs_obj->valuedouble > 255) {
            send_command_error(msg_id, "Invalid cs_pin number");
            goto done;
        }
        if (cJSON_IsNumber(freq_obj) && (freq_obj->valuedouble < 0 || freq_obj->valuedouble > UINT32_MAX)) {
            send_command_error(msg_id, "Invalid frequency");
            goto done;
        }
        if (cJSON_IsNumber(mode_obj) && (mode_obj->valuedouble < 0 || mode_obj->valuedouble > 255)) {
            send_command_error(msg_id, "Invalid mode");
            goto done;
        }
        cmd.type = CMD_SPI_CONFIGURE;
        cmd.payload.spi_configure.bus = (uint8_t)bus_obj->valuedouble;
        cmd.payload.spi_configure.clk_pin = (uint8_t)clk_obj->valuedouble;
        cmd.payload.spi_configure.mosi_pin = (uint8_t)mosi_obj->valuedouble;
        cmd.payload.spi_configure.miso_pin = (uint8_t)miso_obj->valuedouble;
        cmd.payload.spi_configure.cs_pin = (uint8_t)cs_obj->valuedouble;
        cmd.payload.spi_configure.frequency = cJSON_IsNumber(freq_obj) ? (uint32_t)freq_obj->valuedouble : 1000000;
        cmd.payload.spi_configure.mode = cJSON_IsNumber(mode_obj) ? (uint8_t)mode_obj->valuedouble : 0;
        queue_command(&cmd);
    }
    // === SPI TRANSFER ===
    else if (strcmp(type, "spi_transfer") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *bus_obj = cJSON_GetObjectItem(payload, "bus");
        cJSON *data_obj = cJSON_GetObjectItem(payload, "data");

        if (!cJSON_IsNumber(bus_obj) || !cJSON_IsArray(data_obj)) {
            send_command_error(msg_id, "Missing bus or data parameter");
            goto done;
        }

        if (bus_obj->valuedouble < 0 || bus_obj->valuedouble > 255) {
            send_command_error(msg_id, "Invalid bus number");
            goto done;
        }
        cmd.type = CMD_SPI_TRANSFER;
        cmd.payload.spi_data.bus = (uint8_t)bus_obj->valuedouble;

        int data_count = cJSON_GetArraySize(data_obj);
        if (data_count > MAX_SPI_DATA_LEN) {
            send_command_error(msg_id, "Too many data bytes");
            goto done;
        }
        size_t data_len = 0;
        for (int i = 0; i < data_count && data_len < MAX_SPI_DATA_LEN; i++) {
            cJSON *byte_obj = cJSON_GetArrayItem(data_obj, i);
            if (cJSON_IsString(byte_obj)) {
                uint8_t byte;
                if (!parse_hex_byte(byte_obj->valuestring, &byte)) {
                    send_command_error(msg_id, "Invalid hex byte in data");
                    goto done;
                }
                cmd.payload.spi_data.data[data_len++] = byte;
            }
        }
        cmd.payload.spi_data.data_len = data_len;
        queue_command(&cmd);
    }
    // === SPI WRITE ===
    else if (strcmp(type, "spi_write") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *bus_obj = cJSON_GetObjectItem(payload, "bus");
        cJSON *data_obj = cJSON_GetObjectItem(payload, "data");

        if (!cJSON_IsNumber(bus_obj) || !cJSON_IsArray(data_obj)) {
            send_command_error(msg_id, "Missing bus or data parameter");
            goto done;
        }

        if (bus_obj->valuedouble < 0 || bus_obj->valuedouble > 255) {
            send_command_error(msg_id, "Invalid bus number");
            goto done;
        }
        cmd.type = CMD_SPI_WRITE;
        cmd.payload.spi_data.bus = (uint8_t)bus_obj->valuedouble;

        int data_count = cJSON_GetArraySize(data_obj);
        if (data_count > MAX_SPI_DATA_LEN) {
            send_command_error(msg_id, "Too many data bytes");
            goto done;
        }
        size_t data_len = 0;
        for (int i = 0; i < data_count && data_len < MAX_SPI_DATA_LEN; i++) {
            cJSON *byte_obj = cJSON_GetArrayItem(data_obj, i);
            if (cJSON_IsString(byte_obj)) {
                uint8_t byte;
                if (!parse_hex_byte(byte_obj->valuestring, &byte)) {
                    send_command_error(msg_id, "Invalid hex byte in data");
                    goto done;
                }
                cmd.payload.spi_data.data[data_len++] = byte;
            }
        }
        cmd.payload.spi_data.data_len = data_len;
        queue_command(&cmd);
    }
    // === SPI READ ===
    else if (strcmp(type, "spi_read") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *bus_obj = cJSON_GetObjectItem(payload, "bus");
        // SDK contract (core SpiReadCommand) sends "bytes_to_read", not "length".
        cJSON *len_obj = cJSON_GetObjectItem(payload, "bytes_to_read");

        if (!cJSON_IsNumber(bus_obj) || !cJSON_IsNumber(len_obj)) {
            send_command_error(msg_id, "Missing bus or bytes_to_read parameter");
            goto done;
        }

        if (bus_obj->valuedouble < 0 || bus_obj->valuedouble > 255) {
            send_command_error(msg_id, "Invalid bus number");
            goto done;
        }
        // The worker caps read results at MAX_SPI_RESPONSE_DATA, so reject
        // larger requests here rather than queuing a doomed command.
        if (len_obj->valuedouble < 0 || len_obj->valuedouble > MAX_SPI_RESPONSE_DATA) {
            send_command_error(msg_id, "SPI read length too large");
            goto done;
        }
        cmd.type = CMD_SPI_READ;
        cmd.payload.spi_read.bus = (uint8_t)bus_obj->valuedouble;
        cmd.payload.spi_read.length = (size_t)len_obj->valuedouble;
        queue_command(&cmd);
    }
    // === UART CONFIGURE ===
    else if (strcmp(type, "uart_configure") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *port_obj = cJSON_GetObjectItem(payload, "port");
        cJSON *tx_obj = cJSON_GetObjectItem(payload, "tx_pin");
        cJSON *rx_obj = cJSON_GetObjectItem(payload, "rx_pin");
        cJSON *baud_obj = cJSON_GetObjectItem(payload, "baud_rate");
        cJSON *data_bits_obj = cJSON_GetObjectItem(payload, "data_bits");
        cJSON *stop_bits_obj = cJSON_GetObjectItem(payload, "stop_bits");
        cJSON *parity_obj = cJSON_GetObjectItem(payload, "parity");

        if (!cJSON_IsNumber(port_obj) || !cJSON_IsNumber(tx_obj) ||
            !cJSON_IsNumber(rx_obj) || !cJSON_IsNumber(baud_obj)) {
            send_command_error(msg_id, "Missing port, tx_pin, rx_pin, or baud_rate parameter");
            goto done;
        }

        if (port_obj->valuedouble < 0 || port_obj->valuedouble > 255) {
            send_command_error(msg_id, "Invalid port number");
            goto done;
        }
        if (tx_obj->valuedouble < 0 || tx_obj->valuedouble > 255) {
            send_command_error(msg_id, "Invalid tx_pin number");
            goto done;
        }
        if (rx_obj->valuedouble < 0 || rx_obj->valuedouble > 255) {
            send_command_error(msg_id, "Invalid rx_pin number");
            goto done;
        }
        if (baud_obj->valuedouble < 0 || baud_obj->valuedouble > UINT32_MAX) {
            send_command_error(msg_id, "Invalid baud_rate");
            goto done;
        }
        if (cJSON_IsNumber(data_bits_obj) && (data_bits_obj->valuedouble < 0 || data_bits_obj->valuedouble > 255)) {
            send_command_error(msg_id, "Invalid data_bits");
            goto done;
        }
        if (cJSON_IsNumber(stop_bits_obj) && (stop_bits_obj->valuedouble < 0 || stop_bits_obj->valuedouble > 255)) {
            send_command_error(msg_id, "Invalid stop_bits");
            goto done;
        }
        uint8_t parity = WORKER_PARITY_NONE;
        if (parity_obj) {
            const char *name = cJSON_GetStringValue(parity_obj);
            if (name && strcmp(name, "odd") == 0) {
                parity = WORKER_PARITY_ODD;
            } else if (name && strcmp(name, "even") == 0) {
                parity = WORKER_PARITY_EVEN;
            } else if (!name || strcmp(name, "none") != 0) {
                send_command_error(msg_id, "Invalid parity");
                goto done;
            }
        }
        cmd.type = CMD_UART_CONFIGURE;
        cmd.payload.uart_configure.port = (uint8_t)port_obj->valuedouble;
        cmd.payload.uart_configure.tx_pin = (uint8_t)tx_obj->valuedouble;
        cmd.payload.uart_configure.rx_pin = (uint8_t)rx_obj->valuedouble;
        cmd.payload.uart_configure.baud_rate = (uint32_t)baud_obj->valuedouble;
        cmd.payload.uart_configure.data_bits = cJSON_IsNumber(data_bits_obj) ? (uint8_t)data_bits_obj->valuedouble : 8;
        cmd.payload.uart_configure.stop_bits = cJSON_IsNumber(stop_bits_obj) ? (uint8_t)stop_bits_obj->valuedouble : 1;
        cmd.payload.uart_configure.parity = parity;
        queue_command(&cmd);
    }
    // === UART WRITE ===
    else if (strcmp(type, "uart_write") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *port_obj = cJSON_GetObjectItem(payload, "port");
        cJSON *data_obj = cJSON_GetObjectItem(payload, "data");

        if (!cJSON_IsNumber(port_obj) || !cJSON_IsArray(data_obj)) {
            send_command_error(msg_id, "Missing port or data parameter");
            goto done;
        }

        if (port_obj->valuedouble < 0 || port_obj->valuedouble > 255) {
            send_command_error(msg_id, "Invalid port number");
            goto done;
        }
        cmd.type = CMD_UART_WRITE;
        cmd.payload.uart_write.port = (uint8_t)port_obj->valuedouble;

        int data_count = cJSON_GetArraySize(data_obj);
        if (data_count > MAX_UART_DATA_LEN) {
            send_command_error(msg_id, "Too many data bytes");
            goto done;
        }
        size_t data_len = 0;
        for (int i = 0; i < data_count && data_len < MAX_UART_DATA_LEN; i++) {
            cJSON *byte_obj = cJSON_GetArrayItem(data_obj, i);
            if (cJSON_IsString(byte_obj)) {
                uint8_t byte;
                if (!parse_hex_byte(byte_obj->valuestring, &byte)) {
                    send_command_error(msg_id, "Invalid hex byte in data");
                    goto done;
                }
                cmd.payload.uart_write.data[data_len++] = byte;
            }
        }
        cmd.payload.uart_write.data_len = data_len;
        queue_command(&cmd);
    }
    // === UART READ ===
    else if (strcmp(type, "uart_read") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *port_obj = cJSON_GetObjectItem(payload, "port");
        // SDK contract (core UartReadCommand) sends "bytes_to_read", not "length".
        cJSON *len_obj = cJSON_GetObjectItem(payload, "bytes_to_read");
        cJSON *timeout_obj = cJSON_GetObjectItem(payload, "timeout_ms");

        if (!cJSON_IsNumber(port_obj) || !cJSON_IsNumber(len_obj)) {
            send_command_error(msg_id, "Missing port or bytes_to_read parameter");
            goto done;
        }

        if (port_obj->valuedouble < 0 || port_obj->valuedouble > 255) {
            send_command_error(msg_id, "Invalid port number");
            goto done;
        }
        // The worker caps read results at MAX_UART_RESPONSE_DATA, so reject
        // larger requests here rather than queuing a doomed command.
        if (len_obj->valuedouble < 0 || len_obj->valuedouble > MAX_UART_RESPONSE_DATA) {
            send_command_error(msg_id, "UART read length too large");
            goto done;
        }
        if (cJSON_IsNumber(timeout_obj) && (timeout_obj->valuedouble < 0 || timeout_obj->valuedouble > MAX_UART_READ_TIMEOUT_MS)) {
            char error[80];
            snprintf(error, sizeof(error), "Invalid timeout_ms (max %d)", MAX_UART_READ_TIMEOUT_MS);
            send_command_error(msg_id, error);
            goto done;
        }

        cmd.type = CMD_UART_READ;
        cmd.payload.uart_read.port = (uint8_t)port_obj->valuedouble;
        cmd.payload.uart_read.bytes_to_read = (size_t)len_obj->valuedouble;
        cmd.payload.uart_read.timeout_ms = cJSON_IsNumber(timeout_obj) ? (uint32_t)timeout_obj->valuedouble : 1000;
        queue_command(&cmd);
    }
    // === UART LISTEN ===
    else if (strcmp(type, "uart_listen") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *port_obj = cJSON_GetObjectItem(payload, "port");
        cJSON *enable_obj = cJSON_GetObjectItem(payload, "enable");
        cJSON *end_obj = cJSON_GetObjectItem(payload, "end");
        cJSON *idle_obj = cJSON_GetObjectItem(payload, "idle_ms");
        uart_listen_payload_t *listen = &cmd.payload.uart_listen;

        if (!cJSON_IsNumber(port_obj) || port_obj->valuedouble < 0 || port_obj->valuedouble > 255 ||
            !cJSON_IsBool(enable_obj)) {
            send_command_error(msg_id, "Missing or invalid port or enable parameter");
            goto done;
        }
        cmd.type = CMD_UART_LISTEN;
        listen->port = (uint8_t)port_obj->valuedouble;
        listen->enable = cJSON_IsTrue(enable_obj);
        cJSON *byte_obj = NULL;
        cJSON_ArrayForEach(byte_obj, end_obj) {
            if (listen->config.end_len == UART_END_MAX || !cJSON_IsString(byte_obj) ||
                !parse_hex_byte(byte_obj->valuestring, &listen->config.end[listen->config.end_len])) {
                send_command_error(msg_id, "Invalid end (up to 4 hex bytes)");
                goto done;
            }
            listen->config.end_len++;
        }
        if (idle_obj) {
            if (!cJSON_IsNumber(idle_obj) || idle_obj->valuedouble < UART_IDLE_MIN_MS ||
                idle_obj->valuedouble > UART_IDLE_MAX_MS) {
                send_command_error(msg_id, "Invalid idle_ms (5-10000)");
                goto done;
            }
            listen->config.idle_ms = (uint16_t)idle_obj->valuedouble;
        }
        if (listen->enable && listen->config.end_len == 0 && listen->config.idle_ms == 0) {
            send_command_error(msg_id, "Missing end or idle_ms parameter");
            goto done;
        }
        queue_command(&cmd);
    }
    // === DISPLAY UPDATE ===
    else if (strcmp(type, "display_update") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *bus_obj = cJSON_GetObjectItem(payload, "bus");
        cJSON *addr_obj = cJSON_GetObjectItem(payload, "address");
        cJSON *controller_obj = cJSON_GetObjectItem(payload, "controller");
        cJSON *width_obj = cJSON_GetObjectItem(payload, "width");
        cJSON *height_obj = cJSON_GetObjectItem(payload, "height");
        cJSON *segments_obj = cJSON_GetObjectItem(payload, "segments");
        cJSON *init_obj = cJSON_GetObjectItem(payload, "init");
        cJSON *col_off_obj = cJSON_GetObjectItem(payload, "columnOffset");
        cJSON *page_off_obj = cJSON_GetObjectItem(payload, "pageOffset");

        if (!cJSON_IsNumber(bus_obj) || !cJSON_IsString(addr_obj) ||
            !cJSON_IsString(controller_obj) || !cJSON_IsNumber(width_obj) ||
            !cJSON_IsNumber(height_obj) || !cJSON_IsArray(segments_obj)) {
            send_command_error(msg_id, "Missing bus, address, controller, width, height or segments");
            goto done;
        }

        if (bus_obj->valuedouble < 0 || bus_obj->valuedouble > 255) {
            LOG_E(TAG, "Invalid bus number");
            send_command_error(msg_id, "Invalid bus number");
            goto done;
        }
        if (width_obj->valuedouble <= 0 || width_obj->valuedouble > 128) {
            LOG_E(TAG, "Invalid width (must be 1-128)");
            send_command_error(msg_id, "Invalid width (must be 1-128)");
            goto done;
        }
        if (height_obj->valuedouble <= 0 || height_obj->valuedouble > 64 ||
            ((uint32_t)height_obj->valuedouble % 8) != 0) {
            LOG_E(TAG, "Invalid height (must be 1-64 and a multiple of 8)");
            send_command_error(msg_id, "Invalid height (must be 1-64 and a multiple of 8)");
            goto done;
        }
        if (cJSON_IsNumber(col_off_obj) &&
            (col_off_obj->valuedouble < 0 || col_off_obj->valuedouble > 127)) {
            LOG_E(TAG, "Invalid columnOffset (must be 0-127)");
            send_command_error(msg_id, "Invalid columnOffset (must be 0-127)");
            goto done;
        }
        if (cJSON_IsNumber(page_off_obj) &&
            (page_off_obj->valuedouble < 0 || page_off_obj->valuedouble > 7)) {
            LOG_E(TAG, "Invalid pageOffset (must be 0-7)");
            send_command_error(msg_id, "Invalid pageOffset (must be 0-7)");
            goto done;
        }
        uint8_t bus = (uint8_t)bus_obj->valuedouble;
        uint8_t address = 0;
        if (!parse_hex_byte(addr_obj->valuestring, &address) || address < 0x03 || address > 0x77) {
            send_command_error(msg_id, "Invalid I2C address");
            goto done;
        }
        const char *controller = controller_obj->valuestring;
        uint8_t width = (uint8_t)width_obj->valuedouble;
        uint8_t height = (uint8_t)height_obj->valuedouble;
        uint8_t col_offset = cJSON_IsNumber(col_off_obj) ? (uint8_t)col_off_obj->valuedouble : 0;
        uint8_t page_offset = cJSON_IsNumber(page_off_obj) ? (uint8_t)page_off_obj->valuedouble : 0;

        if ((uint32_t)col_offset + width > 128) {
            LOG_E(TAG, "columnOffset + width exceeds 128");
            send_command_error(msg_id, "columnOffset + width exceeds 128");
            goto done;
        }
        if ((uint32_t)page_offset + (height / 8) > 8) {
            LOG_E(TAG, "pageOffset + height/8 exceeds 8");
            send_command_error(msg_id, "pageOffset + height/8 exceeds 8");
            goto done;
        }

        bool is_ssd1306 = (strcmp(controller, "ssd1306") == 0);
        bool is_sh1106 = (strcmp(controller, "sh1106") == 0);
        if (!is_ssd1306 && !is_sh1106) {
            send_command_error(msg_id, "Invalid controller (use 'ssd1306' or 'sh1106')");
            goto done;
        }

        size_t fb_size = (size_t)width * height / 8;
        if (fb_size > MAX_DISPLAY_BUFFER_SIZE) {
            send_command_error(msg_id, "Framebuffer too large");
            goto done;
        }

        uint8_t fb_data[MAX_DISPLAY_BUFFER_SIZE];
        memset(fb_data, 0, sizeof(fb_data));
        display_segment_t seg_info[MAX_DISPLAY_SEGMENTS];
        size_t seg_count = 0;

        // Decode segments
        int seg_array_size = cJSON_GetArraySize(segments_obj);
        for (int i = 0; i < seg_array_size && seg_count < MAX_DISPLAY_SEGMENTS; i++) {
            cJSON *seg = cJSON_GetArrayItem(segments_obj, i);
            if (!cJSON_IsObject(seg)) continue;

            cJSON *offset_obj = cJSON_GetObjectItem(seg, "offset");
            cJSON *data_obj = cJSON_GetObjectItem(seg, "data");
            if (!cJSON_IsNumber(offset_obj) || !cJSON_IsString(data_obj)) continue;

            size_t decoded_len = 0;
            uint8_t *decoded = base64_decode(data_obj->valuestring, &decoded_len);
            if (!decoded) continue;

            if (display_segment_range_valid(offset_obj->valuedouble, decoded_len, fb_size)) {
                size_t offset = (size_t)offset_obj->valuedouble;
                memcpy(&fb_data[offset], decoded, decoded_len);
                seg_info[seg_count].offset = offset;
                seg_info[seg_count].length = decoded_len;
                seg_count++;
            }
            free(decoded);
        }

        // Write to shared buffer
        if (!shared_display_buffer_write(fb_data, fb_size, seg_info, seg_count)) {
            send_command_error(msg_id, "Display buffer unavailable");
            goto done;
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
        cmd.payload.display.init = cJSON_IsTrue(init_obj);
        if (!queue_command(&cmd)) {
            // The command never reached the worker; drop the framebuffer so it
            // is not painted by the next display_update.
            shared_display_buffer_discard();
        }
    }
    // === ADDRESSABLE LED: CONFIGURE ===
    else if (strcmp(type, "pio_ws2812_configure") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *pin_obj = cJSON_GetObjectItem(payload, "pin");
        cJSON *num_obj = cJSON_GetObjectItem(payload, "num_leds");

        // The parser accepts the full uint8 pin range like the other GPIO
        // commands; the HAL then rejects pins this target cannot drive
        // (>= GPIO_NUM_MAX / input-only pads) when the worker runs the command.
        int pin = 0;
        int num_leds = 0;
        if (!parse_json_integer(pin_obj, 0, 255, &pin)) {
            send_command_error(msg_id, "Invalid pin number");
            goto done;
        }
        if (!parse_json_integer(num_obj, 1, MAX_LED_STRIP_PIXELS, &num_leds)) {
            char error[64];
            snprintf(error, sizeof(error), "Invalid num_leds (1..%d)", MAX_LED_STRIP_PIXELS);
            send_command_error(msg_id, error);
            goto done;
        }
        cmd.type = CMD_LED_STRIP_CONFIGURE;
        cmd.payload.led_strip_configure.pin = (uint8_t)pin;
        cmd.payload.led_strip_configure.num_leds = (uint16_t)num_leds;
        queue_command(&cmd);
    }
    // === ADDRESSABLE LED: UPDATE PIXELS ===
    else if (strcmp(type, "pio_ws2812_update") == 0) {
        REQUIRE_PAYLOAD();
        cJSON *pixels_obj = cJSON_GetObjectItem(payload, "pixels");
        if (!cJSON_IsArray(pixels_obj)) {
            send_command_error(msg_id, "Missing pixels array");
            goto done;
        }
        int num_pixels = cJSON_GetArraySize(pixels_obj);
        if (num_pixels < 1 || num_pixels > MAX_LED_STRIP_PIXELS) {
            char error[64];
            snprintf(error, sizeof(error), "Invalid pixel count (1..%d)", MAX_LED_STRIP_PIXELS);
            send_command_error(msg_id, error);
            goto done;
        }
        cmd.type = CMD_LED_STRIP_UPDATE;
        cmd.payload.led_strip_update.data_len = (size_t)num_pixels * 3;
        for (int i = 0; i < num_pixels; i++) {
            cJSON *pixel = cJSON_GetArrayItem(pixels_obj, i);
            if (!cJSON_IsArray(pixel) || cJSON_GetArraySize(pixel) != 3) {
                send_command_error(msg_id, "Each pixel must be an [r, g, b] triplet");
                goto done;
            }
            for (int c = 0; c < 3; c++) {
                int value = 0;
                if (!parse_json_integer(cJSON_GetArrayItem(pixel, c), 0, 255, &value)) {
                    send_command_error(msg_id, "Invalid colour component (0..255)");
                    goto done;
                }
                cmd.payload.led_strip_update.data[i * 3 + c] = (uint8_t)value;
            }
        }
        queue_command(&cmd);
    }
    else {
        LOG_W(TAG, "Unknown command type: %s", type);
        send_command_error(msg_id, "Unknown command type");
    }

done:
    return true;
}
