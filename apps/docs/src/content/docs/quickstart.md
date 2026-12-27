---
title: Quickstart
description: Run the DeviceSDK server with Docker, deploy a first script and flash an ESP32 or Raspberry Pi Pico W, with the CLI or only with the dashboard.
sidebar:
  order: 1
---

At the end of this page, a board on your Wi-Fi runs a script that you deployed. It takes about 15 minutes.

You run three things: a **server** at home, a **script** in TypeScript that runs on that server, and a ready-made **firmware** on the board, which does what the script says.

## What you need

- A computer that stays on, with [Docker](https://docs.docker.com/engine/install/) on Linux: a Raspberry Pi, a NUC, a NAS or a PC.
- A [supported board](/hardware/): Pico W, Pico 2 W, ESP32, ESP32-C3, ESP32-C61 or ESP32-S3, and a USB **data** cable.
- The name and password of a **2.4 GHz** Wi-Fi network. The board must reach the server from it.
- For the CLI: [Node.js 22](https://nodejs.org/) or newer. To flash an ESP32 with the CLI, also `esptool` (`pip install esptool`).

## Step 1: Run the Server

On the computer that runs the server, make a directory with this `docker-compose.yml`:

```yaml
services:
  devicesdk:
    image: ghcr.io/device-sdk/devicesdk:latest
    restart: unless-stopped
    network_mode: host
    volumes:
      - ./data:/data
    environment:
      ALLOW_REGISTRATION: "false"
```

`network_mode: host` matters. It lets the server announce `devicesdk.local` on your network and put its real address in its certificate. The boards check both, so with `ports:` instead they cannot connect directly. It works on Linux; for Docker Desktop, see [Docker without host networking](/guides/self-hosting/#docker-without-host-networking).

Start it. The container runs as user 1000, which must own the data directory:

```bash
mkdir -p data && sudo chown -R 1000:1000 data
docker compose up -d
curl -k https://localhost:8080/health
```

The last command answers when the server is up. If the computer has a firewall, allow TCP 8080 and UDP 5353 from your network.

### Choose the address of the server

Your boards and computers need one address for the server. Try this from another computer on the network:

```bash
curl -k https://devicesdk.local:8080/health
```

If it answers, use `https://devicesdk.local:8080` in the rest of this page. If it does not, use the IP address of the server, for example `https://192.168.1.50:8080`, and reserve that address in your router so that it does not change. **Never use `localhost`** in the next steps: on the board, `localhost` is the board itself.

### Create your account

Open the address in a browser. The server made its own certificate, so the browser warns you once: accept it.

Create an account with your email and a password of at least 8 characters. It exists only on your server. Each account sees only its own projects.

The first account can always be created. After it, `ALLOW_REGISTRATION: "false"` closes sign-ups. Create yours now: until then, anyone on your network can.

Now choose: the [CLI](#step-2-connect-the-cli) keeps your code in files, which is best for real projects. The [dashboard](#without-the-cli-use-only-the-dashboard) needs no installation, which is best for a first try.

## Step 2: Connect the CLI

Node.js must trust the certificate of your server. Copy `ca.pem` from the data directory of the server to the computer where you write code:

```bash
# On the server, in the directory of docker-compose.yml
sudo cat data/tls/ca.pem > ~/devicesdk-ca.pem

# On your computer, if it is another one
scp user@192.168.1.50:devicesdk-ca.pem ~/devicesdk-ca.pem
```

Then log in, with the address that you chose:

```bash
export NODE_EXTRA_CA_CERTS="$HOME/devicesdk-ca.pem"
npx @devicesdk/cli login --host https://devicesdk.local:8080
```

A browser opens and asks you to confirm the code from the terminal. The terminal then shows `✓ Logged in as` and your email.

Every later command needs `NODE_EXTRA_CA_CERTS` too: put the `export` line in your `~/.bashrc` or `~/.zshrc`. For errors, see [TLS and connection errors](/cli/login/#tls-and-connection-errors).

## Step 3: Create a Project

```bash
npx @devicesdk/cli init hello-world
cd hello-world
```

This creates the project on the server and a directory with, among others:

- `devicesdk.ts` - your devices, their board and their Wi-Fi
- `src/devices/device.ts` - the script of the first device, called `device`

Open `devicesdk.ts` and set `deviceType` and `wifi`. The next steps refuse the placeholders `YOUR_WIFI_SSID` and `YOUR_WIFI_PASSWORD`:

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "hello-world",
  devices: {
    device: {
      main: "./src/devices/device.ts",
      className: "Device",
      deviceType: "pico-w", // or pico2-w, esp32, esp32c3, esp32c61, esp32s3
      wifi: { ssid: "HomeNet", password: "my-wifi-password" },
      name: "Main Device",
    },
  },
});
```

The file now has your Wi-Fi password: do not publish it.

The script turns on the LED of the board when it connects. It uses pin `99`, which is the LED of every supported board. **An ESP32 with firmware 1.0.0** refuses `99`: use the GPIO of the LED in `src/devices/device.ts` instead, `2` on most ESP32 boards and `8` on the ESP32-C3 and ESP32-C61 DevKits.

## Step 4: Deploy the Script

```bash
npx @devicesdk/cli deploy
```

The server now has the script and creates the device. Deploy before you flash: a board whose device has no script cannot connect.

## Step 5: Flash the Board

You do this once per board, with a cable. Later deploys go over Wi-Fi.

- **Pico W or Pico 2 W**: hold the **BOOTSEL** button while you plug the board into USB. It appears as a drive, `RPI-RP2` or `RP2350`.
- **ESP32**: plug it into USB. On Linux, your user may need [permission for the serial port](/cli/flash/#serial-port-permissions-linux).

```bash
npx @devicesdk/cli flash device
```

`device` is the key in `devicesdk.ts`. The firmware gets your Wi-Fi, a token for this device, and the server address that you logged in to. To give the board another address, add `--host https://192.168.1.50:8080`.

The board restarts and its LED shows the progress: one blink when it started, two when it joined the Wi-Fi, three when it reached the server.

## Step 6: Check that it Works

```bash
npx @devicesdk/cli status
npx @devicesdk/cli logs device --tail
```

`status` shows the device as connected, `logs` shows `Device connected`, and the LED of the board is on. Press **Ctrl-C** to stop the logs.

Change the script, run `deploy` again, and the board restarts with the new version. If a new version fails in its first minute, the server [goes back](/concepts/versioning/#automatic) to the last one that worked.

If the device does not connect, see [If the board does not connect](#if-the-board-does-not-connect).

## Without the CLI: use only the dashboard

1. In **Projects**, click **Create Project**, then **Create manually instead**. Type a slug, for example `hello-world`, and click **Create Project**.
2. In the project, open **Devices** and click **Add Device**, then **Create manually instead**. Type a slug, for example `device`, and click **Add Device**.
3. Open the device and then its **Script** page. In **Load Template**, choose **Basic Blink**. An ESP32 with firmware 1.0.0 needs `LED_PIN = 2`, or `8` for the ESP32-C3 and ESP32-C61 DevKits.
4. Click **Deploy Script**.
5. Open the **Overview** page of the device and click **Flash Firmware**. Choose the board and type the name and password of your Wi-Fi. **Server address** is how the board reaches the server, for example `devicesdk.local:8080`.
6. Write the firmware to the board:
   - **ESP32**: plug the board into USB and click **Connect and flash**. This needs Chrome or Edge on a computer.
   - **Pico**: click **Download firmware**. Hold **BOOTSEL** while you plug the board into USB, and copy `devicesdk-client.uf2` to the drive that appears.
7. Wait for **The device is online**. The LED blinks once per second, and the **Logs** page shows what the script writes.

[Editing scripts in the dashboard](/guides/script-editor/) explains what a script can contain there.

## If the board does not connect

Look at how far the LED gets when the board starts:

- **No second blink**: it did not join the Wi-Fi. Check the name (capital letters count) and the password, and that the network is 2.4 GHz.
- **No third blink**: it is on the Wi-Fi but did not reach the server. From another computer on the same Wi-Fi, open the server address. Flash again with the IP address in `--host` or in **Server address** if `devicesdk.local` does not work.
- **Three blinks, but the LED stays off**: the script uses a pin that is not the LED of your board.

An ESP32 that cannot join the Wi-Fi opens its own network, where you can [change the Wi-Fi from a phone](/guides/wifi-setup/). For more, see [Troubleshooting](/resources/troubleshooting/).

## Next Steps

- [Your First Device](/first-device/) - write a script with a button, a schedule and saved data
- [Recipes](/recipes/) - short complete scripts for common jobs
- [Environment variables](/concepts/env-vars/) - keep API keys out of your code
- [Self-hosting](/guides/self-hosting/) - backups, updates and a reverse proxy
- [Connect an AI agent](/agent-setup/) - let it write and deploy scripts for you
- [Discord](https://discord.gg/WuNhbXGsBy) - ask for help
