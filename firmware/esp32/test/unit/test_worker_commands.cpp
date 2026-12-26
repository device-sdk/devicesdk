#include <gtest/gtest.h>
#include <cstring>
#include <string>

extern "C" {
#include "hal.h"
#include "command_queue.h"
#include "response_queue.h"
#include "worker_task.h"
#include "hal_mock.h"
}

class WorkerCommandTest : public ::testing::Test {
protected:
    void SetUp() override {
        hal_mock_reset();
        worker_task_init();
    }

    worker_command_t make_cmd(command_type_t type, const char *msg_id = "test-123") {
        worker_command_t cmd;
        memset(&cmd, 0, sizeof(cmd));
        cmd.type = type;
        cmd.sequence_id = 1;
        strncpy(cmd.message_id, msg_id, MAX_MESSAGE_ID_LEN - 1);
        return cmd;
    }
};

TEST_F(WorkerCommandTest, GpioSetHigh) {
    worker_command_t cmd = make_cmd(CMD_GPIO_SET);
    cmd.payload.gpio.pin = 5;
    cmd.payload.gpio.state = WORKER_GPIO_HIGH;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_EQ(resp.original_cmd, CMD_GPIO_SET);
    EXPECT_STREQ(resp.message_id, "test-123");
    EXPECT_EQ(resp.data.gpio.pin, 5);
    EXPECT_EQ(g_hal_mock.gpio_set_call_count, 1);
    EXPECT_EQ(g_hal_mock.gpio_set_calls[0].pin, 5);
    EXPECT_EQ(g_hal_mock.gpio_set_calls[0].state, 1);
}

TEST_F(WorkerCommandTest, GpioSetLow) {
    worker_command_t cmd = make_cmd(CMD_GPIO_SET);
    cmd.payload.gpio.pin = 2;
    cmd.payload.gpio.state = WORKER_GPIO_LOW;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_EQ(g_hal_mock.gpio_set_calls[0].state, 0);
}

TEST_F(WorkerCommandTest, GpioGetDigitalHigh) {
    g_hal_mock.gpio_digital_return = true;

    worker_command_t cmd = make_cmd(CMD_GPIO_GET_DIGITAL);
    cmd.payload.gpio.pin = 10;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_EQ(resp.original_cmd, CMD_GPIO_GET_DIGITAL);
    EXPECT_EQ(resp.data.gpio.pin, 10);
    EXPECT_TRUE(resp.data.gpio.digital_value);
    EXPECT_STREQ(resp.data.gpio.mode, "digital");
}

TEST_F(WorkerCommandTest, GpioGetAnalog) {
    g_hal_mock.gpio_analog_return = 2048;

    worker_command_t cmd = make_cmd(CMD_GPIO_GET_ANALOG);
    cmd.payload.gpio.pin = 34;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_EQ(resp.original_cmd, CMD_GPIO_GET_ANALOG);
    EXPECT_EQ(resp.data.gpio.pin, 34);
    EXPECT_EQ(resp.data.gpio.analog_value, 2048);
    EXPECT_STREQ(resp.data.gpio.mode, "analog");
}

TEST_F(WorkerCommandTest, GpioConfigureInput) {
    worker_command_t cmd = make_cmd(CMD_GPIO_CONFIGURE_INPUT);
    cmd.payload.input.config.pin = 15;
    cmd.payload.input.config.events = INPUT_LEVEL_EVENTS;
    cmd.payload.input.pull = WORKER_PULL_UP;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_EQ(resp.original_cmd, CMD_GPIO_CONFIGURE_INPUT);
    EXPECT_EQ(resp.data.gpio.pin, 15);
    EXPECT_EQ(g_hal_mock.gpio_configure_input_call_count, 1);
    EXPECT_EQ(g_hal_mock.gpio_configure_input_calls[0].pin, 15);
    EXPECT_EQ(g_hal_mock.gpio_configure_input_calls[0].pull, (int)GPIO_PULL_UP);
}

