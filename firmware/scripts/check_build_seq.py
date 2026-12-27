#!/usr/bin/env python3
"""Validate firmware/BUILD_SEQ and the monotonic release gate.

Usage: check_build_seq.py <repo-root> <build-seq-file> <package.json>

The firmware version is MAJOR.MINOR.PATCH+SSSSSSSSSS. The ESP32 and the Pico
firmware share BUILD_SEQ; the directory of package.json (esp32 or pico) says
which family is checked. The gate has two modes:

- The package.json version is not tagged yet (normal PR): BUILD_SEQ must be
  strictly greater than the BUILD_SEQ of the newest tag of the same family, and
  not smaller than that of the other one. They can be equal when both families
  are released from one commit. A missing BUILD_SEQ in a tag counts as 0.
- The package.json version already has its release tag (re-run on main, partial
  release): BUILD_SEQ must equal the value stored in that tag, or be greater
  because of a release of the other family. Tags created before BUILD_SEQ
  existed are ignored, so old re-runs are not blocked.

This keeps a re-run after the tag was created from failing while still forcing
the next release to advance the counter.
"""
import json
import subprocess
import sys
from pathlib import Path

OTHER_FAMILY = {"esp32": "pico", "pico": "esp32"}


def git(repo: str, *args: str) -> str | None:
    result = subprocess.run(
        ["git", "-C", repo, *args],
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )
    return result.stdout.strip() if result.returncode == 0 else None


def tag_exists(repo: str, tag: str) -> bool:
    return git(repo, "rev-parse", "--verify", "--quiet", f"refs/tags/{tag}") is not None


def tag_build_seq(repo: str, tag: str) -> int | None:
    raw = git(repo, "show", f"{tag}:firmware/BUILD_SEQ")
    if raw is None or not raw.isdigit():
        return None
    return int(raw)


def newest_release(repo: str, family: str) -> tuple[str | None, int]:
    tags = git(repo, "tag", "--list", f"firmware-{family}@v*", "--sort=-v:refname")
    if not tags:
        return None, 0
    newest = tags.splitlines()[0]
    return newest, tag_build_seq(repo, newest) or 0


def released_by_other_family(repo: str, family: str, value: int) -> bool:
    """The other family has a new version with this BUILD_SEQ, tagged or not."""
    other = OTHER_FAMILY[family]
    package = Path(repo) / "firmware" / other / "package.json"
    if not package.is_file():
        return False
    version = json.loads(package.read_text(encoding="utf-8"))["version"]
    tag = f"firmware-{other}@v{version}"
    if tag_exists(repo, tag):
        return tag_build_seq(repo, tag) == value
    return value > newest_release(repo, other)[1]


def main() -> int:
    if len(sys.argv) != 4:
        print(__doc__, file=sys.stderr)
        return 2
    repo, seq_path, package_path = sys.argv[1:]
    raw = Path(seq_path).read_text(encoding="utf-8").strip()
    if not raw.isdigit():
        print(f"BUILD_SEQ must contain only decimal digits, got {raw!r}", file=sys.stderr)
        return 1
    value = int(raw)
    if value < 1 or value > 0xFFFFFFFF:
        print(f"BUILD_SEQ {value} is outside 1..4294967295", file=sys.stderr)
        return 1

    family = "pico" if Path(package_path).resolve().parent.name == "pico" else "esp32"
    version = json.loads(Path(package_path).read_text(encoding="utf-8"))["version"]
    tag = f"firmware-{family}@v{version}"
    if tag_exists(repo, tag):
        tagged = tag_build_seq(repo, tag)
        if tagged is None:
            print(f"{tag} predates BUILD_SEQ; gate ignored for an existing tag")
            return 0
        if value == tagged:
            print(f"BUILD_SEQ {value} matches existing tag {tag}")
            return 0
        if value > tagged and released_by_other_family(repo, family, value):
            print(
                f"BUILD_SEQ {value} is from firmware-{OTHER_FAMILY[family]}; "
                f"existing tag {tag} has {tagged}"
            )
            return 0
        print(
            f"BUILD_SEQ {value} != {tagged} stored in existing tag {tag}",
            file=sys.stderr,
        )
        return 1

    newest, previous = newest_release(repo, family)
    if value <= previous:
        print(
            f"BUILD_SEQ {value} did not advance past {newest or 'the last release'} "
            f"({previous})",
            file=sys.stderr,
        )
        return 1
    other_newest, other_previous = newest_release(repo, OTHER_FAMILY[family])
    if value < other_previous:
        print(f"BUILD_SEQ {value} is behind {other_newest} ({other_previous})", file=sys.stderr)
        return 1
    print(f"BUILD_SEQ {value} is valid (previous release: {previous})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
