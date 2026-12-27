#include "worker_task.h"
#include "hal.h"
#include "input_watch.h"
#include "uart_listen.h"
#include "offline_store.h"
#include "rule_engine.h"
#include <string.h>
#include <stdio.h>

#ifndef UNIT_TEST
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "shared_buffers.h"
#include "display.h"
#include "ws_link.h"

static const char *TAG = "Worker";

// External queues (created in devicesdk_main.c)
extern QueueHandle_t cmd_queue;
extern QueueHandle_t response_queue;
extern QueueHandle_t gpio_notification_queue;
#endif

static uint32_t s_response_queue_drops = 0;

static failsafe_t s_failsafe;
static volatile bool s_failsafe_applied = false;

bool worker_take_failsafe_applied(void) {
    bool applied = s_failsafe_applied;
    s_failsafe_applied = false;
    return applied;
}

static uint32_t now_ms(void) {
#ifdef UNIT_TEST
    return 0;
#else
    return (uint32_t)(esp_timer_get_time() / 1000);
#endif
}

uint32_t worker_response_queue_drops(void) {
    return s_response_queue_drops;
}

// Local framebuffer for display operations
static uint8_t s_framebuffer[1024];
static size_t s_framebuffer_size = 0;

// Forward declarations
static void set_error(worker_response_t *resp, const char *msg);
static void handle_gpio_set(const worker_command_t *cmd, worker_response_t *resp);
static void handle_gpio_get_digital(const worker_command_t *cmd, worker_response_t *resp);
static void handle_gpio_get_analog(const worker_command_t *cmd, worker_response_t *resp);
static void handle_gpio_configure_input(const worker_command_t *cmd, worker_response_t *resp);
static void handle_gpio_disable_monitoring(const worker_command_t *cmd, worker_response_t *resp);
static void handle_pwm_set(const worker_command_t *cmd, worker_response_t *resp);
static void handle_i2c_configure(const worker_command_t *cmd, worker_response_t *resp);
static void handle_i2c_scan(const worker_command_t *cmd, worker_response_t *resp);
static void handle_i2c_write(const worker_command_t *cmd, worker_response_t *resp);
static void handle_i2c_read(const worker_command_t *cmd, worker_response_t *resp);
static void handle_get_temperature(const worker_command_t *cmd, worker_response_t *resp);
static void handle_watchdog_configure(const worker_command_t *cmd, worker_response_t *resp);
static void handle_watchdog_feed(const worker_command_t *cmd, worker_response_t *resp);
static void handle_failsafe_configure(const worker_command_t *cmd, worker_response_t *resp);
static void handle_rules_configure(const worker_command_t *cmd, worker_response_t *resp);
static void handle_offline_configure(const worker_command_t *cmd, worker_response_t *resp);
static void handle_spi_configure(const worker_command_t *cmd, worker_response_t *resp);
static void handle_spi_transfer(const worker_command_t *cmd, worker_response_t *resp);
static void handle_spi_write(const worker_command_t *cmd, worker_response_t *resp);
static void handle_spi_read(const worker_command_t *cmd, worker_response_t *resp);
static void handle_uart_configure(const worker_command_t *cmd, worker_response_t *resp);
static void handle_uart_write(const worker_command_t *cmd, worker_response_t *resp);
static void handle_uart_read(const worker_command_t *cmd, worker_response_t *resp);
static void handle_uart_listen(const worker_command_t *cmd, worker_response_t *resp);
static void handle_onewire_search(const worker_command_t *cmd, worker_response_t *resp);
static void handle_onewire_read_temp(const worker_command_t *cmd, worker_response_t *resp);
static void handle_dht_read(const worker_command_t *cmd, worker_response_t *resp);
static void handle_counter_configure(const worker_command_t *cmd, worker_response_t *resp);
static void handle_counter_read(const worker_command_t *cmd, worker_response_t *resp);
static void handle_display_update(const worker_command_t *cmd, worker_response_t *resp);
static void handle_led_strip_configure(const worker_command_t *cmd, worker_response_t *resp);
static void handle_led_strip_update(const worker_command_t *cmd, worker_response_t *resp);
static void handle_reboot(const worker_command_t *cmd, worker_response_t *resp);

void worker_task_init(void) {
    memset(s_framebuffer, 0, sizeof(s_framebuffer));
    s_framebuffer_size = 0;
    memset(&s_failsafe, 0, sizeof(s_failsafe));
}