TEST_F(WorkerCommandTest, PwmSet) {
    worker_command_t cmd = make_cmd(CMD_PWM_SET);
    cmd.payload.pwm.pin = 18;
    cmd.payload.pwm.frequency = 1000;
    cmd.payload.pwm.duty_cycle = 0.5f;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_EQ(resp.original_cmd, CMD_PWM_SET);
    EXPECT_EQ(g_hal_mock.pwm_set_call_count, 1);
    EXPECT_EQ(g_hal_mock.pwm_set_calls[0].pin, 18);
    EXPECT_EQ(g_hal_mock.pwm_set_calls[0].frequency, 1000u);
    EXPECT_FLOAT_EQ(g_hal_mock.pwm_set_calls[0].duty_cycle, 0.5f);
}

TEST_F(WorkerCommandTest, PwmSetFailureIsReported) {
    g_hal_mock.pwm_set_return = false;
    worker_command_t cmd = make_cmd(CMD_PWM_SET);
    cmd.payload.pwm.pin = 18;
    cmd.payload.pwm.frequency = 0;  // rejected by the real HAL
    cmd.payload.pwm.duty_cycle = 0.5f;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_ERROR);
    EXPECT_NE(std::string(resp.error_msg).find("PWM"), std::string::npos);
}

TEST_F(WorkerCommandTest, GpioSetOnReservedPinIsReported) {
    g_hal_mock.gpio_reserved_pin = 16;
    worker_command_t cmd = make_cmd(CMD_GPIO_SET);
    cmd.payload.gpio.pin = 16;
    cmd.payload.gpio.state = WORKER_GPIO_HIGH;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_ERROR);
    EXPECT_EQ(g_hal_mock.gpio_set_call_count, 0);
}

TEST_F(WorkerCommandTest, OnboardLedPinIsNotReserved) {
    g_hal_mock.gpio_reserved_pin = DEVICESDK_PIN_ONBOARD_LED;
    worker_command_t cmd = make_cmd(CMD_GPIO_SET);
    cmd.payload.gpio.pin = DEVICESDK_PIN_ONBOARD_LED;
    cmd.payload.gpio.state = WORKER_GPIO_HIGH;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_EQ(g_hal_mock.gpio_set_call_count, 1);
}

TEST_F(WorkerCommandTest, GpioReadOnReservedPinIsReported) {
    g_hal_mock.gpio_reserved_pin = 17;
    worker_command_t cmd = make_cmd(CMD_GPIO_GET_DIGITAL);
    cmd.payload.gpio.pin = 17;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_ERROR);
}

TEST_F(WorkerCommandTest, OneWireAndDhtOnReservedPinAreReported) {
    g_hal_mock.gpio_reserved_pin = 16;

    worker_command_t search = make_cmd(CMD_ONEWIRE_SEARCH);
    search.payload.onewire_search.pin = 16;
    EXPECT_EQ(worker_execute_command(&search).status, RESPONSE_ERROR);
    EXPECT_EQ(g_hal_mock.onewire_search_call_count, 0);

    worker_command_t temp = make_cmd(CMD_ONEWIRE_READ_TEMP);
    temp.payload.onewire_read_temp.pin = 16;
    EXPECT_EQ(worker_execute_command(&temp).status, RESPONSE_ERROR);
    EXPECT_EQ(g_hal_mock.onewire_read_call_count, 0);

    worker_command_t dht = make_cmd(CMD_DHT_READ);
    dht.payload.dht_read.pin = 16;
    dht.payload.dht_read.model = DHT_MODEL_DHT22;
    EXPECT_EQ(worker_execute_command(&dht).status, RESPONSE_ERROR);
    EXPECT_EQ(g_hal_mock.dht_read_call_count, 0);
}

TEST_F(WorkerCommandTest, SpiOnReservedPinIsReported) {
    g_hal_mock.gpio_reserved_pin = 16;
    worker_command_t cmd = make_cmd(CMD_SPI_CONFIGURE);
    cmd.payload.spi_configure.bus = 0;
    cmd.payload.spi_configure.clk_pin = 4;
    cmd.payload.spi_configure.mosi_pin = 5;
    cmd.payload.spi_configure.miso_pin = 6;
    cmd.payload.spi_configure.cs_pin = 16;
    cmd.payload.spi_configure.frequency = 1000000;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_ERROR);
    EXPECT_NE(std::string(resp.error_msg).find("reserved"), std::string::npos);
}

