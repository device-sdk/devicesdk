#include "portal_server.h"

#include <stdio.h>
#include <string.h>

#include <new>

#include "../../../common/portal_form.h"
#include "dhcp_server.h"
#include "http_request.h"
#include "lwip/ip4_addr.h"
#include "lwip/netif.h"
#include "lwip/tcp.h"
#include "lwip/udp.h"
#include "pico/cyw43_arch.h"

namespace {

#define PORTAL_URL "http://192.168.4.1/"

constexpr size_t kDnsPacket = 300;
// Phones open a few connections at once and leave some of them without a request.
constexpr int kConnections = 4;
constexpr uint8_t kIdlePolls = 20;  // of half a second each

struct connection_t {
    tcp_pcb* pcb;
    uint8_t idle_polls;
    volatile bool ready;  // the request is complete, the main loop answers it
    http_request_t request;
};

// Only in memory while the portal is open.
struct servers_t {
    const portal_server_config_t* config;
    netif* interface;
    udp_pcb* dhcp;
    udp_pcb* dns;
    tcp_pcb* http;
    dhcp_server_t leases;
    connection_t connections[kConnections];
    uint8_t packet[DHCP_MESSAGE_MAX];
    uint8_t reply[DHCP_MESSAGE_MAX];
};
servers_t* s = nullptr;

// ------------------------------------------------------------- DHCP and DNS

void answer(udp_pcb* pcb, const uint8_t* data, size_t size, const ip_addr_t* to, uint16_t port) {
    pbuf* p = pbuf_alloc(PBUF_TRANSPORT, (u16_t)size, PBUF_RAM);
    if (!p) return;
    pbuf_take(p, data, (u16_t)size);
    udp_sendto_if(pcb, p, to, port, s->interface);
    pbuf_free(p);
}

void on_dhcp(void*, udp_pcb* pcb, pbuf* p, const ip_addr_t*, u16_t) {
    const size_t size = pbuf_copy_partial(p, s->packet, sizeof(s->packet), 0);
    pbuf_free(p);
    const size_t length = dhcp_server_reply(&s->leases, s->packet, size, s->reply);
    if (length > 0) answer(pcb, s->reply, length, IP_ADDR_BROADCAST, 68);
}

void on_dns(void*, udp_pcb* pcb, pbuf* p, const ip_addr_t* from, u16_t port) {
    const size_t size = pbuf_copy_partial(p, s->packet, kDnsPacket, 0);
    pbuf_free(p);
    const size_t length = portal_dns_reply(s->packet, size, netif_ip4_addr(s->interface)->addr,
                                           s->reply, kDnsPacket);
    if (length > 0) answer(pcb, s->reply, length, from, port);
}

udp_pcb* open_udp(uint16_t port, udp_recv_fn on_packet) {
    udp_pcb* pcb = udp_new_ip_type(IPADDR_TYPE_ANY);
    if (!pcb) return nullptr;
    if (udp_bind(pcb, IP_ANY_TYPE, port) != ERR_OK) {
        udp_remove(pcb);
        return nullptr;
    }
    udp_bind_netif(pcb, s->interface);
    udp_recv(pcb, on_packet, nullptr);
    return pcb;
}

// --------------------------------------------------------------------- HTTP

// ERR_ABRT tells lwIP that the connection is gone.
err_t drop(connection_t* connection, bool abort) {
    tcp_pcb* pcb = connection->pcb;
    connection->pcb = nullptr;
    connection->ready = false;
    tcp_arg(pcb, nullptr);
    tcp_recv(pcb, nullptr);
    tcp_err(pcb, nullptr);
    tcp_poll(pcb, nullptr, 0);
    if (!abort && tcp_close(pcb) == ERR_OK) return ERR_OK;
    tcp_abort(pcb);
    return ERR_ABRT;
}

err_t on_data(void* arg, tcp_pcb* pcb, pbuf* p, err_t) {
    connection_t* connection = static_cast<connection_t*>(arg);
    if (!p) return drop(connection, false);
    tcp_recved(pcb, p->tot_len);
    connection->idle_polls = 0;
    HttpRead state = connection->request.state;
    for (pbuf* q = p; q && state == HttpRead::More; q = q->next) {
        state = http_request_add(&connection->request, static_cast<const char*>(q->payload), q->len);
    }
    pbuf_free(p);
    if (state == HttpRead::Invalid) return drop(connection, true);
    connection->ready = state == HttpRead::Done;
    return ERR_OK;
}

void on_error(void* arg, err_t) {
    connection_t* connection = static_cast<connection_t*>(arg);
    connection->pcb = nullptr;
    connection->ready = false;
}

err_t on_poll(void* arg, tcp_pcb*) {
    connection_t* connection = static_cast<connection_t*>(arg);
    if (connection->ready || ++connection->idle_polls < kIdlePolls) return ERR_OK;
    return drop(connection, true);
}

err_t on_accept(void*, tcp_pcb* pcb, err_t err) {
    if (err != ERR_OK || !pcb) return ERR_VAL;
    for (connection_t& connection : s->connections) {
        if (connection.pcb) continue;
        connection.pcb = pcb;
        connection.ready = false;
        connection.idle_polls = 0;
        http_request_reset(&connection.request);
        tcp_arg(pcb, &connection);
        tcp_recv(pcb, on_data);
        tcp_err(pcb, on_error);
        tcp_poll(pcb, on_poll, 1);
        return ERR_OK;
    }
    tcp_abort(pcb);
    return ERR_ABRT;
}

struct output_t {
    tcp_pcb* pcb;
    bool failed;
};

void write_text(void* ctx, const char* text) {
    output_t* output = static_cast<output_t*>(ctx);
    if (output->failed) return;
    output->failed = tcp_write(output->pcb, text, (u16_t)strlen(text), TCP_WRITE_FLAG_COPY) != ERR_OK;
}

void write_form(output_t* output, const char* error, const char* ssid, const char* host) {
    portal_page_t page = s->config->page;
    page.error = error;
    page.ssid = ssid;
    page.host = host;
    portal_page_form(&page, write_text, output);
}

#define HTTP_PAGE                                                 \
    "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n"              \
    "Cache-Control: no-store\r\nConnection: close\r\n\r\n"
// Phones probe well-known URLs; a redirect makes them open the portal. iOS
// ignores a redirect without a body.
#define HTTP_REDIRECT                                             \
    "HTTP/1.1 302 Found\r\nLocation: " PORTAL_URL "\r\n"          \
    "Content-Type: text/plain\r\nConnection: close\r\n\r\n"       \
    "Open the Wi-Fi setup page"

// Returns true when it saved new settings.
bool respond(connection_t* connection) {
    http_request_t* request = &connection->request;
    char ssid[33], password[64], host[33];
    const char* error = nullptr;
    const bool is_save = request->is_post && strcmp(request->path, "/save") == 0;
    bool saved = false;
    if (is_save) {
        error = portal_page_read(request->body, ssid, password, host);
        // Without the lock: it writes in the flash.
        if (!error && !s->config->save(ssid, password, host)) {
            error = "Could not store the settings. Try again.";
        }
        saved = !error;
        memset(request->body, 0, sizeof(request->body));
        memset(password, 0, sizeof(password));
    }

    cyw43_arch_lwip_begin();
    if (connection->pcb) {
        output_t output = {connection->pcb, false};
        if (is_save) {
            write_text(&output, HTTP_PAGE);
            if (saved) {
                portal_page_saved(ssid, write_text, &output);
            } else {
                write_form(&output, error, ssid, host);
            }
        } else if (strcmp(request->path, "/") == 0) {
            write_text(&output, HTTP_PAGE);
            write_form(&output, nullptr, s->config->page.ssid, s->config->page.host);
        } else {
            write_text(&output, HTTP_REDIRECT);
        }
        tcp_output(connection->pcb);
        drop(connection, output.failed);
    }
    cyw43_arch_lwip_end();
    return saved;
}

bool open_http() {
    tcp_pcb* pcb = tcp_new_ip_type(IPADDR_TYPE_ANY);
    if (!pcb) return false;
    if (tcp_bind(pcb, IP_ANY_TYPE, 80) != ERR_OK) {
        tcp_close(pcb);
        return false;
    }
    tcp_bind_netif(pcb, s->interface);
    s->http = tcp_listen_with_backlog(pcb, kConnections);
    if (!s->http) {
        tcp_close(pcb);
        return false;
    }
    tcp_accept(s->http, on_accept);
    return true;
}

}  // namespace

