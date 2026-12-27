#include "board.h"

#include <fcntl.h>
#include <poll.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>

#include <string>

#include "boot_state_flash.h"
#include "lwip/dhcp.h"
#include "lwip/dns.h"
#include "lwip/etharp.h"
#include "lwip/init.h"
#include "lwip/sys.h"
#include "lwip/timeouts.h"
#include "flash_map.h"
#include "hal.h"
#include "image_offsets.h"
#include "multicore/core1_worker.h"
#include "multicore/input_watch.h"
#include "multicore/offline_store.h"
#include "multicore/rule_engine.h"
#include "multicore/shared_buffers.h"
#include "multicore/uart_listen.h"
#include "netif/ethernet.h"
#include "settings_flash.h"
extern "C" {
#include "netif/tapif.h"
#include "mbedtls/entropy.h"
}

// The arrays of image_settings.cpp, here without `const`.
char image_ssid[33], image_password[64], image_token[33], image_host[33], image_project_id[33],
    image_device_id[33], image_transport[33], image_unpatched[24], image_ca0[2048],
    image_ca1[2048], image_keys[256];

int firmware_main();

uint8_t* board_flash;
cyw43_t cyw43_state;
static watchdog_hw_t s_watchdog;
watchdog_hw_t* watchdog_hw = &s_watchdog;

namespace {

uint64_t s_watchdog_fed;
bool s_sta_up, s_joined, s_ap_up;
int s_join_result = CYW43_LINK_DOWN;
uint64_t s_time_scale = 1;

[[noreturn]] void fail(const char* text) {
    printf("[Board] FAIL: %s\n", text);
    exit(1);
}

// "NAME PASSWORD" lines: the networks in range. Read again on every use.
std::string wifi_password(const char* wanted) {
    FILE* file = fopen(getenv("BOARD_NETWORKS"), "r");
    char name[33], password[64];
    std::string found = "-";
    while (file && fscanf(file, "%32s %63s", name, password) == 2) {
        if (strcmp(name, wanted) == 0) found = password;
    }
    if (file) fclose(file);
    return found;
}

void poll_interface(netif* interface) {
    // struct tapif starts with the file descriptor
    pollfd fd = {*static_cast<int*>(interface->state), POLLIN, 0};
    for (int i = 0; i < 32 && poll(&fd, 1, 0) > 0; i++) tapif_poll(interface);
}

void add_interface(netif* interface, const char* tap, const ip4_addr_t* ip) {
    static bool added[2];
    const int index = interface == &cyw43_state.netif[CYW43_ITF_AP];
    ip4_addr_t mask, none = {};
    IP4_ADDR(&mask, 255, 255, 255, 0);
    if (!added[index]) {
        setenv("PRECONFIGURED_TAPIF", tap, 1);
        netif_add(interface, ip, &mask, &none, nullptr, tapif_init, ethernet_input);
        interface->hwaddr[5] = (uint8_t)index;
        added[index] = true;
    } else {
        // Only the queue of the tap stays: its packets are from before.
        char packet[1600];
        pollfd fd = {*static_cast<int*>(interface->state), POLLIN, 0};
        while (poll(&fd, 1, 0) > 0 && read(fd.fd, packet, sizeof(packet)) > 0) {}
    }
    netif_set_addr(interface, ip, &mask, &none);
    netif_set_default(interface);
    netif_set_up(interface);
}

}  // namespace

// ------------------------------------------------------------------- flash

void flash_range_erase(uint32_t offset, size_t size) {
    if (offset % FLASH_SECTOR_SIZE || size % FLASH_SECTOR_SIZE) fail("erase alignment");
    if (offset >= SLOT_OFFSET(DEVICESDK_SLOT) && offset < SLOT_OFFSET(DEVICESDK_SLOT) + SLOT_SIZE) {
        fail("erase of the running application");
    }
    memset(board_flash + offset, 0xFF, size);
}
void flash_range_program(uint32_t offset, const uint8_t* data, size_t size) {
    if (offset % FLASH_PAGE_SIZE || size % FLASH_PAGE_SIZE) fail("program alignment");
    if (data >= board_flash && data < board_flash + PICO_FLASH_SIZE_BYTES) fail("program from flash");
    for (size_t i = 0; i < size; i++) board_flash[offset + i] &= data[i];
}
int flash_safe_execute(void (*function)(void*), void* param, uint32_t) {
    function(param);
    return PICO_OK;
}

