#ifndef DHCP_SERVER_H
#define DHCP_SERVER_H

#include <stddef.h>
#include <stdint.h>

// The DHCP server of the setup network. Pure: it only builds the answers.

#define DHCP_LEASES 4
#define DHCP_FIRST_HOST 2         // 192.168.4.2 and up
#define DHCP_MESSAGE_MAX 548      // what every client accepts
#define DHCP_REPLY_MAX 320

struct dhcp_server_t {
    uint8_t server_ip[4];
    const char* portal_url;  // option 114, opens the page on the phone
    uint8_t macs[DHCP_LEASES][6];
    uint8_t count;
    uint8_t oldest;  // the lease that a new phone takes when all are in use
};

// Returns the size of the answer, or 0 for none. Send it as a broadcast: the
// client has no address yet.
size_t dhcp_server_reply(dhcp_server_t* server, const uint8_t* request, size_t size,
                         uint8_t out[DHCP_REPLY_MAX]);

#endif  // DHCP_SERVER_H
