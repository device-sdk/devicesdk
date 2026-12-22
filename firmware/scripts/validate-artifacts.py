#!/usr/bin/env python3
"""Validate DeviceSDK firmware (and publishable package) artifacts without publishing.

Builds or validates the ESP32, ESP32-C3 and ESP32-C61 release artifacts plus the
Pico W / Pico 2 W UF2s, checks flash layouts, sidecars, BUILD_SEQ, asset names,
SHA256SUMS, placeholder markers and OTA signing/attestation behavior, and installs
the packable npm tarballs in a clean temporary directory.

It NEVER publishes anything: there is no publish/release/tag path. It refuses to
start when NODE_AUTH_TOKEN or NPM_TOKEN is set in the environment.

See firmware/docs/validate-artifacts.md for the detailed scope and prerequisites.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import stat as statmod
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT_DEFAULT = SCRIPT_DIR.parents[1]

PACKAGE_VERSION_RE = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+$")
TOKEN_ENV_VARS = ("NODE_AUTH_TOKEN", "NPM_TOKEN")

ESP_TARGETS: list[dict[str, Any]] = [
	{
		"label": "esp32-4mb",
		"target": "esp32",
		"size": "4mb",
		"flash_size": 4 * 1024 * 1024,
		"layout": "factory-4mb",
		"bootloader_offset": 0x1000,
		"app_offset": 0x10000,
		"slot_bytes": 0x1F0000,
		"csv": "partitions-4mb-factory.csv",
		"has_app": False,
	},
	{
		"label": "esp32c3-4mb",
		"target": "esp32c3",
		"size": "4mb",
		"flash_size": 4 * 1024 * 1024,
		"layout": "factory-4mb",
		"bootloader_offset": 0x0,
		"app_offset": 0x10000,
		"slot_bytes": 0x1F0000,
		"csv": "partitions-4mb-factory.csv",
		"has_app": False,
	},
	{
		"label": "esp32c61-8mb",
		"target": "esp32c61",
		"size": "8mb",
		"flash_size": 8 * 1024 * 1024,
		"layout": "ota-8mb",
		"bootloader_offset": 0x0,
		"app_offset": 0x20000,
		"slot_bytes": 0x300000,
		"csv": "partitions-8mb-ota.csv",
		"has_app": True,
	},
]

EXPECTED_ESP_FILES = sorted(
	[
		"esp32-4mb-client.bin",
		"esp32-4mb.json",
		"esp32-4mb-client.bin.json",
		"esp32c3-4mb-client.bin",
		"esp32c3-4mb.json",
		"esp32c3-4mb-client.bin.json",
		"esp32c61-8mb-client.bin",
		"esp32c61-8mb-app.bin",
		"esp32c61-8mb.json",
		"esp32c61-8mb-client.bin.json",
		"esp32c61-8mb-app.bin.json",
		"SHA256SUMS",
	]
)

PICO_TARGETS: list[dict[str, Any]] = [
	{
		"name": "devicesdk-pico-w-client.uf2",
		"board": "pico_w",
		"family_id": 0xE48BFF56,  # RP2040
		"flash_bytes": 2 * 1024 * 1024,
	},
	{
		"name": "devicesdk-pico2-w-client.uf2",
		"board": "pico2_w",
		"family_id": 0xE48BFF59,  # RP2350 ARM Secure
		"flash_bytes": 4 * 1024 * 1024,
	},
]
EXPECTED_PICO_FILES = sorted(item["name"] for item in PICO_TARGETS)

# Exact layouts from plans/017 D4.
EXPECTED_PARTITIONS = {
	"partitions-4mb-factory.csv": [
		("nvs", "data", "nvs", 0x9000, 0x6000),
		("phy_init", "data", "phy", 0xF000, 0x1000),
		("factory", "app", "factory", 0x10000, 0x1F0000),
	],
	"partitions-8mb-ota.csv": [
		("nvs", "data", "nvs", 0x9000, 0x8000),
		("otadata", "data", "ota", 0x11000, 0x2000),
		("phy_init", "data", "phy", 0x13000, 0x1000),
		("ota_0", "app", "ota_0", 0x20000, 0x300000),
		("ota_1", "app", "ota_1", 0x320000, 0x300000),
		("coredump", "data", "coredump", 0x620000, 0x40000),
	],
}

ESP_PLACEHOLDERS = {
	"WIFI_SSID": b"8d477eda147344f8b9b8d3e3bef7505b",
	"WIFI_PASSWORD": b"ebc8394548904aa583916609049d5ea527021de49780437a98915189223dcf8",
	"API_TOKEN": b"e343ecb8036442e093a47718463c1716",
	"API_HOST": b"3ed66c2c3ed1474382278f70ba01dc4c",
	"PROJECT_ID": b"288f2d2493094af68ab37a96ef73a118",
	"DEVICE_ID": b"d09f91a7729141eb8911d7a0f1e1595f",
}
CFG_MARKER = b"DEVICESDK_UNPATCHED_IMG"
TRUST_BLOCK_PREFIX = b"TRST\x01\x00\x00\x00"
TRUST_BLOCK_SIZE = 4830

PICO_MARKERS = [b"PICO-CA0\n", b"PICO-CA1\n"]
PICO_CA_SLOT_SIZE = 2048
UF2_MAGIC0 = 0x0A324655
UF2_MAGIC1 = 0x9E5D5157
UF2_MAGIC_END = 0x0AB16F30
UF2_BLOCK_SIZE = 512
UF2_FLAG_FAMILY_ID = 0x00002000
UF2_MAX_PAYLOAD = 476


class Reporter:
	def __init__(self, json_mode: bool, verbose: bool = False):
		self.json_mode = json_mode
		self.verbose = verbose
		self.checks: list[dict[str, Any]] = []
		self.started = time.time()

	def log(self, message: str) -> None:
		if not self.json_mode:
			print(message, file=sys.stderr, flush=True)

	def check(
		self,
		area: str,
		name: str,
		ok: bool,
		detail: str = "",
		status: str | None = None,
	) -> bool:
		state = status or ("passed" if ok else "failed")
		entry = {"area": area, "name": name, "status": state, "detail": detail}
		self.checks.append(entry)
		if not self.json_mode:
			mark = {"passed": "PASS", "failed": "FAIL", "skipped": "SKIP", "info": "INFO"}.get(state, "INFO")
			line = f"[{mark}] {area}: {name}"
			if detail:
				line += f" - {detail}"
			print(line, file=sys.stderr, flush=True)
		return ok

	def skip(self, area: str, name: str, detail: str) -> None:
		self.check(area, name, True, detail, status="skipped")

	def has_failures(self) -> bool:
		return any(c["status"] == "failed" for c in self.checks)

	def summary(self) -> dict[str, Any]:
		counts = {"passed": 0, "failed": 0, "skipped": 0, "info": 0}
		for c in self.checks:
			counts[c["status"]] = counts.get(c["status"], 0) + 1
		return {
			"ok": counts["failed"] == 0,
			"counts": counts,
			"duration_seconds": round(time.time() - self.started, 2),
			"checks": self.checks,
		}


class CheckFailure(Exception):
	pass


# Minimal YAML reader for GitHub Actions workflows (stdlib only). It handles the
# block maps/sequences, flow lists/maps, quoted scalars and block scalars used
# by .github/workflows so the publish-guard check does not depend on PyYAML
# being installed on every runner.
def _yaml_strip_comment(text: str) -> str:
	in_single = False
	in_double = False
	i = 0
	while i < len(text):
		ch = text[i]
		if in_single:
			if ch == "'":
				if i + 1 < len(text) and text[i + 1] == "'":
					i += 2
					continue
				in_single = False
		elif in_double:
			if ch == "\\":
				i += 2
				continue
			if ch == '"':
				in_double = False
		else:
			if ch == "'":
				in_single = True
			elif ch == '"':
				in_double = True
			elif ch == "#" and (i == 0 or text[i - 1].isspace()):
				return text[:i].rstrip()
		i += 1
	return text.rstrip()


def _yaml_indent(raw: str) -> int:
	indent = 0
	while indent < len(raw) and raw[indent] == " ":
		indent += 1
	if indent < len(raw) and raw[indent] == "\t":
		raise ValueError("tabs are not supported in YAML indentation")
	return indent


def _yaml_unquote(text: str) -> str:
	text = text.strip()
	if len(text) >= 2 and text[0] == "'" and text[-1] == "'":
		return text[1:-1].replace("''", "'")
	if len(text) >= 2 and text[0] == '"' and text[-1] == '"':
		inner = text[1:-1]
		try:
			return json.loads(text)
		except Exception:  # noqa: BLE001
			return inner.replace('\\"', '"').replace("\\\\", "\\")
	return text


def _yaml_split_flow(text: str) -> list[str]:
	parts: list[str] = []
	start = 0
	depth = 0
	in_single = False
	in_double = False
	i = 0
	while i < len(text):
		ch = text[i]
		if in_single:
			if ch == "'":
				if i + 1 < len(text) and text[i + 1] == "'":
					i += 2
					continue
				in_single = False
		elif in_double:
			if ch == "\\":
				i += 2
				continue
			if ch == '"':
				in_double = False
		else:
			if ch == "'":
				in_single = True
			elif ch == '"':
				in_double = True
			elif ch in "[{":
				depth += 1
			elif ch in "]}":
				depth -= 1
			elif ch == "," and depth == 0:
				parts.append(text[start:i].strip())
				start = i + 1
		i += 1
	parts.append(text[start:].strip())
	return [part for part in parts if part != ""]


def _yaml_split_mapping(text: str) -> tuple[str, str] | None:
	depth = 0
	in_single = False
	in_double = False
	i = 0
	while i < len(text):
		ch = text[i]
		if in_single:
			if ch == "'":
				if i + 1 < len(text) and text[i + 1] == "'":
					i += 2
					continue
				in_single = False
		elif in_double:
			if ch == "\\":
				i += 2
				continue
			if ch == '"':
				in_double = False
		else:
			if ch == "'":
				in_single = True
			elif ch == '"':
				in_double = True
			elif ch in "[{":
				depth += 1
			elif ch in "]}":
				depth -= 1
			elif ch == ":" and depth == 0 and (i + 1 == len(text) or text[i + 1].isspace()):
				return text[:i].strip(), text[i + 1 :].strip()
		i += 1
	return None


def _yaml_parse_scalar(text: str) -> Any:
	text = text.strip()
	if text == "":
		return None
	if text.startswith("&"):
		raise ValueError(f"YAML anchors are not supported: {text!r}")
	if text.startswith("*"):
		raise ValueError(f"YAML aliases are not supported: {text!r}")
	if text.startswith("[") and text.endswith("]"):
		return [
			_yaml_parse_scalar(item) for item in _yaml_split_flow(text[1:-1])
		]
	if text.startswith("{") and text.endswith("}"):
		result: dict[str, Any] = {}
		for item in _yaml_split_flow(text[1:-1]):
			pair = _yaml_split_mapping(item)
			if not pair:
				raise ValueError(f"invalid YAML flow mapping item: {item!r}")
			key, value = pair
			key_unquoted = _yaml_unquote(key)
			if key_unquoted == "<<":
				raise ValueError("YAML merge keys are not supported")
			result[key_unquoted] = _yaml_parse_scalar(value)
		return result
	if text.startswith("'") or text.startswith('"'):
		return _yaml_unquote(text)
	if text.lower() in ("null", "~"):
		return None
	if text in ("true", "false"):
		return text == "true"
	return text


class _YamlParser:
	def __init__(self, text: str):
		self.lines = text.splitlines()
		self.i = 0

	def _skip_empty(self) -> None:
		while self.i < len(self.lines):
			raw = self.lines[self.i]
			stripped = _yaml_strip_comment(raw).strip()
			if stripped and stripped != "---":
				break
			self.i += 1

	def _current(self) -> tuple[int, str]:
		self._skip_empty()
		if self.i >= len(self.lines):
			raise IndexError
		raw = self.lines[self.i]
		indent = _yaml_indent(raw)
		content = _yaml_strip_comment(raw[indent:]).strip()
		return indent, content

	def parse(self) -> Any:
		self._skip_empty()
		if self.i >= len(self.lines):
			return None
		indent, content = self._current()
		if content.startswith("\t"):
			raise ValueError("tabs are not supported in YAML indentation")
		value = self._parse_block(indent)
		self._skip_empty()
		if self.i < len(self.lines):
			raise ValueError(f"unexpected trailing YAML at line {self.i + 1}")
		return value

	def _consume_block_scalar(self, parent_indent: int, indicator: str) -> str:
		self._skip_empty()
		if self.i >= len(self.lines):
			return ""
		block_indent = _yaml_indent(self.lines[self.i])
		if block_indent <= parent_indent:
			return ""
		collected: list[str] = []
		while self.i < len(self.lines):
			raw = self.lines[self.i]
			if raw.strip() == "":
				collected.append("")
				self.i += 1
				continue
			indent = _yaml_indent(raw)
			if indent <= parent_indent:
				break
			collected.append(raw[min(block_indent, len(raw)) :])
			self.i += 1
		if indicator.startswith(">"):
			return " ".join(part.strip() for part in collected).strip()
		return "\n".join(collected).rstrip("\n")

	def _parse_block(self, indent: int) -> Any:
		current_indent, content = self._current()
		if current_indent < indent:
			raise ValueError(f"unexpected YAML dedent at line {self.i + 1}")
		if content == "-" or content.startswith("- "):
			return self._parse_sequence(current_indent)
		return self._parse_mapping(current_indent)

	def _parse_mapping(self, indent: int) -> dict[str, Any]:
		result: dict[str, Any] = {}
		while True:
			self._skip_empty()
			if self.i >= len(self.lines):
				break
			line_indent, content = self._current()
			if line_indent < indent:
				break
			if line_indent > indent:
				raise ValueError(f"unexpected YAML indentation at line {self.i + 1}")
			if content == "-" or content.startswith("- "):
				break
			pair = _yaml_split_mapping(content)
			if not pair:
				raise ValueError(f"expected YAML mapping at line {self.i + 1}: {content!r}")
			key_raw, rest = pair
			key = _yaml_unquote(key_raw)
			if key == "<<":
				raise ValueError("YAML merge keys are not supported")
			if key in result:
				raise ValueError(f"duplicate YAML key {key!r} at line {self.i + 1}")
			self.i += 1
			if rest == "":
				self._skip_empty()
				if self.i >= len(self.lines):
					result[key] = None
					continue
				next_indent, next_content = self._current()
				if next_indent > indent:
					result[key] = self._parse_block(next_indent)
				elif next_indent == indent and (
					next_content == "-" or next_content.startswith("- ")
				):
					result[key] = self._parse_sequence(indent)
				else:
					result[key] = None
			else:
				if re.match(r"^[|>][+-]?[0-9]*$", rest):
					result[key] = self._consume_block_scalar(indent, rest)
				else:
					result[key] = _yaml_parse_scalar(rest)
		return result

	def _parse_sequence(self, indent: int) -> list[Any]:
		result: list[Any] = []
		while True:
			self._skip_empty()
			if self.i >= len(self.lines):
				break
			line_indent, content = self._current()
			if line_indent < indent:
				break
			if line_indent > indent:
				raise ValueError(f"unexpected YAML indentation at line {self.i + 1}")
			if not (content == "-" or content.startswith("- ")):
				break
			rest = content[1:].strip() if content.startswith("-") else ""
			self.i += 1
			if rest == "":
				self._skip_empty()
				if self.i < len(self.lines):
					next_indent, _ = self._current()
					result.append(self._parse_block(next_indent) if next_indent > indent else None)
				else:
					result.append(None)
				continue
			pair = _yaml_split_mapping(rest)
			if pair is not None:
				item: dict[str, Any] = {}
				key = _yaml_unquote(pair[0])
				if key == "<<":
					raise ValueError("YAML merge keys are not supported")
				value_text = pair[1]
				item_indent = indent + 2
				if value_text == "":
					self._skip_empty()
					if self.i < len(self.lines):
						next_indent, _ = self._current()
						if next_indent > item_indent:
							item[key] = self._parse_block(next_indent)
						elif next_indent > indent:
							item[key] = self._parse_block(next_indent)
						else:
							item[key] = None
					else:
						item[key] = None
				elif re.match(r"^[|>][+-]?[0-9]*$", value_text):
					item[key] = self._consume_block_scalar(item_indent, value_text)
				else:
					item[key] = _yaml_parse_scalar(value_text)
				self._skip_empty()
				if self.i < len(self.lines):
					next_indent, _ = self._current()
					if next_indent > indent:
						extra = self._parse_block(next_indent)
						if not isinstance(extra, dict):
							raise ValueError(
								f"expected mapping continuation at line {self.i + 1}"
							)
						for extra_key, extra_value in extra.items():
							if extra_key in item:
								raise ValueError(f"duplicate YAML key {extra_key!r}")
							item[extra_key] = extra_value
				result.append(item)
			else:
				result.append(_yaml_parse_scalar(rest))
		return result


def parse_workflow_yaml(text: str) -> Any:
	return _YamlParser(text).parse()


MAIN_REF_TERM_RE = re.compile(
	(r"^(?:github\.ref\s*==\s*(['\"])refs/heads/main\1"
	 r"|github\.ref_name\s*==\s*(['\"])main\2)$")
)
WRITE_PERMISSION_KEYS = ("contents", "attestations", "id-token")


def _strip_outer_parens(text: str) -> str:
	s = text.strip()
	while s.startswith("(") and s.endswith(")"):
		depth = 0
		in_single = False
		in_double = False
		wraps_all = False
		i = 0
		while i < len(s):
			ch = s[i]
			if in_single:
				if ch == "'":
					in_single = False
			elif in_double:
				if ch == "\\":
					i += 1
				elif ch == '"':
					in_double = False
			else:
				if ch == "'":
					in_single = True
				elif ch == '"':
					in_double = True
				elif ch == "(":
					depth += 1
				elif ch == ")":
					depth -= 1
					if depth == 0:
						wraps_all = i == len(s) - 1
						break
			i += 1
		if not wraps_all:
			break
		s = s[1:-1].strip()
	return s


def _split_top_level_conjunction(expr: str) -> list[str] | None:
	"""Split a condition on top-level &&; return None if a top-level || exists."""
	parts: list[str] = []
	depth = 0
	in_single = False
	in_double = False
	start = 0
	i = 0
	while i < len(expr):
		ch = expr[i]
		if in_single:
			if ch == "'":
				in_single = False
		elif in_double:
			if ch == "\\":
				i += 2
				continue
			if ch == '"':
				in_double = False
		else:
			if ch == "'":
				in_single = True
			elif ch == '"':
				in_double = True
			elif ch == "(":
				depth += 1
			elif ch == ")":
				depth = max(0, depth - 1)
			elif depth == 0 and expr[i : i + 2] == "||":
				return None
			elif depth == 0 and expr[i : i + 2] == "&&":
				parts.append(expr[start:i].strip())
				start = i + 2
				i += 2
				continue
		i += 1
	parts.append(expr[start:].strip())
	return parts


def _has_main_ref_guard(condition: Any) -> bool:
	if not isinstance(condition, str):
		return False
	s = condition.strip()
	if s.startswith("${{") and s.endswith("}}"):
		s = s[3:-2].strip()
	s = _strip_outer_parens(s)
	if not s:
		return False
	parts = _split_top_level_conjunction(s)
	if parts is None:
		return False
	for part in parts:
		term = _strip_outer_parens(part)
		if MAIN_REF_TERM_RE.match(term):
			return True
	return False


def _job_write_permissions(workflow: dict[str, Any], job: dict[str, Any]) -> set[str]:
	perms = job.get("permissions", workflow.get("permissions"))
	writes: set[str] = set()
	if isinstance(perms, str):
		if perms.strip().lower() == "write-all":
			writes.update(WRITE_PERMISSION_KEYS)
	elif isinstance(perms, dict):
		for key in WRITE_PERMISSION_KEYS:
			if str(perms.get(key, "")).strip().lower() == "write":
				writes.add(key)
	return writes


def _job_needs(job: dict[str, Any]) -> list[str]:
	raw = job.get("needs")
	if raw is None:
		return []
	if isinstance(raw, str):
		return [raw]
	if isinstance(raw, list):
		return [str(item) for item in raw]
	return []


def workflow_publish_guard_errors(path: Path) -> list[str]:
	try:
		workflow = parse_workflow_yaml(path.read_text(encoding="utf-8"))
	except Exception as exc:  # noqa: BLE001
		return [f"{path}: invalid workflow YAML: {exc}"]
	if not isinstance(workflow, dict) or not isinstance(workflow.get("jobs"), dict):
		return [f"{path}: workflow has no jobs mapping"]
	jobs = workflow["jobs"]
	errors: list[str] = []
	for job_id, job in jobs.items():
		if not isinstance(job, dict):
			errors.append(f"{path}: job {job_id} is not a mapping")
			continue
		if job_id == "publish-release" and (
			path.name == "firmware-esp32.yml" or "attest" in jobs
		):
			# Release publishing must never bypass artifact validation or the
			# separate attestation job (which attests the uploaded artifact).
			needs = _job_needs(job)
			for dependency in ("build", "validate-artifacts", "attest", "needs-release"):
				if dependency in jobs and dependency not in needs:
					errors.append(
						f"{path}: job publish-release must depend on {dependency} "
						f"(missing from needs)"
					)
		writes = _job_write_permissions(workflow, job)
		if not writes:
			continue
		job_guard = _has_main_ref_guard(job.get("if"))
		steps = job.get("steps") or []
		attest_steps = [
			step
			for step in steps
			if isinstance(step, dict)
			and str(step.get("uses", "")).startswith("actions/attest")
		]
		if "contents" in writes and not job_guard:
			errors.append(
				f"{path}: job {job_id} has contents: write without "
				"github.ref == 'refs/heads/main' guard"
			)
		if ("attestations" in writes or "id-token" in writes) and not job_guard:
			if not attest_steps:
				errors.append(
					f"{path}: job {job_id} has attestations/id-token: write without "
					"github.ref == 'refs/heads/main' guard"
				)
		for index, step in enumerate(steps):
			if not isinstance(step, dict):
				continue
			uses = str(step.get("uses", ""))
			if uses.startswith("actions/attest") and not _has_main_ref_guard(step.get("if")):
				message = (
					f"{path}: job {job_id} step {index} ({uses}) lacks the "
					"github.ref == 'refs/heads/main' guard"
				)
				if message not in errors:
					errors.append(message)
	return errors


def validate_workflow_guards(repo: Path, reporter: Reporter) -> None:
	workflows = [
		repo / ".github/workflows/firmware-esp32.yml",
		repo / ".github/workflows/firmware-pico.yml",
	]
	all_errors: list[str] = []
	for path in workflows:
		if not path.is_file():
			all_errors.append(f"missing workflow file: {path}")
			continue
		all_errors.extend(workflow_publish_guard_errors(path))
	if all_errors:
		raise CheckFailure(
			"firmware workflow publish guards missing:\n" + "\n".join(all_errors)
		)
	reporter.check(
		"workflows",
		"write-permission jobs/steps in firmware workflows are guarded to main",
		True,
		", ".join(path.name for path in workflows),
	)


def run_cmd(
	cmd: list[str],
	cwd: Path | None = None,
	env: dict[str, str] | None = None,
	timeout: int = 900,
	reporter: Reporter | None = None,
	label: str | None = None,
) -> subprocess.CompletedProcess[str]:
	if reporter:
		reporter.log(f"  $ {' '.join(cmd)}" + (f"  (cwd={cwd})" if cwd else ""))
	try:
		proc = subprocess.run(
			cmd,
			cwd=str(cwd) if cwd else None,
			env=env,
			text=True,
			stdout=subprocess.PIPE,
			stderr=subprocess.STDOUT,
			timeout=timeout,
			check=False,
		)
	except FileNotFoundError as exc:
		raise CheckFailure(f"command not found: {cmd[0]} ({exc})") from exc
	except subprocess.TimeoutExpired as exc:
		raise CheckFailure(f"command timed out after {timeout}s: {' '.join(cmd)}") from exc
	if proc.returncode != 0:
		output = (proc.stdout or "").strip()
		tail = "\n".join(output.splitlines()[-30:])
		name = label or " ".join(cmd)
		raise CheckFailure(f"{name} failed (exit {proc.returncode}):\n{tail}")
	return proc


def sha256_bytes(data: bytes) -> str:
	return hashlib.sha256(data).hexdigest()


def load_json(path: Path) -> Any:
	try:
		return json.loads(path.read_text(encoding="utf-8"))
	except Exception as exc:  # noqa: BLE001
		raise CheckFailure(f"invalid JSON in {path}: {exc}") from exc


def count_occurrences(haystack: bytes, needle: bytes) -> list[int]:
	positions: list[int] = []
	start = 0
	while True:
		idx = haystack.find(needle, start)
		if idx == -1:
			break
		positions.append(idx)
		start = idx + 1
	return positions


def expected_firmware_version(repo: Path) -> tuple[str, int]:
	seq_raw = (repo / "firmware/BUILD_SEQ").read_text(encoding="utf-8").strip()
	if not seq_raw.isdigit():
		raise CheckFailure(f"firmware/BUILD_SEQ is not decimal digits: {seq_raw!r}")
	seq = int(seq_raw)
	if seq < 1 or seq > 0xFFFFFFFF:
		raise CheckFailure(f"firmware/BUILD_SEQ {seq} outside uint32 >= 1")
	pkg = load_json(repo / "firmware/esp32/package.json")
	version = str(pkg["version"])
	if PACKAGE_VERSION_RE.match(version):
		return f"{version}+{seq:010d}", seq
	return version, seq


def parse_esp_app_desc(data: bytes, app_offset: int, label: str) -> tuple[str, str]:
	if len(data) <= app_offset + 0x50:
		raise CheckFailure(f"{label}: image too short for esp_app_desc")
	if data[app_offset] != 0xE9:
		raise CheckFailure(
			f"{label}: app at 0x{app_offset:x} does not start with ESP image magic 0xE9"
		)
	desc = app_offset + 0x20
	magic = struct.unpack_from("<I", data, desc)[0]
	if magic != 0xABCD5432:
		raise CheckFailure(
			f"{label}: esp_app_desc magic 0x{magic:08x} != 0xabcd5432 at 0x{desc:x}"
		)
	version = data[desc + 16 : desc + 48].split(b"\x00", 1)[0].decode("ascii")
	project = data[desc + 48 : desc + 80].split(b"\x00", 1)[0].decode("ascii")
	return version, project


def parse_partition_csv(path: Path) -> list[tuple[str, str, str, int, int]]:
	entries: list[tuple[str, str, str, int, int]] = []
	for raw_line in path.read_text(encoding="utf-8").splitlines():
		line = raw_line.strip()
		if not line or line.startswith("#"):
			continue
		parts = [p.strip() for p in line.split(",")]
		if len(parts) < 5:
			raise CheckFailure(f"{path}: malformed CSV line: {raw_line!r}")
		name, ptype, subtype, offset_s, size_s = parts[:5]
		try:
			offset = int(offset_s, 0)
			size = int(size_s, 0)
		except ValueError as exc:
			raise CheckFailure(f"{path}: invalid offset/size in {raw_line!r}") from exc
		entries.append((name, ptype, subtype, offset, size))
	return entries


def parse_partition_binary(data: bytes, label: str) -> list[tuple[str, str, str, int, int]]:
	types = {0: "app", 1: "data"}
	app_subtypes = {0: "factory", 0x10: "ota_0", 0x11: "ota_1", 0x20: "test"}
	data_subtypes = {0: "ota", 1: "phy", 2: "nvs", 3: "coredump", 0x80: "esphttpd", 0x81: "fat", 0x82: "spiffs", 0x83: "littlefs"}
	entries: list[tuple[str, str, str, int, int]] = []
	digest = hashlib.md5()
	seen_md5 = False
	seen_end = False
	for offset in range(0, len(data), 32):
		block = data[offset : offset + 32]
		if len(block) != 32:
			raise CheckFailure(f"{label}: partition table length not a multiple of 32")
		if block[:2] == b"\xeb\xeb":
			if block[16:] != digest.digest():
				raise CheckFailure(f"{label}: partition table MD5 mismatch")
			seen_md5 = True
			continue
		if seen_end:
			continue
		if block == b"\xff" * 32:
			seen_end = True
			continue
		if seen_md5:
			raise CheckFailure(f"{label}: partition entry after MD5 record")
		if block[:2] != b"\xaa\x50":
			raise CheckFailure(f"{label}: bad partition magic at 0x{offset:x}: {block[:2].hex()}")
		ptype_id, subtype_id = block[2], block[3]
		part_offset, part_size = struct.unpack_from("<II", block, 4)
		part_label = block[12:28].split(b"\x00", 1)[0].decode("ascii")
		flags = struct.unpack_from("<I", block, 28)[0]
		if flags != 0:
			raise CheckFailure(f"{label}: partition {part_label} has unexpected flags 0x{flags:x}")
		if ptype_id not in types:
			raise CheckFailure(f"{label}: partition {part_label} has invalid type {ptype_id}")
		ptype = types[ptype_id]
		subtable = app_subtypes if ptype == "app" else data_subtypes
		subtype = subtable.get(subtype_id, f"0x{subtype_id:02x}")
		entries.append((part_label, ptype, subtype, part_offset, part_size))
		digest.update(block)
	if not seen_md5:
		raise CheckFailure(f"{label}: partition table has no MD5 record")
	if not any(b == 0xFF for b in data):
		# The generated 0xC00 table is padded with 0xFF; accept a compact file too.
		pass
	return entries


def validate_partition_layout(
	entries: list[tuple[str, str, str, int, int]],
	expected: list[tuple[str, str, str, int, int]],
	flash_size: int,
	label: str,
) -> None:
	if entries != expected:
		raise CheckFailure(
			f"{label}: partition table does not match expected layout\n"
			f"  actual:   {entries}\n  expected: {expected}"
		)
	sorted_parts = sorted(entries, key=lambda e: e[3])
	for prev, cur in zip(sorted_parts, sorted_parts[1:]):
		if prev[3] + prev[4] > cur[3]:
			raise CheckFailure(
				f"{label}: partitions {prev[0]} and {cur[0]} overlap "
				f"(0x{prev[3]:x}+0x{prev[4]:x} > 0x{cur[3]:x})"
			)
	for entry in sorted_parts:
		name, _, _, off, size = entry
		if off < 0 or size <= 0 or off + size > flash_size:
			raise CheckFailure(
				f"{label}: partition {name} out of flash bounds "
				f"(0x{off:x} + 0x{size:x} > 0x{flash_size:x})"
			)


def run_esp_build(repo: Path, reporter: Reporter) -> None:
	reporter.log("Building ESP32 firmware variants via build-variants.sh ...")
	if not shutil.which("idf.py"):
		raise CheckFailure(
			"idf.py not found on PATH; export ESP-IDF first (e.g. . $IDF_PATH/export.sh) "
			"or pass --esp-dist/--skip-build to validate existing artifacts"
		)
	run_cmd(
		["bash", "scripts/build-variants.sh"],
		cwd=repo / "firmware/esp32",
		timeout=900,
		reporter=reporter,
		label="build-variants.sh",
	)


def validate_esp(repo: Path, dist: Path, reporter: Reporter, workflow_file: Path) -> None:
	reporter.log(f"Validating ESP32 artifacts in {dist}")
	if not dist.is_dir():
		raise CheckFailure(f"ESP artifact directory does not exist: {dist}")

	actual_files = sorted(p.name for p in dist.iterdir() if p.is_file())
	expected = sorted(EXPECTED_ESP_FILES)
	if actual_files != expected:
		raise CheckFailure(
			f"ESP dist files differ from expected 12 artifacts\n"
			f"  actual:   {actual_files}\n  expected: {expected}"
		)
	reporter.check("esp", "dist contains the 12 expected release assets", True)

	# Compare the build output with both asset lists in the ESP workflow.
	if not workflow_file.is_file():
		raise CheckFailure(f"ESP workflow not found: {workflow_file}")
	wf = workflow_file.read_text(encoding="utf-8")
	# Confirm the ESP workflow uses GitHub-hosted runners, not self-hosted.
	runs_on_lines = [ln.strip() for ln in wf.splitlines() if ln.strip().startswith("runs-on:")]
	if not runs_on_lines or any("self-hosted" in ln for ln in runs_on_lines):
		raise CheckFailure(
			f"firmware-esp32.yml must run on GitHub-hosted runners, got: {runs_on_lines}"
		)
	for ln in runs_on_lines:
		value = ln.split(":", 1)[1].strip()
		if not value.startswith("ubuntu-"):
			raise CheckFailure(f"firmware-esp32.yml unexpected runner: {ln}")
	reporter.check(
		"esp",
		"workflow uses GitHub-hosted runners",
		True,
		", ".join(ln.split(":", 1)[1].strip() for ln in runs_on_lines),
	)
	upload_match = re.search(
		r"- name: Upload build artifacts(?P<body>.*?)if-no-files-found: error",
		wf,
		re.DOTALL,
	)
	if not upload_match:
		raise CheckFailure("could not locate upload-artifact step in firmware-esp32.yml")
	upload_assets = sorted(
		set(re.findall(r"firmware/esp32/dist/([A-Za-z0-9._-]+)", upload_match.group("body")))
	)
	if upload_assets != expected:
		raise CheckFailure(
			f"firmware-esp32.yml upload assets differ from build output\n"
			f"  workflow: {upload_assets}\n  expected: {expected}"
		)
	publish_match = re.search(r"assets=\((?P<body>.*?)\n\s*\)", wf, re.DOTALL)
	if not publish_match:
		raise CheckFailure("could not locate publish-release assets=() list in firmware-esp32.yml")
	publish_assets = sorted(
		line.strip().removeprefix("firmware-dist/")
		for line in publish_match.group("body").splitlines()
		if line.strip()
	)
	if publish_assets != expected:
		raise CheckFailure(
			f"firmware-esp32.yml publish assets differ from upload/build output\n"
			f"  publish: {publish_assets}\n  expected: {expected}"
		)
	reporter.check(
		"esp",
		"workflow upload + publish asset lists match the 12 build assets",
		True,
		f"count={len(expected)}",
	)

	version_expected, seq = expected_firmware_version(repo)
	reporter.check(
		"esp",
		"BUILD_SEQ derives firmware version",
		True,
		f"BUILD_SEQ={seq} version={version_expected}",
	)

	# BUILD_SEQ monotonic release gate using the repository script.
	build_seq_gate = repo / "firmware/scripts/check_build_seq.py"
	proc = run_cmd(
		[
			sys.executable,
			str(build_seq_gate),
			str(repo),
			str(repo / "firmware/BUILD_SEQ"),
			str(repo / "firmware/esp32/package.json"),
		],
		timeout=60,
		reporter=reporter,
		label="check_build_seq.py",
	)
	reporter.check(
		"esp",
		"check_build_seq.py accepts BUILD_SEQ against release tags",
		True,
		(proc.stdout or "").strip().splitlines()[-1] if proc.stdout else "",
	)

	dist_file_bytes = {name: (dist / name).read_bytes() for name in actual_files}

	for target in ESP_TARGETS:
		label = target["label"]
		merged_path = dist / f"{label}-client.bin"
		app_path = dist / f"{label}-app.bin"
		merged = dist_file_bytes[merged_path.name]

		if len(merged) > target["flash_size"]:
			raise CheckFailure(
				f"{label}: merged image {len(merged)} B exceeds flash {target['flash_size']} B"
			)
		boot_off = target["bootloader_offset"]
		if len(merged) <= boot_off or merged[boot_off] != 0xE9:
			raise CheckFailure(
				f"{label}: bootloader at 0x{boot_off:x} does not start with 0xE9"
			)

		# Partition table binary at 0x8000 (0xC00 bytes) must match the CSV layout.
		pt_off = 0x8000
		pt_bytes = merged[pt_off : pt_off + 0xC00]
		if len(pt_bytes) != 0xC00:
			raise CheckFailure(f"{label}: merged image truncated before partition table")
		pt_sha = sha256_bytes(pt_bytes)
		csv_path = repo / "firmware/esp32" / target["csv"]
		csv_entries = parse_partition_csv(csv_path)
		expected_entries = EXPECTED_PARTITIONS[target["csv"]]
		binary_entries = parse_partition_binary(pt_bytes, f"{label}@{pt_off:#x}")
		validate_partition_layout(csv_entries, expected_entries, target["flash_size"], label)
		validate_partition_layout(binary_entries, expected_entries, target["flash_size"], label)
		app_entry = next(e for e in csv_entries if e[1] == "app" and e[0] in ("factory", "ota_0"))
		if app_entry[3] != target["app_offset"]:
			raise CheckFailure(
				f"{label}: app offset 0x{app_entry[3]:x} != expected 0x{target['app_offset']:x}"
			)
		if app_entry[4] != target["slot_bytes"]:
			raise CheckFailure(
				f"{label}: app slot 0x{app_entry[4]:x} != expected 0x{target['slot_bytes']:x}"
			)

		# App image description in the merged file.
		version_in_image, project_name = parse_esp_app_desc(merged, target["app_offset"], label)
		if version_in_image != version_expected:
			raise CheckFailure(
				f"{label}: esp_app_desc version {version_in_image!r} != {version_expected!r}"
			)
		if not project_name:
			raise CheckFailure(f"{label}: esp_app_desc project_name is empty")

		# If there is a standalone app artifact (8 MB OTA), validate identity and gate.
		app_image = None
		if target["has_app"]:
			app_image = dist_file_bytes[app_path.name]
			app_version, app_project = parse_esp_app_desc(app_image, 0, app_path.name)
			if app_version != version_expected or not app_project:
				raise CheckFailure(
					f"{label}: app artifact desc mismatch: version={app_version!r} project={app_project!r}"
				)
			embedded = merged[target["app_offset"] : target["app_offset"] + len(app_image)]
			if embedded != app_image:
				raise CheckFailure(
					f"{label}: merged app region does not equal {app_path.name}"
				)
			if len(merged) != target["app_offset"] + len(app_image):
				raise CheckFailure(
					f"{label}: merged image has trailing bytes after the app "
					f"({len(merged)} != 0x{target['app_offset']:x}+{len(app_image)})"
				)
		else:
			# For factory layouts, the app image starts at app_offset and extends
			# to the end of the merged bin.
			app_image = merged[target["app_offset"] :]
			if len(app_image) < 32 or app_image[0] != 0xE9:
				raise CheckFailure(f"{label}: no app image found at merged app offset")

		slot_bytes = target["slot_bytes"]
		limit = slot_bytes * 90 // 100
		if len(app_image) > slot_bytes:
			raise CheckFailure(
				f"{label}: app {len(app_image)} B exceeds slot {slot_bytes} B"
			)
		if len(app_image) > limit:
			raise CheckFailure(
				f"{label}: app {len(app_image)} B exceeds 90% gate {limit} B of slot {slot_bytes} B"
			)
		pct = len(app_image) * 100 / slot_bytes

		# Sidecars must describe the bytes we actually built.
		sidecar_path = dist / f"{label}.json"
		sidecar = load_json(sidecar_path)
		primary_expected = {
			"target": target["target"],
			"flash_size": target["flash_size"],
			"layout": target["layout"],
			"app_offset": target["app_offset"],
			"kind": "merged",
			"slot_bytes": slot_bytes,
			"table_sha256": pt_sha,
		}
		if sidecar != primary_expected:
			raise CheckFailure(
				f"{label}: sidecar {sidecar_path.name} mismatch\n"
				f"  actual:   {sidecar}\n  expected: {primary_expected}"
			)
		copy_sidecar = dist / f"{label}-client.bin.json"
		if copy_sidecar.read_bytes() != sidecar_path.read_bytes():
			raise CheckFailure(
				f"{label}: {copy_sidecar.name} differs from {sidecar_path.name}"
			)
		if target["has_app"]:
			app_sidecar_path = dist / f"{label}-app.bin.json"
			app_sidecar = load_json(app_sidecar_path)
			app_expected = dict(primary_expected)
			app_expected["kind"] = "app"
			if app_sidecar != app_expected:
				raise CheckFailure(
					f"{label}: sidecar {app_sidecar_path.name} mismatch\n"
					f"  actual:   {app_sidecar}\n  expected: {app_expected}"
				)

		# Marker / placeholder uniqueness in every ESP image.
		binary_checks: list[tuple[str, bytes]] = [(merged_path.name, merged)]
		if target["has_app"]:
			binary_checks.append((app_path.name, app_image))
		for binary_name, binary in binary_checks:
			marker_hits = count_occurrences(binary, CFG_MARKER)
			if len(marker_hits) != 1:
				raise CheckFailure(
					f"{binary_name}: expected exactly 1 DEVICESDK_UNPATCHED_IMG marker, found {len(marker_hits)}"
				)
			trust_hits = count_occurrences(binary, TRUST_BLOCK_PREFIX)
			if len(trust_hits) != 1:
				raise CheckFailure(
					f"{binary_name}: expected exactly 1 TRUST_BLOCK marker, found {len(trust_hits)}"
				)
			trust_off = trust_hits[0]
			if trust_off + TRUST_BLOCK_SIZE > len(binary):
				raise CheckFailure(f"{binary_name}: TRUST_BLOCK extends past image end")
			if any(binary[trust_off + 5 : trust_off + TRUST_BLOCK_SIZE]):
				raise CheckFailure(
					f"{binary_name}: TRUST_BLOCK placeholder is not pristine (non-zero bytes after magic/version)"
				)
			for pname, needle in ESP_PLACEHOLDERS.items():
				hits = count_occurrences(binary, needle)
				if len(hits) != 1:
					raise CheckFailure(
						f"{binary_name}: expected exactly 1 {pname} placeholder, found {len(hits)}"
					)

		reporter.check(
			"esp",
			f"{label}: layout/sidecars/markers valid",
			True,
			f"app={len(app_image)} B ({pct:.1f}% of slot {slot_bytes} B; gate {limit} B), "
			f"version={version_in_image}, pt_sha={pt_sha[:12]}",
		)

	# SHA256SUMS content and `sha256sum -c`.
	sha_path = dist / "SHA256SUMS"
	lines = [ln for ln in sha_path.read_text(encoding="utf-8").splitlines() if ln.strip()]
	expected_hash_names = sorted(n for n in actual_files if n.endswith((".bin", ".json")))
	parsed: dict[str, str] = {}
	for line in lines:
		m = re.match(r"^([0-9a-f]{64})\s+\*?(.+)$", line)
		if not m:
			raise CheckFailure(f"SHA256SUMS malformed line: {line!r}")
		digest, name = m.group(1), m.group(2)
		name = name.removeprefix("./")
		if name in parsed:
			raise CheckFailure(f"SHA256SUMS duplicate entry: {name}")
		parsed[name] = digest
	if sorted(parsed) != expected_hash_names:
		raise CheckFailure(
			f"SHA256SUMS entry set mismatch\n  actual:   {sorted(parsed)}\n  expected: {expected_hash_names}"
		)
	for name, digest in parsed.items():
		actual_digest = sha256_bytes(dist_file_bytes[name])
		if digest != actual_digest:
			raise CheckFailure(
				f"SHA256SUMS mismatch for {name}: {digest} != {actual_digest}"
			)
	if shutil.which("sha256sum"):
		run_cmd(["sha256sum", "-c", "SHA256SUMS"], cwd=dist, timeout=60, reporter=reporter)
	reporter.check(
		"esp",
		"SHA256SUMS covers the 11 binaries/sidecars (excluding itself) and verifies",
		True,
		f"{len(parsed)} entries",
	)


def find_pico_sdk(env: dict[str, str]) -> Path | None:
	raw = env.get("PICO_SDK_PATH")
	if raw:
		p = Path(raw)
		if p.is_dir():
			return p
	return None


def run_pico_build(repo: Path, reporter: Reporter) -> None:
	env = os.environ.copy()
	if not shutil.which("arm-none-eabi-gcc"):
		raise CheckFailure(
			"arm-none-eabi-gcc not found on PATH; install a GNU Arm Embedded toolchain "
			"or validate existing UF2s with --pico-dist/--skip-build"
		)
	if not shutil.which("cmake") or not shutil.which("ninja"):
		raise CheckFailure("cmake and ninja are required to build the Pico firmware")
	sdk = find_pico_sdk(env)
	if not sdk:
		raise CheckFailure(
			"PICO_SDK_PATH is not set to a pico-sdk directory (CI pins 2.3.0)"
		)
	env["PICO_SDK_PATH"] = str(sdk)
	env.setdefault("TMPDIR", os.environ.get("TMPDIR", str(repo)))
	reporter.log(f"Building Pico UF2s with PICO_SDK_PATH={sdk} ...")
	pico_dir = repo / "firmware/pico"
	dist = pico_dir / "dist"
	if dist.exists():
		shutil.rmtree(dist)
	dist.mkdir(parents=True, exist_ok=True)
	for target in PICO_TARGETS:
		board = target["board"]
		env["DEVICESDK_BOARD"] = board
		run_cmd(
			["make", "build"],
			cwd=pico_dir,
			env=env,
			timeout=900,
			reporter=reporter,
			label=f"Pico build ({board})",
		)
		shutil.copy2(pico_dir / "build/devicesdk-client.uf2", dist / target["name"])


def parse_uf2(
	path: Path, expected_family_id: int, flash_bytes: int, target_name: str
) -> tuple[bytes, dict[str, Any]]:
	raw = path.read_bytes()
	if not raw:
		raise CheckFailure(f"{path.name}: empty UF2 file")
	if len(raw) % UF2_BLOCK_SIZE != 0:
		raise CheckFailure(
			f"{path.name}: size {len(raw)} is not a multiple of {UF2_BLOCK_SIZE}"
		)
	block_count = len(raw) // UF2_BLOCK_SIZE
	blocks: list[dict[str, Any]] = []
	for i in range(block_count):
		off = i * UF2_BLOCK_SIZE
		(
			magic0,
			magic1,
			flags,
			target_addr,
			payload_size,
			block_no,
			total_blocks,
			family_file_size,
		) = struct.unpack_from("<IIIIIIII", raw, off)
		end_magic = struct.unpack_from("<I", raw, off + UF2_BLOCK_SIZE - 4)[0]
		if magic0 != UF2_MAGIC0:
			raise CheckFailure(f"{path.name}: block {i} bad start magic0 0x{magic0:08x}")
		if magic1 != UF2_MAGIC1:
			raise CheckFailure(f"{path.name}: block {i} bad start magic1 0x{magic1:08x}")
		if end_magic != UF2_MAGIC_END:
			raise CheckFailure(f"{path.name}: block {i} bad end magic 0x{end_magic:08x}")
		if payload_size == 0 or payload_size > UF2_MAX_PAYLOAD:
			raise CheckFailure(
				f"{path.name}: block {i} invalid payloadSize {payload_size}"
			)
		if target_addr % 256 != 0:
			raise CheckFailure(
				f"{path.name}: block {i} target 0x{target_addr:x} not 256-byte aligned"
			)
		blocks.append(
			{
				"index": i,
				"offset": off,
				"flags": flags,
				"target": target_addr,
				"payload_size": payload_size,
				"block_no": block_no,
				"total_blocks": total_blocks,
				"family": family_file_size,
				"payload": raw[off + 32 : off + 32 + payload_size],
			}
		)

	# RP2350 UF2s produced by picotool 2.3 include one leading RP2350-E10
	# erratum block (absolute family, all 0xEF payload, "ignore block" tag,
	# declared as a 2-block stream) before the main flash stream.
	start = 0
	has_abs_block = False
	if expected_family_id == 0xE48BFF59 and blocks:
		b0 = blocks[0]
		ext_bytes = raw[b0["offset"] + 32 + 256 : b0["offset"] + 32 + 260]
		is_abs = (
			b0["flags"] == (UF2_FLAG_FAMILY_ID | 0x8000)
			and b0["family"] == 0xE48BFF57
			and b0["target"] == 0x10FFFF00
			and b0["payload_size"] == 256
			and b0["block_no"] == 0
			and b0["total_blocks"] == 2
			and b0["payload"] == b"\xef" * 256
			and ext_bytes == struct.pack("<I", 0x9957E304)
		)
		if is_abs:
			has_abs_block = True
			start = 1
	else:
		# A stray RP2350 absolute block must not silently pass on other targets.
		if blocks and blocks[0]["family"] == 0xE48BFF57 and blocks[0]["flags"] == (UF2_FLAG_FAMILY_ID | 0x8000):
			raise CheckFailure(
				f"{path.name}: unexpected RP2350 absolute block for {target_name}"
			)

	main_blocks = blocks[start:]
	if not main_blocks:
		raise CheckFailure(f"{path.name}: no firmware blocks after leading metadata")
	segments: list[tuple[int, bytes]] = []
	for local_index, block in enumerate(main_blocks):
		i = block["index"]
		if block["flags"] != UF2_FLAG_FAMILY_ID:
			raise CheckFailure(
				f"{path.name}: block {i} flags 0x{block['flags']:08x} != 0x{UF2_FLAG_FAMILY_ID:08x}"
			)
		if block["family"] != expected_family_id:
			raise CheckFailure(
				f"{path.name}: block {i} familyID 0x{block['family']:08x} != 0x{expected_family_id:08x}"
			)
		if block["block_no"] != local_index:
			raise CheckFailure(
				f"{path.name}: block {i} blockNo={block['block_no']} != {local_index}"
			)
		if block["total_blocks"] != len(main_blocks):
			raise CheckFailure(
				f"{path.name}: block {i} totalBlocks={block['total_blocks']} != {len(main_blocks)}"
			)
		segments.append((block["target"], block["payload"]))
	segments.sort(key=lambda item: item[0])
	base = 0x10000000
	if segments[0][0] != base:
		raise CheckFailure(
			f"{path.name}: UF2 starts at 0x{segments[0][0]:x}, expected flash base 0x{base:x}"
		)
	cursor = base
	chunks: list[bytes] = []
	for start_addr, payload in segments:
		if start_addr < cursor:
			raise CheckFailure(
				f"{path.name}: overlapping UF2 block at 0x{start_addr:x} (cursor 0x{cursor:x})"
			)
		if start_addr > cursor:
			raise CheckFailure(
				f"{path.name}: gap in UF2 address map at 0x{cursor:x}..0x{start_addr:x}"
			)
		chunks.append(payload)
		cursor += len(payload)
	if cursor - base > flash_bytes:
		raise CheckFailure(
			f"{path.name}: image 0x{cursor - base:x} exceeds flash 0x{flash_bytes:x}"
		)
	image = b"".join(chunks)
	info = {
		"blocks": block_count,
		"image_blocks": len(main_blocks),
		"image_bytes": len(image),
		"base": base,
		"end": cursor,
		"family_id": expected_family_id,
		"absolute_block": has_abs_block,
	}
	return image, info

def validate_pico(repo: Path, dist: Path, reporter: Reporter, workflow_file: Path) -> None:
	reporter.log(f"Validating Pico artifacts in {dist}")
	if not dist.is_dir():
		raise CheckFailure(f"Pico artifact directory does not exist: {dist}")
	actual_files = sorted(p.name for p in dist.iterdir() if p.is_file())
	expected = sorted(EXPECTED_PICO_FILES)
	if actual_files != expected:
		raise CheckFailure(
			f"Pico dist files differ from expected\n  actual:   {actual_files}\n  expected: {expected}"
		)
	if not workflow_file.is_file():
		raise CheckFailure(f"Pico workflow not found: {workflow_file}")
	wf = workflow_file.read_text(encoding="utf-8")
	upload_match = re.search(
		r"- name: Upload build artifacts(?P<body>.*?)if-no-files-found: error",
		wf,
		re.DOTALL,
	)
	if not upload_match:
		raise CheckFailure("could not locate upload-artifact step in firmware-pico.yml")
	upload_assets = sorted(
		set(re.findall(r"firmware/pico/dist/([A-Za-z0-9._-]+)", upload_match.group("body")))
	)
	if upload_assets != expected:
		raise CheckFailure(
			f"firmware-pico.yml upload assets differ from build output\n"
			f"  workflow: {upload_assets}\n  expected: {expected}"
		)
	# Confirm the Pico workflow uses GitHub-hosted runners, not self-hosted.
	runs_on_lines = [ln.strip() for ln in wf.splitlines() if ln.strip().startswith("runs-on:")]
	if not runs_on_lines or any("self-hosted" in ln for ln in runs_on_lines):
		raise CheckFailure(
			f"firmware-pico.yml must run on GitHub-hosted runners, got: {runs_on_lines}"
		)
	for ln in runs_on_lines:
		value = ln.split(":", 1)[1].strip()
		if not value.startswith("ubuntu-"):
			raise CheckFailure(f"firmware-pico.yml unexpected runner: {ln}")
	# Publish step blobs must name the same two UF2s.
	publish_blob = wf.split("publish-release:", 1)[-1]
	for name in expected:
		if f"firmware-dist/{name}" not in publish_blob:
			raise CheckFailure(
				f"firmware-pico.yml publish-release does not reference firmware-dist/{name}"
			)
	reporter.check(
		"pico",
		"workflow uses GitHub-hosted runners and matches both UF2 asset names",
		True,
		", ".join(f"{ln.split(':', 1)[1].strip()}" for ln in runs_on_lines),
	)

	for target in PICO_TARGETS:
		path = dist / target["name"]
		image, info = parse_uf2(path, target["family_id"], target["flash_bytes"], target["name"])

		marker_positions: dict[bytes, int] = {}
		for marker in PICO_MARKERS:
			hits = count_occurrences(image, marker)
			if len(hits) != 1:
				raise CheckFailure(
					f"{target['name']}: expected exactly 1 {marker!r} CA marker, found {len(hits)}"
				)
			marker_positions[marker] = hits[0]
		slot_ranges = []
		for marker, pos in marker_positions.items():
			end = pos + PICO_CA_SLOT_SIZE
			if end > len(image):
				raise CheckFailure(
					f"{target['name']}: {marker!r} slot extends past mapped UF2 image"
				)
			if any(image[pos + len(marker) : end]):
				raise CheckFailure(
					f"{target['name']}: {marker!r} slot is not zero-initialised after the marker"
				)
			slot_ranges.append((pos, end))
		slot_ranges.sort()
		if slot_ranges[0][1] > slot_ranges[1][0]:
			raise CheckFailure(f"{target['name']}: Pico CA slots overlap")
		if slot_ranges[1][1] - slot_ranges[0][0] != PICO_CA_SLOT_SIZE * 2:
			raise CheckFailure(
				f"{target['name']}: Pico CA slots are not two contiguous 2048-byte slots"
			)

		for pname, needle in ESP_PLACEHOLDERS.items():
			hits = count_occurrences(image, needle)
			if len(hits) != 1:
				raise CheckFailure(
					f"{target['name']}: expected exactly 1 {pname} placeholder, found {len(hits)}"
				)

		reporter.check(
			"pico",
			f"{target['name']}: UF2 structure/family/CA slots/placeholders valid",
			True,
			f"blocks={info['blocks']} (image={info['image_blocks']}, abs={info['absolute_block']}), "
			f"image={info['image_bytes']} B, family=0x{info['family_id']:08x}, "
			f"CA slots at 0x{slot_ranges[0][0]:x}/0x{slot_ranges[1][0]:x}",
		)


SIGNING_HELPER_TS = r"""
import { chmod, mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

const repoRoot = process.env.VALIDATE_REPO_ROOT;
assert(repoRoot, "VALIDATE_REPO_ROOT missing");
const repoModule = (rel) => pathToFileURL(join(repoRoot, rel)).href;
const { getOtaKeys, signWithActive } = await import(repoModule("apps/server/src/foundation/otaKeys.ts"));
const { canonicalOtaManifest, canonicalTrustUpdate } = await import(repoModule("apps/server/src/foundation/otaCanonical.ts"));
const { keyIdFromSpki, derEcdsaToRaw } = await import(repoModule("apps/server/src/foundation/otaCrypto.ts"));
const {
  AttestationError,
  attestationConfig,
  verifyFirmwareAttestation,
} = await import(repoModule("apps/server/src/foundation/otaAttestation.ts"));

const work = process.env.VALIDATE_WORKDIR;
assert(work, "VALIDATE_WORKDIR missing");
const mode = process.env.VALIDATE_HELPER_MODE || "signing";
const artifact = join(work, "dummy-app.bin");
await writeFile(artifact, "not an attested release", { mode: 0o600 });
const targetInput = { file: artifact, repo: "device-sdk/devicesdk", sha256: "a".repeat(64) };

if (mode === "signing") {
  const dataDir = join(work, "signing-data");
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  await chmod(dataDir, 0o700);

  const keys = await getOtaKeys(dataDir);
  const activeKeyInfo = await stat(join(dataDir, ".ota-signing-key"));
  const standbyKeyInfo = await stat(join(dataDir, ".ota-signing-key.standby"));
  assert((activeKeyInfo.mode & 0o777) === 0o600, "active private key must be 0600");
  assert((standbyKeyInfo.mode & 0o777) === 0o600, "standby private key must be 0600");
  assert(activeKeyInfo.uid === process.getuid(), "active key owner mismatch");
  assert(keys.activeKeyId === keyIdFromSpki(keys.activeSpkiDer), "active key_id mismatch");
  assert(keys.standbyKeyId === keyIdFromSpki(keys.standbySpkiDer), "standby key_id mismatch");
  assert(keys.activeKeyId !== keys.standbyKeyId, "ephemeral keys must be distinct");

  const fields = {
    keyId: keys.activeKeyId,
    target: "esp32c61-8mb",
    build: 42,
    minBuild: 40,
    sha256: "a".repeat(64),
    size: 1266080,
  };
  const manifest = canonicalOtaManifest(fields);
  const signatureDer = await signWithActive(keys, new TextEncoder().encode(manifest));
  await writeFile(join(dataDir, "manifest.json"), manifest, { mode: 0o600 });
  await writeFile(join(dataDir, "signature.hex"), Buffer.from(signatureDer).toString("hex"), { mode: 0o600 });
  const activePub = await crypto.subtle.importKey("spki", keys.activeSpkiDer, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const verified = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    activePub,
    derEcdsaToRaw(signatureDer),
    new TextEncoder().encode(manifest),
  );
  assert(verified, "ephemeral manifest signature did not verify");
  const tampered = manifest.replace('"build":42', '"build":43');
  assert(
    !(await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      activePub,
      derEcdsaToRaw(signatureDer),
      new TextEncoder().encode(tampered),
    )),
    "tampered manifest must not verify",
  );
  const standbyPub = await crypto.subtle.importKey("spki", keys.standbySpkiDer, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  assert(
    !(await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      standbyPub,
      derEcdsaToRaw(signatureDer),
      new TextEncoder().encode(manifest),
    )),
    "standby key must not verify the active signature",
  );

  // Shared vectors from firmware/esp32/test/vectors/ota_signing_vectors.json.
  const vectors = JSON.parse(await Bun.file(join(repoRoot, "firmware/esp32/test/vectors/ota_signing_vectors.json")).text());
  const spki = new Uint8Array(Buffer.from(vectors.public_spki_der_b64, "base64"));
  assert(vectors.key_id === keyIdFromSpki(spki), "vector key_id mismatch");
  assert(
    vectors.manifest === canonicalOtaManifest({
      keyId: vectors.key_id,
      target: "esp32c61-8mb",
      build: 42,
      minBuild: 40,
      sha256: "a".repeat(64),
      size: 1266080,
    }),
    "vector manifest canonical form mismatch",
  );
  const vectorPub = await crypto.subtle.importKey("spki", spki, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const vectorSig = new Uint8Array(Buffer.from(vectors.manifest_signature, "hex"));
  assert(
    await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      vectorPub,
      derEcdsaToRaw(vectorSig),
      new TextEncoder().encode(vectors.manifest),
    ),
    "vector manifest signature did not verify",
  );
  const swapped = vectors.manifest.replace('"type":"ota_manifest"', '"type":"trust_update"');
  assert(
    !(await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      vectorPub,
      derEcdsaToRaw(vectorSig),
      new TextEncoder().encode(swapped),
    )),
    "swapped vector manifest must not verify",
  );
  const trustParsed = JSON.parse(vectors.trust_update);
  assert(
    vectors.trust_update === canonicalTrustUpdate({
      keyId: trustParsed.key_id,
      trustSeq: trustParsed.trust_seq,
      otaKeysDer: trustParsed.ota_keys.map((b64) => new Uint8Array(Buffer.from(b64, "base64"))),
      casDer: trustParsed.cas.map((b64) => new Uint8Array(Buffer.from(b64, "base64"))),
    }),
    "vector trust_update canonical form mismatch",
  );
  assert(
    await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      vectorPub,
      derEcdsaToRaw(new Uint8Array(Buffer.from(vectors.trust_signature, "hex"))),
      new TextEncoder().encode(vectors.trust_update),
    ),
    "vector trust_update signature did not verify",
  );
  console.log(JSON.stringify({
    ok: true,
    mode,
    dataDir,
    activeKeyId: keys.activeKeyId,
    standbyKeyId: keys.standbyKeyId,
    manifest,
    signatureHex: Buffer.from(signatureDer).toString("hex"),
    vectorVerified: true,
  }));
} else if (mode === "production-fail") {
  process.env.NODE_ENV = "production";
  process.env.DEVICESDK_OTA_ATTESTATION_CMD = "/bin/true";
  delete process.env.DEVICESDK_OTA_ATTESTATION_TIMEOUT_MS;
  const prodConfig = attestationConfig("device-sdk/devicesdk");
  assert(prodConfig.command === "gh", `production command must be gh, got ${prodConfig.command}`);
  assert(prodConfig.args.includes("refs/heads/main"), "production source ref must be main");
  assert(
    prodConfig.args.includes("device-sdk/devicesdk/.github/workflows/firmware-esp32.yml"),
    "signer workflow mismatch",
  );
  assert(prodConfig.timeoutMs === 60000, "production timeout must be 60s");
  let error = null;
  try {
    await verifyFirmwareAttestation(targetInput);
  } catch (caught) {
    error = caught;
  }
  assert(error instanceof AttestationError, "expected AttestationError");
  assert(error.code === "attestation_failed", `expected attestation_failed, got ${error.code}`);
  const log = process.env.FAKE_GH_LOG;
  assert(log, "FAKE_GH_LOG missing");
  assert(await Bun.file(log).exists(), "production did not invoke gh (test override leaked?)");
  console.log(JSON.stringify({ ok: true, mode, command: prodConfig.command, code: error.code }));
} else if (mode === "production-missing") {
  process.env.NODE_ENV = "production";
  process.env.DEVICESDK_OTA_ATTESTATION_CMD = "/bin/true";
  let error = null;
  try {
    await verifyFirmwareAttestation(targetInput);
  } catch (caught) {
    error = caught;
  }
  assert(error instanceof AttestationError, "expected AttestationError");
  assert(
    error.code === "attestation_unavailable",
    `expected attestation_unavailable, got ${error.code}`,
  );
  console.log(JSON.stringify({ ok: true, mode, code: error.code }));
} else if (mode === "test-mode") {
  process.env.NODE_ENV = "test";
  process.env.DEVICESDK_OTA_ATTESTATION_CMD = "/bin/true";
  assert(attestationConfig("device-sdk/devicesdk").command === "/bin/true", "test override not honoured");
  await verifyFirmwareAttestation(targetInput);
  process.env.DEVICESDK_OTA_ATTESTATION_CMD = "/bin/false";
  let error = null;
  try {
    await verifyFirmwareAttestation(targetInput);
  } catch (caught) {
    error = caught;
  }
  assert(error instanceof AttestationError, "expected AttestationError for /bin/false");
  assert(error.code === "attestation_failed", `expected attestation_failed, got ${error.code}`);
  const slow = join(work, "slow-attestation.sh");
  await writeFile(slow, "#!/bin/sh\nexec sleep 5\n", { mode: 0o700 });
  await chmod(slow, 0o700);
  process.env.DEVICESDK_OTA_ATTESTATION_CMD = slow;
  process.env.DEVICESDK_OTA_ATTESTATION_TIMEOUT_MS = "100";
  const started = Date.now();
  error = null;
  try {
    await verifyFirmwareAttestation(targetInput);
  } catch (caught) {
    error = caught;
  }
  const elapsed = Date.now() - started;
  assert(error instanceof AttestationError, "expected AttestationError for timeout");
  assert(error.code === "attestation_failed", `expected attestation_failed on timeout, got ${error.code}`);
  assert(elapsed < 4000, `attestation timeout did not terminate promptly (${elapsed}ms)`);
  console.log(JSON.stringify({ ok: true, mode, elapsedMs: elapsed, testOverrideHonoured: true }));
} else {
  throw new Error(`unknown VALIDATE_HELPER_MODE: ${mode}`);
}
"""


def find_bun() -> str | None:
	found = shutil.which("bun")
	if found:
		return found
	candidates = [Path.home() / ".bun/bin/bun"]
	for candidate in candidates:
		if candidate.is_file() and os.access(candidate, os.X_OK):
			return str(candidate)
	return None


def validate_signing(
	repo: Path,
	work: Path,
	reporter: Reporter,
	skip_gtest: bool,
	skip_server_tests: bool,
) -> None:
	bun = find_bun()
	if not bun:
		raise CheckFailure(
			"bun is required for the local signing/attestation checks; install Bun or pass --skip-signing"
		)
	signing_work = work / "signing"
	signing_work.mkdir(mode=0o700, parents=True, exist_ok=True)
	os.chmod(signing_work, 0o700)
	helper = work / "signing-helper.ts"
	helper.write_text(SIGNING_HELPER_TS, encoding="utf-8")
	os.chmod(helper, 0o600)
	base_env = os.environ.copy()
	for key in (
		"NODE_ENV",
		"DEVICESDK_OTA_ATTESTATION_CMD",
		"DEVICESDK_OTA_ATTESTATION_TIMEOUT_MS",
		"DEVICESDK_OTA_ATTESTATION_SIGNER_WORKFLOW",
		"DEVICESDK_OTA_ATTESTATION_SOURCE_REF",
		"DEVICESDK_OTA_CORRUPT_DOWNLOAD_FILE",
		"NODE_AUTH_TOKEN",
		"NPM_TOKEN",
	):
		base_env.pop(key, None)
	base_env["VALIDATE_WORKDIR"] = str(signing_work)
	base_env["VALIDATE_REPO_ROOT"] = str(repo)
	base_env["PATH"] = f"{Path(bun).parent}{os.pathsep}{base_env.get('PATH', '')}"

	def run_helper(mode: str, env: dict[str, str], label: str) -> dict[str, Any]:
		run_env = env.copy()
		run_env["VALIDATE_HELPER_MODE"] = mode
		proc = run_cmd(
			[bun, str(helper)],
			cwd=repo,
			env=run_env,
			timeout=120,
			reporter=reporter if reporter.verbose else None,
			label=label,
		)
		try:
			result = json.loads((proc.stdout or "").strip().splitlines()[-1])
		except Exception as exc:  # noqa: BLE001
			raise CheckFailure(
				f"signing helper ({mode}) returned unparseable output: {proc.stdout!r}"
			) from exc
		if not result.get("ok"):
			raise CheckFailure(f"signing helper ({mode}) failed: {result}")
		return result

	# 1) Ephemeral signing key, canonical manifest and shared vectors.
	result = run_helper("signing", base_env, "ephemeral OTA signing + vectors")
	data_dir = signing_work / "signing-data"
	key_stat = (data_dir / ".ota-signing-key").stat()
	dir_stat = data_dir.stat()
	if statmod.S_IMODE(key_stat.st_mode) != 0o600:
		raise CheckFailure(
			f"ephemeral signing key mode is {statmod.S_IMODE(key_stat.st_mode):o}, expected 600"
		)
	if statmod.S_IMODE(dir_stat.st_mode) != 0o700:
		raise CheckFailure(
			f"ephemeral signing dir mode is {statmod.S_IMODE(dir_stat.st_mode):o}, expected 700"
		)
	reporter.check(
		"signing",
		"ephemeral P-256 key (dir 700/key 600) signs canonical manifest and verifies",
		True,
		f"active={result['activeKeyId']} standby={result['standbyKeyId']} "
		f"manifest={result['manifest'][:72]}...",
	)
	reporter.check(
		"signing",
		"shared vectors verify and tampered/swapped documents are rejected",
		True,
	)
	openssl = shutil.which("openssl")
	if openssl:
		sig_path = data_dir / "manifest.sig"
		sig_path.write_bytes(bytes.fromhex(result["signatureHex"]))
		os.chmod(sig_path, 0o600)
		verify_proc = run_cmd(
			[
				openssl,
				"dgst",
				"-sha256",
				"-verify",
				str(data_dir / ".ota-signing-key.pub"),
				"-signature",
				str(sig_path),
				str(data_dir / "manifest.json"),
			],
			cwd=repo,
			timeout=30,
			reporter=reporter,
		)
		if "Verified OK" not in (verify_proc.stdout or ""):
			raise CheckFailure(
				f"openssl did not verify the ephemeral manifest signature: {verify_proc.stdout!r}"
			)
		reporter.check(
			"signing",
			"ephemeral manifest signature also verifies with OpenSSL host crypto",
			True,
			"Verified OK",
		)
	else:
		reporter.skip(
			"signing",
			"OpenSSL cross-check of ephemeral signature",
			"openssl not installed",
		)

	# 2) Production attestation: command override ignored, failure and absence
	# fail closed. Each process gets a controlled PATH at startup because
	# Bun.spawn resolves the executable from the startup environment.
	fake_bin = signing_work / "fakebin"
	fake_bin.mkdir(mode=0o700, parents=True, exist_ok=True)
	os.chmod(fake_bin, 0o700)
	fake_gh = fake_bin / "gh"
	fake_gh.write_text(
		'#!/bin/sh\nprintf called > "$FAKE_GH_LOG"\nexit 1\n', encoding="utf-8"
	)
	os.chmod(fake_gh, 0o700)
	fake_log = signing_work / "fake-gh.log"
	prod_fail_env = base_env.copy()
	prod_fail_env["PATH"] = f"{fake_bin}:/usr/bin:/bin"
	prod_fail_env["FAKE_GH_LOG"] = str(fake_log)
	prod_fail = run_helper(
		"production-fail", prod_fail_env, "attestation production fail-closed"
	)
	reporter.check(
		"signing",
		"production ignores DEVICESDK_OTA_ATTESTATION_CMD, invokes gh and fails closed",
		True,
		f"command={prod_fail.get('command')} code={prod_fail.get('code')}",
	)
	empty_bin = signing_work / "emptybin"
	empty_bin.mkdir(mode=0o700, parents=True, exist_ok=True)
	os.chmod(empty_bin, 0o700)
	prod_missing_env = base_env.copy()
	prod_missing_env["PATH"] = str(empty_bin)
	prod_missing = run_helper(
		"production-missing", prod_missing_env, "attestation production missing gh"
	)
	reporter.check(
		"signing",
		"production fails closed when the attestation verifier is unavailable",
		True,
		f"code={prod_missing.get('code')}",
	)
	test_mode = run_helper("test-mode", base_env, "attestation test-mode overrides")
	reporter.check(
		"signing",
		"attestation test hooks work only in NODE_ENV=test (failure + timeout propagate)",
		True,
		f"timeout_ms_elapsed={test_mode.get('elapsedMs')}",
	)

	if not skip_gtest:
		cmake = shutil.which("cmake")
		ninja = shutil.which("ninja")
		if not cmake or not ninja:
			raise CheckFailure(
				"cmake and ninja are required to build/run the firmware host gtest suite; "
				"install them or pass --skip-gtest"
			)
		gtest_build = work / "esp32-gtest-build"
		gtest_env = os.environ.copy()
		gtest_env["TMPDIR"] = str(work)
		# CMake 4 rejects cJSON's cmake_minimum_required(<3.5); allow it on ubuntu-latest.
		run_cmd(
			[cmake, "-S", str(repo / "firmware/esp32/test"), "-B", str(gtest_build), "-G", "Ninja", "-DCMAKE_POLICY_VERSION_MINIMUM=3.5"],
			cwd=repo,
			env=gtest_env,
			timeout=900,
			reporter=reporter,
			label="configure ESP32 host gtests",
		)
		run_cmd(
			[cmake, "--build", str(gtest_build), "--target", "run_tests", "run_tests_addressable", "-j", "2"],
			cwd=repo,
			env=gtest_env,
			timeout=900,
			reporter=reporter,
			label="build ESP32 host gtests",
		)
		total_suites_passed = 0
		for binary in ("run_tests", "run_tests_addressable"):
			proc = run_cmd(
				[str(gtest_build / binary)],
				cwd=gtest_build,
				env=gtest_env,
				timeout=300,
				reporter=reporter if reporter.verbose else None,
				label=binary,
			)
			m = re.search(r"\[\s*PASSED\s*\]\s+(\d+)\s+tests?", proc.stdout or "")
			passed = int(m.group(1)) if m else -1
			if passed <= 0:
				raise CheckFailure(f"{binary}: could not find passed test count in output")
			total_suites_passed += passed
		reporter.check(
			"signing",
			"firmware host gtest (mbedTLS vector verification and trust/config stores) passes",
			True,
			f"{total_suites_passed} tests passed across run_tests + run_tests_addressable",
		)
	else:
		reporter.skip("signing", "firmware host gtest", "--skip-gtest")

	if not skip_server_tests:
		server_dir = repo / "apps/server"
		if not (repo / "node_modules").exists():
			raise CheckFailure(
				"node_modules is missing; run pnpm install --frozen-lockfile (or pass --skip-server-tests)"
			)
		test_env = os.environ.copy()
		test_env["PATH"] = f"{Path(bun).parent}{os.pathsep}{test_env.get('PATH', '')}"
		test_env["TMPDIR"] = str(work)
		if not (repo / "packages/core/dist/index.js").is_file():
			pnpm = shutil.which("pnpm")
			if not pnpm:
				raise CheckFailure(
					"pnpm is required to build @devicesdk/core before server tests"
				)
			run_cmd(
				[pnpm, "--filter", "@devicesdk/core", "build"],
				cwd=repo,
				env=test_env,
				timeout=300,
				reporter=reporter,
			)
		test_files = [
			"src/foundation/otaSigning.test.ts",
			"src/foundation/trustBlock.test.ts",
			"src/foundation/picoTrustPatch.test.ts",
			"tests/e2e/ota.test.ts",
		]
		proc = run_cmd(
			[bun, "test", *test_files],
			cwd=server_dir,
			env=test_env,
			timeout=600,
			reporter=reporter if reporter.verbose else None,
			label="server OTA signing/attestation tests",
		)
		output = proc.stdout or ""
		m = re.search(
			r"(?m)^\s*(\d+)\s+pass\s*$\n\s*(\d+)\s+fail\s*$", output
		)
		if not m:
			raise CheckFailure(
				"could not parse Bun test summary from server OTA tests:\n"
				+ "\n".join(output.splitlines()[-20:])
			)
		passed, failed = int(m.group(1)), int(m.group(2))
		files_match = re.search(
			r"Ran\s+(\d+)\s+tests?\s+across\s+(\d+)\s+files?", output
		)
		if passed == 0 or failed != 0 or not files_match:
			raise CheckFailure(
				f"unexpected server OTA test summary: pass={passed} fail={failed}\n"
				+ "\n".join(output.splitlines()[-20:])
			)
		reporter.check(
			"signing",
			"server vectors, trust block, Pico patch and OTA e2e tests pass",
			True,
			f"{passed} passed, {failed} failed across {files_match.group(2)} files; "
			"includes NODE_ENV=production attestation/corrupt-hook fail-closed checks",
		)
	else:
		reporter.skip("signing", "server OTA tests", "--skip-server-tests")


def list_public_packages(repo: Path) -> list[Path]:
	dirs: list[Path] = []
	for base in ("packages", "apps", "firmware"):
		root = repo / base
		if not root.is_dir():
			continue
		for pkg_json in sorted(root.glob("*/package.json")):
			try:
				data = json.loads(pkg_json.read_text(encoding="utf-8"))
			except Exception:  # noqa: BLE001
				continue
			if data.get("private") is False and data.get("name") and data.get("version"):
				dirs.append(pkg_json.parent)
	return dirs


def validate_packages(repo: Path, work: Path, reporter: Reporter) -> None:
	if not shutil.which("pnpm"):
		raise CheckFailure("pnpm is required for package validation; install pnpm or pass --skip-packages")
	if not (repo / "node_modules").exists():
		raise CheckFailure(
			"node_modules is missing; run pnpm install --frozen-lockfile before package validation"
		)
	public_pkgs = list_public_packages(repo)
	if not public_pkgs:
		raise CheckFailure("no publishable (private: false) packages found")
	pkg_info = []
	for pkg_dir in public_pkgs:
		data = json.loads((pkg_dir / "package.json").read_text(encoding="utf-8"))
		pkg_info.append({"dir": pkg_dir, "name": data["name"], "version": data["version"]})
	reporter.check(
		"packages",
		"publishable workspace packages listed",
		True,
		", ".join(f"{p['name']}@{p['version']}" for p in pkg_info),
	)

	# Build dependencies and the publishable packages (no deploy/publish).
	build_env = os.environ.copy()
	build_env.setdefault("TMPDIR", str(work))
	for cmd in (
		["pnpm", "--filter", "@devicesdk/core", "build"],
		["pnpm", "--filter", "@devicesdk/simulation", "build"],
		["pnpm", "--filter", "@devicesdk/cli", "build"],
	):
		run_cmd(cmd, cwd=repo, env=build_env, timeout=600, reporter=reporter)

	pack_dir = work / "packs"
	pack_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
	tarballs: dict[str, Path] = {}
	for p in pkg_info:
		before = set(pack_dir.glob("*.tgz"))
		proc = run_cmd(
			["pnpm", "pack", "--pack-destination", str(pack_dir)],
			cwd=p["dir"],
			env=build_env,
			timeout=300,
			reporter=reporter,
		)
		new_tarballs = sorted(set(pack_dir.glob("*.tgz")) - before)
		if len(new_tarballs) != 1:
			name_line = [
				ln.strip()
				for ln in (proc.stdout or "").splitlines()
				if ln.strip().endswith(".tgz")
			]
			raise CheckFailure(
				f"pnpm pack for {p['name']} produced {len(new_tarballs)} new tarballs "
				f"in {pack_dir} (stdout tail: {name_line[-1:]!r})"
			)
		tarballs[p["name"]] = new_tarballs[0]

	# Inspect tarball contents and every export target.
	import tarfile

	required_core_files = [
		"package/dist/index.js",
		"package/dist/index.d.ts",
		"package/dist/engine/index.js",
		"package/dist/engine/index.d.ts",
		"package/dist/harness/index.js",
		"package/dist/harness/index.d.ts",
		"package/dist/backup/index.js",
		"package/dist/backup/index.d.ts",
		"package/dist/engine/testing.js",
		"package/dist/engine/testing.d.ts",
		"package/dist/i2c/index.js",
		"package/dist/nextion/index.js",
		"package/dist/devices/pico.js",
		"package/dist/devices/esp32.js",
	]
	required_cli_files = ["package/dist/index.js", "package/package.json"]
	for p in pkg_info:
		tgz = tarballs[p["name"]]
		with tarfile.open(tgz, "r:gz") as tf:
			names = set(tf.getnames())
			member = tf.extractfile("package/package.json")
			if not member:
				raise CheckFailure(f"{tgz.name}: missing package/package.json")
			packed_pkg = json.loads(member.read().decode("utf-8"))
		if packed_pkg.get("name") != p["name"] or packed_pkg.get("version") != p["version"]:
			raise CheckFailure(f"{tgz.name}: package.json name/version mismatch")
		required = required_core_files if p["name"] == "@devicesdk/core" else required_cli_files
		missing = [f for f in required if f not in names]
		if missing:
			raise CheckFailure(f"{tgz.name}: missing required files {missing}")
		if p["name"] == "@devicesdk/core":
			# Every exports subpath must exist in the tarball.
			for subpath, target in packed_pkg.get("exports", {}).items():
				if isinstance(target, dict):
					entries = [target.get("import"), target.get("types"), target.get("default")]
				else:
					entries = [target]
				for entry in filter(None, entries):
					rel = entry.removeprefix("./")
					if f"package/{rel}" not in names:
						raise CheckFailure(
							f"{tgz.name}: export {subpath} points to missing package/{rel}"
						)
			if packed_pkg.get("dependencies"):
				raise CheckFailure(
					f"{tgz.name}: @devicesdk/core must stay dependency-free (no workerd); got {packed_pkg['dependencies']}"
				)
		reporter.check(
			"packages",
			f"{p['name']}@{p['version']} tarball complete",
			True,
			f"{tgz.name} ({tgz.stat().st_size} B), {len(names)} entries",
		)

	# Install tarballs into a clean directory, offline where possible. Overrides
	# force inter-package dependencies (e.g. @devicesdk/cli -> @devicesdk/core)
	# to resolve to the tarballs under test instead of a published registry
	# version with the same version number.
	install_dir = work / "package-install"
	install_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
	deps = {p["name"]: f"file:{tarballs[p['name']]}" for p in pkg_info}
	(install_dir / "package.json").write_text(
		json.dumps(
			{
				"name": "devicesdk-artifact-test",
				"private": True,
				"type": "module",
				"dependencies": deps,
				"pnpm": {"overrides": deps},
			},
			indent=2,
		)
		+ "\n",
		encoding="utf-8",
	)
	install_env = os.environ.copy()
	for key in (
		"NODE_AUTH_TOKEN",
		"NPM_TOKEN",
		"npm_config_//registry.npmjs.org/:_authToken",
		"NPM_CONFIG_USERCONFIG",
		"npm_config_userconfig",
	):
		install_env.pop(key, None)
	# Never read a developer ~/.npmrc (which may contain a publish token) in
	# the install subprocess; pnpm 9 honours npm_config_userconfig.
	install_env["NPM_CONFIG_USERCONFIG"] = os.devnull
	install_env["npm_config_userconfig"] = os.devnull
	store_dir = os.environ.get("npm_config_store_dir") or os.environ.get("PNPM_STORE_DIR")
	install_cmd = ["pnpm", "install", "--ignore-scripts", "--offline"]
	if store_dir:
		install_cmd.extend(["--store-dir", store_dir])
	# Fall back to a non-offline resolve only if the store lacks metadata, with
	# publish tokens removed from the environment above.
	try:
		run_cmd(install_cmd, cwd=install_dir, env=install_env, timeout=600, reporter=reporter)
		offline_used = True
	except CheckFailure as offline_exc:
		reporter.log(f"  offline install failed, retrying without --offline: {offline_exc}")
		install_cmd.remove("--offline")
		run_cmd(install_cmd, cwd=install_dir, env=install_env, timeout=600, reporter=reporter)
		offline_used = False
	reporter.check(
		"packages",
		"packed tarballs install in a clean directory",
		True,
		f"offline={offline_used} dir={install_dir}",
	)

	# CLI entrypoint must work from the installed bin under Node.
	cli_bin = install_dir / "node_modules/.bin/devicesdk"
	if not cli_bin.exists():
		raise CheckFailure("installed CLI bin node_modules/.bin/devicesdk not found")
	node = shutil.which("node")
	if not node:
		raise CheckFailure("node is required to test installed packages")
	help_proc = run_cmd([str(cli_bin), "--help"], cwd=install_dir, env=install_env, timeout=60, reporter=reporter)
	if "Usage:" not in (help_proc.stdout or "") and "devicesdk" not in (help_proc.stdout or ""):
		raise CheckFailure("devicesdk --help produced unexpected output")
	ver_proc = run_cmd([str(cli_bin), "--version"], cwd=install_dir, env=install_env, timeout=60, reporter=reporter)
	cli_version = next((p["version"] for p in pkg_info if p["name"] == "@devicesdk/cli"), None)
	if cli_version and cli_version not in (ver_proc.stdout or ""):
		raise CheckFailure(
			f"devicesdk --version output {ver_proc.stdout!r} does not contain {cli_version!r}"
		)
	reporter.check(
		"packages",
		"installed devicesdk --help and --version work under Node",
		True,
		f"version={cli_version}",
	)

	# Core subpath imports must resolve under plain Node (no workerd/Bun).
	imports = [
		"@devicesdk/core",
		"@devicesdk/core/engine",
		"@devicesdk/core/harness",
		"@devicesdk/core/backup",
		"@devicesdk/core/engine/testing",
		"@devicesdk/core/i2c",
		"@devicesdk/core/nextion",
		"@devicesdk/core/devices/pico",
		"@devicesdk/core/devices/esp32",
	]
	js = (
		"const mods = " + json.dumps(imports) + ";\n"
		"for (const m of mods) { const ns = await import(m); if (!ns || Object.keys(ns).length === 0) throw new Error(`empty export: ${m}`); }\n"
		"console.log(JSON.stringify(mods));\n"
	)
	run_cmd(
		[node, "--input-type=module", "-e", js],
		cwd=install_dir,
		env=install_env,
		timeout=120,
		reporter=reporter,
		label="import @devicesdk/core exports under Node",
	)
	# Explicit required subpaths from the task, kept separate for clarity.
	explicit = ["@devicesdk/core/engine", "@devicesdk/core/harness", "@devicesdk/core/backup"]
	js_explicit = (
		"for (const m of " + json.dumps(explicit) + ") { const ns = await import(m); "
		"if (!ns || Object.keys(ns).length === 0) throw new Error(`empty export: ${m}`); }\n"
	)
	run_cmd(
		[node, "--input-type=module", "-e", js_explicit],
		cwd=install_dir,
		env=install_env,
		timeout=120,
		reporter=reporter,
	)
	reporter.check(
		"packages",
		"@devicesdk/core exports (engine/harness/backup + all subpaths) import under Node",
		True,
		f"{len(imports)} subpaths",
	)


def build_arg_parser() -> argparse.ArgumentParser:
	parser = argparse.ArgumentParser(
		description=(
			"Validate firmware/package artifacts WITHOUT publishing. Refuses to run when "
			"NODE_AUTH_TOKEN or NPM_TOKEN is set."
		),
		epilog=(
			"Examples:\n"
			"  # Full local run (ESP-IDF exported, Pico toolchain + PICO_SDK_PATH set):\n"
			"  python3 firmware/scripts/validate-artifacts.py --work-dir /path/on/disk\n\n"
			"  # Validate already-built artifacts only (no compilers):\n"
			"  python3 firmware/scripts/validate-artifacts.py --skip-build --esp-dist dist/esp --pico-dist dist/pico\n\n"
			"  # CI artifact validation job (no publishing, no package install):\n"
			"  python3 firmware/scripts/validate-artifacts.py --skip-build --esp-dist firmware-dist --skip-pico --skip-packages --skip-signing\n"
		),
		formatter_class=argparse.RawDescriptionHelpFormatter,
	)
	parser.add_argument("--json", action="store_true", help="emit machine-readable JSON on stdout")
	parser.add_argument("--verbose", action="store_true", help="stream command output details")
	parser.add_argument(
		"--repo-root",
		type=Path,
		default=REPO_ROOT_DEFAULT,
		help=f"repository checkout (default: {REPO_ROOT_DEFAULT})",
	)
	parser.add_argument(
		"--work-dir",
		type=Path,
		default=None,
		help="temporary work directory (default: $TMPDIR; use disk, not tmpfs)",
	)
	parser.add_argument("--keep-work", action="store_true", help="keep the temporary work directory")
	parser.add_argument(
		"--skip-build",
		action="store_true",
		help="do not compile firmware; validate existing dist directories (or --esp-dist/--pico-dist)",
	)
	parser.add_argument("--skip-esp", action="store_true", help="skip ESP32 validation")
	parser.add_argument("--skip-pico", action="store_true", help="skip Pico validation")
	parser.add_argument("--skip-packages", action="store_true", help="skip npm package pack/install validation")
	parser.add_argument("--skip-signing", action="store_true", help="skip ephemeral signing/attestation tests")
	parser.add_argument("--skip-gtest", action="store_true", help="skip firmware host gtest build/run")
	parser.add_argument("--skip-server-tests", action="store_true", help="skip server OTA tests")
	parser.add_argument("--esp-dist", type=Path, default=None, help="existing ESP dist directory to validate")
	parser.add_argument("--pico-dist", type=Path, default=None, help="existing Pico dist directory to validate")
	return parser


def main(argv: list[str] | None = None) -> int:
	parser = build_arg_parser()
	args = parser.parse_args(argv)
	reporter = Reporter(json_mode=args.json, verbose=args.verbose)

	present_tokens = [name for name in TOKEN_ENV_VARS if name in os.environ]
	if present_tokens:
		message = (
			"refusing to run: publish token environment variables are set "
			f"({', '.join(present_tokens)}). Unset them before validating artifacts; "
			"this script never publishes."
		)
		if args.json:
			print(json.dumps({"ok": False, "error": message, "checks": []}, indent=2))
		else:
			print(message, file=sys.stderr)
		return 2

	repo = args.repo_root.resolve()
	if not (repo / "firmware/scripts/validate-artifacts.py").is_file():
		print(f"validate-artifacts: not a DeviceSDK checkout: {repo}", file=sys.stderr)
		return 2

	if args.work_dir is not None:
		work_parent = args.work_dir
	else:
		work_parent = Path(os.environ.get("TMPDIR") or tempfile.gettempdir())
	work_parent.mkdir(parents=True, exist_ok=True)
	work = Path(tempfile.mkdtemp(prefix="devicesdk-validate-", dir=str(work_parent)))
	os.chmod(work, 0o700)
	reporter.log(f"work dir: {work}")
	exit_code = 0
	fatal: str | None = None
	try:
		validate_workflow_guards(repo, reporter)
		if not args.skip_esp:
			if args.esp_dist is not None:
				esp_dist = args.esp_dist.resolve()
			elif args.skip_build:
				esp_dist = repo / "firmware/esp32/dist"
			else:
				run_esp_build(repo, reporter)
				esp_dist = repo / "firmware/esp32/dist"
			validate_esp(
				repo,
				esp_dist,
				reporter,
				repo / ".github/workflows/firmware-esp32.yml",
			)
		else:
			reporter.skip("esp", "ESP32 artifact validation", "--skip-esp")

		if not args.skip_pico:
			if args.pico_dist is not None:
				pico_dist = args.pico_dist.resolve()
			elif args.skip_build:
				pico_dist = repo / "firmware/pico/dist"
			else:
				run_pico_build(repo, reporter)
				pico_dist = repo / "firmware/pico/dist"
			validate_pico(
				repo,
				pico_dist,
				reporter,
				repo / ".github/workflows/firmware-pico.yml",
			)
		else:
			reporter.skip("pico", "Pico UF2 validation", "--skip-pico")

		if not args.skip_signing:
			validate_signing(
				repo,
				work,
				reporter,
				skip_gtest=args.skip_gtest,
				skip_server_tests=args.skip_server_tests,
			)
		else:
			reporter.skip("signing", "OTA signing/attestation checks", "--skip-signing")

		if not args.skip_packages:
			validate_packages(repo, work, reporter)
		else:
			reporter.skip("packages", "publishable package validation", "--skip-packages")
	except CheckFailure as exc:
		fatal = str(exc)
		reporter.check("fatal", "validation step failed", False, fatal)
	except Exception as exc:  # noqa: BLE001
		fatal = f"unexpected error: {exc.__class__.__name__}: {exc}"
		reporter.check("fatal", "validation step failed", False, fatal)
	finally:
		if args.keep_work:
			reporter.log(f"keeping work dir: {work}")
		else:
			shutil.rmtree(work, ignore_errors=True)

	summary = reporter.summary()
	if fatal:
		summary["error"] = fatal
		exit_code = 1
	if args.json:
		print(json.dumps(summary, indent=2, ensure_ascii=False))
	else:
		print(
			f"\nvalidate-artifacts: {'OK' if summary['ok'] else 'FAILED'} "
			f"({summary['counts']['passed']} passed, {summary['counts']['failed']} failed, "
			f"{summary['counts']['skipped']} skipped, {summary['duration_seconds']}s)"
		)
		if fatal:
			print(f"reason: {fatal}", file=sys.stderr)
	return 0 if summary["ok"] else 1


if __name__ == "__main__":
	sys.exit(main())