// ----------------------------------------------------------- time, watchdog

absolute_time_t get_absolute_time() {
    static uint64_t start;
    timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    const uint64_t now = t.tv_sec * 1000000ull + t.tv_nsec / 1000;
    if (!start) start = now;
    return (now - start) * s_time_scale;
}
void sleep_ms(uint32_t ms) {
    for (uint32_t i = 0; i < ms; i++) {
        cyw43_arch_poll();
        usleep(1000 / s_time_scale);
    }
}
uint64_t get_rand_64() {
    uint64_t value;
    if (getentropy(&value, sizeof(value)) != 0) abort();
    return value;
}
uint32_t get_rand_32() { return (uint32_t)get_rand_64(); }
extern "C" int mbedtls_hardware_poll(void*, unsigned char* out, size_t size, size_t* written) {
    *written = size;
    return getentropy(out, size);
}
extern "C" unsigned int lwip_port_rand(void) { return get_rand_32(); }
extern "C" sys_prot_t sys_arch_protect(void) { return 0; }
extern "C" void sys_arch_unprotect(sys_prot_t) {}
extern "C" unsigned int sys_now(void) { return to_ms_since_boot(get_absolute_time()); }

void watchdog_enable(uint32_t, bool) { s_watchdog_fed = get_absolute_time(); }
void watchdog_update() {
    if (get_absolute_time() - s_watchdog_fed > 8000000 * s_time_scale) fail("watchdog");
    s_watchdog_fed = get_absolute_time();
}
void watchdog_reboot(uint32_t, uint32_t, uint32_t) {
    printf("[Board] restart\n");
    exit(42);
}
bool watchdog_caused_reboot() { return false; }

// ------------------------------------------------------------------ core 1

void queue_init(queue_t* queue, uint size, uint count) {
    queue->size = size;
    queue->count = 0;
    queue->items = malloc(size * count);
}
bool queue_try_add(queue_t*, const void*) { return true; }
bool queue_try_remove(queue_t*, void*) { return false; }

void core1_entry() {}
void core1_worker_init() {}
void core1_worker_start() {}
void core1_set_connected(bool) {}
bool core1_take_failsafe_applied() { return false; }
void rule_engine_init() {}
bool rule_engine_uses_led() { return true; }  // no blinking, it is slow
uint32_t rule_engine_count() { return 0; }
void input_watch_start() {}
void uart_listen_init() {}
bool uart_listen_take(uart_message_t*) { return false; }
void offline_store_answered(uint32_t, uint32_t) {}
uint32_t offline_store_count() { return 0; }
const char* offline_store_message() { return nullptr; }
void offline_store_message_done() {}
void shared_buffers_init() {}
bool shared_display_buffer_write(const uint8_t*, size_t, const display_segment_t*, size_t) { return true; }
bool shared_ws2812_buffer_write(const uint8_t*, size_t) { return true; }

bool hal_i2c_write(uint8_t, uint8_t, const uint8_t*, size_t) { return false; }
int hal_onewire_search(uint8_t, uint8_t (*)[8], int) { return 0; }
bool hal_onewire_read_temp(uint8_t, const uint8_t*, float*) { return false; }
dht_read_status_t hal_dht_read(uint8_t, uint8_t, float*, float*) { return {}; }
bool hal_counter_configure(const pulse_counter_config_t*, const char**) { return false; }
bool hal_counter_read(uint8_t, bool, int32_t*, uint32_t*) { return false; }

// ------------------------------------------------------------------- Wi-Fi

