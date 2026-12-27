#include "ws_client.h"
#include "pico/cyw43_arch.h"
#include "pico/rand.h"
#include "pico/time.h"
#include "lwip/dns.h"
#include "lwip/altcp_tcp.h"
#include <cstring>
#include <cstdlib>
#include "mbedtls/sha1.h"
#include "mbedtls/ssl.h"
#include "mqtt_packet.h"
#include "../../../common/server_address.h"
#include "websocket_handler.h"
#include "ca_bundle.h"
#include "settings_flash.h"

#define WEBSOCKET_OPCODE_TEXT WS_OPCODE_TEXT
// Big enough to hold a fully-masked text frame for the largest response we
// emit. A spi/uart read result of 256 bytes serialises to ~1.8 KB of hex
// strings, so 4 KB leaves comfortable headroom. Main loop only.
#define BUF_SIZE 4096
// Dead-socket detection: the server PONGs our protocol-level PING frames, so a
// connected socket must receive frames regularly. If nothing arrives for 3x the
// protocol ping interval (60s), the path is considered dead (silent NAT idle
// drop) and the connection is closed so the caller reconnects.
#define DEAD_SOCKET_TIMEOUT_MS 180000
#define WS_PING_INTERVAL_MS 60000
// MQTT: the broker gives up after 60 s without a word (1.5 times the keepalive),
// and answers every ping.
#define MQTT_KEEPALIVE_S 40
#define MQTT_PING_INTERVAL_MS 20000
#define MQTT_DEAD_TIMEOUT_MS 60000
// DNS + TCP + TLS + HTTP upgrade must finish inside this window. Without it a
// stuck DNS lookup or half-open TCP connect blocks the caller's reconnect
// state machine indefinitely.
#define CONNECT_TIMEOUT_MS 15000
// HTTP upgrade response headers are tiny; anything larger is garbage.
#define MAX_HTTP_HEADER_BYTES 2048

// WebSocket GUID (RFC 6455 4.2.2) appended to the client key to compute
// Sec-WebSocket-Accept.
#define WS_GUID "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

static uint32_t now_ms() {
    return to_ms_since_boot(get_absolute_time());
}

// Non-allocating base64 (standard alphabet, padded). Returns the number of
// characters written (excluding NUL), or 0 when the output does not fit.
// Used on the lwIP callback path (handshake validation), where heap
// allocation is forbidden.
static size_t base64_encode_raw(char* out, size_t cap, const uint8_t* data, size_t len) {
    static const char alphabet[] =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    size_t need = ((len + 2) / 3) * 4;
    if (cap < need + 1) return 0;

    size_t o = 0;
    for (size_t i = 0; i < len; i += 3) {
        uint32_t v = (uint32_t)data[i] << 16;
        if (i + 1 < len) v |= (uint32_t)data[i + 1] << 8;
        if (i + 2 < len) v |= (uint32_t)data[i + 2];

        out[o++] = alphabet[(v >> 18) & 0x3F];
        out[o++] = alphabet[(v >> 12) & 0x3F];
        out[o++] = (i + 1 < len) ? alphabet[(v >> 6) & 0x3F] : '=';
        out[o++] = (i + 2 < len) ? alphabet[v & 0x3F] : '=';
    }
    out[o] = '\0';
    return o;
}

// Case-insensitive lookup of `name` in a raw HTTP header block. Copies the
// trimmed value into `out` (NUL-terminated). Returns false when absent or when
// the value does not fit. Allocation-free.
static bool extract_header_value_raw(const char* headers, size_t len,
                                     const char* name, char* out, size_t cap) {
    size_t name_len = strlen(name);
    size_t line = 0;
    while (line < len) {
        // Find the end of this line.
        size_t line_end = line;
        while (line_end < len && headers[line_end] != '\r' && headers[line_end] != '\n') {
            line_end++;
        }

        size_t colon = line;
        while (colon < line_end && headers[colon] != ':') colon++;
        if (colon < line_end) {
            size_t key_len = colon - line;
            if (key_len == name_len) {
                bool match = true;
                for (size_t i = 0; i < name_len; i++) {
                    char a = headers[line + i];
                    char b = name[i];
                    if (a >= 'A' && a <= 'Z') a = (char)(a - 'A' + 'a');
                    if (b >= 'A' && b <= 'Z') b = (char)(b - 'A' + 'a');
                    if (a != b) { match = false; break; }
                }
                if (match) {
                    size_t v = colon + 1;
                    while (v < line_end && (headers[v] == ' ' || headers[v] == '\t')) v++;
                    size_t v_end = v;
                    while (v_end < line_end && headers[v_end] != ' ' && headers[v_end] != '\t') v_end++;
                    size_t out_len = v_end - v;
                    if (out_len + 1 > cap) return false;
                    memcpy(out, headers + v, out_len);
                    out[out_len] = '\0';
                    return true;
                }
            }
        }

        // Skip CRLF/CR/LF.
        line = line_end;
        while (line < len && (headers[line] == '\r' || headers[line] == '\n')) line++;
    }
    return false;
}