bool portal_server_start(struct netif* interface, const portal_server_config_t* config) {
    portal_server_stop();
    servers_t* servers = new (std::nothrow) servers_t();
    if (!servers) return false;
    servers->config = config;
    servers->interface = interface;
    servers->leases.portal_url = PORTAL_URL;
    memcpy(servers->leases.server_ip, netif_ip4_addr(interface), 4);

    cyw43_arch_lwip_begin();
    s = servers;
    s->dhcp = open_udp(67, on_dhcp);
    s->dns = open_udp(53, on_dns);
    const bool started = s->dhcp && s->dns && open_http();
    cyw43_arch_lwip_end();
    if (!started) portal_server_stop();
    return started;
}

void portal_server_stop() {
    if (!s) return;
    cyw43_arch_lwip_begin();
    for (connection_t& connection : s->connections) {
        if (connection.pcb) drop(&connection, true);
    }
    if (s->http) tcp_close(s->http);
    if (s->dns) udp_remove(s->dns);
    if (s->dhcp) udp_remove(s->dhcp);
    delete s;
    s = nullptr;
    cyw43_arch_lwip_end();
}

bool portal_server_poll() {
    if (!s) return false;
    bool saved = false;
    for (connection_t& connection : s->connections) {
        if (connection.ready) saved |= respond(&connection);
    }
    return saved;
}
