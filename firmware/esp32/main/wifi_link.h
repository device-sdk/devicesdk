#ifndef WIFI_LINK_H
#define WIFI_LINK_H

/**
 * Joins the configured network; waits up to 30 s for the first attempt. After
 * that, it opens the setup portal when the network is gone for five minutes.
 */
void wifi_link_start(void);

/** Opens the setup portal when the network does not answer after boot. */
void wifi_link_wait_or_setup(void);

#endif