// Expected Sec-WebSocket-Accept value for our key (RFC 6455 4.2.2).
// `out` must hold at least 29 bytes (28 base64 chars + NUL).
static bool expected_ws_accept(const char* key, char* out, size_t cap) {
    char data[96];
    int n = snprintf(data, sizeof(data), "%s%s", key, WS_GUID);
    if (n <= 0 || (size_t)n >= sizeof(data)) return false;

    unsigned char sha[20];
    mbedtls_sha1((const unsigned char*)data, (size_t)n, sha);
    return base64_encode_raw(out, cap, sha, sizeof(sha)) == 28;
}

WebsocketClient::WebsocketClient()
    : tls_pcb(nullptr), tls_config(nullptr), use_tls(true), port(443),
      connected_state(0), http_response_complete(false), dns_in_progress(false),
      dns_complete(false), dns_failed(false), close_requested(false), last_rx_ms(0),
      connect_started_ms(0), last_ping_ms(0), pending_log(LOG_NONE),
      pending_log_detail(0), rx_size(0) {
    ws_key[0] = '\0';
}

WebsocketClient::~WebsocketClient() {
    close_connection();
}

void WebsocketClient::use_mqtt(uint16_t port, const char* project_id, const char* device_id) {
    mqtt_port = port;
    snprintf(mqtt_identity, sizeof(mqtt_identity), "%s/%s", project_id, device_id);
    snprintf(mqtt_topic_up, sizeof(mqtt_topic_up), "devicesdk/%s/up", mqtt_identity);
    snprintf(mqtt_topic_down, sizeof(mqtt_topic_down), "devicesdk/%s/down", mqtt_identity);
}

bool WebsocketClient::build_upgrade_request(const char* host, const char* path,
                                             const char* token) {
    // RFC 6455 requires a fresh random 16-byte key per connection. Do it on
    // the main loop so the handshake path never allocates or draws entropy
    // from the background-task callback.
    uint8_t key_bytes[16];
    for (int i = 0; i < 4; i++) {
        uint32_t r = get_rand_32();
        memcpy(&key_bytes[i * 4], &r, 4);
    }
    if (base64_encode_raw(this->ws_key, sizeof(this->ws_key), key_bytes,
                          sizeof(key_bytes)) != 24) {
        printf("[WS] Failed to build the WebSocket key\n");
        return false;
    }

    char request[768];
    int req_len = snprintf(request, sizeof(request),
                           "GET %s HTTP/1.1\r\n"
                           "Host: %s\r\n"
                           "Upgrade: websocket\r\n"
                           "Connection: Upgrade\r\n"
                           "Sec-WebSocket-Key: %s\r\n"
                           "Sec-WebSocket-Version: 13\r\n"
                           "Authorization: Bearer %s\r\n\r\n",
                           path, host, this->ws_key, token);
    if (req_len <= 0 || (size_t)req_len >= sizeof(request)) {
        printf("[WS] WebSocket upgrade request too large (%d bytes)\n", req_len);
        return false;
    }
    this->greeting.assign(request, (size_t)req_len);
    return true;
}

// Sets host, port and use_tls.
void WebsocketClient::read_address(const char* host) {
    // Parse port from host if present (e.g. "192.168.1.10:8080"). The port does
    // NOT downgrade to plain WS: TLS is mandatory unless the development-only
    // PICO_ALLOW_PLAINTEXT compile flag is set.
    std::string host_str(host);
    auto colon = host_str.find(':');
    bool port_ok = false;
    this->port = 443;
    this->use_tls = true;
    if (colon != std::string::npos) {
        // Validate the port substring (non-empty, all digits, 1-65535) before
        // parsing: std::stoi("") throws and a stray suffix would silently
        // parse a prefix. Invalid ports fall back to the bare-hostname
        // heuristic (TLS on 443).
        std::string port_str = host_str.substr(colon + 1);
        port_ok = !port_str.empty();
        for (char c : port_str) {
            if (c < '0' || c > '9') {
                port_ok = false;
                break;
            }
        }
        if (port_ok) {
            long port = strtol(port_str.c_str(), nullptr, 10);
            if (port < 1 || port > 65535) {
                port_ok = false;
            } else {
                this->port = (uint16_t)port;
            }
        }
    }
    if (port_ok) {
        this->host = host_str.substr(0, colon);
#ifdef PICO_ALLOW_PLAINTEXT
        // Development-only escape hatch. Production builds have no fallback.
        this->use_tls = false;
#endif
    } else {
        this->host = host_str;
    }
}

