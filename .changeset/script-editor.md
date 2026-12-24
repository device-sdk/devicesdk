---
"@devicesdk/server": minor
"@devicesdk/dashboard": minor
"@devicesdk/core": minor
"@devicesdk/cli": patch
"@devicesdk/docs": minor
---

The dashboard has a real code editor: syntax highlighting and errors marked on their line as you type (`POST .../script/check`).

Deploying from the dashboard works again; it was always refused, because it sent no class name and the templates are TypeScript. The server now accepts one JavaScript or TypeScript file that imports `@devicesdk/core`, also through MCP, and picks the exported class when `entrypoint` is missing. The temperature and I2C templates were rewritten for commands that the firmware has.

A command that `onDeviceConnect` waits for now gets its response at once. Before, the first one took 5 seconds and left the crons stopped until the next connection.
