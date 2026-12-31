---
title: Troubleshooting
description: Symptoms, causes and fixes for the server, the certificate, the CLI, flashing, a device that stays offline or keeps disconnecting, scripts that fail, and sensors that do not answer.
sidebar:
  order: 999
---

Find the symptom, then follow the steps in order. If a message has a code, such as `tls_untrusted_ca` or `device_offline`, look it up in the [error reference](/errors/).

## First checks

These three commands show where the problem is:

```bash
# 1. Does the server answer? Expected: {"success":true,"result":{"status":"ok"}}
curl --cacert ca.pem https://<server>:8080/health

# 2. Does the CLI reach it, with a valid login?
devicesdk whoami

# 3. Is the device online, and what was the last error of its script?
devicesdk status
```

Then read the logs: `devicesdk logs --tail` for a device, and `docker compose logs -f` for the server. With an AI agent, the MCP tool `devicesdk_diagnostics` does all these checks in one call.

## Server

### The page does not open

1. Use `https://`, not `http://`. The server speaks only HTTPS unless you turned TLS off.
2. Check that the container runs: `docker compose ps`. If it restarts all the time, read `docker compose logs`. A common cause is a data folder that the container cannot write to: `sudo chown -R 1000:1000 data`.
3. If `devicesdk.local` does not work, use the IP address of the server. mDNS works only inside one network, and not with a container in Docker's default network. See [Self-hosting](/guides/self-hosting/).
4. Check that no firewall blocks the port.

### The browser says that the connection is not private

