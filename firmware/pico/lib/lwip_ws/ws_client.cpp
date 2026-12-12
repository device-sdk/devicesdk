#include "ws_client.h"
#include "pico/cyw43_arch.h"
#include "pico/rand.h"
#include "pico/time.h"
#include "lwip/dns.h"
#include "lwip/altcp_tcp.h"
#include <cstring>
#include <cstdlib>
#include <cctype>
#include <algorithm>
#include "base64.h"
#include "mbedtls/sha1.h"
#include "mbedtls/ssl.h"
#include "websocket_handler.h"
#include "ca_cert.h"

#define WEBSOCKET_OPCODE_TEXT WS_OPCODE_TEXT
// Big enough to hold a fully-masked text frame for the largest response we
// emit. A spi/uart read result of 256 bytes serialises to ~1.8 KB of hex
// strings, so 4 KB leaves comfortable headroom.
#define BUF_SIZE 4096
// Room for one maximum-sized frame plus its header (and the mask key).
#define MAX_RX_BUFFER_SIZE (WS_MAX_MESSAGE_BYTES + 32)
static_assert(WS_MAX_MESSAGE_BYTES == WS_CLIENT_MAX_RX_FRAME_BYTES,
              "announced max_frame_bytes must match the WS frame limit");
#define MAX_TX_QUEUE_SIZE 10

// Dead-socket detection: the server PONGs our protocol-level PING frames, so a
// connected socket must receive frames regularly. If nothing arrives for 3x the
// protocol ping interval (60s), the path is considered dead (silent NAT idle
// drop) and the connection is closed so the caller reconnects.
#define DEAD_SOCKET_TIMEOUT_MS 180000
#define WS_PING_INTERVAL_MS 60000
// DNS + TCP + TLS + HTTP upgrade must finish inside this window. Without it a
// stuck DNS lookup or half-open TCP connect blocks the caller's reconnect
// state machine indefinitely.
#define CONNECT_TIMEOUT_MS 15000

// WebSocket GUID (RFC 6455 4.2.2) appended to the client key to compute
// Sec-WebSocket-Accept.
#define WS_GUID "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

// Forward declarations (defined below process_rx_buffer which uses them).
static std::string extract_header_value(const std::string& headers, const char* name);
static std::string expected_ws_accept(const std::string& key);

WebsocketClient::WebsocketClient()
    : tls_pcb(nullptr), tls_config(nullptr), use_tls(true), port(443),
      connected_state(0), http_response_complete(false), in_callback(false) {}

WebsocketClient::~WebsocketClient() {
    // Teardown mutates lwIP state (altcp_close frees the pcb), so it must
    // hold the lwIP lock like every other main-loop lwIP call. Safe to take
    // here: this runs from the main loop, never from an lwIP callback.
    cyw43_arch_lwip_begin();
    if (tls_pcb) {
        altcp_close(tls_pcb);
    }
    if (tls_config) {
        altcp_tls_free_config(tls_config);
        tls_config = nullptr;
    }
    cyw43_arch_lwip_end();
}

bool WebsocketClient::connect(const char* host, const char* path, const char* token) {
    // Never start a second lookup/PCB while DNS, TCP or the upgrade is in
    // flight: a slow DNS answer used to leave an orphaned PCB behind.
    if (connected_state != 0) {
        return false;
    }

    // Parse port from host if present (e.g. "192.168.1.10:8080").
    // An explicit port means a self-hosted server on the LAN -> plain WS;
    // a bare hostname means TLS on 443 (same heuristic as the ESP32 client).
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
        this->use_tls = false;
    } else {
        this->host = host_str;
    }

    printf("[WS] connecting to %s://%s:%d%s\n",
           use_tls ? "wss" : "ws", this->host.c_str(), (int)this->port, path);
    size_t token_len = strlen(token);
    printf("[WS] using api token ...%s\n",
           token_len >= 4 ? token + token_len - 4 : "????");

    this->path = path;
    this->token = token;
    this->ws_key.clear();
    this->last_http_status = 0;
    this->close_requested = false;
    this->dns_in_progress = true;
    this->connect_started_ms = to_ms_since_boot(get_absolute_time());
    this->connected_state = 1;

    cyw43_arch_lwip_begin();
    err_t err = dns_gethostbyname(this->host.c_str(), &remote_addr, dns_found_callback, this);
    cyw43_arch_lwip_end();

    if (err == ERR_OK) {
        on_dns_found(&remote_addr);
    } else if (err != ERR_INPROGRESS) {
        printf("[WS] DNS request failed: %s (err=%d)\n", lwip_strerr(err), (int)err);
        dns_in_progress = false;
        connected_state = 0;
        return false;
    }
    return true;
}

