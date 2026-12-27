#include "offline_store.h"

static offline_state_t s_state;

uint32_t offline_store_count(void) {
    return s_state.config.count;
}

#ifdef UNIT_TEST

bool offline_store_set(const offline_config_t *config) {
    s_state.config = *config;
    return true;
}

void offline_store_answered(uint32_t batch, uint32_t unix_s) {
    (void)batch;
    (void)unix_s;
}

#else

#include "esp_flash.h"
#include "esp_log.h"
#include "esp_partition.h"
#include "esp_timer.h"
#include "nvs.h"
#include "offline_sources.h"
#include "worker_task.h"
#include "ws_link.h"

static const char *TAG = "Offline";
#define NVS_NAMESPACE "offline"
#define NVS_KEY "v1"
_Static_assert(OFFLINE_CONFIG_VERSION == 1, "rename NVS_KEY with the version");

// Every partition table leaves this space free before the first app slot. It
// is not in the table because an update over the network cannot change it.
#define LOG_ADDRESS 0x14000
_Static_assert(LOG_ADDRESS + READING_LOG_SIZE == 0x20000, "the log must end at the first app slot");
#define LOG_MAGIC (0x4C444F00u + OFFLINE_CONFIG_VERSION)

static const esp_partition_t *s_area = NULL;

static bool area_read(uint32_t offset, void *data, size_t size) {
    return esp_partition_read(s_area, offset, data, size) == ESP_OK;
}

static bool area_write(uint32_t offset, const void *data, size_t size) {
    return esp_partition_write(s_area, offset, data, size) == ESP_OK;
}

static bool area_erase(uint32_t offset) {
    return esp_partition_erase_range(s_area, offset, READING_LOG_SECTOR_SIZE) == ESP_OK;
}

static const reading_log_io_t s_log_io = {area_read, area_write, area_erase};

static bool read_sensor(const offline_reading_t *reading, bool again, float *value) {
    bool ok = offline_read_sensor(reading, again, worker_execute_command, value);
    if (!ok) ESP_LOGW(TAG, "Cannot read %s", reading->entity_id);
    return ok;
}

static bool save_config(const offline_config_t *config) {
    nvs_handle_t handle;
    if (nvs_open(NVS_NAMESPACE, NVS_READWRITE, &handle) != ESP_OK) return false;
    bool ok = nvs_set_blob(handle, NVS_KEY, config, sizeof(*config)) == ESP_OK &&
              nvs_commit(handle) == ESP_OK;
    nvs_close(handle);
    return ok;
}

static const offline_io_t s_io = {read_sensor, ws_link_send, save_config};

static uint32_t uptime_s(void) {
    return (uint32_t)(esp_timer_get_time() / 1000000);
}

// Only for boards that use it: the others keep their flash as it is.
static bool start_log(const offline_config_t *config) {
    if (s_state.log_works) return true;
    if (!s_area) {
        esp_err_t err = esp_partition_register_external(esp_flash_default_chip, LOG_ADDRESS, READING_LOG_SIZE,
                                                        "readings", ESP_PARTITION_TYPE_DATA,
                                                        ESP_PARTITION_SUBTYPE_DATA_UNDEFINED, &s_area);
        if (err != ESP_OK) {
            ESP_LOGE(TAG, "No room for the readings: %s", esp_err_to_name(err));
            return false;
        }
    }
    offline_init(&s_state, config, &s_log_io, LOG_MAGIC);
    if (s_state.log.waiting) ESP_LOGI(TAG, "%u readings to send", (unsigned)s_state.log.waiting);
    return s_state.log_works;
}

void offline_store_init(void) {
    nvs_handle_t handle;
    if (nvs_open(NVS_NAMESPACE, NVS_READONLY, &handle) != ESP_OK) return;
    offline_config_t config;
    size_t size = sizeof(config);
    bool ok = nvs_get_blob(handle, NVS_KEY, &config, &size) == ESP_OK && size == sizeof(config) &&
              config.count > 0 && config.count <= MAX_OFFLINE_READINGS;
    nvs_close(handle);
    if (ok) start_log(&config);
}

bool offline_store_set(const offline_config_t *config) {
    if (config->count > 0 && !start_log(NULL)) return false;
    return offline_configure(&s_state, &s_io, config, uptime_s());
}

void offline_store_answered(uint32_t batch, uint32_t unix_s) {
    offline_answered(&s_state, &s_io, batch, unix_s, uptime_s());
}

void offline_store_run(bool connected) {
    offline_run(&s_state, &s_io, connected, uptime_s());
}

#endif
