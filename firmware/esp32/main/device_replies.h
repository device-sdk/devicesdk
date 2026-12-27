#ifndef DEVICE_REPLIES_H
#define DEVICE_REPLIES_H

/** Sends the results that the worker task queued. */
void device_replies_send_responses(void);

/** Sends a `command_error`. `message_id` may be empty. */
void devicesdk_ws_send_error(const char *message_id, const char *error);

/** Sends the queued changes of the monitored GPIO inputs. */
void device_replies_send_gpio_changes(void);
/** Sends what the UART ports received, see uart_listen.h. */
void device_replies_send_uart_data(void);

/** Empties both queues, so that the worker never blocks while offline. */
void device_replies_discard(void);

#endif