void WebsocketClient::poll() {
    uint32_t now = to_ms_since_boot(get_absolute_time());

    // Deferred teardown: callbacks only set the flag, the main loop closes.
    if (close_requested) {
        close_connection();
        return;
    }

    if (connected_state == 1) {
        if ((uint32_t)(now - connect_started_ms) > CONNECT_TIMEOUT_MS) {
            printf("[WS] Connect/handshake timed out after %u ms\n",
                   (unsigned int)CONNECT_TIMEOUT_MS);
            close_connection();
        }
        // Nothing else to do until the upgrade completes.
        return;
    }

    if (!is_connected() || !tls_pcb) {
        return;
    }

    // Dead-socket detection: the server PONGs our protocol-level pings, so a
    // live connection receives frames regularly. After a silent NAT idle-drop
    // the Pico would otherwise stay "connected" forever - the server's crons
    // stay cancelled while the dashboard shows the device online. Closing here
    // routes through the caller's reconnect path.
    if ((uint32_t)(now - last_rx_ms) > DEAD_SOCKET_TIMEOUT_MS) {
        printf("[WS] No frame received for %u ms, closing dead connection\n",
               (unsigned int)DEAD_SOCKET_TIMEOUT_MS);
        close_connection();
        return;
    }

    // Keepalive: also warms the NAT mapping.
    if ((uint32_t)(now - last_ping_ms) > WS_PING_INTERVAL_MS) {
        send_ping();
        last_ping_ms = now;
    }

    // Process queued messages from the main loop
    cyw43_arch_lwip_begin();
    if (discard_pending_tx) {
        while (!tx_queue.empty()) {
            tx_queue.pop();
        }
        discard_pending_tx = false;
    }
    while (!tx_queue.empty()) {
        std::string msg = tx_queue.front();
        tx_queue.pop();

        char buffer[BUF_SIZE];
        size_t frame_len = build_frame(buffer, BUF_SIZE, msg.c_str(), msg.length(),
                                       WEBSOCKET_OPCODE_TEXT);
        if (frame_len > 0) {
            altcp_write(tls_pcb, buffer, frame_len, TCP_WRITE_FLAG_COPY);
        }
    }
    altcp_output(tls_pcb);
    cyw43_arch_lwip_end();

    // Trigger another poll to actually transmit the data
    cyw43_arch_poll();
}

bool WebsocketClient::send_text(const char* payload) {
    if (!is_connected() || !tls_pcb || close_requested) {
        return false;
    }

    // If we're in a callback, queue the message for later sending
    if (in_callback) {
        while (tx_queue.size() >= MAX_TX_QUEUE_SIZE) {
            tx_queue.pop();  // Drop oldest message
        }
        tx_queue.push(std::string(payload));
        return true;
    }

    // Send directly from main loop context
    return send_text_internal(payload);
}

bool WebsocketClient::send_text_internal(const char* payload) {
    char buffer[BUF_SIZE];
    return send_frame_buffered(WEBSOCKET_OPCODE_TEXT, payload, strlen(payload),
                               buffer, sizeof(buffer));
}

// Protocol-level PING: the server's WebSocket stack answers with a PONG
// automatically, which keeps the NAT mapping warm and feeds the dead-socket
// detection in poll().
bool WebsocketClient::send_ping() {
    return send_ctrl_frame(WS_OPCODE_PING, nullptr, 0);
}

// Reply to a server PING (RFC 6455 5.5.3); echo the ping payload if present.
bool WebsocketClient::send_pong(const char* payload, size_t len) {
    return send_ctrl_frame(WS_OPCODE_PONG, payload, len);
}

// Send a control frame (PING/PONG). Control frames are at most 125 bytes, so
// a small stack buffer is enough - this path can run from the recv callback
// on the CYW43 background task, which must not see multi-KB stack frames.
bool WebsocketClient::send_ctrl_frame(uint8_t opcode, const char* payload, size_t len) {
    char buffer[256];
    return send_frame_buffered(opcode, payload, len, buffer, sizeof(buffer));
}