worker_response_t worker_execute_command(const worker_command_t *cmd) {
    worker_response_t resp;
    memset(&resp, 0, sizeof(resp));
    resp.sequence_id = cmd->sequence_id;
    strncpy(resp.message_id, cmd->message_id, MAX_MESSAGE_ID_LEN - 1);
    resp.message_id[MAX_MESSAGE_ID_LEN - 1] = '\0';
    resp.original_cmd = cmd->type;
    resp.status = RESPONSE_SUCCESS;

    switch (cmd->type) {
        case CMD_GPIO_SET:
            handle_gpio_set(cmd, &resp);
            break;
        case CMD_GPIO_GET_DIGITAL:
            handle_gpio_get_digital(cmd, &resp);
            break;
        case CMD_GPIO_GET_ANALOG:
            handle_gpio_get_analog(cmd, &resp);
            break;
        case CMD_GPIO_CONFIGURE_INPUT:
        case CMD_BUTTON_CONFIGURE:
            handle_gpio_configure_input(cmd, &resp);
            break;
        case CMD_GPIO_DISABLE_MONITORING:
            handle_gpio_disable_monitoring(cmd, &resp);
            break;
        case CMD_PWM_SET:
            handle_pwm_set(cmd, &resp);
            break;
        case CMD_I2C_CONFIGURE:
            handle_i2c_configure(cmd, &resp);
            break;
        case CMD_I2C_SCAN:
            handle_i2c_scan(cmd, &resp);
            break;
        case CMD_I2C_WRITE:
            handle_i2c_write(cmd, &resp);
            break;
        case CMD_I2C_READ:
            handle_i2c_read(cmd, &resp);
            break;
        case CMD_ONEWIRE_SEARCH:
            handle_onewire_search(cmd, &resp);
            break;
        case CMD_ONEWIRE_READ_TEMP:
            handle_onewire_read_temp(cmd, &resp);
            break;
        case CMD_DHT_READ:
            handle_dht_read(cmd, &resp);
            break;
        case CMD_COUNTER_CONFIGURE:
            handle_counter_configure(cmd, &resp);
            break;
        case CMD_COUNTER_READ:
            handle_counter_read(cmd, &resp);
            break;
        case CMD_GET_TEMPERATURE:
            handle_get_temperature(cmd, &resp);
            break;
        case CMD_WATCHDOG_CONFIGURE:
            handle_watchdog_configure(cmd, &resp);
            break;
        case CMD_WATCHDOG_FEED:
            handle_watchdog_feed(cmd, &resp);
            break;
        case CMD_FAILSAFE_CONFIGURE:
            handle_failsafe_configure(cmd, &resp);
            break;
        case CMD_RULES_CONFIGURE:
            handle_rules_configure(cmd, &resp);
            break;
        case CMD_OFFLINE_CONFIGURE:
            handle_offline_configure(cmd, &resp);
            break;
        case CMD_OFFLINE_ANSWER:
            offline_store_answered(cmd->payload.offline_answer.batch, cmd->payload.offline_answer.unix_s);
            break;
        case CMD_SPI_CONFIGURE:
            handle_spi_configure(cmd, &resp);
            break;
        case CMD_SPI_TRANSFER:
            handle_spi_transfer(cmd, &resp);
            break;
        case CMD_SPI_WRITE:
            handle_spi_write(cmd, &resp);
            break;
        case CMD_SPI_READ:
            handle_spi_read(cmd, &resp);
            break;
        case CMD_UART_CONFIGURE:
            handle_uart_configure(cmd, &resp);
            break;
        case CMD_UART_WRITE:
            handle_uart_write(cmd, &resp);
            break;
        case CMD_UART_READ:
            handle_uart_read(cmd, &resp);
            break;
        case CMD_UART_LISTEN:
            handle_uart_listen(cmd, &resp);
            break;
        case CMD_DISPLAY_UPDATE:
            handle_display_update(cmd, &resp);
            break;
        case CMD_LED_STRIP_CONFIGURE:
            handle_led_strip_configure(cmd, &resp);
            break;
        case CMD_LED_STRIP_UPDATE:
            handle_led_strip_update(cmd, &resp);
            break;
        case CMD_REBOOT:
            handle_reboot(cmd, &resp);
            break;
        case CMD_DEEP_SLEEP:
            // The WebSocket task sleeps after it sent this response.
            resp.data.deep_sleep_seconds = cmd->payload.deep_sleep_seconds;
            resp.status = RESPONSE_SUCCESS;
            break;
        default:
            set_error(&resp, "Unknown command type");
            break;
    }

    return resp;
}

