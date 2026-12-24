---
"@devicesdk/server": patch
"@devicesdk/firmware-esp32": patch
---

ESP32: the task that receives commands had only about 700 bytes of stack left during a large `display_update`, close to a crash; it now has about three times as much. A command that does not fit in memory is answered with "Invalid JSON or not enough memory" instead of "Invalid JSON".

Internal: the device session of the server and the main file of the ESP32 firmware were split into smaller parts, without other changes in behavior.
