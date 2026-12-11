---
"@devicesdk/docs": patch
---

Document the onboard WS2812 LED of the ESP32-C61-DevKitC-1 as GPIO 8 (was
GPIO 5) and replace the unsupported `pioWs2812*` examples on the ESP32-C61 and
ESP32-C3 pages with the portable `OnboardLED` (virtual pin 99) on/off API that
the ESP32 firmware actually implements.
