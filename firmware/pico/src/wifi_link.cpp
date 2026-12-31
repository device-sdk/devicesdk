#include "wifi_link.h"

#include <stdio.h>
#include <string.h>

#include "../../common/portal_form.h"
#include "backoff.h"
#include "lwip/ip4_addr.h"
#include "lwip/netif.h"
#include "pico/cyw43_arch.h"
#include "pico/rand.h"
#include "pico/stdlib.h"
#include "portal/portal_server.h"
#include "settings_flash.h"

namespace {

constexpr uint32_t kSetupAfterMs = 60000;
// A router that restarts or updates itself comes back within a few minutes.
constexpr uint32_t kSetupAfterLossMs = 5 * 60000;
constexpr uint32_t kSetupIdleMs = 5 * 60000;
constexpr uint32_t kAttemptMs = 30000;  // a join and its DHCP
constexpr uint32_t kScanMs = 10000;
constexpr uint32_t kRestartAfterMs = 2000;  // the page has to reach the phone
constexpr size_t kMaxNetworks = 12;

enum class State : uint8_t { Off, Waiting, Joining, Up, Scanning, Setup, Saved };

State s_state = State::Off;
uint32_t s_since = 0;        // start of the state
uint32_t s_wait_ms = 0;      // Waiting
uint32_t s_search_start = 0;  // when the board started to look for the known Wi-Fi
uint32_t s_attempts = 0;
uint32_t s_last_client = 0;  // Setup
bool s_setup_allowed = false;
bool s_was_up = false;  // since the board started or the setup last opened
portal_failure_t s_failure = PORTAL_NO_FAILURE;

char s_hostname[33];
char s_networks[kMaxNetworks][33];
volatile size_t s_network_count = 0;
portal_server_config_t s_portal;

uint32_t now_ms() {
    return to_ms_since_boot(get_absolute_time());
}

void enter(State state) {
    s_state = state;
    s_since = now_ms();
}

bool lasted(uint32_t ms) {
    return now_ms() - s_since >= ms;
}

// The name that the router shows.
void build_hostname() {
    size_t size = 0;
    for (const char* c = g_settings->device_id; *c && size + 1 < sizeof(s_hostname); c++) {
        if ((*c >= 'a' && *c <= 'z') || (*c >= '0' && *c <= '9') || *c == '-') s_hostname[size++] = *c;
    }
    while (size > 0 && s_hostname[size - 1] == '-') size--;
    s_hostname[size] = '\0';
    if (size == 0) strcpy(s_hostname, "devicesdk");
}

void start_station() {
    cyw43_arch_enable_sta_mode();
    // With the radio asleep between messages, commands and events arrive late.
    cyw43_wifi_pm(&cyw43_state, CYW43_NONE_PM);
    cyw43_arch_lwip_begin();
    netif_set_hostname(&cyw43_state.netif[CYW43_ITF_STA], s_hostname);
    cyw43_arch_lwip_end();
}

void join() {
    const char* password = g_settings->password[0] ? g_settings->password : nullptr;
    printf("[WiFi] joining %s (attempt %lu)\n", g_settings->ssid, (unsigned long)(s_attempts + 1));
    cyw43_arch_wifi_connect_async(g_settings->ssid, password,
                                  password ? CYW43_AUTH_WPA2_AES_PSK : CYW43_AUTH_OPEN);
    enter(State::Joining);
}

void wait_to_join() {
    s_wait_ms = wifi_backoff_delay_ms(s_attempts, get_rand_32());
    if (s_attempts < 10) s_attempts++;
    enter(State::Waiting);
}

void look_for_known_wifi() {
    s_attempts = 0;
    s_search_start = now_ms();
    join();
}

// ------------------------------------------------------------------- setup

// Background task: only takes notes.
int on_network_found(void*, const cyw43_ev_scan_result_t* result) {
    if (!result || result->ssid_len == 0 || result->ssid_len > 32) return 0;
    if (s_network_count == kMaxNetworks) return 0;
    char name[33] = "";
    memcpy(name, result->ssid, result->ssid_len);
    if (strlen(name) != result->ssid_len) return 0;
    for (size_t i = 0; i < s_network_count; i++) {
        if (strcmp(s_networks[i], name) == 0) return 0;
    }
    memcpy(s_networks[s_network_count], name, sizeof(name));
    s_network_count = s_network_count + 1;
    return 0;
}

void start_scan() {
    cyw43_wifi_leave(&cyw43_state, CYW43_ITF_STA);
    s_network_count = 0;
    cyw43_wifi_scan_options_t options = {};
    cyw43_wifi_scan(&cyw43_state, &options, nullptr, on_network_found);
    enter(State::Scanning);
}

void open_setup() {
    s_was_up = false;
    cyw43_arch_disable_sta_mode();
    char name[PORTAL_AP_NAME_CAP];
    char password[PORTAL_PASSWORD_CAP];
    portal_ap_name(g_settings->device_id, name);
    portal_password(g_settings->token, password);
    cyw43_arch_enable_ap_mode(name, password, CYW43_AUTH_WPA2_AES_PSK);
    cyw43_wifi_pm(&cyw43_state, CYW43_NONE_PM);

    s_portal.page = {};
    s_portal.page.device_id = g_settings->device_id;
    s_portal.page.ssid = s_portal.page.known_ssid = g_settings->ssid;
    s_portal.page.host = g_settings->host;
    s_portal.page.failure = s_failure;
    s_portal.page.networks = s_networks;
    s_portal.page.network_count = s_network_count;
    s_portal.save = settings_save_network;
    if (portal_server_start(&cyw43_state.netif[CYW43_ITF_AP], &s_portal)) {
        printf("[WiFi] No Wi-Fi: open the network \"%s\" to set it up\n", name);
    } else {
        printf("[WiFi] The setup page could not start\n");
    }
    s_last_client = now_ms();
    enter(State::Setup);
}

void close_setup() {
    portal_server_stop();
    cyw43_arch_disable_ap_mode();
    start_station();
}

bool setup_has_client() {
    // The buffer must have room for all of them.
    uint8_t macs[10 * 6];
    int count = 10;
    cyw43_wifi_ap_get_stas(&cyw43_state, &count, macs);
    return count > 0;
}

// ------------------------------------------------------------------ states

void poll_joining() {
    const int status = cyw43_tcpip_link_status(&cyw43_state, CYW43_ITF_STA);
    if (status == CYW43_LINK_UP) {
        int32_t rssi = 0;
        cyw43_wifi_get_rssi(&cyw43_state, &rssi);
        printf("[WiFi] connected to %s, IP %s, RSSI %ld dBm\n", g_settings->ssid,
               ip4addr_ntoa(netif_ip4_addr(&cyw43_state.netif[CYW43_ITF_STA])), (long)rssi);
        s_attempts = 0;
        s_was_up = true;
        s_failure = PORTAL_NO_FAILURE;
        enter(State::Up);
        return;
    }
    if (status == CYW43_LINK_NONET) {
        s_failure = PORTAL_NOT_FOUND;
    } else if (status == CYW43_LINK_BADAUTH) {
        s_failure = PORTAL_BAD_PASSWORD;
    } else if (status == CYW43_LINK_FAIL || lasted(kAttemptMs)) {
        s_failure = PORTAL_FAILED;
    } else {
        return;
    }
    printf("[WiFi] could not join %s (status %d)\n", g_settings->ssid, status);
    wait_to_join();
}

void poll_setup() {
    if (portal_server_poll()) {
        printf("[WiFi] New settings saved; restarting\n");
        enter(State::Saved);
        return;
    }
    if (g_settings->ssid[0] == '\0' || !lasted(5000)) return;
    s_since = now_ms();
    if (setup_has_client()) s_last_client = now_ms();
    if (now_ms() - s_last_client < kSetupIdleMs) return;
    printf("[WiFi] Nobody uses the setup network; trying %s again\n", g_settings->ssid);
    close_setup();
    look_for_known_wifi();
}

}  // namespace