bool WebsocketClient::connect_stream(const char* host, const std::string& request) {
    if (connected_state != 0) return false;
    read_address(host);
    is_stream = true;
    this->greeting = request;
    return start_attempt();
}

size_t WebsocketClient::read(uint8_t* out, size_t size) {
    cyw43_arch_lwip_begin();
    size_t count = 0;
    if (stream_data) {
        count = pbuf_copy_partial(stream_data, out, (u16_t)size, 0);
        stream_data = pbuf_free_header(stream_data, (u16_t)count);
        if (tls_pcb) altcp_recved(tls_pcb, (u16_t)count);
    }
    cyw43_arch_lwip_end();
    return count;
}

bool WebsocketClient::connect(const char* host, const char* path, const char* token) {
    // Never start a second lookup/PCB while DNS, TCP or the upgrade is in
    // flight: a slow DNS answer used to leave an orphaned PCB behind.
    if (connected_state != 0) {
        return false;
    }
    read_address(host);

    if (mqtt_port) {
        this->port = mqtt_port;
        printf("[WS] connecting to %s://%s:%d as %s\n", use_tls ? "mqtts" : "mqtt",
               this->host.c_str(), (int)this->port, mqtt_identity);
    } else {
        printf("[WS] connecting to %s://%s:%d%s\n", use_tls ? "wss" : "ws",
               this->host.c_str(), (int)this->port, path);
    }
    size_t token_len = strlen(token);
    printf("[WS] using api token ...%s\n",
           token_len >= 4 ? token + token_len - 4 : "????");

    this->path = path;
    this->token = token;

    // Build the first bytes here (main loop). The connected callback only
    // writes them with altcp_write, keeping a large string off the
    // background-task stack.
    if (mqtt_port) {
        char login[256];
        size_t len = mqtt_build_connect(login, sizeof(login), mqtt_identity, token,
                                        MQTT_KEEPALIVE_S);
        if (len == 0) {
            printf("[WS] MQTT login too large\n");
            return false;
        }
        this->greeting.assign(login, len);
    } else if (!build_upgrade_request(host, path, token)) {
        return false;
    }
    return start_attempt();
}

// The DNS lookup; poll() goes on from there.
bool WebsocketClient::start_attempt() {
    this->last_http_status = 0;
    this->last_close_code = 0;
    this->http_response_complete = false;
    this->close_requested = false;
    this->dns_complete = false;
    this->dns_failed = false;
    this->dns_in_progress = true;
    this->rx_size = 0;
    this->connect_started_ms = now_ms();
    this->connected_state = 1;

    cyw43_arch_lwip_begin();
    err_t err = dns_gethostbyname(this->host.c_str(), &remote_addr, dns_found_callback, this);
    cyw43_arch_lwip_end();

    if (err == ERR_OK) {
        // Address already cached: no callback will run.
        dns_in_progress = false;
        dns_complete = true;
    } else if (err != ERR_INPROGRESS) {
        printf("[WS] DNS request failed: %s (err=%d)\n", lwip_strerr(err), (int)err);
        dns_in_progress = false;
        connected_state = 0;
        return false;
    }
    return true;
}

void WebsocketClient::poll() {
    drain_log();
    uint32_t now = now_ms();

    // Deferred teardown: callbacks only set the flag, the main loop closes.
    // This also frees a TLS config left over by an error callback.
    if (close_requested) {
        close_connection();
        return;
    }

    if (connected_state == 1) {
        if (dns_failed) {
            printf("[WS] DNS lookup failed for %s\n", this->host.c_str());
            close_connection();
            return;
        }
        if (dns_complete && !tls_pcb) {
            start_connection();
            return;
        }
        if ((uint32_t)(now - connect_started_ms) > CONNECT_TIMEOUT_MS) {
            printf("[WS] Connect/handshake timed out after %u ms\n",
                   (unsigned int)CONNECT_TIMEOUT_MS);
            close_connection();
        }
        // Nothing else to do until the upgrade completes.
        return;
    }

    if (!is_connected() || is_stream) {
        return;
    }

    // Dead-socket detection: the server PONGs our protocol-level pings, so a
    // live connection receives frames regularly. After a silent NAT idle-drop
    // the Pico would otherwise stay "connected" forever - the server's crons
    // stay cancelled while the dashboard shows the device online. Closing here
    // routes through the caller's reconnect path.
    const uint32_t dead_after_ms = mqtt_port ? MQTT_DEAD_TIMEOUT_MS : DEAD_SOCKET_TIMEOUT_MS;
    if ((uint32_t)(now - last_rx_ms) > dead_after_ms) {
        printf("[WS] No frame received for %u ms, closing dead connection\n",
               (unsigned int)dead_after_ms);
        close_connection();
        return;
    }

    // Keepalive: also warms the NAT mapping.
    const uint32_t ping_every_ms = mqtt_port ? MQTT_PING_INTERVAL_MS : WS_PING_INTERVAL_MS;
    if ((uint32_t)(now - last_ping_ms) > ping_every_ms) {
        send_ping();
        last_ping_ms = now;
    }
}

