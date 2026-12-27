#ifndef WS_CLIENT_H
#define WS_CLIENT_H

#include "lwip/altcp.h"
#include "lwip/altcp_tls.h"
#include "ws_frame.h"
#include <cstddef>
#include <cstdint>
#include <string>

/**
 * Largest incoming WebSocket message this client buffers, in bytes. Exposed so
 * the connect handshake (src/device_capabilities.cpp) can announce the same
 * number the client enforces; both must equal WS_MAX_MESSAGE_BYTES
 * (ws_frame.h), enforced with static_asserts.
 */
static constexpr size_t WS_CLIENT_MAX_RX_FRAME_BYTES = WS_MAX_MESSAGE_BYTES;

/**
 * The connection to the server. It carries the JSON messages over a WebSocket
 * or, after use_mqtt(), over MQTT (mqtt_packet.h): the rest of the firmware
 * does not see the difference. For a download, connect_stream() uses the same
 * connection for plain HTTP bytes.
 *
 * WebsocketClient threading model
 * -------------------------------
 * lwIP callbacks (connected/recv/err/dns) run on the CYW43 background task,
 * i.e. interrupt context. They must not allocate, throw, print (printf can
 * allocate on first use) or tear down the PCB; log events are recorded and
 * printed by poll() on the main loop.
 * The recv callback only:
 *   - copies pbuf bytes into the fixed rx buffer,
 *   - parses frame headers, unmasks in place, and pushes raw frames into the
 *     bounded SPSC ring owned by src/websocket_handler.cpp,
 *   - answers PINGs (small fixed frame) and sets close_requested on CLOSE or a
 *     protocol error.
 * JSON parsing, fragment assembly and command dispatch run on the main loop
 * (main.cpp). PCB/TLS setup and teardown run on the main loop too (poll()).
 *
 * Fields written by the callbacks and read by the main loop are volatile.
 */
class WebsocketClient {
public:
    WebsocketClient();
    ~WebsocketClient();

    /** Uses the MQTT broker of the server on this port. Before connect(). */
    void use_mqtt(uint16_t port, const char* project_id, const char* device_id);
    bool connect(const char* host, const char* path, const char* token);
    /**
     * Sends `request` (whole, with its headers) to the HTTPS port of the server
     * and leaves the answer for read(). Until close_connection().
     */
    bool connect_stream(const char* host, const std::string& request);
    /**
     * Next bytes of the answer; 0 when there are none now. The server sends only
     * as much as fits in the memory until they are read. Main loop only.
     */
    size_t read(uint8_t* out, size_t size);
    void poll();
    bool send_text(const char* payload);
    bool send_ping();
    bool is_connected() const;
    // DNS lookup, TCP connect or the HTTP upgrade is in flight. The caller
    // must not start another connect() meanwhile.
    bool is_connecting() const;
    // Ask the main loop to tear the connection down. Safe from callbacks.
    void request_close();
    // Main loop only.
    void close_connection();

    // Rate limiting support
    volatile uint16_t last_close_code = 0;
    volatile uint32_t rate_limit_retry_after_ms = 0;

    // HTTP status of the last handshake response (0 if none was received). A
    // broker that refuses the token counts as 401.
    volatile uint16_t last_http_status = 0;

private:
    char ws_key[32];           // base64 of 16 random bytes (24 chars + NUL)
    // The first bytes on the wire: the upgrade request or the MQTT login. Built
    // once on the main loop.
    std::string greeting;

    uint16_t mqtt_port = 0;  // 0: WebSocket
    char mqtt_identity[72] = "";
    char mqtt_topic_up[96] = "";
    char mqtt_topic_down[96] = "";

    struct altcp_pcb* volatile tls_pcb;
    struct altcp_tls_config* volatile tls_config;
    // Plain-WS support for self-hosted servers: an explicit port in the host
    // (e.g. "192.168.1.10:8080") selects plain TCP; a bare hostname uses TLS
    // on 443 with the embedded CA bundle (same heuristic as the ESP32 client).
    bool use_tls;
    ip_addr_t remote_addr;
    std::string host;
    uint16_t port;
    std::string path;
    std::string token;

    bool is_stream = false;
    // Bytes that arrived and were not read. Changed with the lwIP lock held.
    struct pbuf* stream_data = nullptr;

    volatile uint8_t connected_state;  // 0 idle, 1 connecting, 2 open
    volatile bool http_response_complete;
    volatile bool dns_in_progress;
    volatile bool dns_complete;
    volatile bool dns_failed;
    volatile bool close_requested;
    volatile uint32_t last_rx_ms;
    volatile uint32_t connect_started_ms;
    volatile uint32_t last_ping_ms;

    // Interrupt-context logging: callbacks only record the last event; poll()
    // (main loop) prints it. printf may allocate on first use, which must not
    // happen on the CYW43 background task.
    enum LogCode : uint8_t {
        LOG_NONE = 0,
        LOG_TCP_CONNECT_FAIL,
        LOG_UPGRADE_SEND_FAIL,
        LOG_HANDSHAKE_ACCEPT_FAIL,
        LOG_HANDSHAKE_REJECT,
        LOG_HTTP_HEADERS_TOO_LARGE,
        LOG_FRAME_HEADER_ERROR,
        LOG_CLOSE_FRAME,
        LOG_MALFORMED_CLOSE,
        LOG_RX_OVERFLOW,
        LOG_TCP_ERROR,
        LOG_MQTT_REFUSED,
        LOG_MQTT_PROTOCOL_ERROR,
    };
    volatile uint8_t pending_log;
    volatile int32_t pending_log_detail;

    void log_event(uint8_t code, int32_t detail);
    void drain_log();

    char rx_buffer[WS_MAX_MESSAGE_BYTES + 96];  // plus the header and the MQTT topic
    size_t rx_size;  // only touched from the recv callback

    static err_t tcp_connected_callback(void *arg, struct altcp_pcb *tpcb, err_t err);
    static err_t tcp_recv_callback(void *arg, struct altcp_pcb *tpcb, struct pbuf *p, err_t err);
    static void tcp_err_callback(void *arg, err_t err);
    static err_t tcp_poll_callback(void *arg, struct altcp_pcb *tpcb);
    static err_t tcp_sent_callback(void *arg, struct altcp_pcb *tpcb, u16_t len);
    static void dns_found_callback(const char *name, const ip_addr_t *ipaddr, void *callback_arg);

    void on_tcp_connected(struct altcp_pcb *tpcb, err_t err);
    void on_tcp_recv(struct altcp_pcb *tpcb, struct pbuf *p, err_t err);
    void on_tcp_err(err_t err);
    // Creates the PCB/TLS context and starts the TCP connect. Main loop only
    // (it allocates the TLS config), called from poll() once DNS resolves.
    void start_connection();
    // Handshake + frame processing, allocation-free: safe in the recv callback.
    void process_rx_buffer();
    bool handle_upgrade_response();  // true when the upgrade succeeded
    void process_mqtt_rx();
    void consume_rx(size_t len);
    void read_address(const char* host);
    bool start_attempt();
    void mark_open();
    bool build_upgrade_request(const char* host, const char* path, const char* token);

    size_t build_frame(char* buffer, size_t buffer_len, const char* payload, size_t payload_len, uint8_t opcode);
    bool send_frame_buffered(uint8_t opcode, const char* payload, size_t len,
                             char* buffer, size_t buffer_len);
    bool send_pong(const char* payload, size_t len);
};

#endif // WS_CLIENT_H