void wifi_link_start(bool setup_allowed) {
    s_setup_allowed = setup_allowed && g_settings->token[0];
    build_hostname();
    start_station();
    if (g_settings->ssid[0]) {
        look_for_known_wifi();
    } else if (s_setup_allowed) {
        start_scan();
    }
}

void wifi_link_poll(bool setup_allowed) {
    s_setup_allowed = setup_allowed && g_settings->token[0];
    const bool searching = s_state == State::Waiting || s_state == State::Joining;
    const uint32_t patience = s_was_up ? kSetupAfterLossMs : kSetupAfterMs;
    if (searching && s_setup_allowed && now_ms() - s_search_start >= patience) {
        start_scan();
        return;
    }
    switch (s_state) {
        case State::Joining:
            poll_joining();
            break;
        case State::Waiting:
            if (lasted(s_wait_ms)) join();
            break;
        case State::Up:
            if (cyw43_tcpip_link_status(&cyw43_state, CYW43_ITF_STA) != CYW43_LINK_UP) {
                printf("[WiFi] link lost\n");
                s_search_start = now_ms();
                wait_to_join();
            }
            break;
        case State::Scanning:
            if (!cyw43_wifi_scan_active(&cyw43_state) || lasted(kScanMs)) open_setup();
            break;
        case State::Setup:
            poll_setup();
            break;
        default:
            break;
    }
}

bool wifi_link_is_up() {
    return s_state == State::Up;
}

bool wifi_link_wants_restart() {
    return s_state == State::Saved && lasted(kRestartAfterMs);
}