bool WebsocketClient::send_text(const char* payload) {
    // Not on the stack: together with a TLS callback it would not fit.
    static char buffer[BUF_SIZE];
    return send_frame_buffered(WEBSOCKET_OPCODE_TEXT, payload, strlen(payload),
                               buffer, sizeof(buffer));
}

// Protocol-level PING: the server's WebSocket stack answers with a PONG
// automatically, which keeps the NAT mapping warm and feeds the dead-socket
// detection in poll().
bool WebsocketClient::send_ping() {
    char buffer[256];
    return send_frame_buffered(WS_OPCODE_PING, nullptr, 0, buffer, sizeof(buffer));
}

// Reply to a server PING (RFC 6455 5.5.3); echo the ping payload if present.
bool WebsocketClient::send_pong(const char* payload, size_t len) {
    char buffer[256];
    return send_frame_buffered(WS_OPCODE_PONG, payload, len, buffer, sizeof(buffer));
}

// Builds the frame, then takes the lwIP lock and re-checks the connection
// state before touching the PCB: the err callback can clear tls_pcb between
// the check and the lock (altcp_write on NULL would hard-fault).
bool WebsocketClient::send_frame_buffered(uint8_t opcode, const char* payload, size_t len,
                                          char* buffer, size_t buffer_len) {
    if (len > buffer_len) return false;

    size_t frame_len = build_frame(buffer, buffer_len, payload, len, opcode);
    if (frame_len == 0) return false;

    bool sent = false;
    cyw43_arch_lwip_begin();
    if (tls_pcb && !close_requested && connected_state == 2 && !is_stream) {
        err_t write_err = altcp_write(tls_pcb, buffer, frame_len, TCP_WRITE_FLAG_COPY);
        if (write_err == ERR_OK) {
            err_t output_err = altcp_output(tls_pcb);
            sent = (output_err == ERR_OK);
        }
    }
    cyw43_arch_lwip_end();

    return sent;
}

bool WebsocketClient::is_connected() const {
    return connected_state == 2;
}

bool WebsocketClient::is_connecting() const {
    return connected_state == 1;
}

void WebsocketClient::request_close() {
    // Callback-safe: never tears down the PCB here (that runs from the main
    // loop in poll()).
    close_requested = true;
}

void WebsocketClient::log_event(uint8_t code, int32_t detail) {
    // Callback context: record only (last event wins). The main loop prints
    // it in drain_log(); no stdio/allocation happens here.
    pending_log_detail = detail;
    pending_log = code;
}

void WebsocketClient::drain_log() {
    uint8_t code = pending_log;
    if (code == LOG_NONE) return;
    int32_t detail = pending_log_detail;
    pending_log = LOG_NONE;

    switch (code) {
        case LOG_TCP_CONNECT_FAIL:
            printf("[WS] TCP connect failed: %s (err=%d)\n", lwip_strerr((err_t)detail), (int)detail);
            break;
        case LOG_UPGRADE_SEND_FAIL:
            printf("[WS] Failed to send the first bytes (err=%d)\n", (int)detail);
            break;
        case LOG_HANDSHAKE_ACCEPT_FAIL:
            printf("[WS] Handshake failed: invalid Sec-WebSocket-Accept\n");
            break;
        case LOG_HANDSHAKE_REJECT:
            printf("[WS] Handshake rejected with HTTP %d\n", (int)detail);
            break;
        case LOG_HTTP_HEADERS_TOO_LARGE:
            printf("[WS] HTTP upgrade response headers too large\n");
            break;
        case LOG_FRAME_HEADER_ERROR:
            printf("[WS] Protocol error in frame header, closing connection\n");
            break;
        case LOG_CLOSE_FRAME:
            printf("[WS] Close frame received with code: %d\n", (int)detail);
            break;
        case LOG_MALFORMED_CLOSE:
            printf("[WS] Malformed CLOSE frame (1-byte payload)\n");
            break;
        case LOG_RX_OVERFLOW:
            printf("[WS] RX buffer overflow, closing connection\n");
            break;
        case LOG_TCP_ERROR:
            printf("[WS] connection error: %s (err=%d)\n", lwip_strerr((err_t)detail), (int)detail);
            break;
        case LOG_MQTT_REFUSED:
            printf("[WS] The MQTT broker refused the board (code %d)\n", (int)detail);
            break;
        case LOG_MQTT_PROTOCOL_ERROR:
            printf("[WS] Invalid MQTT packet, closing connection\n");
            break;
        default:
            break;
    }
}

