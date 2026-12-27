import hashlib
import json
import struct
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))

import pico_app_image as tool  # noqa: E402
import pico_artifacts as checks  # noqa: E402
from test_validate_artifacts import REPO_ROOT, load_module  # noqa: E402

VERSION = "1.2.3+0000000007"
PLACEHOLDERS = {"API_TOKEN": b"e343ecb8036442e093a47718463c1716"}
CA_SLOTS = b"".join(marker.ljust(2048, b"\0") for marker in checks.CA_MARKERS)


def image(address: int, size: int = 9000) -> bytes:
    table = struct.pack("<II", 0x20040000, address + 0x201)
    return (table + CA_SLOTS + PLACEHOLDERS["API_TOKEN"]).ljust(size, b"\x22")


def slots(size: int = 9000) -> tuple[bytes, bytes]:
    start = tool.FLASH_BASE + tool.SLOT_A_OFFSET
    return image(start, size), image(start + tool.BOARDS["pico2-w"]["slot_size"], size)


def release(slot_a: bytes, slot_b: bytes) -> tuple[bytes, dict[str, bytes]]:
    boot = struct.pack("<II", 0x20040000, 0x10000201).ljust(3000, b"\x11")
    flash = tool.build_flash_image(boot, slot_a)
    files = {"pico2-w-app.bin": tool.build_container(slot_a, slot_b, VERSION)}
    files["pico2-w-app.bin.json"] = tool.sidecar("pico2-w", "app").encode()
    files["devicesdk-pico2-w-client.uf2.json"] = tool.sidecar("pico2-w", "merged").encode()
    return flash.ljust((len(flash) + 255) // 256 * 256, b"\0"), files


def check(flash: bytes, files: dict[str, bytes], version: str = VERSION) -> str:
    return checks.check_target("pico2-w", flash, files, version, PLACEHOLDERS)


def test_good_release() -> None:
    assert VERSION in check(*release(*slots()))


def test_wrong_flash_image() -> None:
    flash, files = release(*slots())
    state = bytearray(flash)
    state[0x9000] = 0
    with pytest.raises(tool.ImageError, match="boot state"):
        check(bytes(state), files)
    other = bytearray(flash)
    other[0xA000 + 8000] ^= 1
    with pytest.raises(tool.ImageError, match="slot A"):
        check(bytes(other), files)
    with pytest.raises(tool.ImageError, match="slot A"):
        check(flash + bytes(256), files)


def test_wrong_version_and_sidecar() -> None:
    flash, files = release(*slots())
    with pytest.raises(tool.ImageError, match="version"):
        check(flash, files, "1.2.4+0000000007")
    files["pico2-w-app.bin.json"] = files["devicesdk-pico2-w-client.uf2.json"]
    with pytest.raises(tool.ImageError, match="does not describe"):
        check(flash, files)


def test_wrong_placeholders() -> None:
    slot_a, slot_b = slots()
    token = PLACEHOLDERS["API_TOKEN"]
    for bad in (
        slot_b.replace(token, b"x" * len(token)),  # patched
        slot_b + token,
        slot_b.replace(b"PICO-CA1\n\0", b"PICO-CA1\n-"),
        slot_b + b"PICO-CA0\n",
    ):
        with pytest.raises(tool.ImageError, match="slot B"):
            check(*release(slot_a, bad))
    twice = slot_a + token
    with pytest.raises(tool.ImageError, match="client.uf2.*placeholder"):
        check(*release(twice, slot_b))


def test_image_that_fills_the_slot() -> None:
    size = tool.BOARDS["pico2-w"]["slot_size"] * 9 // 10
    check(*release(*slots(size)))
    with pytest.raises(tool.ImageError, match="90%"):
        check(*release(*slots(size + 1)))


def test_sums() -> None:
    files = {"a.bin": b"a", "b.json": b"{}"}
    lines = [f"{hashlib.sha256(data).hexdigest()}  ./{name}" for name, data in files.items()]
    checks.check_sums({**files, "SHA256SUMS": "\n".join(lines).encode()})
    for bad in (lines[:1], [lines[0].replace("a.bin", "b.json"), lines[0]], lines + lines[:1]):
        with pytest.raises(tool.ImageError, match="SHA256SUMS"):
            checks.check_sums({**files, "SHA256SUMS": "\n".join(bad).encode()})


def test_workflow_names_the_right_files() -> None:
    path = REPO_ROOT / ".github/workflows/firmware-pico.yml"
    jobs = load_module().parse_workflow_yaml(path.read_text(encoding="utf-8"))["jobs"]
    assert checks.workflow_file_errors(jobs) == []
    for job, missing in (("build", "upload"), ("attest", "attest"), ("publish-release", "publish")):
        changed = json.loads(json.dumps(jobs).replace("pico2-w-app.bin", "other.bin"))
        errors = checks.workflow_file_errors({**jobs, job: changed[job]})
        assert len(errors) == 1 and f" {missing} files" in errors[0]


def test_only_the_attest_and_publish_jobs_can_write() -> None:
    path = REPO_ROOT / ".github/workflows/firmware-pico.yml"
    module = load_module()
    workflow = module.parse_workflow_yaml(path.read_text(encoding="utf-8"))
    writers = {
        name: module._job_write_permissions(workflow, job)
        for name, job in workflow["jobs"].items()
        if module._job_write_permissions(workflow, job)
    }
    assert writers == {
        "attest": {"id-token", "attestations"},
        "publish-release": {"contents"},
    }
