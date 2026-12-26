---
title: Project & Device Identifiers
description: What a project ID and a device ID (slugs) are, where they come from in devicesdk.ts, their naming rules, and how they differ from the internal UUIDs.
sidebar:
  order: 6
---

The ID of a project or a device is a **slug**: a short name that you choose, such as `smart-home` or `front-door`. Commands, URLs and MCP tools all use it.

- The **project slug** is `projectId` in `devicesdk.ts`. It is unique in your account.
- The **device slug** is the key of the device under `devices`. It is unique in the project.

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "smart-home", // project slug
  devices: {
    "front-door": { // device slug
      main: "./src/devices/door.ts",
      className: "Door",
      deviceType: "pico-w",
      wifi: { ssid: "HomeNet", password: "my-wifi-password" },
      name: "Front door", // only for people: you can change it at any time
    },
  },
});
```

In the dashboard, you type the slug when you create the project or the device.

## Where you use them

```bash
devicesdk logs front-door               # the project comes from devicesdk.ts
devicesdk logs smart-home front-door    # both, from any directory
devicesdk status --project smart-home
```

```
GET /v1/projects/smart-home/devices/front-door/status
```

In a script, the slug of another device is its name in `this.env.DEVICES["front-door"]`.

## Naming rules

- Lowercase letters, digits and hyphens, starting with a letter.
- Up to 36 characters. Stay within **32**, because the firmware has no space for more and the board cannot be flashed.

## Changing a slug

A slug cannot be changed. Change the `name` if you only want another text in the dashboard.

If you change a slug in `devicesdk.ts`, the next deploy creates a **new** project or device. The old one stays, with its history, until you delete it. The board also has to be flashed again, because its firmware contains the slugs.

## Slugs and UUIDs

API answers also have a UUID, such as `0b0f6c1e-6c55-4a53-9a55-1f6f0e2f7d10`, in the field `id`. The server uses it internally. Do not use it where a slug is asked for. In the same answers, `project_slug` and `device_id` are the slugs.

## Related

- [`devicesdk` CLI](/cli/) - the commands that take a slug
- [Inter-device communication](/guides/inter-device-communication/) - call another device by its slug
