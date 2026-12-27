#pragma once

// The Pico SDK that main.cpp and the network code need, on Linux. The Wi-Fi
// chip is two tap interfaces: tap-sta is the network of the house, tap-ap the
// one that the board opens. The flash is a file. There is no core 1.

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/types.h>

#include "lwip/netif.h"

typedef unsigned int uint;

// ------------------------------------------------------------------- flash
extern uint8_t* board_flash;

#define FLASH_SECTOR_SIZE 4096
#define FLASH_PAGE_SIZE 256
#define XIP_BASE (reinterpret_cast<uintptr_t>(board_flash))
#define PICO_OK 0
#define PICO_ERROR_TIMEOUT (-1)

void flash_range_erase(uint32_t offset, size_t size);
void flash_range_program(uint32_t offset, const uint8_t* data, size_t size);
int flash_safe_execute(void (*function)(void*), void* param, uint32_t timeout_ms);
inline bool flash_safe_execute_core_init() { return true; }

// -------------------------------------------------------------------- time
typedef uint64_t absolute_time_t;
absolute_time_t get_absolute_time();
inline uint32_t to_ms_since_boot(absolute_time_t t) { return (uint32_t)(t / 1000); }
inline uint64_t to_us_since_boot(absolute_time_t t) { return t; }
void sleep_ms(uint32_t ms);  // the network runs meanwhile, as on the board
inline void tight_loop_contents() {}
inline bool stdio_init_all() { return true; }
uint32_t get_rand_32();
uint64_t get_rand_64();

// ---------------------------------------------------------------- watchdog
struct watchdog_hw_t {
    uint32_t scratch[8];
};
extern watchdog_hw_t* watchdog_hw;
void watchdog_enable(uint32_t delay_ms, bool pause_on_debug);
void watchdog_update();  // fails the test when it comes too late
[[noreturn]] void watchdog_reboot(uint32_t pc, uint32_t sp, uint32_t delay_ms);
bool watchdog_caused_reboot();

// ------------------------------------------------------------------- cores
struct mutex_t {
    int unused;
};
typedef struct {
    size_t size, count;
    void* items;
} queue_t;
void queue_init(queue_t* queue, uint size, uint count);
bool queue_try_add(queue_t* queue, const void* item);
bool queue_try_remove(queue_t* queue, void* item);
inline void multicore_launch_core1_with_stack(void (*)(), uint32_t*, size_t) {}
#define __dmb() __sync_synchronize()

// ------------------------------------------------------------------- Wi-Fi
enum { CYW43_ITF_STA, CYW43_ITF_AP };
enum {
    CYW43_LINK_DOWN = 0,
    CYW43_LINK_JOIN = 1,
    CYW43_LINK_NOIP = 2,
    CYW43_LINK_UP = 3,
    CYW43_LINK_FAIL = -1,
    CYW43_LINK_NONET = -2,
    CYW43_LINK_BADAUTH = -3
};
#define CYW43_NONE_PM 0
#define CYW43_WL_GPIO_LED_PIN 0
#define CYW43_AUTH_OPEN 0
#define CYW43_AUTH_WPA2_AES_PSK 0x00400004

struct cyw43_t {
    struct netif netif[2];
};
extern cyw43_t cyw43_state;
struct cyw43_ev_scan_result_t {
    uint8_t ssid_len;
    uint8_t ssid[32];
};
struct cyw43_wifi_scan_options_t {
    int unused;
};

int cyw43_arch_init();
void cyw43_arch_poll();
inline void cyw43_arch_lwip_begin() {}
inline void cyw43_arch_lwip_end() {}
inline void cyw43_arch_lwip_check() {}
void cyw43_arch_enable_sta_mode();
void cyw43_arch_disable_sta_mode();
void cyw43_arch_enable_ap_mode(const char* ssid, const char* password, uint32_t auth);
void cyw43_arch_disable_ap_mode();
int cyw43_arch_wifi_connect_async(const char* ssid, const char* password, uint32_t auth);
int cyw43_tcpip_link_status(cyw43_t* self, int itf);
int cyw43_wifi_leave(cyw43_t* self, int itf);
int cyw43_wifi_scan(cyw43_t* self, cyw43_wifi_scan_options_t* options, void* env,
                    int (*result)(void*, const cyw43_ev_scan_result_t*));
inline bool cyw43_wifi_scan_active(cyw43_t*) { return false; }
void cyw43_wifi_ap_get_stas(cyw43_t* self, int* count, uint8_t* macs);
inline int cyw43_wifi_pm(cyw43_t*, uint32_t) { return 0; }
inline int cyw43_wifi_get_rssi(cyw43_t*, int32_t* rssi) { return *rssi = -50, 0; }
inline void cyw43_arch_gpio_put(uint, bool) {}
