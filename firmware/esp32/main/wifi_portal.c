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
#include "portal_page.h"

static const char *TAG = "WifiPortal";

#define MAX_NETWORKS 12
#define MAX_BODY 512
#define DNS_PACKET 300
#define PORTAL_URL "http://192.168.4.1/"

static const wifi_portal_config_t *s_config;
static volatile bool s_active;
static volatile bool s_saved;
static char (*s_networks)[33];
static uint16_t s_network_count;

bool wifi_portal_active(void) { return s_active; }

bool wifi_portal_has_client(void) {
    wifi_sta_list_t list;
    return s_active && esp_wifi_ap_get_sta_list(&list) == ESP_OK && list.num > 0;
}

// ----------------------------------------------------------------- web page

static void write_chunk(void *ctx, const char *text) {
    httpd_resp_sendstr_chunk((httpd_req_t *)ctx, text);
}

static portal_failure_t last_failure(void) {
    switch (s_config->last_failure()) {
        case 0:
            return PORTAL_NO_FAILURE;
        case WIFI_REASON_NO_AP_FOUND:
        case WIFI_REASON_NO_AP_FOUND_W_COMPATIBLE_SECURITY:
        case WIFI_REASON_NO_AP_FOUND_IN_AUTHMODE_THRESHOLD:
            return PORTAL_NOT_FOUND;
        case WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT:
        case WIFI_REASON_AUTH_FAIL:
        case WIFI_REASON_HANDSHAKE_TIMEOUT:
        case WIFI_REASON_MIC_FAILURE:
            return PORTAL_BAD_PASSWORD;
        default:
            return PORTAL_FAILED;
    }
}

static esp_err_t send_form(httpd_req_t *req, const char *error, const char *ssid,
                           const char *host) {
    const portal_page_t page = {
        .device_id = s_config->device_id,
        .ssid = ssid,
        .host = host,
        .error = error,
        .failure = last_failure(),
        .known_ssid = s_config->ssid,
        .networks = (const char (*)[33])s_networks,
        .network_count = s_network_count,
    };
    httpd_resp_set_type(req, "text/html");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    portal_page_form(&page, write_chunk, req);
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

    char ssid[33], password[64], host[33];
    const char *error = portal_page_read(body, ssid, password, host);
    if (!error && !s_config->save(ssid, password, host)) {
        error = "Could not store the settings. Try again.";
    }
    memset(body, 0, sizeof(body));
    memset(password, 0, sizeof(password));
    if (error) return send_form(req, error, ssid, host);

    httpd_resp_set_type(req, "text/html");
    portal_page_saved(ssid, write_chunk, req);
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
    wifi_ap_record_t *records = calloc(MAX_NETWORKS, sizeof(*records));
    // The scan fails while the station is in the middle of an attempt.
    esp_wifi_disconnect();
    if (s_networks && records && esp_wifi_scan_start(NULL, true) == ESP_OK &&
        esp_wifi_scan_get_ap_records(&found, records) == ESP_OK) {
        for (uint16_t i = 0; i < found; i++) {
            const char *name = (const char *)records[i].ssid;
            bool keep = name[0] != '\0';
            for (uint16_t j = 0; keep && j < s_network_count; j++) {
                keep = strcmp(name, s_networks[j]) != 0;
            }
            if (keep) strcpy(s_networks[s_network_count++], name);
        }
    } else {
        esp_wifi_clear_ap_list();
    }
    free(records);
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