#ifndef UNIT_TEST
static void set_failsafe_outputs(void) {
    ESP_LOGW(TAG, "No server for %lu ms: setting the fail-safe outputs",
             (unsigned long)s_failsafe.config.timeout_ms);
    for (int i = 0; i < s_failsafe.config.count; i++) {
        const failsafe_output_t *output = &s_failsafe.config.outputs[i];
        devicesdk_hal_set_gpio(output->pin, output->high ? GPIO_STATE_HIGH : GPIO_STATE_LOW);
    }
    s_failsafe_applied = true;
}

void worker_task_entry(void *pvParameters) {
    (void)pvParameters;
    ESP_LOGI(TAG, "Worker task started");

    int64_t last_failsafe_poll_us = esp_timer_get_time();

    while (1) {
        worker_command_t cmd;

        // Process queued commands (non-blocking)
        if (xQueueReceive(cmd_queue, &cmd, 0) == pdTRUE) {
            worker_response_t response = worker_execute_command(&cmd);
            // Never block the worker forever: the response queue is only
            // drained while the WebSocket is connected, so a long outage would
            // otherwise park the worker (and every later command) here. A full
            // queue means the server is slower than the command rate; the ack
            // is dropped, counted and the caller times out (5 s) instead of
            // stalling all later commands.
            if (cmd.type != CMD_OFFLINE_ANSWER &&
                xQueueSend(response_queue, &response, pdMS_TO_TICKS(1000)) != pdTRUE) {
                s_response_queue_drops++;
                ESP_LOGW(TAG, "Response queue full, dropping %s response",
                         response.message_id[0] ? response.message_id : "(no id)");
            }
        }

        rule_engine_run(ws_link_is_connected(), now_ms());
        uart_listen_poll(now_ms());
        offline_store_run(ws_link_is_connected());

        int64_t now_us = esp_timer_get_time();
        if (now_us - last_failsafe_poll_us >= 50000) {
            last_failsafe_poll_us = now_us;
            if (failsafe_poll(&s_failsafe, ws_link_is_connected(), now_ms())) {
                set_failsafe_outputs();
            }
        }

        // Small sleep to prevent busy-waiting
        vTaskDelay(1);
    }
}
#endif // UNIT_TEST

// === Command handlers ===

static void set_error(worker_response_t *resp, const char *msg) {
    resp->status = RESPONSE_ERROR;
    strncpy(resp->error_msg, msg, MAX_ERROR_MSG_LEN - 1);
    resp->error_msg[MAX_ERROR_MSG_LEN - 1] = '\0';
}

static bool is_bad_output(uint8_t pin) {
    return pin != DEVICESDK_PIN_ONBOARD_LED && devicesdk_hal_gpio_is_reserved(pin);
}

static void handle_gpio_set(const worker_command_t *cmd, worker_response_t *resp) {
    uint8_t pin = cmd->payload.gpio.pin;
    if (is_bad_output(pin)) {
        set_error(resp, "GPIO pin is reserved (flash/console)");
        return;
    }
    gpio_state_t state = (cmd->payload.gpio.state == WORKER_GPIO_HIGH)
                          ? GPIO_STATE_HIGH : GPIO_STATE_LOW;
    devicesdk_hal_set_gpio(pin, state);
    resp->status = RESPONSE_SUCCESS;
    resp->data.gpio.pin = pin;
}

static void handle_gpio_get_digital(const worker_command_t *cmd, worker_response_t *resp) {
    uint8_t pin = cmd->payload.gpio.pin;
    if (devicesdk_hal_gpio_is_reserved(pin)) {
        set_error(resp, "GPIO pin is reserved (flash/console)");
        return;
    }
    bool value = devicesdk_hal_get_gpio_digital(pin);
    resp->status = RESPONSE_SUCCESS;
    resp->data.gpio.pin = pin;
    resp->data.gpio.digital_value = value;
    resp->data.gpio.mode = "digital";
}

static void handle_gpio_get_analog(const worker_command_t *cmd, worker_response_t *resp) {
    uint8_t pin = cmd->payload.gpio.pin;
    if (devicesdk_hal_gpio_is_reserved(pin)) {
        set_error(resp, "GPIO pin is reserved (flash/console)");
        return;
    }
    uint16_t value = devicesdk_hal_get_gpio_analog(pin);
    resp->status = RESPONSE_SUCCESS;
    resp->data.gpio.pin = pin;
    resp->data.gpio.analog_value = value;
    resp->data.gpio.mode = "analog";
}

