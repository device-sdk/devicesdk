#include "wifi_portal.h"

#include <errno.h>
#include <stdlib.h>
#include <string.h>

#include "esp_http_server.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_system.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "lwip/sockets.h"

#include "portal_form.h"

static const char *TAG = "WifiPortal";

#define MAX_NETWORKS 12
#define MAX_BODY 512
#define DNS_PACKET 300
#define PORTAL_URL "http://192.168.4.1/"

static const wifi_portal_config_t *s_config;
static volatile bool s_active;
static volatile bool s_saved;
static wifi_ap_record_t *s_networks;
static uint16_t s_network_count;

bool wifi_portal_active(void) { return s_active; }

bool wifi_portal_has_client(void) {
    wifi_sta_list_t list;
    return s_active && esp_wifi_ap_get_sta_list(&list) == ESP_OK && list.num > 0;
}

// ----------------------------------------------------------------- web page

static const char PAGE_HEAD[] =
    "<!doctype html><html lang=en><meta charset=utf-8>"
    "<meta name=viewport content='width=device-width,initial-scale=1'>"
    "<title>DeviceSDK Wi-Fi setup</title><style>"
    "body{font:16px system-ui,sans-serif;max-width:26rem;margin:0 auto;padding:1.5rem;color:#1c1c1e}"
    "label{display:block;margin:1rem 0 .25rem}"
    "input,button{font:inherit;box-sizing:border-box;width:100%;padding:.75rem;border:1px solid #bbb;border-radius:8px}"
    "button{margin-top:.5rem;background:#fff;text-align:left}"
    "button[type=submit]{margin-top:1.5rem;background:#1976d2;border:0;color:#fff;text-align:center}"
    ".error{background:#fdecea;color:#a11;padding:.75rem;border-radius:8px}"
    "</style><h1>Wi-Fi setup</h1>";

/** Sends `before`, the escaped `text` and `after`. */
static void send_escaped(httpd_req_t *req, const char *before, const char *text,
                         const char *after) {
    // 32-byte names and hosts, up to 6 bytes per escaped character.
    char escaped[33 * 6 + 1];
    portal_html_escape(text, escaped, sizeof(escaped));
    httpd_resp_sendstr_chunk(req, before);
    if (escaped[0]) httpd_resp_sendstr_chunk(req, escaped);
    httpd_resp_sendstr_chunk(req, after);
}

static void send_failure(httpd_req_t *req) {
    if (s_config->ssid[0] == '\0') return;
    const char *why;
    switch (s_config->last_failure()) {
        case 0:
            return;
        case WIFI_REASON_NO_AP_FOUND:
        case WIFI_REASON_NO_AP_FOUND_W_COMPATIBLE_SECURITY:
        case WIFI_REASON_NO_AP_FOUND_IN_AUTHMODE_THRESHOLD:
            why = ": network not found. Only 2.4 GHz networks work.</p>";
            break;
        case WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT:
        case WIFI_REASON_AUTH_FAIL:
        case WIFI_REASON_HANDSHAKE_TIMEOUT:
        case WIFI_REASON_MIC_FAILURE:
            why = ": the password was not accepted.</p>";
            break;
        default:
            why = ".</p>";
    }
    send_escaped(req, "<p class=error>Could not connect to ", s_config->ssid, why);
}

static esp_err_t send_form(httpd_req_t *req, const char *error, const char *ssid,
                           const char *host) {
    httpd_resp_set_type(req, "text/html");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    httpd_resp_sendstr_chunk(req, PAGE_HEAD);
    if (error) {
        send_escaped(req, "<p class=error>", error, "</p>");
    } else {
        send_failure(req);
    }
    send_escaped(req, "<p>Device: <b>", s_config->device_id, "</b></p><form method=post action=/save>");
    for (uint16_t i = 0; i < s_network_count; i++) {
        // The name reaches the script as text, never as code.
        send_escaped(req,
                     "<button type=button onclick=\"var f=this.form;"
                     "f.ssid.value=this.textContent;f.pass.focus()\">",
                     (const char *)s_networks[i].ssid, "</button>");
    }
    send_escaped(req, "<label for=ssid>Wi-Fi name</label><input id=ssid name=ssid maxlength=32 required value=\"",
                 ssid, "\">");
    httpd_resp_sendstr_chunk(req,
                             "<label for=pass>Wi-Fi password</label>"
                             "<input id=pass name=pass type=password maxlength=63 autocomplete=off>");
    send_escaped(req, "<label for=host>Server address</label><input id=host name=host maxlength=32 required value=\"",
                 host, "\">");
    httpd_resp_sendstr_chunk(req, "<button type=submit>Save and connect</button></form></html>");
    return httpd_resp_sendstr_chunk(req, NULL);
}

