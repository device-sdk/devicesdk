#include "offline_store.h"

#include "hardware/flash.h"
#include "hardware/sync.h"
#include "pico/flash.h"
#include "pico/stdlib.h"
#include "saved_config.h"

namespace {

constexpr uint32_t kAreaOffset =
    PICO_FLASH_SIZE_BYTES - SAVED_OFFLINE_READINGS * FLASH_SECTOR_SIZE - READING_LOG_SIZE;
constexpr uint32_t kConfigMagic = 0x44534F00u + OFFLINE_CONFIG_VERSION;
static_assert(READING_LOG_SECTOR_SIZE == FLASH_SECTOR_SIZE);

offline_state_t s_state;
offline_execute_t s_execute = nullptr;

char s_message[OFFLINE_MESSAGE_MAX];
volatile bool s_has_message = false;

struct page_t {
    uint32_t offset;
    alignas(4) uint8_t data[FLASH_PAGE_SIZE];
};

void program_page(void* param) {
    const page_t* page = static_cast<const page_t*>(param);
    flash_range_program(page->offset, page->data, FLASH_PAGE_SIZE);
}

void erase_sector(void* param) {
    flash_range_erase(*static_cast<const uint32_t*>(param), FLASH_SECTOR_SIZE);
}

bool area_read(uint32_t offset, void* data, size_t size) {
    memcpy(data, reinterpret_cast<const uint8_t*>(XIP_BASE + kAreaOffset + offset), size);
    return true;
}

// A page is written whole: 0xFF leaves a byte as it is.
bool area_write(uint32_t offset, const void* data, size_t size) {
    static page_t page;
    const uint8_t* bytes = static_cast<const uint8_t*>(data);
    while (size > 0) {
        uint32_t start = offset % FLASH_PAGE_SIZE;
        size_t count = MIN(size, FLASH_PAGE_SIZE - start);
        memset(page.data, 0xFF, sizeof(page.data));
        memcpy(page.data + start, bytes, count);
        page.offset = kAreaOffset + offset - start;
        if (flash_safe_execute(program_page, &page, 1000) != PICO_OK) return false;
        offset += count;
        bytes += count;
        size -= count;
    }
    return true;
}

bool area_erase(uint32_t offset) {
    uint32_t address = kAreaOffset + offset;
    return flash_safe_execute(erase_sector, &address, 1000) == PICO_OK;
}

const reading_log_io_t kLogIo = {area_read, area_write, area_erase};

bool read_sensor(const offline_reading_t* reading, bool again, float* value) {
    return offline_read_sensor(reading, again, s_execute, value);
}

void send_message(const char* json) {
    if (s_has_message) return;  // It is sent again after OFFLINE_ANSWER_S
    strcpy(s_message, json);
    __dmb();
    s_has_message = true;
}

bool save_config(const offline_config_t* config) {
    return saved_config_save(SAVED_OFFLINE_READINGS, kConfigMagic, config, sizeof(*config));
}

const offline_io_t kIo = {read_sensor, send_message, save_config};

uint32_t uptime_s() {
    return (uint32_t)(to_us_since_boot(get_absolute_time()) / 1000000);
}

// The log starts on Core 1, because it can write in the flash.
bool start_log() {
    if (s_state.log_works) return true;
    offline_config_t config = s_state.config;
    offline_init(&s_state, &config, &kLogIo, kConfigMagic ^ saved_config_owner());
    return s_state.log_works;
}

}  // namespace

void offline_store_init(offline_execute_t execute) {
    s_execute = execute;
    offline_config_t config;
    if (saved_config_load(SAVED_OFFLINE_READINGS, kConfigMagic, &config, sizeof(config)) &&
        config.count <= MAX_OFFLINE_READINGS) {
        s_state.config = config;
    }
}

bool offline_store_set(const offline_config_t* config) {
    if (config->count > 0 && !start_log()) return false;
    return offline_configure(&s_state, &kIo, config, uptime_s());
}

void offline_store_answered(uint32_t batch, uint32_t unix_s) {
    offline_answered(&s_state, &kIo, batch, unix_s, uptime_s());
}

void offline_store_run(bool connected) {
    if (s_state.config.count > 0) start_log();
    offline_run(&s_state, &kIo, connected, uptime_s());
}

uint32_t offline_store_count(void) {
    return s_state.config.count;
}

const char* offline_store_message(void) {
    if (!s_has_message) return nullptr;
    __dmb();
    return s_message;
}

void offline_store_message_done(void) {
    __dmb();
    s_has_message = false;
}