// Low-level frame sender. Safe to call from the recv callback (the same
// cyw43_arch_lwip_begin/end pattern on_tcp_connected uses); the tx_queue path
// is reserved for payload messages built on the main loop.
bool WebsocketClient::send_frame_buffered(uint8_t opcode, const char* payload, size_t len,
                                          char* buffer, size_t buffer_len) {
    if (!is_connected() || !tls_pcb || close_requested) {
        return false;
    }

    size_t frame_len = build_frame(buffer, buffer_len, payload, len, opcode);

    if (frame_len == 0) {
        return false;
    }

    cyw43_arch_lwip_begin();
    err_t write_err = altcp_write(tls_pcb, buffer, frame_len, TCP_WRITE_FLAG_COPY);
    err_t output_err = ERR_OK;
    if (write_err == ERR_OK) {
        output_err = altcp_output(tls_pcb);
    }
    cyw43_arch_lwip_end();

    return (write_err == ERR_OK && output_err == ERR_OK);
}

bool WebsocketClient::is_connected() const {
    return connected_state == 2;
}

bool WebsocketClient::is_connecting() const {
    return connected_state == 1;
}

void WebsocketClient::on_dns_found(const ip_addr_t *ipaddr) {
    // Ignore a late answer for a lookup that was abandoned (connect timeout,
    // close, reconnect): building a PCB here would leak a second connection.
    if (!dns_in_progress) return;
    dns_in_progress = false;
    if (ipaddr) {
        remote_addr = *ipaddr;

        if (use_tls) {
            // Create TLS config with embedded root CA for server certificate verification
            tls_config = altcp_tls_create_config_client(ca_cert_pem, ca_cert_pem_len);
            if (!tls_config) {
                request_close();
                return;
            }

            tls_pcb = altcp_tls_new(tls_config, IPADDR_TYPE_ANY);
            if (!tls_pcb) {
                altcp_tls_free_config(tls_config);
                tls_config = nullptr;
                request_close();
                return;
            }

            // Pin the certificate chain to the configured hostname; without
            // this, any certificate chaining to the embedded CA would be
            // accepted for any name. The RPi lwIP fork has no
            // altcp_tls_set_hostname, so reach the mbedTLS ssl context through
            // the public altcp_tls_context() accessor and set the hostname
            // there - before the handshake that altcp_connect starts.
            mbedtls_ssl_context *ssl_ctx =
                (mbedtls_ssl_context *)altcp_tls_context(tls_pcb);
            if (!ssl_ctx || this->host.empty()) {
                printf("[WS] TLS hostname verification unavailable, aborting connection\n");
                request_close();
                return;
            }
            int hn_err = mbedtls_ssl_set_hostname(ssl_ctx, this->host.c_str());
            if (hn_err != 0) {
                printf("[WS] Failed to set TLS hostname (mbedtls rc=%d), aborting connection\n", hn_err);
                request_close();
                return;
            }
        } else {
            // Plain TCP for self-hosted servers without TLS (host had a port).
            tls_pcb = altcp_tcp_new_ip_type(IPADDR_TYPE_ANY);
            if (!tls_pcb) {
                request_close();
                return;
            }
        }

        altcp_arg(tls_pcb, this);
        altcp_poll(tls_pcb, tcp_poll_callback, 1);
        altcp_sent(tls_pcb, tcp_sent_callback);
        altcp_recv(tls_pcb, tcp_recv_callback);
        altcp_err(tls_pcb, tcp_err_callback);

        cyw43_arch_lwip_begin();
        connected_state = 1;
        altcp_connect(tls_pcb, &remote_addr, this->port, tcp_connected_callback);
        cyw43_arch_lwip_end();
    } else {
        printf("[WS] DNS lookup failed for %s\n", this->host.c_str());
        connected_state = 0;
    }
}