TEST_F(WorkerCommandTest, SpiRepeatedPinIsReported) {
    g_hal_mock.gpio_reserved_pin = 0xff;
    worker_command_t cmd = make_cmd(CMD_SPI_CONFIGURE);
    cmd.payload.spi_configure.bus = 0;
    cmd.payload.spi_configure.clk_pin = 4;
    cmd.payload.spi_configure.mosi_pin = 5;
    cmd.payload.spi_configure.miso_pin = 6;
    cmd.payload.spi_configure.cs_pin = 5;  // same as MOSI
    cmd.payload.spi_configure.frequency = 1000000;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_ERROR);
    EXPECT_NE(std::string(resp.error_msg).find("same pin"), std::string::npos);
}

TEST_F(WorkerCommandTest, I2cConfigure) {
    worker_command_t cmd = make_cmd(CMD_I2C_CONFIGURE);
    cmd.payload.i2c_configure.bus = 0;
    cmd.payload.i2c_configure.sda_pin = 21;
    cmd.payload.i2c_configure.scl_pin = 22;
    cmd.payload.i2c_configure.frequency = 400000;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_EQ(resp.data.i2c_configure.bus, 0);
    EXPECT_EQ(resp.data.i2c_configure.sda_pin, 21);
    EXPECT_EQ(resp.data.i2c_configure.scl_pin, 22);
    EXPECT_EQ(resp.data.i2c_configure.frequency, 400000u);
}

TEST_F(WorkerCommandTest, I2cConfigureFailure) {
    g_hal_mock.i2c_configure_return = false;

    worker_command_t cmd = make_cmd(CMD_I2C_CONFIGURE);
    cmd.payload.i2c_configure.bus = 0;
    cmd.payload.i2c_configure.sda_pin = 21;
    cmd.payload.i2c_configure.scl_pin = 22;
    cmd.payload.i2c_configure.frequency = 100000;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_ERROR);
    EXPECT_STRNE(resp.error_msg, "");
}

TEST_F(WorkerCommandTest, I2cConfigureInvalidBus) {
    worker_command_t cmd = make_cmd(CMD_I2C_CONFIGURE);
    cmd.payload.i2c_configure.bus = 5;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_ERROR);
}

TEST_F(WorkerCommandTest, I2cScan) {
    g_hal_mock.i2c_scan_addresses[0] = 0x3C;
    g_hal_mock.i2c_scan_addresses[1] = 0x50;
    g_hal_mock.i2c_scan_address_count = 2;

    worker_command_t cmd = make_cmd(CMD_I2C_SCAN);
    cmd.payload.i2c_scan.bus = 0;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_EQ(resp.data.i2c_scan.bus, 0);
    EXPECT_EQ(resp.data.i2c_scan.count, 2);
    EXPECT_EQ(resp.data.i2c_scan.addresses[0], 0x3C);
    EXPECT_EQ(resp.data.i2c_scan.addresses[1], 0x50);
}

TEST_F(WorkerCommandTest, I2cScanInvalidBus) {
    worker_command_t cmd = make_cmd(CMD_I2C_SCAN);
    cmd.payload.i2c_scan.bus = 3;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_ERROR);
}

TEST_F(WorkerCommandTest, I2cWrite) {
    worker_command_t cmd = make_cmd(CMD_I2C_WRITE);
    cmd.payload.i2c_write.bus = 0;
    cmd.payload.i2c_write.address = 0x3C;
    cmd.payload.i2c_write.data[0] = 0xAE;
    cmd.payload.i2c_write.data_len = 1;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_EQ(g_hal_mock.i2c_write_call_count, 1);
    EXPECT_EQ(g_hal_mock.i2c_write_calls[0].address, 0x3C);
}

