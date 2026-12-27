#ifndef PORTAL_SERVER_H
#define PORTAL_SERVER_H

#include "../../../common/portal_page.h"

struct netif;

// The servers of the setup network: DHCP, a DNS that sends every name to the
// board, and the web page. The network interface has the address 192.168.4.1.

struct portal_server_config_t {
    // The values of the page; `error` stays empty.
    portal_page_t page;
    // Stores what the user typed. False: it could not.
    bool (*save)(const char* ssid, const char* password, const char* host);
};

// `config` must live until portal_server_stop().
bool portal_server_start(struct netif* netif, const portal_server_config_t* config);
void portal_server_stop();

// Answers the requests that arrived. Main loop only. True after the user saved
// new settings and the page was sent.
bool portal_server_poll();

#endif  // PORTAL_SERVER_H