int cyw43_arch_init() {
    lwip_init();
    return 0;
}
void cyw43_arch_poll() {
    if (s_joined) poll_interface(&cyw43_state.netif[CYW43_ITF_STA]);
    if (s_ap_up) poll_interface(&cyw43_state.netif[CYW43_ITF_AP]);
    sys_check_timeouts();
}
void cyw43_arch_enable_sta_mode() { s_sta_up = true; }
void cyw43_arch_disable_sta_mode() {
    cyw43_wifi_leave(&cyw43_state, CYW43_ITF_STA);
    s_sta_up = false;
}
int cyw43_wifi_leave(cyw43_t* self, int itf) {
    if (s_joined) netif_set_down(&self->netif[itf]);
    s_joined = false;
    s_join_result = CYW43_LINK_DOWN;
    return 0;
}
int cyw43_arch_wifi_connect_async(const char* ssid, const char* password, uint32_t) {
    if (!s_sta_up || s_ap_up) fail("join in the wrong mode");
    cyw43_wifi_leave(&cyw43_state, CYW43_ITF_STA);
    const std::string wanted = wifi_password(ssid);
    if (wanted == "-") {
        s_join_result = CYW43_LINK_NONET;
    } else if (!password || wanted != password) {
        s_join_result = CYW43_LINK_BADAUTH;
    } else {
        ip4_addr_t ip;
        IP4_ADDR(&ip, 10, 9, 0, 2);
        add_interface(&cyw43_state.netif[CYW43_ITF_STA], "tap-sta", &ip);
        s_joined = true;
        s_join_result = CYW43_LINK_UP;
    }
    return 0;
}
int cyw43_tcpip_link_status(cyw43_t*, int) {
    // BOARD_NETWORKS without the network: the router is off.
    static uint64_t checked;
    if (s_joined && get_absolute_time() - checked > 1000000) {
        checked = get_absolute_time();
        if (wifi_password(g_settings->ssid) == "-") {
            cyw43_wifi_leave(&cyw43_state, CYW43_ITF_STA);
        }
    }
    return s_join_result;
}
int cyw43_wifi_scan(cyw43_t*, cyw43_wifi_scan_options_t*, void* env,
                    int (*result)(void*, const cyw43_ev_scan_result_t*)) {
    if (!s_sta_up) fail("scan without the station");
    for (const char* name : {"home", "<b>&\"'", "home", "neighbour"}) {
        cyw43_ev_scan_result_t found = {};
        found.ssid_len = (uint8_t)strlen(name);
        memcpy(found.ssid, name, found.ssid_len);
        result(env, &found);
    }
    return 0;
}
void cyw43_arch_enable_ap_mode(const char* ssid, const char* password, uint32_t) {
    printf("[Board] access point %s %s\n", ssid, password);
    ip4_addr_t ip;
    IP4_ADDR(&ip, 192, 168, 4, 1);
    add_interface(&cyw43_state.netif[CYW43_ITF_AP], "tap-ap", &ip);
    s_ap_up = true;
}
void cyw43_arch_disable_ap_mode() {
    printf("[Board] access point off\n");
    netif_set_down(&cyw43_state.netif[CYW43_ITF_AP]);
    s_ap_up = false;
}
void cyw43_wifi_ap_get_stas(cyw43_t*, int* count, uint8_t*) {
    *count = access(getenv("BOARD_PHONE"), F_OK) == 0;
}

// -------------------------------------------------------------------- main

static void map_flash(const char* path) {
    const int fd = open(path, O_RDWR);
    if (fd < 0) fail("no flash file");
    board_flash = static_cast<uint8_t*>(
        mmap(nullptr, PICO_FLASH_SIZE_BYTES, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0));
    if (board_flash == MAP_FAILED) fail("mmap");
}

int main(int argc, char** argv) {
    setvbuf(stdout, nullptr, _IOLBF, 0);
    if (argc < 2) fail("usage: board FLASH [--choose]");
    map_flash(argv[1]);
    if (argc > 2) {  // The bootloader: prints the slot to start.
        const boot_choice_t choice = boot_state_choose(&boot_state_flash);
        printf("%d\n", choice.slot);
        return 0;
    }
    if (getenv("BOARD_TIME_SCALE")) s_time_scale = strtoull(getenv("BOARD_TIME_SCALE"), nullptr, 10);
    // The values that the server wrote in the image of the running slot.
#define READ_IMAGE(name) \
    memcpy(name, board_flash + SLOT_OFFSET(DEVICESDK_SLOT) + OFFSETS[DEVICESDK_SLOT].name, sizeof(name))
    READ_IMAGE(image_ssid);
    READ_IMAGE(image_password);
    READ_IMAGE(image_token);
    READ_IMAGE(image_host);
    READ_IMAGE(image_project_id);
    READ_IMAGE(image_device_id);
    READ_IMAGE(image_transport);
    READ_IMAGE(image_unpatched);
    READ_IMAGE(image_ca0);
    READ_IMAGE(image_ca1);
    READ_IMAGE(image_keys);
    return firmware_main();
}