TEST_F(WorkerCommandTest, I2cWriteFailure) {
    g_hal_mock.i2c_write_return = false;

    worker_command_t cmd = make_cmd(CMD_I2C_WRITE);
    cmd.payload.i2c_write.bus = 0;
    cmd.payload.i2c_write.address = 0x3C;
    cmd.payload.i2c_write.data[0] = 0xAE;
    cmd.payload.i2c_write.data_len = 1;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_ERROR);
}

TEST_F(WorkerCommandTest, I2cRead) {
    g_hal_mock.i2c_read_data[0] = 0xAB;
    g_hal_mock.i2c_read_data[1] = 0xCD;
    g_hal_mock.i2c_read_data_len = 2;
    g_hal_mock.i2c_read_return = 2;

    worker_command_t cmd = make_cmd(CMD_I2C_READ);
    cmd.payload.i2c_read.bus = 0;
    cmd.payload.i2c_read.address = 0x50;
    cmd.payload.i2c_read.length = 2;
    cmd.payload.i2c_read.reg = 0x10;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_EQ(resp.data.i2c_read.bus, 0);
    EXPECT_EQ(resp.data.i2c_read.address, 0x50);
    EXPECT_EQ(resp.data.i2c_read.data_len, 2u);
    EXPECT_EQ(resp.data.i2c_read.data[0], 0xAB);
    EXPECT_EQ(resp.data.i2c_read.data[1], 0xCD);
}

TEST_F(WorkerCommandTest, I2cReadFailure) {
    g_hal_mock.i2c_read_return = -1;

    worker_command_t cmd = make_cmd(CMD_I2C_READ);
    cmd.payload.i2c_read.bus = 0;
    cmd.payload.i2c_read.address = 0x50;
    cmd.payload.i2c_read.length = 2;
    cmd.payload.i2c_read.reg = -1;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_ERROR);
}

TEST_F(WorkerCommandTest, I2cReadTooLarge) {
    worker_command_t cmd = make_cmd(CMD_I2C_READ);
    cmd.payload.i2c_read.bus = 0;
    cmd.payload.i2c_read.address = 0x50;
    cmd.payload.i2c_read.length = MAX_I2C_READ_DATA + 1;
    cmd.payload.i2c_read.reg = -1;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_ERROR);
}

TEST_F(WorkerCommandTest, Reboot) {
    worker_command_t cmd = make_cmd(CMD_REBOOT);

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_EQ(resp.original_cmd, CMD_REBOOT);
    EXPECT_STREQ(resp.message_id, "test-123");
}

TEST_F(WorkerCommandTest, MessageIdPreserved) {
    worker_command_t cmd = make_cmd(CMD_GPIO_SET, "unique-msg-id-456");
    cmd.payload.gpio.pin = 1;
    cmd.payload.gpio.state = WORKER_GPIO_LOW;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_STREQ(resp.message_id, "unique-msg-id-456");
}

TEST_F(WorkerCommandTest, SequenceIdPreserved) {
    worker_command_t cmd = make_cmd(CMD_GPIO_SET);
    cmd.sequence_id = 42;
    cmd.payload.gpio.pin = 1;
    cmd.payload.gpio.state = WORKER_GPIO_LOW;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.sequence_id, 42u);
}

// ==================== ONEWIRE / DHT DISPATCH ====================

TEST_F(WorkerCommandTest, OnewireSearchReturnsEveryRom) {
    g_hal_mock.onewire_search_return = 2;
    const uint8_t rom_a[8] = {0x28, 0xFF, 0x64, 0x1E, 0x8D, 0x3C, 0x4A, 0x61};
    const uint8_t rom_b[8] = {0x28, 0xAA, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66};
    memcpy(g_hal_mock.onewire_search_roms[0], rom_a, 8);
    memcpy(g_hal_mock.onewire_search_roms[1], rom_b, 8);

    worker_command_t cmd = make_cmd(CMD_ONEWIRE_SEARCH);
    cmd.payload.onewire_search.pin = 4;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_EQ(resp.data.onewire_search.pin, 4);
    ASSERT_EQ(resp.data.onewire_search.count, 2);
    EXPECT_EQ(memcmp(resp.data.onewire_search.roms[1], rom_b, 8), 0);
    EXPECT_EQ(g_hal_mock.onewire_search_call_count, 1);
}