static void handle_gpio_configure_input(const worker_command_t *cmd, worker_response_t *resp) {
    uint8_t pin = cmd->payload.input.config.pin;
    if (devicesdk_hal_gpio_is_reserved(pin)) {
        set_error(resp, "GPIO pin is reserved (flash/console)");
        return;
    }
    gpio_pull_t pull;
    switch (cmd->payload.input.pull) {
        case WORKER_PULL_UP: pull = GPIO_PULL_UP; break;
        case WORKER_PULL_DOWN: pull = GPIO_PULL_DOWN; break;
        default: pull = GPIO_PULL_NONE; break;
    }
    devicesdk_hal_configure_gpio_input(pin, pull);
    if (!input_watch_set(&cmd->payload.input.config)) {
        set_error(resp, "Too many watched pins");
        return;
    }
    resp->status = RESPONSE_SUCCESS;
    resp->data.gpio.pin = pin;
}

static void handle_gpio_disable_monitoring(const worker_command_t *cmd, worker_response_t *resp) {
    const input_config_t none = {.pin = cmd->payload.gpio.pin};
    input_watch_set(&none);
    resp->status = RESPONSE_SUCCESS;
    resp->data.gpio.pin = none.pin;
}

static void handle_pwm_set(const worker_command_t *cmd, worker_response_t *resp) {
    uint8_t pin = cmd->payload.pwm.pin;
    uint32_t freq = cmd->payload.pwm.frequency;
    float duty = cmd->payload.pwm.duty_cycle;
    if (!devicesdk_hal_set_pwm(pin, freq, duty)) {
        set_error(resp, "PWM failed: bad pin or frequency, or no free channel or timer");
        return;
    }
    resp->status = RESPONSE_SUCCESS;
}

static void handle_i2c_configure(const worker_command_t *cmd, worker_response_t *resp) {
    uint8_t bus = cmd->payload.i2c_configure.bus;
    uint8_t sda = cmd->payload.i2c_configure.sda_pin;
    uint8_t scl = cmd->payload.i2c_configure.scl_pin;
    uint32_t freq = cmd->payload.i2c_configure.frequency;

    if (bus > 1) {
        set_error(resp, "Invalid bus number");
        return;
    }

    if (!devicesdk_hal_i2c_configure(bus, sda, scl, freq)) {
        set_error(resp, "Failed to configure I2C");
        return;
    }

    resp->status = RESPONSE_SUCCESS;
    resp->data.i2c_configure.bus = bus;
    resp->data.i2c_configure.sda_pin = sda;
    resp->data.i2c_configure.scl_pin = scl;
    resp->data.i2c_configure.frequency = freq;
}

static void handle_i2c_scan(const worker_command_t *cmd, worker_response_t *resp) {
    uint8_t bus = cmd->payload.i2c_scan.bus;

    if (bus > 1) {
        set_error(resp, "Invalid bus number");
        return;
    }

    i2c_scan_result_t result = devicesdk_hal_i2c_scan(bus);
    resp->status = RESPONSE_SUCCESS;
    resp->data.i2c_scan.bus = bus;
    resp->data.i2c_scan.count = result.count;
    memcpy(resp->data.i2c_scan.addresses, result.addresses, result.count);
}

static void handle_i2c_write(const worker_command_t *cmd, worker_response_t *resp) {
    uint8_t bus = cmd->payload.i2c_write.bus;
    uint8_t addr = cmd->payload.i2c_write.address;
    const uint8_t *data = cmd->payload.i2c_write.data;
    size_t len = cmd->payload.i2c_write.data_len;

    if (bus > 1) {
        set_error(resp, "Invalid bus number");
        return;
    }

    if (!devicesdk_hal_i2c_write(bus, addr, data, len)) {
        set_error(resp, "I2C write failed");
        return;
    }

    resp->status = RESPONSE_SUCCESS;
}

static void handle_i2c_read(const worker_command_t *cmd, worker_response_t *resp) {
    uint8_t bus = cmd->payload.i2c_read.bus;
    uint8_t addr = cmd->payload.i2c_read.address;
    size_t len = cmd->payload.i2c_read.length;
    int reg = cmd->payload.i2c_read.reg;

    if (bus > 1) {
        set_error(resp, "Invalid bus number");
        return;
    }

    if (len > MAX_I2C_READ_DATA) {
        set_error(resp, "Read length too large");
        return;
    }

    int result = devicesdk_hal_i2c_read(bus, addr, resp->data.i2c_read.data, len, reg);
    if (result < 0) {
        set_error(resp, "I2C read failed");
        return;
    }

    resp->status = RESPONSE_SUCCESS;
    resp->data.i2c_read.bus = bus;
    resp->data.i2c_read.address = addr;
    resp->data.i2c_read.data_len = (size_t)result;
}

