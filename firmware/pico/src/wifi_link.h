#ifndef WIFI_LINK_H
#define WIFI_LINK_H

// The Wi-Fi of the board, without waiting: it joins the known network, tries
// again when the link is lost, and opens a setup network when it can't join.
//
// The setup network appears one minute after the start (at once when no Wi-Fi
// is known) and only when the board was not online since then. While it is
// open the board does not look for the known Wi-Fi; when nobody uses it for
// five minutes, it closes for a minute to try again.

// `setup_allowed`: false while an update waits for its confirmation.
void wifi_link_start(bool setup_allowed);

// Call it from the main loop.
void wifi_link_poll();

// Connected, with an address.
bool wifi_link_is_up();

// The setup saved new values: restart the board.
bool wifi_link_wants_restart();

#endif  // WIFI_LINK_H