static esp_err_t handle_get(httpd_req_t *req) {
    if (strcmp(req->uri, "/") == 0) {
        return send_form(req, NULL, s_config->ssid, s_config->host);
    }
    // Phones probe well-known URLs; a redirect makes them open the portal.
    httpd_resp_set_status(req, "302 Found");
    httpd_resp_set_hdr(req, "Location", PORTAL_URL);
    // iOS ignores a redirect without a body.
    return httpd_resp_sendstr(req, "Open the Wi-Fi setup page");
}

static esp_err_t handle_save(httpd_req_t *req) {
    char body[MAX_BODY + 1];
    if (req->content_len == 0 || req->content_len > MAX_BODY) {
        return httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "Invalid form");
    }
    size_t got = 0;
    while (got < req->content_len) {
        const int n = httpd_req_recv(req, body + got, req->content_len - got);
        if (n <= 0) return ESP_FAIL;
        got += (size_t)n;
    }
    body[got] = '\0';

    char ssid[33] = "", password[64] = "", host[33] = "";
    const char *error = NULL;
    if (!portal_form_get(body, "ssid", ssid, sizeof(ssid)) ||
        !portal_form_get(body, "pass", password, sizeof(password)) ||
        !portal_form_get(body, "host", host, sizeof(host))) {
        error = "One of the values is too long.";
    }
    if (!error) error = portal_validate(ssid, password, host);
    if (!error && !s_config->save(ssid, password, host)) {
        error = "Could not store the settings. Try again.";
    }
    memset(body, 0, sizeof(body));
    memset(password, 0, sizeof(password));
    if (error) return send_form(req, error, ssid, host);

    httpd_resp_set_type(req, "text/html");
    httpd_resp_sendstr_chunk(req, PAGE_HEAD);
    send_escaped(req, "<p>Saved. The device now restarts and connects to <b>", ssid,
                 "</b>.</p><p>If it can't, this network appears again in about a minute.</p></html>");
    const esp_err_t sent = httpd_resp_sendstr_chunk(req, NULL);
    s_saved = true;
    return sent;
}

static httpd_handle_t start_http(void) {
    httpd_config_t config = HTTPD_DEFAULT_CONFIG();
    config.uri_match_fn = httpd_uri_match_wildcard;
    config.max_open_sockets = 4;
    config.lru_purge_enable = true;
    config.stack_size = 6144;
    httpd_handle_t server = NULL;
    if (httpd_start(&server, &config) != ESP_OK) return NULL;
    const httpd_uri_t get = {.uri = "/*", .method = HTTP_GET, .handler = handle_get};
    const httpd_uri_t save = {.uri = "/save", .method = HTTP_POST, .handler = handle_save};
    httpd_register_uri_handler(server, &get);
    httpd_register_uri_handler(server, &save);
    return server;
}

// --------------------------------------------------------------------- DNS