static void handle_get_temperature(const worker_command_t *cmd, worker_response_t *resp) {
    (void)cmd;
    float celsius = devicesdk_hal_get_temperature();
    if (celsius <= -999.0f) {
        set_error(resp, "Failed to read temperature");
        return;
    }
    resp->status = RESPONSE_SUCCESS;
    resp->data.temperature.celsius = celsius;
}

static void handle_onewire_search(const worker_command_t *cmd, worker_response_t *resp) {
    uint8_t pin = cmd->payload.onewire_search.pin;
    if (devicesdk_hal_gpio_is_reserved(pin)) {
        set_error(resp, "GPIO pin is reserved (flash/console)");
        return;
    }
    uint8_t roms[MAX_ONEWIRE_ROMS][ONEWIRE_ROM_LEN];
    int count = devicesdk_hal_onewire_search(pin, roms, MAX_ONEWIRE_ROMS);

    if (count < 0) {
        // -1 means the bus could not be opened at all (RMT channel or UART
        // port allocation, invalid GPIO): no sensor is reachable either way.
        set_error(resp, "OneWire bus error (could not open the bus)");
        return;
    }

    resp->status = RESPONSE_SUCCESS;
    resp->data.onewire_search.pin = pin;
    resp->data.onewire_search.count = (uint8_t)count;
    for (int i = 0; i < count && i < MAX_ONEWIRE_ROMS; i++) {
        memcpy(resp->data.onewire_search.roms[i], roms[i], ONEWIRE_ROM_LEN);
    }
}

static void handle_onewire_read_temp(const worker_command_t *cmd, worker_response_t *resp) {
    uint8_t pin = cmd->payload.onewire_read_temp.pin;
    if (devicesdk_hal_gpio_is_reserved(pin)) {
        set_error(resp, "GPIO pin is reserved (flash/console)");
        return;
    }
    bool has_rom = cmd->payload.onewire_read_temp.has_rom;
    const uint8_t *rom = has_rom ? cmd->payload.onewire_read_temp.rom : NULL;

    float celsius = 0.0f;
    if (!devicesdk_hal_onewire_read_temp(pin, rom, &celsius)) {
        set_error(resp, "DS18B20 read failed (no sensor or bad CRC)");
        return;
    }

    resp->status = RESPONSE_SUCCESS;
    resp->data.onewire_temp.pin = pin;
    resp->data.onewire_temp.has_rom = has_rom;
    resp->data.onewire_temp.celsius = celsius;
    if (has_rom) {
        memcpy(resp->data.onewire_temp.rom, cmd->payload.onewire_read_temp.rom, ONEWIRE_ROM_LEN);
    } else {
        memset(resp->data.onewire_temp.rom, 0, ONEWIRE_ROM_LEN);
    }
}

static void handle_dht_read(const worker_command_t *cmd, worker_response_t *resp) {
    uint8_t pin = cmd->payload.dht_read.pin;
    if (devicesdk_hal_gpio_is_reserved(pin)) {
        set_error(resp, "GPIO pin is reserved (flash/console)");
        return;
    }
    uint8_t model = cmd->payload.dht_read.model;

    float celsius = 0.0f;
    float humidity_pct = 0.0f;
    dht_read_status_t status =
        devicesdk_hal_dht_read(pin, model, &celsius, &humidity_pct);
    if (status == DHT_READ_RATE_LIMITED) {
        set_error(resp, "DHT read rate limited: min 2s between DHT reads");
        return;
    }
    if (status != DHT_READ_OK) {
        set_error(resp, "DHT read failed (timeout or bad checksum)");
        return;
    }

    resp->status = RESPONSE_SUCCESS;
    resp->data.dht.pin = pin;
    resp->data.dht.celsius = celsius;
    resp->data.dht.humidity_pct = humidity_pct;
}

