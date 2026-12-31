---
"@devicesdk/server": minor
"@devicesdk/cli": minor
"@devicesdk/dashboard": patch
"@devicesdk/docs": patch
---

The CLI finds servers on your network with any name and port, and connects with HTTPS when they use it. The server announces itself as the service `_devicesdk._tcp` (DNS-SD). If there are several servers and none is called `devicesdk`, the CLI lists them and asks you to choose. The dashboard and the docs have the new logo.