void WebsocketClient::on_tcp_connected(struct altcp_pcb *tpcb, err_t err) {
    if (err != ERR_OK) {
        printf("[WS] TCP connect failed: %s (err=%d)\n", lwip_strerr(err), (int)err);
        request_close();
        return;
    }

    // RFC 6455 requires a fresh random 16-byte key per connection; the fixed
    // sample key was a spec nonce, not a valid client value. pico_rand draws
    // from the hardware RNG.
    uint8_t key_bytes[16];
    for (int i = 0; i < 4; i++) {
        uint32_t r = get_rand_32();
        memcpy(&key_bytes[i * 4], &r, 4);
    }
    this->ws_key = base64_encode(key_bytes, sizeof(key_bytes));

    char buffer[BUF_SIZE];
    int len = snprintf(buffer, BUF_SIZE,
                     "GET %s HTTP/1.1\r\n"
                     "Host: %s\r\n"
                     "Upgrade: websocket\r\n"
                     "Connection: Upgrade\r\n"
                     "Sec-WebSocket-Key: %s\r\n"
                     "Sec-WebSocket-Version: 13\r\n"
                     "Authorization: Bearer %s\r\n\r\n",
                     path.c_str(), host.c_str(), ws_key.c_str(), token.c_str());

    cyw43_arch_lwip_begin();
    altcp_write(tpcb, buffer, len, TCP_WRITE_FLAG_COPY);
    altcp_output(tpcb);  // Flush the upgrade request immediately
    cyw43_arch_lwip_end();
}

void WebsocketClient::on_tcp_recv(struct altcp_pcb *tpcb, struct pbuf *p, err_t err) {
    if (!p) {
        // Remote closed the connection. Defer teardown to the main loop.
        request_close();
        return;
    }

    cyw43_arch_lwip_check();
    in_callback = true;  // Mark that we're in callback context

    if (p->tot_len > 0) {
        if (rx_buffer.size() + p->tot_len > MAX_RX_BUFFER_SIZE) {
            // Every accepted frame fits the buffer by construction, so this
            // is either garbage or a desynced stream: drop the connection
            // instead of clearing the buffer mid-frame and misparsing.
            printf("[WS] RX buffer overflow (%u + %u > %u), closing connection\n",
                   (unsigned int)rx_buffer.size(), (unsigned int)p->tot_len,
                   (unsigned int)MAX_RX_BUFFER_SIZE);
            request_close();
        } else {
            // Copy all data from the pbuf chain
            struct pbuf *q = p;
            while (q != NULL) {
                rx_buffer.insert(rx_buffer.end(), (char*)q->payload,
                                 (char*)q->payload + q->len);
                q = q->next;
            }
        }
        altcp_recved(tpcb, p->tot_len);
    }
    pbuf_free(p);

    // Process the received data (unless a callback above asked for teardown)
    if (!close_requested) {
        process_rx_buffer();
    }

    in_callback = false;  // Clear callback context flag
}

void WebsocketClient::request_close() {
    // Callback-safe: never tears down the PCB here (that runs from the main
    // loop in poll(), outside the lwIP callback that may have been invoked
    // from the CYW43 background task).
    close_requested = true;
}

void WebsocketClient::close_connection() {
    // lwIP teardown must hold the core lock: this runs from the main loop
    // (dead-socket path in poll(), reconnect in connect()), where the CYW43
    // background task can concurrently dispatch a recv/err callback on this
    // pcb. The SDK documents locking as "not necessary (but harmless)" from
    // within lwIP callbacks.
    cyw43_arch_lwip_begin();
    if (tls_pcb) {
        altcp_arg(tls_pcb, NULL);
        altcp_close(tls_pcb);
        tls_pcb = nullptr;
    }
    if (tls_config) {
        altcp_tls_free_config(tls_config);
        tls_config = nullptr;
    }
    cyw43_arch_lwip_end();
    connected_state = 0;
    http_response_complete = false;
    dns_in_progress = false;
    close_requested = false;
    assembler.reset();
    // Stale queued responses must not flush onto the next connection. The
    // drain happens in poll() (main loop) - tx_queue must never be mutated
    // from the lwIP callback context.
    discard_pending_tx = true;
    rx_buffer.clear();
    rx_buffer.shrink_to_fit();
}

void WebsocketClient::on_tcp_err(err_t err) {
    printf("[WS] connection error: %s (err=%d)\n", lwip_strerr(err), (int)err);
    // The pcb is already freed by lwIP when this runs; forget it WITHOUT
    // closing (that would be a use-after-free). Freeing the TLS config is a
    // separate allocation and is safe.
    tls_pcb = nullptr;
    if (tls_config) {
        altcp_tls_free_config(tls_config);
        tls_config = nullptr;
    }
    connected_state = 0;
    http_response_complete = false;
    dns_in_progress = false;
    close_requested = false;
    assembler.reset();
    // Same as close_connection(): stale queued responses must not survive
    // into the next connection.
    discard_pending_tx = true;
    rx_buffer.clear();
    rx_buffer.shrink_to_fit();
}