void WebsocketClient::start_connection() {
    // Main loop only: TLS/mbedTLS setup allocates.
    if (!dns_complete || connected_state != 1 || tls_pcb) return;

    if (use_tls) {
        // Both CAs in one PEM bundle; mbedTLS only treats a PEM buffer as PEM
        // when its length includes the terminating NUL.
        static char ca_bundle[SETTINGS_CA_SIZE * 2 + 1];
        size_t ca_len = pico_build_ca_bundle(
            g_settings->ca[0], sizeof(g_settings->ca[0]), g_settings->ca[1],
            sizeof(g_settings->ca[1]), ca_bundle, sizeof(ca_bundle));
        if (ca_len == 0) {
            printf("[WS] Failed to read the pinned CAs\n");
            close_connection();
            return;
        }
        tls_config = altcp_tls_create_config_client(
            (const unsigned char *)ca_bundle, ca_len);
        if (!tls_config) {
            printf("[WS] Failed to create the TLS config\n");
            close_connection();
            return;
        }
    }

    // PCB creation and every altcp registration happen under the lwIP lock:
    // the CYW43 background task can dispatch callbacks for this client as soon
    // as the pcb exists.
    const char* fail = nullptr;
    int32_t detail = 0;
    cyw43_arch_lwip_begin();

    if (use_tls) {
        tls_pcb = altcp_tls_new(tls_config, IPADDR_TYPE_ANY);
        if (!tls_pcb) {
            fail = "TLS PCB";
        } else {
            // Pin the certificate chain to the configured hostname; without
            // this, any certificate chaining to the embedded CA would be
            // accepted for any name. The RPi lwIP fork has no
            // altcp_tls_set_hostname, so reach the mbedTLS ssl context through
            // the public altcp_tls_context() accessor and set the hostname
            // there - before altcp_connect starts the handshake.
            mbedtls_ssl_context *ssl_ctx =
                (mbedtls_ssl_context *)altcp_tls_context(tls_pcb);
            if (!ssl_ctx || this->host.empty()) {
                fail = "TLS hostname unavailable";
            } else {
                int hn_err = mbedtls_ssl_set_hostname(ssl_ctx, this->host.c_str());
                if (hn_err != 0) {
                    fail = "TLS hostname";
                    detail = hn_err;
                }
            }
        }
    } else {
        // Plain TCP for self-hosted servers without TLS (host had a port).
        tls_pcb = altcp_tcp_new_ip_type(IPADDR_TYPE_ANY);
        if (!tls_pcb) {
            fail = "TCP PCB";
        }
    }

    err_t err = ERR_CLSD;
    if (!fail && tls_pcb) {
        altcp_arg(tls_pcb, this);
        // An answer does not wait until the server confirms the one before it.
        altcp_nagle_disable(tls_pcb);
        altcp_poll(tls_pcb, tcp_poll_callback, 1);
        altcp_sent(tls_pcb, tcp_sent_callback);
        altcp_recv(tls_pcb, tcp_recv_callback);
        altcp_err(tls_pcb, tcp_err_callback);
        err = altcp_connect(tls_pcb, &remote_addr, this->port, tcp_connected_callback);
        if (err != ERR_OK) {
            fail = "connect";
            detail = err;
        }
    }
    cyw43_arch_lwip_end();

    if (fail) {
        printf("[WS] Failed to create the connection (%s, detail=%d)\n", fail, (int)detail);
        close_connection();
    }
}

void WebsocketClient::on_tcp_connected(struct altcp_pcb *tpcb, err_t err) {
    if (err != ERR_OK) {
        log_event(LOG_TCP_CONNECT_FAIL, err);
        request_close();
        return;
    }
    if (greeting.empty()) {
        log_event(LOG_UPGRADE_SEND_FAIL, 0);
        request_close();
        return;
    }

    cyw43_arch_lwip_begin();
    err_t write_err = ERR_CLSD;
    if (tls_pcb && !close_requested) {
        write_err = altcp_write(tpcb, greeting.data(),
                                (u16_t)greeting.size(), TCP_WRITE_FLAG_COPY);
        if (write_err == ERR_OK) {
            altcp_output(tpcb);  // Flush the upgrade request immediately
        }
    }
    cyw43_arch_lwip_end();

    if (write_err != ERR_OK) {
        log_event(LOG_UPGRADE_SEND_FAIL, write_err);
        request_close();
    } else if (is_stream) {
        mark_open();
    }
}

