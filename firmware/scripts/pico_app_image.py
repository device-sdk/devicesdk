#!/usr/bin/env python3
"""Join the linked images of the Pico firmware.

`build` makes two files from the bootloader and the application for each slot:

- the flash image: bootloader, empty boot state and slot A, for a USB flash;
- the application container (`<type>-app.bin`), for an update over the network:

    offset  size
    0       8     "DSDKPICO"
    8       4     format, 1
    12      4     length of the slot A image
    16      4     length of the slot B image
    20      4     offset of the slot B image in this file
    24      32    version MAJOR.MINOR.PATCH+SSSSSSSSSS, filled with zeros
    56      8     zeros
    64            slot A image, zeros up to a multiple of 256, slot B image

Numbers are little endian. The board writes only the image of its free slot.

`info` checks a container and prints its header as JSON. `sidecar` prints the
JSON file that goes next to a release artifact.
"""
from __future__ import annotations

import argparse
import json
import re
import struct
import sys
from dataclasses import asdict, dataclass
from pathlib import Path

MAGIC = b"DSDKPICO"
FORMAT = 1
HEADER = struct.Struct("<8sIIII32s8s")
ALIGNMENT = 256
FLASH_BASE = 0x10000000
RAM_BASE = 0x20000000
VERSION_RE = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?\+[0-9]{10}$")

# An image of the RP2040 starts with 256 bytes of boot2, then the vectors.
CHIPS = {
    "rp2040": {"vectors": 0x100, "ram_end": 0x20042000},
    "rp2350": {"vectors": 0, "ram_end": 0x20082000},
}


# The flash map of each board, see firmware/pico/src/flash_map.h. `build` fails
# when the header has other numbers.
SLOT_A_OFFSET = 0xA000
BOOTLOADER_SIZE = 0x8000
BOARDS = {
    "pico-w": {"chip": "rp2040", "flash_size": 2 * 1024 * 1024, "slot_size": 964 * 1024},
    "pico2-w": {"chip": "rp2350", "flash_size": 4 * 1024 * 1024, "slot_size": 1988 * 1024},
}

assert HEADER.size == 64


class ImageError(Exception):
    pass


@dataclass(frozen=True)
class Container:
    version: str
    slot_a_length: int
    slot_b_length: int
    slot_b_offset: int


def check_vectors(image: bytes, chip: str, address: int, slot_size: int) -> None:
    """The same check as the bootloader: a stack in RAM and code in the slot."""
    limits = CHIPS[chip]
    if len(image) > slot_size:
        raise ImageError(f"image has {len(image)} bytes, the slot only {slot_size}")
    if len(image) < limits["vectors"] + 8:
        raise ImageError("image is too short for a vector table")
    stack, reset = struct.unpack_from("<II", image, limits["vectors"])
    if stack % 8 or not RAM_BASE < stack <= limits["ram_end"]:
        raise ImageError(f"first stack 0x{stack:08x} is not in RAM")
    if reset % 2 == 0 or not address + limits["vectors"] < reset < address + len(image):
        raise ImageError(f"reset handler 0x{reset:08x} is not in the image at 0x{address:08x}")


def build_flash_image(bootloader: bytes, slot_a: bytes) -> bytes:
    # The space in between is erased flash, so the boot state starts empty.
    return bootloader.ljust(SLOT_A_OFFSET, b"\xff") + slot_a


def build_container(slot_a: bytes, slot_b: bytes, version: str) -> bytes:
    if not VERSION_RE.match(version) or len(version) > 31:
        raise ImageError(f"version {version!r} is not MAJOR.MINOR.PATCH+SSSSSSSSSS")
    start_a = HEADER.size
    start_b = (start_a + len(slot_a) + ALIGNMENT - 1) // ALIGNMENT * ALIGNMENT
    header = HEADER.pack(
        MAGIC, FORMAT, len(slot_a), len(slot_b), start_b, version.encode("ascii"), bytes(8)
    )
    return (header + slot_a).ljust(start_b, b"\0") + slot_b


