---
"@devicesdk/firmware-esp32": minor
---

More free memory: about 70 KB after connecting on the ESP32-C61 instead of 15 KB. The TLS buffers only exist while they are used, and Wi-Fi code runs from flash.