void WebsocketClient::on_tcp_recv(struct altcp_pcb *tpcb, struct pbuf *p, err_t err) {
    if (!p) {
        // Remote closed the connection. Defer teardown to the main loop.
        request_close();
        return;
    }

    cyw43_arch_lwip_check();

    if (is_stream) {
        // Takes over `p`. read() tells lwIP when there is room again.
        if (stream_data) {
            pbuf_cat(stream_data, p);
        } else {
            stream_data = p;
        }
        return;
    }

    if (p->tot_len > 0) {
        bool overflow = false;
        struct pbuf *q = p;
        while (q != NULL) {
            if (rx_size + q->len > sizeof(rx_buffer)) {
                // A single frame larger than the announced bound (or a
                // desynced stream). Pipelined frames are drained after every
                // pbuf below, so accumulated bursts cannot trigger this.
                log_event(LOG_RX_OVERFLOW, 0);
                overflow = true;
                break;
            }
            memcpy(rx_buffer + rx_size, q->payload, q->len);
            rx_size += q->len;
            q = q->next;

            // Drain the handshake/complete frames after each pbuf: the buffer
            // only ever has to hold one in-flight frame.
            process_rx_buffer();
            if (close_requested) break;
        }
        if (overflow) request_close();
        altcp_recved(tpcb, p->tot_len);
    }
    pbuf_free(p);
}

void WebsocketClient::close_connection() {
    // Main loop only. lwIP teardown must hold the core lock: the CYW43
    // background task can concurrently dispatch a recv/err callback on this
    // pcb.
    cyw43_arch_lwip_begin();
    struct altcp_pcb* pcb = tls_pcb;
    tls_pcb = nullptr;
    if (pcb) {
        altcp_arg(pcb, NULL);
        err_t err = altcp_close(pcb);
        if (err != ERR_OK) {
            // close() only queues a FIN; if it fails the pcb is still alive
            // and would leak (and keep the socket open) without an abort.
            altcp_abort(pcb);
        }
    }
    if (tls_config) {
        altcp_tls_free_config(tls_config);
        tls_config = nullptr;
    }
    if (stream_data) {
        pbuf_free(stream_data);
        stream_data = nullptr;
    }
    is_stream = false;
    cyw43_arch_lwip_end();

    connected_state = 0;
    http_response_complete = false;
    dns_in_progress = false;
    dns_complete = false;
    dns_failed = false;
    close_requested = false;
    rx_size = 0;
}

void WebsocketClient::on_tcp_err(err_t err) {
    log_event(LOG_TCP_ERROR, err);
    // lwIP has already freed the pcb before invoking this callback: forget it
    // WITHOUT closing (use-after-free). Freeing the TLS config allocates/frees
    // memory, so defer it to the main loop via close_requested/poll().
    tls_pcb = nullptr;
    connected_state = 0;
    http_response_complete = false;
    dns_in_progress = false;
    dns_complete = false;
    rx_size = 0;
    close_requested = true;
}

size_t WebsocketClient::build_frame(char* buffer, size_t buffer_len, const char* payload, size_t payload_len, uint8_t opcode) {
    if (mqtt_port) {
        return opcode == WS_OPCODE_PING
                   ? mqtt_build_pingreq(buffer, buffer_len)
                   : mqtt_build_publish(buffer, buffer_len, mqtt_topic_up, payload, payload_len);
    }
    if (buffer_len < 2) return 0;
    buffer[0] = 0x80 | opcode; // FIN + opcode

    size_t header_len = 2;
    if (payload_len < 126) {
        buffer[1] = (char)payload_len;
    } else if (payload_len <= 0xFFFF) {
        // 16-bit extended payload length (126 marker + 2 length bytes, big-endian).
        buffer[1] = 126;
        buffer[2] = (char)((payload_len >> 8) & 0xFF);
        buffer[3] = (char)(payload_len & 0xFF);
        header_len = 4;
    } else {
        // 64-bit lengths are unsupported (and would exceed BUF_SIZE anyway).
        return 0;
    }

    // Masking (client-to-server frames must be masked)
    buffer[1] |= 0x80; // Set MASK bit
    uint32_t mask_key = get_rand_32();
    char* mask_bytes = (char*)&mask_key;
    buffer[header_len++] = mask_bytes[0];
    buffer[header_len++] = mask_bytes[1];
    buffer[header_len++] = mask_bytes[2];
    buffer[header_len++] = mask_bytes[3];

    if (header_len + payload_len > buffer_len) return 0; // Not enough space

    for (size_t i = 0; i < payload_len; ++i) {
        buffer[header_len + i] = payload[i] ^ mask_bytes[i % 4];
    }

    return header_len + payload_len;
}

