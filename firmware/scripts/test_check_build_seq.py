import json
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).with_name("check_build_seq.py")


def run_git(root: Path, *args: str) -> None:
    subprocess.run(["git", "-C", str(root), *args], check=True, capture_output=True)


def init_repo(tmp_path: Path, version: str, seq: str | None) -> Path:
    root = tmp_path / "repo"
    (root / "firmware").mkdir(parents=True)
    run_git(root, "init", "-q")
    run_git(root, "config", "user.email", "test@example.com")
    run_git(root, "config", "user.name", "Test")
    (root / "firmware" / "package.json").write_text(
        json.dumps({"version": version}), encoding="utf-8"
    )
    if seq is not None:
        (root / "firmware" / "BUILD_SEQ").write_text(seq + "\n", encoding="utf-8")
    run_git(root, "add", ".")
    run_git(root, "commit", "-q", "-m", "init")
    return root


def write_seq(root: Path, seq: str) -> None:
    (root / "firmware" / "BUILD_SEQ").write_text(seq + "\n", encoding="utf-8")
    run_git(root, "add", ".")
    run_git(root, "commit", "-q", "-m", f"seq {seq}")


def run_gate(root: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [
            sys.executable,
            str(SCRIPT),
            str(root),
            str(root / "firmware" / "BUILD_SEQ"),
            str(root / "firmware" / "package.json"),
        ],
        text=True,
        capture_output=True,
    )


def test_untagged_version_must_advance_past_newest_tag(tmp_path: Path) -> None:
    root = init_repo(tmp_path, "0.3.2", "1")
    run_git(root, "tag", "firmware-esp32@v0.3.2")
    (root / "firmware" / "package.json").write_text(
        json.dumps({"version": "0.3.3"}), encoding="utf-8"
    )
    write_seq(root, "1")
    assert run_gate(root).returncode == 1
    write_seq(root, "2")
    assert run_gate(root).returncode == 0


def test_existing_version_tag_requires_equality_so_reruns_pass(tmp_path: Path) -> None:
    root = init_repo(tmp_path, "0.3.3", "7")
    run_git(root, "tag", "firmware-esp32@v0.3.3")
    assert run_gate(root).returncode == 0
    write_seq(root, "8")
    assert run_gate(root).returncode == 1


def test_tag_without_build_seq_is_ignored(tmp_path: Path) -> None:
    root = init_repo(tmp_path, "0.3.3", None)
    run_git(root, "tag", "firmware-esp32@v0.3.3")
    write_seq(root, "1")
    assert run_gate(root).returncode == 0


def test_old_tag_without_build_seq_counts_as_zero(tmp_path: Path) -> None:
    root = init_repo(tmp_path, "0.3.2", None)
    run_git(root, "tag", "firmware-esp32@v0.3.2")
    (root / "firmware" / "package.json").write_text(
        json.dumps({"version": "0.3.3"}), encoding="utf-8"
    )
    write_seq(root, "1")
    assert run_gate(root).returncode == 0


@pytest.mark.parametrize("seq", ["", "abc", "0", "4294967296"])
def test_rejects_invalid_build_seq(tmp_path: Path, seq: str) -> None:
    root = init_repo(tmp_path, "0.3.3", "1")
    (root / "firmware" / "BUILD_SEQ").write_text(seq + "\n", encoding="utf-8")
    assert run_gate(root).returncode == 1
