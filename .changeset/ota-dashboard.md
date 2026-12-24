---
"@devicesdk/server": minor
"@devicesdk/dashboard": minor
"@devicesdk/cli": minor
"@devicesdk/docs": patch
---

Update device firmware from the dashboard: the new Firmware tab of a project shows what each device runs and updates one device or all of them. `devicesdk ota status` and `ota update` accept a project without a device, and `ota sign` only needs the target.

OTA signing now works in the Docker image: the server checks the GitHub build attestation itself instead of calling `gh`.