// Validates the HTTP 101 response and consumes its headers. Returns false when
// the upgrade failed (request_close already set); true when connected.
bool WebsocketClient::handle_upgrade_response() {
    const char* needle = "\r\n\r\n";
    size_t header_end = sizeof(rx_buffer);
    for (size_t i = 0; i + 4 <= rx_size; i++) {
        if (memcmp(rx_buffer + i, needle, 4) == 0) {
            header_end = i;
            break;
        }
    }
    if (header_end == sizeof(rx_buffer)) {
        // Headers still incomplete. Bound them so a garbage peer cannot keep
        // the rx buffer pinned forever.
        if (rx_size > MAX_HTTP_HEADER_BYTES) {
            log_event(LOG_HTTP_HEADERS_TOO_LARGE, 0);
            request_close();
        }
        return false;
    }

    last_http_status = 0;
    bool is_101 = header_end >= 12 && memcmp(rx_buffer, "HTTP/1.1 101", 12) == 0;

    if (is_101) {
        char accept[64];
        char expected[32];
        if (!extract_header_value_raw(rx_buffer, header_end, "sec-websocket-accept",
                                      accept, sizeof(accept)) ||
            !expected_ws_accept(ws_key, expected, sizeof(expected)) ||
            strcmp(accept, expected) != 0) {
            log_event(LOG_HANDSHAKE_ACCEPT_FAIL, 0);
            request_close();
            return false;
        }

        last_http_status = 101;
        http_response_complete = true;
        mark_open();
        // Drop the HTTP response, keep any pipelined WS bytes.
        consume_rx(header_end + 4);
        return true;
    }

    // Non-101: record the status (e.g. 401) and let the caller back off.
    if (header_end > 12) {
        const char* sp = (const char*)memchr(rx_buffer, ' ', header_end);
        if (sp) {
            int status = atoi(sp + 1);
            if (status >= 100 && status <= 599) last_http_status = (uint16_t)status;
        }
    }
    log_event(LOG_HANDSHAKE_REJECT, last_http_status);
    request_close();
    return false;
}

void WebsocketClient::mark_open() {
    uint32_t now = now_ms();
    last_rx_ms = now;
    last_ping_ms = now;
    connected_state = 2;
}

void WebsocketClient::consume_rx(size_t len) {
    if (len < rx_size) {
        memmove(rx_buffer, rx_buffer + len, rx_size - len);
        rx_size -= len;
    } else {
        rx_size = 0;
    }
}

// The same job as process_rx_buffer, for MQTT. The board is connected after the
// broker accepts the subscription. Allocation-free as well.
void WebsocketClient::process_mqtt_rx() {
    MqttPacket packet;
    for (;;) {
        MqttParseResult result = mqtt_parse_packet((const uint8_t*)rx_buffer, rx_size,
                                                   sizeof(rx_buffer), &packet);
        if (result == MqttParseResult::NeedMore) return;
        if (result == MqttParseResult::ProtocolError) {
            log_event(LOG_MQTT_PROTOCOL_ERROR, 0);
            request_close();
            return;
        }
        last_rx_ms = now_ms();

        if (packet.type == MQTT_PUBLISH) {
            // On a full ring the main loop reports the lost message.
            ws_frame_ring_push(WS_OPCODE_TEXT, true, rx_buffer + packet.payload_offset,
                               packet.payload_len);
        } else if (packet.type == MQTT_CONNACK || packet.type == MQTT_SUBACK) {
            if (packet.code != 0) {
                const bool bad_token = packet.type == MQTT_CONNACK &&
                                       (packet.code == MQTT_NOT_AUTHORIZED ||
                                        packet.code == MQTT_BAD_USER_OR_PASSWORD);
                last_http_status = bad_token ? 401 : 503;
                log_event(LOG_MQTT_REFUSED, packet.code);
                request_close();
                return;
            }
            if (packet.type == MQTT_SUBACK) {
                mark_open();
            } else {
                char subscribe[128];
                size_t len = mqtt_build_subscribe(subscribe, sizeof(subscribe), mqtt_topic_down);
                cyw43_arch_lwip_begin();
                err_t err = tls_pcb ? altcp_write(tls_pcb, subscribe, (u16_t)len, TCP_WRITE_FLAG_COPY)
                                    : ERR_CLSD;
                if (err == ERR_OK) altcp_output(tls_pcb);
                cyw43_arch_lwip_end();
                if (err != ERR_OK) {
                    log_event(LOG_UPGRADE_SEND_FAIL, err);
                    request_close();
                    return;
                }
            }
        }
        consume_rx(packet.packet_len);
    }
}