def parse_container(data: bytes) -> tuple[Container, bytes, bytes]:
    if len(data) < HEADER.size:
        raise ImageError("container is shorter than its header")
    magic, fmt, length_a, length_b, start_b, raw_version, zeros = HEADER.unpack_from(data)
    if magic != MAGIC or fmt != FORMAT:
        raise ImageError("not a DSDKPICO container of format 1")
    text, _, rest = raw_version.partition(b"\0")
    if any(rest) or any(zeros):
        raise ImageError("unused header bytes are not zero")
    try:
        version = text.decode("ascii")
    except UnicodeDecodeError as exc:
        raise ImageError("version is not ASCII") from exc
    if not VERSION_RE.match(version):
        raise ImageError(f"bad version {version!r}")
    end_a = HEADER.size + length_a
    if not length_a or not length_b or start_b < end_a or start_b % ALIGNMENT:
        raise ImageError("bad slot lengths or offset")
    if any(data[end_a:start_b]) or start_b + length_b != len(data):
        raise ImageError("the file does not end with the slot B image")
    header = Container(version, length_a, length_b, start_b)
    return header, data[HEADER.size : end_a], data[start_b:]


def sidecar(target: str, kind: str) -> str:
    board = BOARDS[target]
    return json.dumps(
        {
            "target": target,
            "flash_size": board["flash_size"],
            "layout": "pico-ab",
            "app_offset": SLOT_A_OFFSET,
            "kind": kind,
            "slot_bytes": board["slot_size"],
        },
        separators=(",", ":"),
    )


def number(text: str) -> int:
    return int(text, 0)


def command_build(args: argparse.Namespace) -> None:
    board = BOARDS[args.target]
    chip, slot_size = board["chip"], board["slot_size"]
    if (args.slot_a_offset, args.slot_size) != (SLOT_A_OFFSET, slot_size):
        raise ImageError("flash_map.h and pico_app_image.py have different numbers")
    bootloader = args.bootloader.read_bytes()
    slot_a = args.slot_a.read_bytes()
    slot_b = args.slot_b.read_bytes()
    address_a = FLASH_BASE + SLOT_A_OFFSET
    check_vectors(bootloader, chip, FLASH_BASE, BOOTLOADER_SIZE)
    check_vectors(slot_a, chip, address_a, slot_size)
    check_vectors(slot_b, chip, address_a + slot_size, slot_size)
    args.flash_output.write_bytes(build_flash_image(bootloader, slot_a))
    args.app_output.write_bytes(build_container(slot_a, slot_b, args.version))
    print(
        f"bootloader {len(bootloader)} B, slot A {len(slot_a)} B, slot B {len(slot_b)} B "
        f"of {slot_size} B ({max(len(slot_a), len(slot_b)) * 100 / slot_size:.1f}%)"
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    commands = parser.add_subparsers(dest="command", required=True)
    build = commands.add_parser("build")
    build.add_argument("--target", required=True, choices=sorted(BOARDS))
    for name in ("--bootloader", "--slot-a", "--slot-b", "--flash-output", "--app-output"):
        build.add_argument(name, type=Path, required=True)
    build.add_argument("--slot-a-offset", type=number, required=True)
    build.add_argument("--slot-size", type=number, required=True)
    build.add_argument("--version", required=True)
    info = commands.add_parser("info")
    info.add_argument("container", type=Path)
    side = commands.add_parser("sidecar")
    side.add_argument("--target", required=True, choices=sorted(BOARDS))
    side.add_argument("--kind", required=True, choices=["merged", "app"])
    args = parser.parse_args(argv)
    try:
        if args.command == "build":
            command_build(args)
        elif args.command == "info":
            header, _, _ = parse_container(args.container.read_bytes())
            print(json.dumps(asdict(header)))
        else:
            print(sidecar(args.target, args.kind))
    except ImageError as exc:
        print(f"pico_app_image: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
