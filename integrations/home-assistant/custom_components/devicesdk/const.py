"""Constants for the DeviceSDK integration."""

from __future__ import annotations

from datetime import timedelta
from typing import Final

DOMAIN: Final = "devicesdk"

# PEM of the server's private CA, confirmed by the user in the config flow.
CONF_CA_PEM: Final = "ca_pem"

# How often projects, devices and declarations are read again. Values and
# connection changes arrive through the watch WebSocket instead.
UPDATE_INTERVAL: Final = timedelta(minutes=1)

# Seconds between attempts to open a device's watch WebSocket again.
RECONNECT_MIN: Final = 2
RECONNECT_MAX: Final = 60

# Time for the script to configure its input pins after the device connects.
READ_INPUTS_DELAY: Final = 3
