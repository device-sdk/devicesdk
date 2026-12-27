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


@pytest.mark.parametrize("name", ["firmware-esp32.yml", "firmware-pico.yml"])
def test_publish_release_depends_on_validate_artifacts_and_attest(name: str) -> None:
    module = load_module()
    path = REPO_ROOT / ".github" / "workflows" / name
    data = module.parse_workflow_yaml(path.read_text(encoding="utf-8"))
    needs = data["jobs"]["publish-release"]["needs"]
    assert "build" in needs
    assert "validate-artifacts" in needs
    assert "attest" in needs
    assert "needs-release" in needs


def test_repository_firmware_workflows_use_hosted_runners() -> None:
    for name in ("firmware-esp32.yml", "firmware-pico.yml"):
        wf = (REPO_ROOT / ".github" / "workflows" / name).read_text(encoding="utf-8")
        runs_on_lines = [ln.strip() for ln in wf.splitlines() if ln.strip().startswith("runs-on:")]
        assert runs_on_lines
        for ln in runs_on_lines:
            assert "self-hosted" not in ln
            assert ln.split(":", 1)[1].strip().startswith("ubuntu-"), ln


def test_good_fixture_passes() -> None:
    module = load_module()
    assert module.workflow_publish_guard_errors(FIXTURES / "good.yml") == []


@pytest.mark.parametrize(
    ("fixture", "expected"),
    [
        ("bad_publish.yml", "contents: write"),
        ("bad_attest.yml", "actions/attest-build-provenance"),
        ("bad_id_token.yml", "id-token: write"),
        ("bad_or.yml", "contents: write"),
        ("bad_not.yml", "contents: write"),
        ("bad_ne.yml", "contents: write"),
        ("bad_workflow_contents_write.yml", "contents: write"),
        ("bad_write_all.yml", "contents: write"),
        ("bad_no_if.yml", "contents: write"),
        ("bad_publish_missing_validate.yml", "validate-artifacts"),
    ],
)
def test_bad_fixtures_fail(fixture: str, expected: str) -> None:
    module = load_module()
    errors = module.workflow_publish_guard_errors(FIXTURES / fixture)
    assert errors
    assert any(expected in error for error in errors)


@pytest.mark.parametrize(
    ("fixture", "needle"),
    [
        ("bad_anchor.yml", "anchors"),
        ("bad_alias.yml", "aliases"),
        ("bad_merge.yml", "merge keys"),
    ],
)
def test_parser_rejects_yaml_anchors_aliases_and_merge_keys(
    fixture: str, needle: str
) -> None:
    module = load_module()
    path = FIXTURES / fixture
    with pytest.raises(ValueError, match=needle):
        module.parse_workflow_yaml(path.read_text(encoding="utf-8"))
    errors = module.workflow_publish_guard_errors(path)
    assert errors
    assert any(needle in error for error in errors)