static int open_dns(void) {
    const int sock = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
    if (sock < 0) return -1;
    const struct sockaddr_in addr = {
        .sin_family = AF_INET,
        .sin_port = htons(53),
        .sin_addr.s_addr = htonl(INADDR_ANY),
    };
    const struct timeval timeout = {.tv_usec = 250 * 1000};
    setsockopt(sock, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
    if (bind(sock, (const struct sockaddr *)&addr, sizeof(addr)) != 0) {
        close(sock);
        return -1;
    }
    return sock;
}

/** Answers one query, or returns after the socket timeout. */
static void serve_dns(int sock, uint32_t ip) {
    uint8_t query[DNS_PACKET];
    uint8_t reply[DNS_PACKET];
    struct sockaddr_storage from;
    socklen_t from_len = sizeof(from);
    const int n = recvfrom(sock, query, sizeof(query), 0, (struct sockaddr *)&from, &from_len);
    if (n <= 0) return;
    const size_t len = portal_dns_reply(query, (size_t)n, ip, reply, sizeof(reply));
    if (len > 0) sendto(sock, reply, len, 0, (struct sockaddr *)&from, from_len);
}

// ------------------------------------------------------------ access point

/** Lists the networks in range, strongest first, once per name. */
static void scan_networks(void) {
    uint16_t found = MAX_NETWORKS;
    s_network_count = 0;
    s_networks = calloc(MAX_NETWORKS, sizeof(*s_networks));
    if (!s_networks) return;
    // The scan fails while the station is in the middle of an attempt.
    esp_wifi_disconnect();
    if (esp_wifi_scan_start(NULL, true) != ESP_OK ||
        esp_wifi_scan_get_ap_records(&found, s_networks) != ESP_OK) {
        esp_wifi_clear_ap_list();
        return;
    }
    for (uint16_t i = 0; i < found; i++) {
        bool keep = s_networks[i].ssid[0] != '\0';
        for (uint16_t j = 0; keep && j < s_network_count; j++) {
            keep = strcmp((char *)s_networks[i].ssid, (char *)s_networks[j].ssid) != 0;
        }
        if (keep) s_networks[s_network_count++] = s_networks[i];
    }
}

static bool start_access_point(esp_netif_t *netif) {
    wifi_config_t config = {
        .ap = {.max_connection = 2, .authmode = WIFI_AUTH_WPA2_PSK, .channel = 1},
    };
    char name[PORTAL_AP_NAME_CAP];
    char password[PORTAL_PASSWORD_CAP];
    portal_ap_name(s_config->device_id, name);
    portal_password(s_config->token, password);
    memcpy(config.ap.ssid, name, strlen(name));
    config.ap.ssid_len = (uint8_t)strlen(name);
    memcpy(config.ap.password, password, strlen(password));

    // DHCP option 114 (RFC 8910) points phones at the portal directly.
    static char url[] = PORTAL_URL;
    esp_netif_dhcps_stop(netif);
    esp_netif_dhcps_option(netif, ESP_NETIF_OP_SET, ESP_NETIF_CAPTIVEPORTAL_URI, url, strlen(url));
    esp_netif_dhcps_start(netif);

    if (esp_wifi_set_mode(WIFI_MODE_APSTA) != ESP_OK ||
        esp_wifi_set_config(WIFI_IF_AP, &config) != ESP_OK) {
        return false;
    }
    ESP_LOGW(TAG, "No Wi-Fi: open the network \"%s\" to set it up", name);
    return true;
}

void wifi_portal_run(const wifi_portal_config_t *config) {
    s_config = config;
    s_saved = false;
    s_active = true;
    scan_networks();

    esp_netif_t *netif = esp_netif_create_default_wifi_ap();
    httpd_handle_t server = NULL;
    int dns = -1;
    if (netif && start_access_point(netif)) {
        server = start_http();
        dns = open_dns();
    }
    if (!server) ESP_LOGE(TAG, "The setup portal could not start");
    if (dns < 0) ESP_LOGW(TAG, "No DNS for the portal (errno %d)", errno);
    ESP_LOGI(TAG, "free heap: %lu bytes", (unsigned long)esp_get_free_heap_size());

    esp_netif_ip_info_t ip = {0};
    if (netif) esp_netif_get_ip_info(netif, &ip);
    // A failed attempt may have used the last retry slot; start a new one.
    if (config->ssid[0]) esp_wifi_connect();
    while (!s_saved && !config->connected()) {
        if (dns >= 0) {
            serve_dns(dns, ip.ip.addr);
        } else {
            vTaskDelay(pdMS_TO_TICKS(250));
        }
    }
    if (s_saved) {
        ESP_LOGI(TAG, "New Wi-Fi settings saved; restarting");
        vTaskDelay(pdMS_TO_TICKS(2000));  // let the page reach the phone
        esp_restart();
    }

    ESP_LOGI(TAG, "Wi-Fi is back; closing the setup portal");
    if (dns >= 0) close(dns);
    if (server) httpd_stop(server);
    esp_wifi_set_mode(WIFI_MODE_STA);
    if (netif) esp_netif_destroy_default_wifi(netif);
    free(s_networks);
    s_networks = NULL;
    s_network_count = 0;
    s_active = false;
}