static void handle_counter_configure(const worker_command_t *cmd, worker_response_t *resp) {
    const pulse_counter_config_t *config = &cmd->payload.counter_configure;
    if (devicesdk_hal_gpio_is_reserved(config->pin) ||
        (config->encoder && devicesdk_hal_gpio_is_reserved(config->pin_b))) {
        set_error(resp, "GPIO pin is reserved (flash/console)");
        return;
    }
    const char *error = "";
    if (!devicesdk_hal_counter_configure(config, &error)) {
        set_error(resp, error);
        return;
    }
    resp->status = RESPONSE_SUCCESS;
}

static void handle_counter_read(const worker_command_t *cmd, worker_response_t *resp) {
    counter_response_data_t *data = &resp->data.counter;
    data->pin = cmd->payload.counter_read.pin;
    if (!devicesdk_hal_counter_read(data->pin, cmd->payload.counter_read.reset, &data->count,
                                    &data->elapsed_ms)) {
        set_error(resp, "No counter on this pin: configure it first");
        return;
    }
    resp->status = RESPONSE_SUCCESS;
}

static void handle_watchdog_configure(const worker_command_t *cmd, worker_response_t *resp) {
    uint32_t timeout_ms = cmd->payload.watchdog_configure.timeout_ms;
    bool enable = cmd->payload.watchdog_configure.enable;

    if (!devicesdk_hal_watchdog_configure(timeout_ms, enable)) {
        set_error(resp, "Failed to configure watchdog");
        return;
    }
    resp->status = RESPONSE_SUCCESS;
}

static void handle_watchdog_feed(const worker_command_t *cmd, worker_response_t *resp) {
    (void)cmd;
    devicesdk_hal_watchdog_feed();
    resp->status = RESPONSE_SUCCESS;
}

static void handle_failsafe_configure(const worker_command_t *cmd, worker_response_t *resp) {
    const failsafe_config_t *config = &cmd->payload.failsafe;
    for (int i = 0; i < config->count; i++) {
        if (is_bad_output(config->outputs[i].pin)) {
            set_error(resp, "GPIO pin is reserved (flash/console)");
            return;
        }
    }
    failsafe_configure(&s_failsafe, config, now_ms());
    resp->status = RESPONSE_SUCCESS;
}

static void handle_rules_configure(const worker_command_t *cmd, worker_response_t *resp) {
    const local_rules_config_t *config = &cmd->payload.rules;
    for (uint32_t i = 0; i < config->count; i++) {
        if (devicesdk_hal_gpio_is_reserved(config->rules[i].when_pin) ||
            is_bad_output(config->rules[i].set_pin)) {
            set_error(resp, "GPIO pin is reserved (flash/console)");
            return;
        }
    }
    if (!rule_engine_set(config)) set_error(resp, "Cannot save the rules");
}

static void handle_offline_configure(const worker_command_t *cmd, worker_response_t *resp) {
    const offline_config_t *config = &cmd->payload.offline;
    for (uint32_t i = 0; i < config->count; i++) {
        if (config->readings[i].source != OFFLINE_CHIP_TEMPERATURE &&
            devicesdk_hal_gpio_is_reserved(config->readings[i].pin)) {
            set_error(resp, "GPIO pin is reserved (flash/console)");
            return;
        }
    }
    if (!offline_store_set(config)) set_error(resp, "Cannot save the offline readings");
}

static void handle_spi_configure(const worker_command_t *cmd, worker_response_t *resp) {
    uint8_t bus = cmd->payload.spi_configure.bus;
    uint8_t clk = cmd->payload.spi_configure.clk_pin;
    uint8_t mosi = cmd->payload.spi_configure.mosi_pin;
    uint8_t miso = cmd->payload.spi_configure.miso_pin;
    uint8_t cs = cmd->payload.spi_configure.cs_pin;
    uint32_t freq = cmd->payload.spi_configure.frequency;
    uint8_t mode = cmd->payload.spi_configure.mode;

    if (devicesdk_hal_gpio_is_reserved(clk) ||
        devicesdk_hal_gpio_is_reserved(mosi) ||
        devicesdk_hal_gpio_is_reserved(miso) ||
        devicesdk_hal_gpio_is_reserved(cs)) {
        set_error(resp, "SPI pin is reserved (flash/console)");
        return;
    }
    if (clk == mosi || clk == miso || clk == cs ||
        mosi == miso || mosi == cs || miso == cs) {
        set_error(resp, "SPI reuses the same pin for two signals");
        return;
    }

    if (!devicesdk_hal_spi_configure(bus, clk, mosi, miso, cs, freq, mode)) {
        set_error(resp, "Failed to configure SPI");
        return;
    }
    resp->status = RESPONSE_SUCCESS;
}

