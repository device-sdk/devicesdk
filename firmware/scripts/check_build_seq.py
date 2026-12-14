#!/usr/bin/env python3
"""Validate firmware/BUILD_SEQ and the monotonic release gate.

Usage: check_build_seq.py <repo-root> <build-seq-file> <package.json>

The firmware version is MAJOR.MINOR.PATCH+SSSSSSSSSS. The gate has two modes:

- The package.json version is not tagged yet (normal PR): BUILD_SEQ must be
  strictly greater than the BUILD_SEQ of the newest firmware-esp32@v* tag. A
  missing BUILD_SEQ in that tag counts as 0.
- The package.json version already has its release tag (re-run on main, partial
  release): BUILD_SEQ must equal the value stored in that tag. Tags created
  before BUILD_SEQ existed are ignored, so old re-runs are not blocked.

This keeps a re-run after the tag was created from failing while still forcing
the next release to advance the counter.
"""
import json
import subprocess
import sys
from pathlib import Path


def git(repo: str, *args: str) -> str | None:
    result = subprocess.run(
        ["git", "-C", repo, *args],
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )
    return result.stdout.strip() if result.returncode == 0 else None


def tag_build_seq(repo: str, tag: str) -> int | None:
    raw = git(repo, "show", f"{tag}:firmware/BUILD_SEQ")
    if raw is None or not raw.isdigit():
        return None
    return int(raw)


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

    version = json.loads(Path(package_path).read_text(encoding="utf-8"))["version"]
    tag = f"firmware-esp32@v{version}"
    if git(repo, "rev-parse", "--verify", "--quiet", f"refs/tags/{tag}") is not None:
        tagged = tag_build_seq(repo, tag)
        if tagged is None:
            print(f"{tag} predates BUILD_SEQ; gate ignored for an existing tag")
            return 0
        if value != tagged:
            print(
                f"BUILD_SEQ {value} != {tagged} stored in existing tag {tag}",
                file=sys.stderr,
            )
            return 1
        print(f"BUILD_SEQ {value} matches existing tag {tag}")
        return 0

    tags = git(
        repo, "tag", "--list", "firmware-esp32@v*", "--sort=-v:refname"
    )
    previous = 0
    newest = None
    if tags:
        newest = tags.splitlines()[0]
        previous = tag_build_seq(repo, newest) or 0
    if value <= previous:
        print(
            f"BUILD_SEQ {value} did not advance past {newest or 'the last release'} "
            f"({previous})",
            file=sys.stderr,
        )
        return 1
    print(f"BUILD_SEQ {value} is valid (previous release: {previous})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
