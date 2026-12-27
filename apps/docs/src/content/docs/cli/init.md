---
title: devicesdk init
description: "Create a DeviceSDK project with devicesdk init: templates, generated files, flags, and every field of the devicesdk.ts config file"
sidebar:
  order: 999
---

`devicesdk init` creates a new project: the config file, a sample device script and a first test. It also creates the project on your server, so [log in](/cli/login/) first.

## Usage

```bash
devicesdk init my-project
cd my-project
npx devicesdk test
```

`devicesdk init [project-id]` creates the directory `<project-id>`. The id has up to 36 lowercase letters, digits and hyphens, and starts with a letter.

Without an id, `init` writes to the current directory and uses the id `my-project`. To use the current directory, leave the id out: `devicesdk init .` is an error.

## Flags

| Flag | Description | Default |
|---|---|---|
| `--template <name>` | `basic`, `multi-device` or `empty` | `basic` |
| `--no-git` | Don't run `git init` | |
| `--no-install` | Don't install the dependencies | |
| `-y, --yes` | Don't ask anything. Required with `--json` | |
| `--json` | Print a [JSON document](/cli/#machine-readable-output). Needs a project id and `--yes` | |

## Templates

| Template | Devices |
|---|---|
| `basic` | One device, `device`, in `src/devices/device.ts` |
| `multi-device` | `sensor-1` and `controller` |
| `empty` | No device: you add the first one |

The sample devices have `deviceType: "pico-w"`. Change it in `devicesdk.ts` if you have another board, and enter your Wi-Fi name and password there.

## Description

`init` writes the files below, installs the dependencies with the package manager you started it with, and runs `git init`. If you run it again, it keeps the files that exist.

It also writes agent guidance: `AGENTS.md` tells AI coding agents how to work in the project, and the MCP files connect them to your server.

| File | Purpose |
|---|---|
| `devicesdk.ts` | [Project config](#the-devicesdkts-file): devices, board type, Wi-Fi |
| `src/devices/device.ts` | Script of the sample device |
| `tests/device.scenario.json` | First test for [`devicesdk test`](/cli/test/) |
| `package.json`, `tsconfig.json` | Dependencies, scripts and strict TypeScript |
| `AGENTS.md`, `.cursor/rules/devicesdk.mdc` | Agent guidance |
| `.mcp.json`, `opencode.json` | Address of your server's [MCP](/mcp/) endpoint |
| `README.md`, `.gitignore` | Quick reference, ignored files |

## The devicesdk.ts file

`devicesdk.ts` lists the devices of one project. A complete example:

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "greenhouse",
  devices: {
    "sensor-1": {
      className: "Sensor",
      main: "./src/devices/sensor.ts",
      deviceType: "esp32",
      name: "Greenhouse sensor",
      wifi: { ssid: "MyNetwork", password: "my-password" },
      ha: {
        entities: [
          { entity_id: "soil_moisture", type: "sensor", name: "Soil moisture", source: "user", unit: "%" },
        ],
      },
      alerts: [
        { name: "Dry soil", entity_id: "soil_moisture", condition: "below", value: 20, for_seconds: 3600 },
      ],
    },
  },
});
```

| Field | Required | Description |
|---|---|---|
| `projectId` | Yes | Id of the project on the server. Same rules as the id of `init` |
| `devices` | Yes | One entry per board. The key is the device id, with the same rules |
| `className` | Yes | Name of the exported class in `main` |
| `main` | Yes | Path of the script, relative to `devicesdk.ts` |
| `deviceType` | Yes | `pico-w`, `pico2-w`, `esp32`, `esp32c3`, `esp32c61` or `esp32s3` |
| `wifi.ssid`, `wifi.password` | Yes | Network the board joins. `devicesdk flash` writes them to the board |
| `transport` | No | `websocket` (default), or `mqtt` when the server has [MQTT](/guides/mqtt/) on. Flash the board again after a change |
| `name`, `description` | No | Shown in the dashboard |
| `ha.entities` | No | Entities for [Home Assistant](/guides/home-assistant/). `deploy` uploads them |
| `alerts` | No | [Alerts by value](/guides/alerts/#alerts-in-code). `deploy` sends them with the script |

`build`, `test` and `dev` work with the sample Wi-Fi values. The commands that use the server, such as `deploy` and `flash`, exit with code `4` until you replace them.

The file contains your Wi-Fi password. If you publish the repository, read the values from the environment instead, for example `password: process.env.WIFI_PASSWORD ?? ""`.

## Create a project from a script or an agent

```bash
devicesdk init my-project --yes --json --no-git --no-install
```

`data` in the result has `projectId`, `projectDir`, `template`, `files`, `gitInitialized` and `dependenciesInstalled`. When the dependencies were not installed, it also has `installSkipped` or `installError`.

## Next steps

- [`devicesdk dev`](/cli/dev/) - try the script in the simulator
- [`devicesdk flash`](/cli/flash/) - prepare the board
- [`devicesdk deploy`](/cli/deploy/) - send the script to your server
