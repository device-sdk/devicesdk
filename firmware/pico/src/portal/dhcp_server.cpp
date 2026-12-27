#include "dhcp_server.h"

#include <string.h>

namespace {

// Message layout of RFC 2131.
constexpr size_t kYourIp = 16, kServerIp = 20, kClientMac = 28, kCookie = 236, kOptions = 240;
constexpr uint8_t kMagicCookie[4] = {99, 130, 83, 99};
constexpr uint8_t kLeaseSeconds[4] = {0, 0, 14, 16};  // one hour

enum option_t : uint8_t {
    kPad = 0,
    kSubnetMask = 1,
    kRouter = 3,
    kDns = 6,
    kRequestedIp = 50,
    kLeaseTime = 51,
    kMessageType = 53,
    kServerId = 54,
    kCaptivePortal = 114,
    kEnd = 255,
};
enum message_t : uint8_t { kDiscover = 1, kOffer, kRequest, kDecline, kAck, kNak };

const uint8_t* find_option(const uint8_t* message, size_t size, uint8_t wanted, uint8_t length) {
    size_t at = kOptions;
    while (at < size && message[at] != kEnd) {
        if (message[at] == kPad) {
            at++;
            continue;
        }
        if (at + 2 > size || at + 2 + message[at + 1] > size) return nullptr;
        if (message[at] == wanted) return message[at + 1] == length ? message + at + 2 : nullptr;
        at += 2 + message[at + 1];
    }
    return nullptr;
}

uint8_t* put(uint8_t* at, uint8_t option, const void* data, uint8_t length) {
    *at++ = option;
    *at++ = length;
    memcpy(at, data, length);
    return at + length;
}

// The same phone always gets the same address.
uint8_t lease_of(dhcp_server_t* server, const uint8_t* mac) {
    for (uint8_t i = 0; i < server->count; i++) {
        if (memcmp(server->macs[i], mac, 6) == 0) return i;
    }
    uint8_t lease = server->count;
    if (lease < DHCP_LEASES) {
        server->count++;
    } else {
        lease = server->oldest;
        server->oldest = (server->oldest + 1) % DHCP_LEASES;
    }
    memcpy(server->macs[lease], mac, 6);
    return lease;
}

}  // namespace

size_t dhcp_server_reply(dhcp_server_t* server, const uint8_t* request, size_t size,
                         uint8_t out[DHCP_REPLY_MAX]) {
    if (size < kOptions || request[0] != 1 || request[1] != 1 || request[2] != 6 ||
        memcmp(request + kCookie, kMagicCookie, sizeof(kMagicCookie)) != 0) {
        return 0;
    }
    const uint8_t* type = find_option(request, size, kMessageType, 1);
    if (!type || (*type != kDiscover && *type != kRequest)) return 0;
    const uint8_t* chosen = find_option(request, size, kServerId, 4);
    if (chosen && memcmp(chosen, server->server_ip, 4) != 0) return 0;  // For another server

    uint8_t ip[4];
    memcpy(ip, server->server_ip, 4);
    ip[3] = DHCP_FIRST_HOST + lease_of(server, request + kClientMac);

    uint8_t answer = kOffer;
    if (*type == kRequest) {
        // A phone that comes from another network asks for its old address.
        const uint8_t* wanted = find_option(request, size, kRequestedIp, 4);
        answer = wanted && memcmp(wanted, ip, 4) != 0 ? kNak : kAck;
    }

    memset(out, 0, DHCP_REPLY_MAX);
    out[0] = 2;
    memcpy(out + 1, request + 1, 2);
    memcpy(out + 4, request + 4, 4);    // transaction
    memcpy(out + 10, request + 10, 2);  // flags
    memcpy(out + kClientMac, request + kClientMac, 16);
    memcpy(out + kCookie, kMagicCookie, sizeof(kMagicCookie));
    uint8_t* at = put(out + kOptions, kMessageType, &answer, 1);
    at = put(at, kServerId, server->server_ip, 4);
    if (answer != kNak) {
        static const uint8_t mask[4] = {255, 255, 255, 0};
        memcpy(out + kYourIp, ip, 4);
        memcpy(out + kServerIp, server->server_ip, 4);
        at = put(at, kLeaseTime, kLeaseSeconds, 4);
        at = put(at, kSubnetMask, mask, 4);
        at = put(at, kRouter, server->server_ip, 4);
        at = put(at, kDns, server->server_ip, 4);
        const size_t url = strlen(server->portal_url);
        if (url < 40) at = put(at, kCaptivePortal, server->portal_url, (uint8_t)url);
    }
    *at++ = kEnd;
    const size_t used = (size_t)(at - out);
    return used < 300 ? 300 : used;  // BOOTP clients drop shorter messages
}
