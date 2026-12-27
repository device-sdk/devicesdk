#!/usr/bin/env python3
"""Validate the generated sdkconfig for a firmware size variant.

Usage: check-sdkconfig.py <sdkconfig> <4mb|8mb>

Enforces the plans/017 security posture: no secure boot, no flash encryption and
no eFuse anti-rollback; bootloader rollback and the task-WDT panic in every
variant.
"""
import sys

path, size = sys.argv[1], sys.argv[2]
values = {}
with open(path, "r", encoding="utf-8") as fh:
    for line in fh:
        line = line.strip()
        if line.startswith("CONFIG_") and "=" in line:
            key, value = line.split("=", 1)
            values[key] = value

errors = []


def require(key, expected):
    actual = values.get(key, "<unset>")
    if actual != expected:
        errors.append(f"{key}={actual}, expected {expected}")


def require_at_least(key, minimum):
    actual = values.get(key, "<unset>")
    try:
        ok = int(actual) >= minimum
    except ValueError:
        ok = False
    if not ok:
        errors.append(f"{key}={actual}, expected >= {minimum}")


def forbid_enabled(key):
    if values.get(key) == "y":
        errors.append(f"{key}=y must stay disabled (plans/017)")


# Never enabled, on any variant.
for key in (
    "CONFIG_SECURE_BOOT",
    "CONFIG_SECURE_FLASH_ENC_ENABLED",
    "CONFIG_SECURE_SIGNED_APPS_NO_SECURE_BOOT",
    "CONFIG_BOOTLOADER_APP_ANTI_ROLLBACK",
    # Pinned CA from the trust store, not the public bundle.
    "CONFIG_MBEDTLS_CERTIFICATE_BUNDLE",
    # No RTC/SNTP: certificate dates must be ignored.
    "CONFIG_MBEDTLS_HAVE_TIME_DATE",
    # Crashes with the dynamic TLS buffers, see sdkconfig.defaults.
    "CONFIG_MBEDTLS_SSL_RENEGOTIATION",
):
    forbid_enabled(key)

require_at_least("CONFIG_ESP_MAIN_TASK_STACK_SIZE", 5120)

# Test-only fault injection must never reach a release or CI image.
for key, value in sorted(values.items()):
    if key.startswith("CONFIG_DEVICESDK_FAULT_INJECT_") and value not in ("n", "0"):
        errors.append(
            f"{key}={value} is a test-only fault injection and must stay disabled in release/CI images"
        )

require("CONFIG_ESPTOOLPY_FLASHSIZE", f'"{size.upper()}"')
require("CONFIG_PARTITION_TABLE_CUSTOM_FILENAME", f'"partitions-{size}-ota.csv"')
require("CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE", "y")
require("CONFIG_ESP_TASK_WDT_PANIC", "y")
require("CONFIG_ESP_COREDUMP_ENABLE_TO_FLASH", "y")
# Only the C61 is measured; the other chips have more RAM.
measured = values.get("CONFIG_IDF_TARGET") == '"esp32c61"'
require("CONFIG_DEVICESDK_HEAP_MIN_FREE", "32000" if measured else "24000")
require("CONFIG_DEVICESDK_HEAP_MIN_LARGEST", "28000" if measured else "20000")
require("CONFIG_DEVICESDK_HEAP_OTA_MIN_LARGEST", "18432" if measured else "16000")
require("CONFIG_DEVICESDK_HEAP_FRAG_MAX_FAILURES", "3" if measured else "0")

if errors:
    print(f"check-sdkconfig: {size} variant is not acceptable:", file=sys.stderr)
    for error in errors:
        print(f"  - {error}", file=sys.stderr)
    sys.exit(1)
print(f"check-sdkconfig: {size} variant ok")
