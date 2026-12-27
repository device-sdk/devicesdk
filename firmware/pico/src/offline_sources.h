#ifndef OFFLINE_SOURCES_H
#define OFFLINE_SOURCES_H

// Reads the sensor of an offline reading with the command that a script would
// send. firmware/esp32/main has the same file.

#include "command_queue.h"
#include "offline_readings.h"
#include "response_queue.h"

typedef worker_response_t (*offline_execute_t)(const worker_command_t *cmd);

static inline bool offline_read_sensor(const offline_reading_t *reading, bool again,
                                       offline_execute_t execute, float *value) {
    static worker_command_t cmd;  // Too big for the stack
    static worker_response_t response;
    if (!again) {
        memset(&cmd, 0, sizeof(cmd));
        switch (reading->source) {
            case OFFLINE_ANALOG:
                cmd.type = CMD_GPIO_GET_ANALOG;
                cmd.payload.gpio.pin = reading->pin;
                break;
            case OFFLINE_DIGITAL:
                cmd.type = CMD_GPIO_GET_DIGITAL;
                cmd.payload.gpio.pin = reading->pin;
                break;
            case OFFLINE_DS18B20:
                cmd.type = CMD_ONEWIRE_READ_TEMP;
                cmd.payload.onewire_read_temp.pin = reading->pin;
                cmd.payload.onewire_read_temp.has_rom = reading->has_rom;
                memcpy(cmd.payload.onewire_read_temp.rom, reading->rom, sizeof(reading->rom));
                break;
            case OFFLINE_DHT_CELSIUS:
            case OFFLINE_DHT_HUMIDITY:
                cmd.type = CMD_DHT_READ;
                cmd.payload.dht_read.pin = reading->pin;
                cmd.payload.dht_read.model = reading->model;
                break;
            case OFFLINE_COUNTER:
                cmd.type = CMD_COUNTER_READ;
                cmd.payload.counter_read.pin = reading->pin;
                break;
            default:
                cmd.type = CMD_GET_TEMPERATURE;
                break;
        }
        response = execute(&cmd);
    }
    if (response.status != RESPONSE_SUCCESS) return false;
    switch (reading->source) {
        case OFFLINE_ANALOG: *value = response.data.gpio.analog_value; break;
        case OFFLINE_DIGITAL: *value = response.data.gpio.digital_value ? 1 : 0; break;
        case OFFLINE_DS18B20: *value = response.data.onewire_temp.celsius; break;
        case OFFLINE_DHT_CELSIUS: *value = response.data.dht.celsius; break;
        case OFFLINE_DHT_HUMIDITY: *value = response.data.dht.humidity_pct; break;
        case OFFLINE_COUNTER: *value = (float)response.data.counter.count; break;
        default: *value = response.data.temperature.celsius; break;
    }
    return true;
}

#endif
