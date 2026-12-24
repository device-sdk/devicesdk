---
"@devicesdk/server": minor
"@devicesdk/cli": minor
"@devicesdk/core": patch
"@devicesdk/docs": patch
---

Call device script methods from outside: `POST /v1/projects/:project/devices/:device/call/:method` and `devicesdk call` run a public method and return its value, and `devicesdk webhook create|list|delete` manages signed webhook URLs that do the same for third parties without an API token. A method call to an offline device now runs the currently deployed script version.
