"""Checks of the Pico release files, used by validate-artifacts.py."""
from __future__ import annotations

import hashlib
import json
import re

from pico_app_image import (
    BOARDS,
    BOOTLOADER_SIZE,
    FLASH_BASE,
    SLOT_A_OFFSET,
    ImageError,
    check_vectors,
    parse_container,
    sidecar,
)

CA_MARKERS = (b"PICO-CA0\n", b"PICO-CA1\n")
CA_SLOT_SIZE = 2048
MAX_SLOT_PERCENT = 90
UF2_PAYLOAD = 256


def uf2_name(target: str) -> str:
    return f"devicesdk-{target}-client.uf2"


def app_name(target: str) -> str:
    return f"{target}-app.bin"


EXPECTED_FILES = sorted(
    [
        f"{name(target)}{suffix}"
        for target in BOARDS
        for name in (uf2_name, app_name)
        for suffix in ("", ".json")
    ]
    + ["SHA256SUMS"]
)


def check_placeholders(name: str, image: bytes, placeholders: dict[str, bytes]) -> None:
    """The server finds these texts to write the settings, so one of each."""
    starts = []
    for marker in CA_MARKERS:
        if image.count(marker) != 1:
            raise ImageError(f"{name}: expected 1 {marker!r}, found {image.count(marker)}")
        start = image.index(marker)
        slot = image[start : start + CA_SLOT_SIZE]
        if len(slot) != CA_SLOT_SIZE or any(slot[len(marker) :]):
            raise ImageError(f"{name}: the space after {marker!r} is not {CA_SLOT_SIZE} zeros")
        starts.append(start)
    if abs(starts[1] - starts[0]) != CA_SLOT_SIZE:  # the linker chooses the order
        raise ImageError(f"{name}: the CA slots are not next to each other")
    for label, text in placeholders.items():
        if image.count(text) != 1:
            raise ImageError(
                f"{name}: expected 1 {label} placeholder, found {image.count(text)}"
            )


def check_target(
    target: str,
    flash: bytes,
    files: dict[str, bytes],
    version: str,
    placeholders: dict[str, bytes],
) -> str:
    """Compares the flash image of the UF2 with the container and the sidecars."""
    board = BOARDS[target]
    chip, slot_size = board["chip"], board["slot_size"]
    try:
        header, slot_a, slot_b = parse_container(files[app_name(target)])
        check_vectors(flash[:BOOTLOADER_SIZE], chip, FLASH_BASE, BOOTLOADER_SIZE)
        address_a = FLASH_BASE + SLOT_A_OFFSET
        check_vectors(slot_a, chip, address_a, slot_size)
        check_vectors(slot_b, chip, address_a + slot_size, slot_size)
    except ImageError as exc:
        raise ImageError(f"{target}: {exc}") from exc
    if header.version != version:
        raise ImageError(f"{target}: version {header.version!r} is not {version!r}")
    if flash[BOOTLOADER_SIZE:SLOT_A_OFFSET].strip(b"\xff"):
        raise ImageError(f"{target}: the UF2 does not erase the boot state")
    in_uf2, padding = flash[SLOT_A_OFFSET:][: len(slot_a)], flash[SLOT_A_OFFSET + len(slot_a) :]
    if in_uf2 != slot_a or any(padding) or len(padding) >= UF2_PAYLOAD:
        raise ImageError(f"{target}: slot A in the UF2 is not slot A in {app_name(target)}")
    largest = max(len(slot_a), len(slot_b))
    if largest * 100 > slot_size * MAX_SLOT_PERCENT:
        raise ImageError(
            f"{target}: {largest} B is more than {MAX_SLOT_PERCENT}% of a slot ({slot_size} B)"
        )
    check_placeholders(uf2_name(target), flash, placeholders)
    check_placeholders(f"{app_name(target)} slot A", slot_a, placeholders)
    check_placeholders(f"{app_name(target)} slot B", slot_b, placeholders)
    for name, kind in ((uf2_name(target), "merged"), (app_name(target), "app")):
        if json.loads(files[f"{name}.json"]) != json.loads(sidecar(target, kind)):
            raise ImageError(f"{name}.json does not describe this file")
    return f"slot {largest} B ({largest * 100 / slot_size:.1f}% of {slot_size} B), {version}"


def check_sums(files: dict[str, bytes]) -> None:
    sums = {}
    for line in files["SHA256SUMS"].decode("ascii").splitlines():
        match = re.fullmatch(r"([0-9a-f]{64}) [ *](?:\./)?([^/]+)", line)
        if not match or match[2] in sums:
            raise ImageError(f"SHA256SUMS: bad line {line!r}")
        sums[match[2]] = match[1]
    expected = {
        name: hashlib.sha256(data).hexdigest()
        for name, data in files.items()
        if name != "SHA256SUMS"
    }
    if sums != expected:
        raise ImageError("SHA256SUMS does not match the files")


def workflow_file_errors(jobs: dict) -> list[str]:
    """The upload, attest and publish steps must name exactly the right files."""

    def text(job: str, key: str, step_name: str) -> str:
        for step in jobs.get(job, {}).get("steps", []):
            if step.get("name") == step_name:
                return str(step.get("with", {}).get(key) or step.get(key) or "")
        return ""

    lists = {
        "upload": (text("build", "path", "Upload build artifacts"), "firmware/pico/dist/"),
        "attest": (
            text("attest", "subject-path", "Attest signable firmware artifacts"),
            "firmware-dist/",
        ),
        "publish": (
            text("publish-release", "run", "Upload binaries to the firmware-pico release"),
            "firmware-dist/",
        ),
    }
    expected = {
        "upload": EXPECTED_FILES,
        "attest": sorted(app_name(target) for target in BOARDS),
        "publish": EXPECTED_FILES,
    }
    errors = []
    for name, (block, prefix) in lists.items():
        found = sorted(re.findall(re.escape(prefix) + r"([\w.-]+)", block))
        if found != expected[name]:
            errors.append(f"firmware-pico.yml {name} files are {found}, expected {expected[name]}")
    return errors
