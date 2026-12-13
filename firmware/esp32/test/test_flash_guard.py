"""Guarded-flash script tests (plans/017), no hardware: dry-run + mock esptool."""
import json
import os
import subprocess
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
SCRIPT = REPO / "scripts" / "flash.sh"
TABLE_SHA = "6a283bba75ee8126f480615cb4ea198d35f5eb5d43cc19b3aff696ab3e4a8117"


def artefact(tmp_path: Path, size="8mb", flash=8388608, offset=0x20000):
    binary = tmp_path / f"esp32c61-{size}-client.bin"
    binary.write_bytes(b"\xe9" + b"\x00" * 31)
    (tmp_path / f"{binary.name}.json").write_text(
        json.dumps(
            {
                "target": "esp32c61",
                "flash_size": flash,
                "layout": f"ota-{size}" if size == "8mb" else f"factory-{size}",
                "app_offset": offset,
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
    binary = artefact(tmp_path)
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