static void handle_spi_transfer(const worker_command_t *cmd, worker_response_t *resp) {
    uint8_t bus = cmd->payload.spi_data.bus;
    const uint8_t *data = cmd->payload.spi_data.data;
    size_t len = cmd->payload.spi_data.data_len;

    spi_transfer_result_t result = devicesdk_hal_spi_transfer(bus, data, len);
    if (result.len == 0) {
        set_error(resp, "SPI transfer failed");
        return;
    }
    resp->status = RESPONSE_SUCCESS;
    memcpy(resp->data.spi.data, result.data, result.len);
    resp->data.spi.data_len = result.len;
    resp->data.spi.bus = result.bus;
}

static void handle_spi_write(const worker_command_t *cmd, worker_response_t *resp) {
    uint8_t bus = cmd->payload.spi_data.bus;
    const uint8_t *data = cmd->payload.spi_data.data;
    size_t len = cmd->payload.spi_data.data_len;

    if (!devicesdk_hal_spi_write(bus, data, len)) {
        set_error(resp, "SPI write failed");
        return;
    }
    resp->status = RESPONSE_SUCCESS;
}

static void handle_spi_read(const worker_command_t *cmd, worker_response_t *resp) {
    uint8_t bus = cmd->payload.spi_read.bus;
    size_t len = cmd->payload.spi_read.length;

    if (len > MAX_SPI_RESPONSE_DATA) {
        set_error(resp, "SPI read length too large");
        return;
    }

    spi_transfer_result_t result = devicesdk_hal_spi_read(bus, len);
    if (result.len == 0) {
        set_error(resp, "SPI read failed");
        return;
    }
    resp->status = RESPONSE_SUCCESS;
    memcpy(resp->data.spi.data, result.data, result.len);
    resp->data.spi.data_len = result.len;
    resp->data.spi.bus = result.bus;
}

static void handle_uart_configure(const worker_command_t *cmd, worker_response_t *resp) {
    uint8_t port = cmd->payload.uart_configure.port;
    uint8_t tx = cmd->payload.uart_configure.tx_pin;
    uint8_t rx = cmd->payload.uart_configure.rx_pin;
    uint32_t baud = cmd->payload.uart_configure.baud_rate;
    uint8_t data_bits = cmd->payload.uart_configure.data_bits;
    uint8_t stop_bits = cmd->payload.uart_configure.stop_bits;
    uint8_t parity = cmd->payload.uart_configure.parity;

    uart_listen_set(port, NULL);
    if (!devicesdk_hal_uart_configure(port, tx, rx, baud, data_bits, stop_bits, parity)) {
        set_error(resp, "Failed to configure UART");
        return;
    }
    resp->status = RESPONSE_SUCCESS;
}

static void handle_uart_write(const worker_command_t *cmd, worker_response_t *resp) {
    uint8_t port = cmd->payload.uart_write.port;
    const uint8_t *data = cmd->payload.uart_write.data;
    size_t len = cmd->payload.uart_write.data_len;

    if (!devicesdk_hal_uart_write(port, data, len)) {
        set_error(resp, "UART write failed");
        return;
    }
    resp->status = RESPONSE_SUCCESS;
}

static void handle_uart_read(const worker_command_t *cmd, worker_response_t *resp) {
    uint8_t port = cmd->payload.uart_read.port;
    size_t bytes_to_read = cmd->payload.uart_read.bytes_to_read;
    uint32_t timeout_ms = cmd->payload.uart_read.timeout_ms;

    if (bytes_to_read > MAX_UART_RESPONSE_DATA) {
        set_error(resp, "UART read length too large");
        return;
    }
    if (uart_listen_is_on(port)) {
        set_error(resp, "The port is listening: its data arrives as uart_data");
        return;
    }

    uart_read_result_t result = devicesdk_hal_uart_read(port, bytes_to_read, timeout_ms);
    resp->status = RESPONSE_SUCCESS;
    memcpy(resp->data.uart_read.data, result.data, result.len);
    resp->data.uart_read.data_len = result.len;
    resp->data.uart_read.port = result.port;
}

static void handle_uart_listen(const worker_command_t *cmd, worker_response_t *resp) {
    const uart_listen_payload_t *listen = &cmd->payload.uart_listen;
    if (!uart_listen_set(listen->port, listen->enable ? &listen->config : NULL)) {
        set_error(resp, "Cannot listen: configure the UART port first");
    }
}