TEST_F(WorkerCommandTest, OnewireSearchBusErrorIsReported) {
    g_hal_mock.onewire_search_return = -1;

    worker_command_t cmd = make_cmd(CMD_ONEWIRE_SEARCH);
    cmd.payload.onewire_search.pin = 4;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_ERROR);
    EXPECT_NE(strstr(resp.error_msg, "open"), nullptr);
}

TEST_F(WorkerCommandTest, OnewireReadTempWithoutRomPassesNull) {
    g_hal_mock.onewire_read_celsius = 22.75f;

    worker_command_t cmd = make_cmd(CMD_ONEWIRE_READ_TEMP);
    cmd.payload.onewire_read_temp.pin = 4;
    cmd.payload.onewire_read_temp.has_rom = false;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_FLOAT_EQ(resp.data.onewire_temp.celsius, 22.75f);
    EXPECT_FALSE(resp.data.onewire_temp.has_rom);
    ASSERT_EQ(g_hal_mock.onewire_read_call_count, 1);
    EXPECT_FALSE(g_hal_mock.onewire_read_calls[0].has_rom);
}

TEST_F(WorkerCommandTest, OnewireReadTempEchoesTheAddressedRom) {
    const uint8_t rom[8] = {0x28, 0xFF, 0x64, 0x1E, 0x8D, 0x3C, 0x4A, 0x61};

    worker_command_t cmd = make_cmd(CMD_ONEWIRE_READ_TEMP);
    cmd.payload.onewire_read_temp.pin = 4;
    cmd.payload.onewire_read_temp.has_rom = true;
    memcpy(cmd.payload.onewire_read_temp.rom, rom, 8);

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_TRUE(resp.data.onewire_temp.has_rom);
    EXPECT_EQ(memcmp(resp.data.onewire_temp.rom, rom, 8), 0);
    ASSERT_EQ(g_hal_mock.onewire_read_call_count, 1);
    EXPECT_TRUE(g_hal_mock.onewire_read_calls[0].has_rom);
    EXPECT_EQ(memcmp(g_hal_mock.onewire_read_calls[0].rom, rom, 8), 0);
}

TEST_F(WorkerCommandTest, OnewireReadTempCrcFailureIsReported) {
    g_hal_mock.onewire_read_return = false;

    worker_command_t cmd = make_cmd(CMD_ONEWIRE_READ_TEMP);
    cmd.payload.onewire_read_temp.pin = 4;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_ERROR);
    EXPECT_NE(strstr(resp.error_msg, "CRC"), nullptr);
}

TEST_F(WorkerCommandTest, DhtReadReturnsBothMeasurements) {
    g_hal_mock.dht_celsius = 19.4f;
    g_hal_mock.dht_humidity_pct = 51.2f;

    worker_command_t cmd = make_cmd(CMD_DHT_READ);
    cmd.payload.dht_read.pin = 15;
    cmd.payload.dht_read.model = DHT_MODEL_DHT22;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_EQ(resp.data.dht.pin, 15);
    EXPECT_FLOAT_EQ(resp.data.dht.celsius, 19.4f);
    EXPECT_FLOAT_EQ(resp.data.dht.humidity_pct, 51.2f);
    ASSERT_EQ(g_hal_mock.dht_read_call_count, 1);
    EXPECT_EQ(g_hal_mock.dht_read_calls[0].model, DHT_MODEL_DHT22);
}

TEST_F(WorkerCommandTest, DeepSleepIsLeftToTheConnectionTask) {
    worker_command_t cmd = make_cmd(CMD_DEEP_SLEEP);
    cmd.payload.deep_sleep_seconds = 600;
    worker_response_t resp = worker_execute_command(&cmd);
    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_EQ(resp.data.deep_sleep_seconds, 600u);
}

