import { defineConfig } from "@devicesdk/cli";
import type { AlertDeclaration } from "@devicesdk/core";
import gallery from "./gallery.json" with { type: "json" };

// One device for each script of the gallery, so that `devicesdk build` and
// `devicesdk test` check all of them. In your own project, copy one script.
export default defineConfig({
  projectId: "gallery",
  devices: Object.fromEntries(
    gallery.examples.map(({ id, title, alerts }) => [
      id,
      {
        main: `./src/devices/${id}.ts`,
        className: id.replace(/(^|-)(\w)/g, (_, __, letter) => letter.toUpperCase()),
        name: title,
        deviceType: "pico-w" as const,
        alerts: alerts as AlertDeclaration[],
        wifi: { ssid: "YOUR_WIFI_SSID", password: "YOUR_WIFI_PASSWORD" },
      },
    ]),
  ),
});
