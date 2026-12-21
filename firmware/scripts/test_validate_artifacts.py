import importlib.util
from pathlib import Path

import pytest

SCRIPT = Path(__file__).with_name("validate-artifacts.py")
FIXTURES = Path(__file__).with_name("test_fixtures") / "validate_artifacts"
REPO_ROOT = Path(__file__).resolve().parents[2]


def load_module():
    spec = importlib.util.spec_from_file_location("validate_artifacts", SCRIPT)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_repository_firmware_workflows_are_guarded() -> None:
    module = load_module()
    for name in ("firmware-esp32.yml", "firmware-pico.yml"):
        path = REPO_ROOT / ".github" / "workflows" / name
        assert module.workflow_publish_guard_errors(path) == []
        data = module.parse_workflow_yaml(path.read_text(encoding="utf-8"))
        publish = data["jobs"]["publish-release"]
        assert "github.ref == 'refs/heads/main'" in publish["if"]


def test_good_fixture_passes() -> None:
    module = load_module()
    assert module.workflow_publish_guard_errors(FIXTURES / "good.yml") == []


@pytest.mark.parametrize(
    ("fixture", "expected"),
    [
        ("bad_publish.yml", "contents: write"),
        ("bad_attest.yml", "actions/attest-build-provenance"),
        ("bad_id_token.yml", "id-token: write"),
    ],
)
def test_bad_fixtures_fail(fixture: str, expected: str) -> None:
    module = load_module()
    errors = module.workflow_publish_guard_errors(FIXTURES / fixture)
    assert errors
    assert any(expected in error for error in errors)