TEST_F(WorkerCommandTest, CountersReturnTheirCountOrTheReason) {
    worker_command_t configure = make_cmd(CMD_COUNTER_CONFIGURE);
    configure.payload.counter_configure.pin = 4;
    EXPECT_EQ(worker_execute_command(&configure).status, RESPONSE_SUCCESS);
    EXPECT_EQ(g_hal_mock.counter_config.pin, 4);
    g_hal_mock.counter_error = "Too many counters";
    EXPECT_STREQ(worker_execute_command(&configure).error_msg, "Too many counters");
    configure.payload.counter_configure.pin = 16;
    g_hal_mock.gpio_reserved_pin = 16;
    EXPECT_STREQ(worker_execute_command(&configure).error_msg, "GPIO pin is reserved (flash/console)");
    EXPECT_EQ(g_hal_mock.counter_configure_call_count, 2);

    worker_command_t read = make_cmd(CMD_COUNTER_READ);
    read.payload.counter_read.pin = 4;
    read.payload.counter_read.reset = true;
    EXPECT_EQ(worker_execute_command(&read).status, RESPONSE_ERROR);
    g_hal_mock.counter_read_return = true;
    g_hal_mock.counter_count = -12;
    g_hal_mock.counter_elapsed_ms = 1500;
    worker_response_t resp = worker_execute_command(&read);
    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_EQ(resp.data.counter.pin, 4);
    EXPECT_EQ(resp.data.counter.count, -12);
    EXPECT_EQ(resp.data.counter.elapsed_ms, 1500u);
    EXPECT_TRUE(g_hal_mock.counter_reset);
}

TEST_F(WorkerCommandTest, DhtReadFailureMentionsTheRateLimit) {
    g_hal_mock.dht_read_return = DHT_READ_RATE_LIMITED;

    worker_command_t cmd = make_cmd(CMD_DHT_READ);
    cmd.payload.dht_read.pin = 15;
    cmd.payload.dht_read.model = DHT_MODEL_DHT11;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_ERROR);
    EXPECT_NE(strstr(resp.error_msg, "2s"), nullptr);
}

TEST_F(WorkerCommandTest, DhtReadFailureMentionsTimeoutOrChecksum) {
    g_hal_mock.dht_read_return = DHT_READ_FAILED;

    worker_command_t cmd = make_cmd(CMD_DHT_READ);
    cmd.payload.dht_read.pin = 15;
    cmd.payload.dht_read.model = DHT_MODEL_DHT22;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_ERROR);
    EXPECT_NE(strstr(resp.error_msg, "checksum"), nullptr);
}

// The server contract (packages/core/src/responses.ts) requires the bus/port
// in SPI and UART read results, so the worker response must carry them through
// from the HAL.
TEST_F(WorkerCommandTest, SpiTransferResponseCarriesBus) {
    worker_command_t cmd = make_cmd(CMD_SPI_TRANSFER);
    cmd.payload.spi_data.bus = 1;
    cmd.payload.spi_data.data[0] = 0x5A;
    cmd.payload.spi_data.data_len = 1;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_EQ(resp.data.spi.bus, 1);
}

TEST_F(WorkerCommandTest, SpiReadResponseCarriesBus) {
    worker_command_t cmd = make_cmd(CMD_SPI_READ);
    cmd.payload.spi_read.bus = 1;
    cmd.payload.spi_read.length = 4;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_EQ(resp.data.spi.bus, 1);
}

TEST_F(WorkerCommandTest, UartReadResponseCarriesPort) {
    worker_command_t cmd = make_cmd(CMD_UART_READ);
    cmd.payload.uart_read.port = 1;
    cmd.payload.uart_read.bytes_to_read = 4;
    cmd.payload.uart_read.timeout_ms = 100;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_EQ(resp.data.uart_read.port, 1);
}