static void handle_display_update(const worker_command_t *cmd, worker_response_t *resp) {
#ifndef UNIT_TEST
    uint8_t bus = cmd->payload.display.bus;
    uint8_t addr = cmd->payload.display.address;
    uint8_t width = cmd->payload.display.width;
    uint8_t height = cmd->payload.display.height;
    uint8_t col_offset = cmd->payload.display.col_offset;
    uint8_t page_offset = cmd->payload.display.page_offset;
    bool is_ssd1306 = (cmd->payload.display.controller == 0);
    bool do_init = cmd->payload.display.init;

    if (bus > 1) {
        set_error(resp, "Invalid bus number");
        return;
    }

    size_t fb_size = (size_t)width * height / 8;

    // Read framebuffer from shared buffer
    uint8_t fb_data[MAX_DISPLAY_BUFFER_SIZE];
    size_t fb_len = 0;
    display_segment_t segments[MAX_DISPLAY_SEGMENTS];
    size_t segment_count = 0;

    if (!shared_display_buffer_read(fb_data, &fb_len, segments, &segment_count)) {
        set_error(resp, "No display data available");
        return;
    }

    // Resize local framebuffer if needed
    if (s_framebuffer_size != fb_size) {
        memset(s_framebuffer, 0, sizeof(s_framebuffer));
        s_framebuffer_size = fb_size;
    }

    // Apply segments to local framebuffer. Check each bound individually so
    // a wrapped (offset + len) can never pass a sum-based check.
    size_t total_written = 0;
    for (size_t i = 0; i < segment_count; i++) {
        size_t offset = segments[i].offset;
        size_t len = segments[i].length;
        if (offset < fb_size && offset < fb_len &&
            len <= fb_size - offset && len <= fb_len - offset) {
            memcpy(&s_framebuffer[offset], &fb_data[offset], len);
            total_written += len;
        }
    }

    // If no segments, treat entire buffer as one segment
    if (segment_count == 0 && fb_len <= fb_size) {
        memcpy(s_framebuffer, fb_data, fb_len);
        total_written = fb_len;
    }

    // Initialize display if requested
    if (do_init) {
        bool init_ok = is_ssd1306
            ? display_init_ssd1306(bus, addr, width, height)
            : display_init_sh1106(bus, addr, width, height);
        if (!init_ok) {
            set_error(resp, "Failed to initialize display");
            return;
        }
    }

    // Write framebuffer
    bool write_ok = is_ssd1306
        ? display_write_fb_ssd1306(bus, addr, width, height, col_offset, page_offset, s_framebuffer, s_framebuffer_size)
        : display_write_fb_sh1106(bus, addr, width, height, col_offset, page_offset, s_framebuffer, s_framebuffer_size);

    if (!write_ok) {
        set_error(resp, "Failed to write framebuffer");
        return;
    }

    resp->status = RESPONSE_SUCCESS;
    resp->data.display.width = width;
    resp->data.display.height = height;
    resp->data.display.controller = is_ssd1306 ? "ssd1306" : "sh1106";
    resp->data.display.segments_count = segment_count;
    resp->data.display.bytes_written = total_written;
#else
    (void)cmd;
    set_error(resp, "Display not available in test mode");
#endif
}

static void handle_led_strip_configure(const worker_command_t *cmd, worker_response_t *resp) {
    uint8_t pin = cmd->payload.led_strip_configure.pin;
    uint16_t num_leds = cmd->payload.led_strip_configure.num_leds;
    if (!devicesdk_hal_led_strip_configure(pin, num_leds)) {
        set_error(resp, "Failed to configure addressable LED strip");
        return;
    }
    resp->status = RESPONSE_SUCCESS;
}

static void handle_led_strip_update(const worker_command_t *cmd, worker_response_t *resp) {
    const uint8_t *rgb = cmd->payload.led_strip_update.data;
    size_t len = cmd->payload.led_strip_update.data_len;
    if (len < 3 || len % 3 != 0 || len > (size_t)MAX_LED_STRIP_PIXELS * 3) {
        set_error(resp, "Invalid pixel payload");
        return;
    }
    if (!devicesdk_hal_led_strip_update(rgb, len / 3)) {
        set_error(resp, "LED strip update failed (configure it first)");
        return;
    }
    resp->status = RESPONSE_SUCCESS;
}

static void handle_reboot(const worker_command_t *cmd, worker_response_t *resp) {
    (void)cmd;
    resp->status = RESPONSE_SUCCESS;
    // Actual reboot happens after response is sent (handled by main task)
}
