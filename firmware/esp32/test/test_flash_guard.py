"""Guarded-flash script tests (plans/017), no hardware: dry-run + mock esptool."""
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
SCRIPT = REPO / "scripts" / "flash.sh"
TABLE_SHA = "6a283bba75ee8126f480615cb4ea198d35f5eb5d43cc19b3aff696ab3e4a8117"


def artefact(tmp_path: Path, size="8mb", flash=8388608, offset=0x20000, kind="merged"):
    suffix = "client" if kind == "merged" else "app"
    binary = tmp_path / f"esp32c61-{size}-{suffix}.bin"
    binary.write_bytes(b"\xe9" + b"\x00" * 31)
    (tmp_path / f"{binary.name}.json").write_text(
        json.dumps(
            {
                "target": "esp32c61",
                "flash_size": flash,
                "layout": f"ota-{size}" if size == "8mb" else f"factory-{size}",
                "app_offset": offset,
                "kind": kind,
                "slot_bytes": 0x300000,
                "table_sha256": TABLE_SHA,
            }
        )
    )
    return binary


def run(args, env_overrides=None):
    env = {
        "PATH": os.environ["PATH"],
        "FLASH_DRY_RUN": "1",
        "FLASH_DEVICE_FLASH_BYTES": "8388608",
        "FLASH_DEVICE_TABLE_SHA": TABLE_SHA,
    }
    env.update(env_overrides or {})
    return subprocess.run(
        ["bash", str(SCRIPT), *args],
        capture_output=True,
        text=True,
        env=env,
    )


def test_refuses_without_sidecar(tmp_path):
    binary = tmp_path / "app.bin"
    binary.write_bytes(b"\xe9")
    result = run(["flash-merged", str(binary)])
    assert result.returncode != 0
    assert "sidecar" in result.stderr


def test_refuses_artifact_larger_than_device(tmp_path):
    binary = artefact(tmp_path)
    result = run(["flash-merged", str(binary)], {"FLASH_DEVICE_FLASH_BYTES": "4194304"})
    assert result.returncode != 0
    assert "maior que a flash" in result.stderr


def test_layout_change_requires_flag_and_erases_first(tmp_path):
    binary = artefact(tmp_path)
    refused = run(["flash-merged", str(binary)], {"FLASH_DEVICE_TABLE_SHA": "deadbeef"})
    assert refused.returncode != 0
    assert "--change-layout" in refused.stderr

    allowed = run(
        ["flash-merged", str(binary), "--change-layout"],
        {"FLASH_DEVICE_TABLE_SHA": "deadbeef"},
    )
    assert allowed.returncode == 0, allowed.stderr
    assert "erase-flash" in allowed.stderr
    assert "write-flash 0x0" in allowed.stderr


def test_merged_writes_at_zero_when_table_matches(tmp_path):
    binary = artefact(tmp_path)
    result = run(["flash-merged", str(binary)])
    assert result.returncode == 0, result.stderr
    assert "erase-flash" not in result.stderr
    assert "write-flash 0x0" in result.stderr
    assert "verify-flash 0x0" in result.stderr


def test_app_only_writes_app_then_otadata_separately(tmp_path):
    binary = artefact(tmp_path, kind="app")
    result = run(["flash-app", str(binary)])
    assert result.returncode == 0, result.stderr
    lines = [line for line in result.stderr.splitlines() if "DRY-RUN" in line]
    write_app = next(i for i, line in enumerate(lines) if "write-flash 0x20000" in line)
    write_ota = next(i for i, line in enumerate(lines) if "write-flash 0x11000" in line)
    assert write_app < write_ota
    assert "verify-flash 0x20000" in result.stderr
    assert "verify-flash 0x11000" in result.stderr


def test_refuses_idf_app_flash():
    result = run(["app-flash"])
    assert result.returncode != 0
    assert "recusado" in result.stderr


def test_reset_otadata_writes_the_initial_blob(tmp_path):
    result = run(["reset-otadata"])
    assert result.returncode == 0, result.stderr
    assert "write-flash 0x11000" in result.stderr

def test_merged_and_app_kinds_are_not_interchangeable(tmp_path):
    merged = artefact(tmp_path, kind="merged")
    app = artefact(tmp_path, kind="app")
    assert run(["flash-app", str(merged)]).returncode != 0
    assert "flash-app exige uma app image" in run(["flash-app", str(merged)]).stderr
    assert run(["flash-merged", str(app)]).returncode != 0
    assert "flash-merged exige um merged image" in run(["flash-merged", str(app)]).stderr