This is expected: the server made its own certificate. You can accept the warning once. To remove it, import `DATA_DIR/tls/ca.pem` as a trusted certificate authority. See [TLS](/guides/self-hosting/#tls-with-a-pinned-ca).

### `/ready` answers 503

The server runs but cannot write to its database. Check the free space of the disk and the owner of the data folder.

## Certificate errors in the CLI

### `tls_untrusted_ca`

The CLI does not know the certificate authority of your server.

1. Copy `DATA_DIR/tls/ca.pem` from the server in a way you trust, for example with `scp`.
2. Tell Node to trust it, **before** you start the CLI:

   ```bash
   export NODE_EXTRA_CA_CERTS=/path/to/ca.pem
   devicesdk login --host https://<server>:8080
   ```

3. To be sure that the copy is right, run this on both computers and compare:

   ```bash
   openssl x509 -in ca.pem -noout -fingerprint -sha256
   ```

Do not turn certificate checks off.

### Other certificate errors

| Code | Cause | Fix |
|---|---|---|
| `tls_hostname_mismatch` | The certificate does not have the name or IP that you used. | Use one that it has, such as `devicesdk.local` or the IP of the server. |
| `tls_cert_expired` | The certificate is old, or the clock of your computer is wrong. | Fix the clock, or restart the server: it makes a new certificate. |
| `tls_cert_not_yet_valid` | The clock of your computer or of the server is wrong. | Fix the clock and restart the server. |
| `tls_required` | You used `http://` for a server with HTTPS. | Use `https://`. If this was on a network you do not trust, create a new token: the old one was sent without encryption. |
| `plaintext_server` | You used `https://` for a server without TLS. | Turn TLS on, or use `http://` if you turned it off on purpose. |
| `tls_identity_unavailable` | `devicesdk tls` found no certificate at that address. | Use the `https://` address of the server. |

## CLI

### `devicesdk: command not found`

Run it with `npx @devicesdk/cli <command>`, or install it with `npm install -g @devicesdk/cli`. It needs Node.js 22 or newer.

### Login does not find the server

Give the address: `devicesdk login --host https://<server>:8080`. The automatic search needs mDNS, which does not cross networks or VPNs.

### Not authenticated, or `invalid_token`

Run `devicesdk logout` and then `devicesdk login`. If `DEVICESDK_TOKEN` is set, the CLI uses it instead of the login: check that it is still on the **API Tokens** page. For `insufficient_scope`, create a token with the scope that the message names.

### Build or deploy fails

1. Read the first error. Type errors have the file and line.
2. If types from `devicesdk-env.d.ts` are missing, run `devicesdk build`: it writes that file again.
3. Check that `className` in `devicesdk.ts` is the name of an exported class.
4. `devicesdk deploy --dry-run` checks everything without uploading.

### `devicesdk dev` does not start

Another program may use the port. Choose another: `devicesdk dev --port 3001`.

## Flashing

### The board is not found

1. Use a USB cable with data. Many cables only charge.
2. Pico: unplug it, hold **BOOTSEL**, plug it in and release. A disk named `RPI-RP2` (or `RP2350`) appears.
3. ESP32: give the port with `--port`, for example `/dev/ttyUSB0`, `/dev/ttyACM0` or `COM3`. Close every program that uses that port, such as a serial monitor.
4. ESP32 on Linux: if access is denied, run `sudo usermod -aG dialout $USER` and log in again.
5. ESP32, if it still does not answer: hold **BOOT**, press **RESET**, release **BOOT**, and flash again.

In the dashboard, flashing an ESP32 needs Chrome or Edge on a computer. See [Flash](/cli/flash/).

## A device stays offline

Do these in order:

1. **Wi-Fi.** It must be 2.4 GHz, without a login page. Check the name and password: they are case-sensitive.
2. **Setup network.** A board that cannot join its Wi-Fi opens its own network, `DeviceSDK-<device>`, about a minute after it starts, or five minutes after it loses the Wi-Fi. If you see it on your phone, the Wi-Fi settings are wrong: [change them there](/guides/wifi-setup/).
3. **Server address.** The board uses the address from the moment you flashed it. If the server has a new IP, name or port, flash the board again. A name such as `devicesdk.local` avoids this.
4. **Certificate.** If you deleted `DATA_DIR/tls` or moved to a new server without restoring a backup, the boards do not trust the new certificate. Restore the old folder or flash them again.
5. **Token.** After you rotate the token of a device, flash it again.
6. **Serial log.** An ESP32 writes what it is doing to USB at 115200 baud: `screen /dev/ttyACM0 115200`.

If the log of the device says `firmware too old`, [flash it again with a cable](/errors/firmware_too_old/).

## A device disconnects often

1. **Power.** Use a good USB supply and a short cable. Wi-Fi needs short peaks of current, and LED strips and motors need their own supply.
2. **Signal.** Move the board closer to the router to compare.
3. **The board restarts.** The device log and the serial log say why it started again. A [watchdog](/concepts/device-api/#watchdog) that the script does not feed restarts it.
4. **Two boards with the same token.** If you flashed two boards as the same device, they take the connection from each other. Create a device for each.

A device that loses power shows as offline after up to 60 seconds.

## The script does not do what I expect

### Nothing happens

1. `devicesdk status` shows the last error of the script. The **Logs** page shows its line.
2. Is it the right version? The **Versions** page shows which one is active. When a new version fails in its first minute, the server [goes back to the previous one](/concepts/versioning/#automatic).
3. Send a command without the script: `devicesdk inspect <device>`, or the **Control** page. If that works, the problem is in the script; if not, it is in the wiring or the pin.

### The log says `Device script blocked its thread`

The script kept its thread busy for more than 10 seconds, for example with an endless loop. The server stopped it and started it again. Use `await` for waits, and [crons](/concepts/cron-scheduling/) for repeated work.

### Variables lose their value

Fields of the class live only while the script runs. A deploy or a restart of the server clears them. Keep important values in [KV](/concepts/device-api/#kv-state).

### Logs or history are missing

The server keeps the logs of a device for 24 hours, at most 1000 lines, and the history of its values for 7 days. Use [Prometheus](/guides/prometheus-metrics/) or your own service to keep more.

## Pins and sensors

### A pin does not react

1. Use the GPIO number, not the position on the board. `GPIO 25` is not pin 25 of the connector.
2. Check in [Hardware](/hardware/) that the pin is free: some are used by the flash memory, USB or the start of the board.
3. Use pin `99` for the LED on the board. An ESP32 with firmware 1.0.0 needs [its GPIO number](/concepts/device-api/#pin-numbers).

### Analog values are wrong

1. Not every pin can read analog values. The [hardware page](/hardware/) of your board lists them.
2. The voltage must be between 0 and 3.3 V. More can destroy the pin: use a voltage divider.
3. Connect the ground of the sensor to the ground of the board, and use the average of some readings.

### An I2C sensor does not answer

1. Search for it: `devicesdk inspect <device>`, then `i2c scan`. It shows the address of each part that answers.
2. If the list is empty, check SDA and SCL (they are often swapped), 3.3 V and ground. The bus needs pull-up resistors (4.7 kΩ); most sensor modules have them.
3. If the address is different from the one in your script, change the script. Many sensors have two possible addresses.

## Ask for help

Ask on [Discord](https://discord.gg/WuNhbXGsBy) or open a [GitHub issue](https://github.com/device-sdk/devicesdk/issues). Include:

- the board, and what is connected to which pin;
- the output of `devicesdk --version` and `devicesdk status --json`;
- the complete error message, and the log of the device (`devicesdk logs --lines 100`);
- the smallest script that shows the problem.

Remove tokens and passwords first.
