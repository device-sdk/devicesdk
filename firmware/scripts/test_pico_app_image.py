import json
import re
import struct
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).with_name("pico_app_image.py")
sys.path.insert(0, str(SCRIPT.parent))

import pico_app_image as tool  # noqa: E402

FLASH_MAP = SCRIPT.parents[1] / "pico/src/flash_map.h"
VERSION = "1.2.3+0000000007"


def image(target: str, slot: int, size: int = 5000) -> bytes:
    board = tool.BOARDS[target]
    vectors = tool.CHIPS[board["chip"]]["vectors"]
    address = tool.FLASH_BASE + tool.SLOT_A_OFFSET + slot * board["slot_size"]
    table = struct.pack("<II", 0x20040000, address + vectors + 0x101)
    return (bytes([slot + 1]) * vectors + table).ljust(size, bytes([slot + 1]))


def bootloader(target: str) -> bytes:
    vectors = tool.CHIPS[tool.BOARDS[target]["chip"]]["vectors"]
    return (b"\x11" * vectors + struct.pack("<II", 0x20040000, 0x10000201)).ljust(3000, b"\x11")


def run_build(tmp_path: Path, target: str, **changes: object) -> subprocess.CompletedProcess[str]:
    files = {
        "bootloader": bootloader(target),
        "slot-a": image(target, 0),
        "slot-b": image(target, 1, 4000),
    }
    options = {
        "slot-a-offset": tool.SLOT_A_OFFSET,
        "slot-size": tool.BOARDS[target]["slot_size"],
        "version": VERSION,
    }
    for name, value in changes.items():
        (files if name.replace("_", "-") in files else options)[name.replace("_", "-")] = value
    command = [sys.executable, str(SCRIPT), "build", "--target", target]
    for name, data in files.items():
        (tmp_path / name).write_bytes(data)
        command += [f"--{name}", str(tmp_path / name)]
    for name, value in options.items():
        command += [f"--{name}", str(value)]
    command += ["--flash-output", str(tmp_path / "flash"), "--app-output", str(tmp_path / "app")]
    return subprocess.run(command, text=True, capture_output=True)


@pytest.mark.parametrize("target", ["pico-w", "pico2-w"])
def test_build(tmp_path: Path, target: str) -> None:
    result = run_build(tmp_path, target)
    assert result.returncode == 0, result.stderr
    flash = (tmp_path / "flash").read_bytes()
    assert flash[:3000] == bootloader(target)
    # The boot state must be erased, or an old update could start after a USB flash.
    assert flash[3000 : tool.SLOT_A_OFFSET] == b"\xff" * (tool.SLOT_A_OFFSET - 3000)
    assert flash[tool.SLOT_A_OFFSET :] == image(target, 0)

    data = (tmp_path / "app").read_bytes()
    assert data[:12] == b"DSDKPICO\x01\x00\x00\x00"
    assert struct.unpack_from("<III", data, 12) == (5000, 4000, 5120)
    assert data[24:56] == VERSION.encode().ljust(32, b"\0")
    assert data[56:64] == bytes(8)
    header, slot_a, slot_b = tool.parse_container(data)
    assert header == tool.Container(VERSION, 5000, 4000, 5120)
    assert (slot_a, slot_b) == (image(target, 0), image(target, 1, 4000))


@pytest.mark.parametrize(
    ("changes", "error"),
    [
        ({"slot_a": image("pico-w", 1)}, "reset handler"),
        ({"slot_b": image("pico-w", 0)}, "reset handler"),
        ({"slot_b": b"\xff" * 5000}, "stack"),
        ({"slot_a": b""}, "too short"),
        ({"slot_a": image("pico-w", 0, 964 * 1024 + 1)}, "the slot only"),
        ({"bootloader": bootloader("pico-w").ljust(32 * 1024 + 1, b"\0")}, "the slot only"),
        ({"version": "1.2.3"}, "version"),
        ({"slot_size": 960 * 1024}, "different numbers"),
    ],
)
def test_build_refuses_wrong_images(tmp_path: Path, changes: dict, error: str) -> None:
    result = run_build(tmp_path, "pico-w", **changes)
    assert result.returncode == 1
    assert error in result.stderr
    assert not (tmp_path / "app").exists()


@pytest.mark.parametrize(
    "damage",
    [
        lambda data: data[:63],
        lambda data: b"X" + data[1:],
        lambda data: data[:8] + b"\x02" + data[9:],
        lambda data: data[:60] + b"\x01" + data[61:],
        lambda data: data + b"\0",
        lambda data: data[:-1],
        lambda data: data[:20] + struct.pack("<I", 5000) + data[24:],
        lambda data: data[:24] + b"9" * 32 + data[56:],
        lambda data: data[:5100] + b"\x01" + data[5101:],
    ],
)
def test_parse_refuses_damaged_containers(damage) -> None:
    data = tool.build_container(image("pico-w", 0), image("pico-w", 1), VERSION)
    tool.parse_container(data)
    with pytest.raises(tool.ImageError):
        tool.parse_container(damage(data))


def test_info_and_sidecar(tmp_path: Path) -> None:
    path = tmp_path / "app"
    path.write_bytes(tool.build_container(b"a" * 10, b"b" * 10, VERSION))
    info = subprocess.run(
        [sys.executable, str(SCRIPT), "info", str(path)], text=True, capture_output=True
    )
    assert json.loads(info.stdout)["version"] == VERSION
    side = subprocess.run(
        [sys.executable, str(SCRIPT), "sidecar", "--target", "pico2-w", "--kind", "app"],
        text=True,
        capture_output=True,
    )
    assert json.loads(side.stdout) == {
        "target": "pico2-w",
        "flash_size": 4194304,
        "layout": "pico-ab",
        "app_offset": 40960,
        "kind": "app",
        "slot_bytes": 1988 * 1024,
    }


def test_flash_map_header_has_the_same_numbers() -> None:
    text = FLASH_MAP.read_text(encoding="utf-8")
    values = dict(re.findall(r"#define (\w+) (0x[0-9A-Fa-f]+)\n", text))
    assert int(values["SLOT_A_OFFSET"], 16) == tool.SLOT_A_OFFSET
    assert int(values["BOOTLOADER_SIZE"], 16) == tool.BOOTLOADER_SIZE
    assert "#define SETTINGS_OFFSET (FLASH_MAP_SIZE - 19 * FLASH_MAP_SECTOR)" in text
    for board in tool.BOARDS.values():
        space = board["flash_size"] - 19 * 4096 - tool.SLOT_A_OFFSET
        assert board["slot_size"] == space // 2 // 4096 * 4096