void WebsocketClient::process_rx_buffer() {
    if (mqtt_port) {
        process_mqtt_rx();
        return;
    }
    // First, handle the HTTP upgrade response if we haven't seen it yet.
    if (!http_response_complete) {
        if (!handle_upgrade_response()) return;
    }

    // Process every complete frame currently buffered. Allocation-free: frames
    // are unmasked in place and copied into the SPSC ring consumed by the main
    // loop.
    while (rx_size >= 2) {
        WsFrameHeader header;
        WsFrameParseResult result =
            ws_parse_frame_header((const uint8_t*)rx_buffer, rx_size, &header);
        if (result == WsFrameParseResult::NeedMore) {
            // Incomplete frame: wait for the next TCP segment. The rx buffer
            // only has to hold one in-flight frame.
            return;
        }
        if (result == WsFrameParseResult::ProtocolError) {
            log_event(LOG_FRAME_HEADER_ERROR, 0);
            request_close();
            return;
        }

        // Any complete frame proves the path is alive.
        last_rx_ms = now_ms();

        if (header.masked && header.payload_len > 0) {
            ws_unmask_payload(header.mask,
                              (uint8_t*)rx_buffer + header.payload_offset,
                              header.payload_len);
        }
        const char* payload = rx_buffer + header.payload_offset;
        size_t payload_len = header.payload_len;

        if (header.opcode == WS_OPCODE_TEXT || header.opcode == WS_OPCODE_BINARY ||
            header.opcode == WS_OPCODE_CONTINUATION) {
            if (!ws_frame_ring_push(header.opcode, header.fin, payload, payload_len)) {
                // Ring full (main loop stalled) or a frame larger than a slot.
                // Drop the frame and keep the connection: the main loop turns
                // the overflow flag into a best-effort command_error. (A
                // dropped fragment may later fail reassembly, which the main
                // loop reports as a protocol error.)
            }
        } else if (header.opcode == WS_OPCODE_CLOSE) {
            if (payload_len == 1) {
                // RFC 6455 5.5.1: a 1-byte close payload is a protocol error.
                log_event(LOG_MALFORMED_CLOSE, 0);
                request_close();
                return;
            }
            if (payload_len >= 2) {
                last_close_code = ((uint8_t)payload[0] << 8) | (uint8_t)payload[1];
                log_event(LOG_CLOSE_FRAME, last_close_code);
            }
            request_close();
            return;
        } else if (header.opcode == WS_OPCODE_PING) {
            // Echo the ping payload (control frames are at most 125 bytes).
            send_pong(payload, payload_len);
        } else if (header.opcode == WS_OPCODE_PONG) {
            // Replies to our pings; last_rx_ms above covers liveness.
        }

        consume_rx(header.frame_len);
    }
}

// Static callbacks. lwIP may invoke them with a NULL arg while a connection is
// being torn down; never dereference it (and free the pbuf on the recv path).
err_t WebsocketClient::tcp_connected_callback(void *arg, struct altcp_pcb *tpcb, err_t err) {
    if (!arg) return ERR_OK;
    ((WebsocketClient*)arg)->on_tcp_connected(tpcb, err);
    return ERR_OK;
}

err_t WebsocketClient::tcp_recv_callback(void *arg, struct altcp_pcb *tpcb, struct pbuf *p, err_t err) {
    if (!arg) {
        if (p) pbuf_free(p);
        return ERR_OK;
    }
    ((WebsocketClient*)arg)->on_tcp_recv(tpcb, p, err);
    return ERR_OK;
}

void WebsocketClient::tcp_err_callback(void *arg, err_t err) {
    if (!arg) return;
    ((WebsocketClient*)arg)->on_tcp_err(err);
}

err_t WebsocketClient::tcp_poll_callback(void *arg, struct altcp_pcb *tpcb) {
    return ERR_OK;
}

err_t WebsocketClient::tcp_sent_callback(void *arg, struct altcp_pcb *tpcb, u16_t len) {
    // Not used in this simple implementation
    return ERR_OK;
}

void WebsocketClient::dns_found_callback(const char *name, const ip_addr_t *ipaddr, void *callback_arg) {
    if (!callback_arg) return;
    WebsocketClient* self = (WebsocketClient*)callback_arg;
    // Callback context: store the address and let poll() create the PCB. No
    // allocation here.
    if (!self->dns_in_progress) return;  // late answer for an abandoned lookup
    if (ipaddr) {
        self->remote_addr = *ipaddr;
    }
    self->dns_in_progress = false;
    self->dns_complete = (ipaddr != nullptr);
    if (!ipaddr) {
        // No logging here: printf can allocate on first use and this runs in
        // interrupt context. poll() reports the failure.
        self->dns_failed = true;
    }
}
