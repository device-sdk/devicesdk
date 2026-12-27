# Gallery of automations

The scripts of the DeviceSDK [gallery of automations](https://docs.devicesdk.com/automations/).
Install them from **Gallery** in the dashboard, or copy one file of `src/devices/`
to your own project.

- `gallery.json`: parts, pins, entities, alerts and panel cards of each one. `devicesdk.ts` reads the
  alerts from it; in your own project, write them there.
- `src/devices/`: the scripts, with the pins of a Raspberry Pi Pico W.
- `tests/`: what each script must do. Run them with `devicesdk test`.