TEST_F(WorkerCommandTest, LedStripConfigure) {
    worker_command_t cmd = make_cmd(CMD_LED_STRIP_CONFIGURE);
    cmd.payload.led_strip_configure.pin = 8;
    cmd.payload.led_strip_configure.num_leds = 16;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_EQ(resp.original_cmd, CMD_LED_STRIP_CONFIGURE);
    EXPECT_EQ(g_hal_mock.led_strip_configure_call_count, 1);
    EXPECT_EQ(g_hal_mock.led_strip_configure_calls[0].pin, 8);
    EXPECT_EQ(g_hal_mock.led_strip_configure_calls[0].num_leds, 16);
}

TEST_F(WorkerCommandTest, LedStripConfigureFailure) {
    g_hal_mock.led_strip_configure_return = false;

    worker_command_t cmd = make_cmd(CMD_LED_STRIP_CONFIGURE);
    cmd.payload.led_strip_configure.pin = 8;
    cmd.payload.led_strip_configure.num_leds = 1;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_ERROR);
    EXPECT_STRNE(resp.error_msg, "");
}

TEST_F(WorkerCommandTest, LedStripUpdate) {
    worker_command_t cmd = make_cmd(CMD_LED_STRIP_UPDATE);
    cmd.payload.led_strip_update.data[0] = 1;
    cmd.payload.led_strip_update.data[1] = 2;
    cmd.payload.led_strip_update.data[2] = 3;
    cmd.payload.led_strip_update.data[3] = 4;
    cmd.payload.led_strip_update.data[4] = 5;
    cmd.payload.led_strip_update.data[5] = 6;
    cmd.payload.led_strip_update.data_len = 6;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_SUCCESS);
    EXPECT_EQ(resp.original_cmd, CMD_LED_STRIP_UPDATE);
    EXPECT_EQ(g_hal_mock.led_strip_update_call_count, 1);
    EXPECT_EQ(g_hal_mock.led_strip_update_calls[0].num_pixels, 2u);
    ASSERT_EQ(g_hal_mock.led_strip_update_calls[0].data_len, 6u);
    EXPECT_EQ(g_hal_mock.led_strip_update_calls[0].data[0], 1);
    EXPECT_EQ(g_hal_mock.led_strip_update_calls[0].data[5], 6);
}

TEST_F(WorkerCommandTest, LedStripUpdateFailure) {
    g_hal_mock.led_strip_update_return = false;

    worker_command_t cmd = make_cmd(CMD_LED_STRIP_UPDATE);
    cmd.payload.led_strip_update.data[0] = 1;
    cmd.payload.led_strip_update.data[1] = 2;
    cmd.payload.led_strip_update.data[2] = 3;
    cmd.payload.led_strip_update.data_len = 3;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_ERROR);
    EXPECT_STRNE(resp.error_msg, "");
}

TEST_F(WorkerCommandTest, LedStripUpdateRejectsMalformedPayload) {
    worker_command_t cmd = make_cmd(CMD_LED_STRIP_UPDATE);
    cmd.payload.led_strip_update.data_len = 4;  // not a multiple of 3

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_ERROR);
    EXPECT_EQ(g_hal_mock.led_strip_update_call_count, 0);
}

TEST_F(WorkerCommandTest, LedStripUpdateRejectsTooManyPixels) {
    worker_command_t cmd = make_cmd(CMD_LED_STRIP_UPDATE);
    cmd.payload.led_strip_update.data_len = ((size_t)MAX_LED_STRIP_PIXELS + 1) * 3;

    worker_response_t resp = worker_execute_command(&cmd);

    EXPECT_EQ(resp.status, RESPONSE_ERROR);
    EXPECT_EQ(g_hal_mock.led_strip_update_call_count, 0);
}

TEST_F(WorkerCommandTest, ConfigureFailsafeDrivesNothingYet) {
    worker_command_t cmd = make_cmd(CMD_FAILSAFE_CONFIGURE);
    cmd.payload.failsafe.timeout_ms = 30000;
    cmd.payload.failsafe.count = 1;
    cmd.payload.failsafe.outputs[0].pin = 5;
    EXPECT_EQ(worker_execute_command(&cmd).status, RESPONSE_SUCCESS);
    // Nothing is driven until the server is gone for too long.
    EXPECT_EQ(g_hal_mock.gpio_set_call_count, 0);
}
