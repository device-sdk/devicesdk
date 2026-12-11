---
"@devicesdk/firmware-esp32": patch
"@devicesdk/firmware-pico": patch
---

Validate firmware command inputs at the boundary: display_update segment offsets
and lengths are checked before any cast (rejecting negative, NaN, infinite and
out-of-range doubles and preventing the `offset + length` overflow), and PWM/GPIO
calls reject pins outside the hardware range. PWM also rejects a zero frequency
and clamps the duty cycle.