size_t WebsocketClient::build_frame(char* buffer, size_t buffer_len, const char* payload, size_t payload_len, uint8_t opcode) {
    buffer[0] = 0x80 | opcode; // FIN + opcode

    size_t header_len = 2;
    if (payload_len < 126) {
        buffer[1] = (char)payload_len;
    } else if (payload_len <= 0xFFFF) {
        // 16-bit extended payload length (126 marker + 2 length bytes, big-endian).
        // Without this, any frame >= 126 bytes (e.g. nearly every command_ack,
        // which carries the server's 36-char id) was silently dropped.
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

void WebsocketClient::process_rx_buffer() {
    // First, handle the HTTP upgrade response if we haven't seen it yet
    if (!http_response_complete) {
        // Look for the end of HTTP headers (\r\n\r\n) without copying entire buffer
        const char* needle = "\r\n\r\n";
        auto it = std::search(rx_buffer.begin(), rx_buffer.end(), needle, needle + 4);
        if (it == rx_buffer.end()) {
            // Haven't received complete HTTP response yet
            return;
        }
        size_t header_end = std::distance(rx_buffer.begin(), it);

        // Match the status line exactly rather than substring-searching "101",
        // which would accept e.g. a "401" rendered inside a body line.
        std::string header(rx_buffer.begin(), rx_buffer.begin() + header_end);
        last_http_status = 0;
        if (header.compare(0, 12, "HTTP/1.1 101") == 0) {
            // Validate Sec-WebSocket-Accept (RFC 6455 4.2.2): SHA1 of
            // key + GUID, base64-encoded. Guards against a non-WebSocket
            // proxy or wrong server answering the upgrade.
            std::string accept = extract_header_value(header, "sec-websocket-accept");
            if (accept.empty() || accept != expected_ws_accept(this->ws_key)) {
                printf("[WS] Handshake failed: invalid Sec-WebSocket-Accept\n");
                last_http_status = 0;
                request_close();
                return;
            }

            last_http_status = 101;
            connected_state = 2;
            http_response_complete = true;
            // Start the keepalive timers now; every complete frame below
            // refreshes last_rx_ms.
            uint32_t now = to_ms_since_boot(get_absolute_time());
            last_rx_ms = now;
            last_ping_ms = now;

            // Remove the HTTP response from the buffer, keep any remaining data
            size_t ws_data_start = header_end + 4; // Skip \r\n\r\n
            if (ws_data_start < rx_buffer.size()) {
                rx_buffer.erase(rx_buffer.begin(), rx_buffer.begin() + ws_data_start);
                rx_buffer.shrink_to_fit();
            } else {
                rx_buffer.clear();
                rx_buffer.shrink_to_fit();
                return;
            }
        } else {
            // Record the HTTP status (e.g. 401 when the API token is rejected)
            // so the caller can tell auth failures from network errors.
            size_t sp = header.find(' ');
            if (sp != std::string::npos && header.size() >= sp + 4) {
                int status = atoi(header.c_str() + sp + 1);
                if (status >= 100 && status <= 599) {
                    last_http_status = (uint16_t)status;
                }
            }
            printf("[WS] Handshake rejected with HTTP %u\n", (unsigned)last_http_status);
            request_close();
            return;
        }
    }

    // Now process WebSocket frames
    while (rx_buffer.size() >= 2) {
        size_t consumed = parse_frame(rx_buffer.data(), rx_buffer.size());
        if (consumed == 0) {
            // Not enough data for a complete frame, wait for more - or a
            // protocol error asked for the connection to be torn down.
            break;
        }
        // parse_frame() may have requested teardown (Close frame, protocol
        // error), which leaves rx_buffer intact until poll() closes it.
        if (close_requested) {
            break;
        }
        rx_buffer.erase(rx_buffer.begin(), rx_buffer.begin() + consumed);
    }
}

size_t WebsocketClient::parse_frame(const char* buffer, size_t len) {
    WsFrameHeader header;
    WsFrameParseResult result =
        ws_parse_frame_header((const uint8_t*)buffer, len, &header);
    if (result == WsFrameParseResult::NeedMore) return 0;
    if (result == WsFrameParseResult::ProtocolError) {
        printf("[WS] Protocol error in frame header, closing connection\n");
        request_close();
        return 0;
    }

    // Any complete frame proves the path is alive; refresh the dead-socket
    // timer here.
    last_rx_ms = to_ms_since_boot(get_absolute_time());

    if (header.opcode == WS_OPCODE_TEXT || header.opcode == WS_OPCODE_BINARY ||
        header.opcode == WS_OPCODE_CONTINUATION) {
        std::string payload;
        if (header.payload_len > 0) {
            payload.assign(buffer + header.payload_offset, header.payload_len);
            if (header.masked) {
                ws_unmask_payload(header.mask, (uint8_t*)&payload[0], payload.size());
            }
        }

        WsMessageAssembler::Result ar =
            assembler.add(header, (const uint8_t*)payload.data());
        if (ar == WsMessageAssembler::Result::ProtocolError) {
            printf("[WS] %s, closing connection\n",
                   assembler.error() ? assembler.error() : "protocol error");
            request_close();
            return 0;
        }
        if (ar == WsMessageAssembler::Result::Complete) {
            // Hand the raw bytes to the main loop: JSON parsing and command
            // dispatch must not run on the CYW43 background task, whose stack
            // cannot hold picojson plus a command handler.
            queue_ws_message((const char*)assembler.data(), assembler.size());
            assembler.reset();
        }
    } else if (header.opcode == WS_OPCODE_CLOSE) {
        // Close frame - parse close code from payload (first 2 bytes, big-endian)
        if (header.payload_len >= 2) {
            last_close_code = ((uint8_t)buffer[header.payload_offset] << 8) |
                              (uint8_t)buffer[header.payload_offset + 1];
            printf("[WS] Close frame received with code: %u\n", last_close_code);
        }
        request_close();
    } else if (header.opcode == WS_OPCODE_PING) {
        // Reply with a Pong (RFC 6455 5.5.3) so the server's liveness checks
        // pass. Control frames are at most 125 bytes.
        const char* payload = header.payload_len > 0
                                  ? buffer + header.payload_offset
                                  : nullptr;
        if (header.masked && header.payload_len > 0) {
            char tmp[126];
            memcpy(tmp, buffer + header.payload_offset, header.payload_len);
            ws_unmask_payload(header.mask, (uint8_t*)tmp, header.payload_len);
            send_pong(tmp, header.payload_len);
        } else {
            send_pong(payload, header.payload_len);
        }
    } else if (header.opcode == WS_OPCODE_PONG) {
        // Replies to our pings; last_rx_ms above covers liveness.
    }

    return header.frame_len;
}

// Case-insensitive header lookup returning the trimmed value after "name:".
// Returns an empty string when the header is absent.
static std::string extract_header_value(const std::string& headers, const char* name) {
    std::string lower_headers = headers;
    // Cast through unsigned char: std::tolower is UB for negative (non-ASCII)
    // char values.
    std::transform(lower_headers.begin(), lower_headers.end(), lower_headers.begin(),
                   [](unsigned char c) { return (char)std::tolower(c); });
    std::string needle = std::string(name) + ":";
    size_t pos = lower_headers.find(needle);
    if (pos == std::string::npos) return "";

    size_t start = pos + needle.size();
    while (start < headers.size() && (headers[start] == ' ' || headers[start] == '\t')) {
        start++;
    }
    size_t end = start;
    while (end < headers.size() && headers[end] != '\r' && headers[end] != '\n') {
        end++;
    }
    return headers.substr(start, end - start);
}

// Expected Sec-WebSocket-Accept value for our key (RFC 6455 4.2.2).
static std::string expected_ws_accept(const std::string& key) {
    std::string data = key + WS_GUID;
    unsigned char sha[20];
    mbedtls_sha1((const unsigned char*)data.data(), data.size(), sha);
    return base64_encode(sha, sizeof(sha));
}


// Static callbacks
err_t WebsocketClient::tcp_connected_callback(void *arg, struct altcp_pcb *tpcb, err_t err) {
    ((WebsocketClient*)arg)->on_tcp_connected(tpcb, err);
    return ERR_OK;
}

err_t WebsocketClient::tcp_recv_callback(void *arg, struct altcp_pcb *tpcb, struct pbuf *p, err_t err) {
    ((WebsocketClient*)arg)->on_tcp_recv(tpcb, p, err);
    return ERR_OK;
}

void WebsocketClient::tcp_err_callback(void *arg, err_t err) {
    // lwIP has already freed the pcb before invoking the error callback, so we
    // must NOT call altcp_close()/altcp_arg() on it (use-after-free). Just drop
    // our reference and tear down the rest of the connection state.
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
    ((WebsocketClient*)callback_arg)->on_dns_found(ipaddr);
}