def test_ota_state_reads_entries_at_0_and_0x1000(tmp_path):
    import struct

    entry0 = bytearray(32)
    struct.pack_into("<I", entry0, 0, 1)
    struct.pack_into("<I", entry0, 24, 2)  # ota_state = VALID
    # CRC over ota_seq only (IDF bootloader rule).
    crc = 0
    for byte in entry0[:4]:
        crc ^= byte
        for _ in range(8):
            crc = (crc >> 1) ^ 0xEDB88320 if crc & 1 else crc >> 1
    struct.pack_into("<I", entry0, 28, crc ^ 0xFFFFFFFF)
    blob = bytearray(b"\xff" * 0x2000)
    blob[0:32] = entry0

    fake = tmp_path / "esptool"
    fake.write_text(
        "#!/usr/bin/env python3\n"
        "import sys, shutil\n"
        f"shutil.copyfile({str(tmp_path / 'otadata.bin')!r}, sys.argv[-1])\n"
    )
    fake.chmod(0o755)
    (tmp_path / "otadata.bin").write_bytes(blob)
    result = subprocess.run(
        ["python3", str(REPO / "scripts" / "ota_state.py"), str(fake), "p", "esp32c61", "921600"],
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr
    assert "entry 0: seq=1 state=VALID crc_ok=True" in result.stdout
    assert "entry 1: seq=4294967295 state=ERASED crc_ok=False" in result.stdout


def test_dry_run_ota_state_needs_no_port():
    result = run(["ota-state"])
    assert result.returncode == 0
    assert "DRY-RUN ota-state" in result.stderr


def test_sidecar_without_kind_is_a_clear_error(tmp_path):
    binary = artefact(tmp_path)
    sidecar = tmp_path / f"{binary.name}.json"
    data = json.loads(sidecar.read_text())
    del data["kind"]
    sidecar.write_text(json.dumps(data))
    result = run(["flash-merged", str(binary)])
    assert result.returncode != 0
    assert "sem o campo 'kind'" in result.stderr
    assert "Traceback" not in result.stderr


# --- check-sdkconfig.py guard: fault injection must never ship -------------

CHECK_SDKCONFIG = REPO / "scripts" / "check-sdkconfig.py"

_FAULT_KEYS = (
    "CONFIG_DEVICESDK_FAULT_INJECT_PANIC_PENDING",
    "CONFIG_DEVICESDK_FAULT_INJECT_WDT_PENDING",
    "CONFIG_DEVICESDK_FAULT_INJECT_PANIC_AFTER_VALID",
    "CONFIG_DEVICESDK_FAULT_INJECT_HEAP_FRAG",
)

_FAULT_INT_KEYS = ("CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS",)


def _sdkconfig(tmp_path: Path, variant: str, extra: dict | None = None) -> Path:
    values = {
        "CONFIG_ESP_MAIN_TASK_STACK_SIZE": "5120",
    }
    if variant == "8mb":
        values.update(
            {
                "CONFIG_ESPTOOLPY_FLASHSIZE": '"8MB"',
                "CONFIG_PARTITION_TABLE_CUSTOM_FILENAME": '"partitions-8mb-ota.csv"',
                "CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE": "y",
                "CONFIG_ESP_TASK_WDT_PANIC": "y",
                "CONFIG_ESP_COREDUMP_ENABLE_TO_FLASH": "y",
                "CONFIG_DEVICESDK_HEAP_MIN_FREE": "32000",
                "CONFIG_DEVICESDK_HEAP_MIN_LARGEST": "28000",
                "CONFIG_DEVICESDK_HEAP_OTA_MIN_LARGEST": "18432",
                "CONFIG_DEVICESDK_HEAP_FRAG_MAX_FAILURES": "3",
            }
        )
    else:
        values.update(
            {
                "CONFIG_ESPTOOLPY_FLASHSIZE": '"4MB"',
                "CONFIG_PARTITION_TABLE_CUSTOM_FILENAME": '"partitions-4mb-factory.csv"',
                "CONFIG_DEVICESDK_HEAP_MIN_FREE": "24000",
                "CONFIG_DEVICESDK_HEAP_MIN_LARGEST": "20000",
                "CONFIG_DEVICESDK_HEAP_OTA_MIN_LARGEST": "16000",
                "CONFIG_DEVICESDK_HEAP_FRAG_MAX_FAILURES": "0",
            }
        )
    values.update(extra or {})
    path = tmp_path / f"sdkconfig-{variant}"
    path.write_text("".join(f"{k}={v}\n" for k, v in values.items()))
    return path


def _run_check(config: Path, variant: str):
    return subprocess.run(
        ["python3", str(CHECK_SDKCONFIG), str(config), variant],
        capture_output=True,
        text=True,
    )


def test_check_sdkconfig_accepts_release_variants(tmp_path):
    for variant in ("4mb", "8mb"):
        result = _run_check(_sdkconfig(tmp_path, variant), variant)
        assert result.returncode == 0, result.stderr


def test_check_sdkconfig_rejects_each_fault_injection_flag(tmp_path):
    for key in _FAULT_KEYS:
        for variant in ("4mb", "8mb"):
            config = _sdkconfig(tmp_path, variant, {key: "y"})
            result = _run_check(config, variant)
            assert result.returncode != 0, f"{key} was accepted for {variant}"
            assert key in result.stderr
            assert "fault injection" in result.stderr


def test_check_sdkconfig_rejects_fault_injection_on_8mb_release_overlay(tmp_path):
    config = _sdkconfig(
        tmp_path,
        "8mb",
        {"CONFIG_DEVICESDK_FAULT_INJECT_PANIC_PENDING": "y"},
    )
    result = _run_check(config, "8mb")
    assert result.returncode == 1
    assert "check-sdkconfig: 8mb variant is not acceptable" in result.stderr


def test_check_sdkconfig_rejects_fault_injection_delay(tmp_path):
    for variant in ("4mb", "8mb"):
        config = _sdkconfig(
            tmp_path,
            variant,
            {"CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS": "500"},
        )
        result = _run_check(config, variant)
        assert result.returncode != 0, f"delay accepted for {variant}"
        assert "CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS" in result.stderr


def test_check_sdkconfig_allows_explicit_zero_delay_and_disabled_flags(tmp_path):
    config = _sdkconfig(
        tmp_path,
        "8mb",
        {
            "CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS": "0",
            **{key: "n" for key in _FAULT_KEYS},
        },
    )
    result = _run_check(config, "8mb")
    assert result.returncode == 0, result.stderr


# --- build-variants.sh double-checks the client binary for fault strings ----

CHECK_FAULT_STRINGS = REPO / "scripts" / "check-fault-strings.py"
BUILD_VARIANTS = REPO / "scripts" / "build-variants.sh"


def test_check_fault_strings_rejects_fault_inject_binary(tmp_path):
    assert "check-fault-strings.py" in BUILD_VARIANTS.read_text()
    clean = tmp_path / "clean.bin"
    clean.write_bytes(b"\xe9" + b"\x00" * 32 + b"normal firmware warning")
    # Run without PATH so the check proves it does not shell out to binutils.
    env = {"PATH": "/nonexistent"}
    ok = subprocess.run(
        [sys.executable, str(CHECK_FAULT_STRINGS), str(clean)],
        capture_output=True,
        text=True,
        env=env,
    )
    assert ok.returncode == 0, ok.stderr

    for needle in (
        b"FAULT_INJECT: panic before mark_valid",
        b"CONFIG_DEVICESDK_FAULT_INJECT_PANIC_PENDING",
        b"DEVICESDK_FAULT_INJECT_WDT_PENDING",
    ):
        dirty = tmp_path / f"dirty-{needle[:12].decode()}.bin"
        dirty.write_bytes(clean.read_bytes() + needle)
        bad = subprocess.run(
            [sys.executable, str(CHECK_FAULT_STRINGS), str(dirty)],
            capture_output=True,
            text=True,
            env=env,
        )
        assert bad.returncode != 0
        assert "FAULT_INJECT" in bad.stderr


def test_check_sdkconfig_rejects_wrong_heap_guard_defaults(tmp_path):
    config = _sdkconfig(
        tmp_path,
        "8mb",
        {"CONFIG_DEVICESDK_HEAP_OTA_MIN_LARGEST": "20000"},
    )
    result = _run_check(config, "8mb")
    assert result.returncode != 0
    assert "CONFIG_DEVICESDK_HEAP_OTA_MIN_LARGEST" in result.stderr

    for variant, wrong in (("8mb", "0"), ("4mb", "3")):
        config = _sdkconfig(
            tmp_path,
            variant,
            {"CONFIG_DEVICESDK_HEAP_FRAG_MAX_FAILURES": wrong},
        )
        result = _run_check(config, variant)
        assert result.returncode != 0
        assert "CONFIG_DEVICESDK_HEAP_FRAG_MAX_FAILURES" in result.stderr
