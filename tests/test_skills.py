import hashlib
import json

import pytest

import skills
from skills import SkillError, SkillManager


SHA1 = "1" * 40
SHA2 = "2" * 40


class Response:
    def __init__(self, url, body=None, content=b""):
        self.url = url
        self._body = body
        self.content = content
        self.status_code = 200

    def json(self):
        return self._body

    def raise_for_status(self):
        return None


class GitHub:
    def __init__(self):
        self.sha = SHA1
        self.fail_download = False
        self.remove_skill_path = False
        self.frontmatter = "---\nname: sample\ndescription: A sample skill.\n---\nBody\n"

    def get(self, url, headers=None):
        if "api.github.com/repos/acme/demo/commits/" in url:
            return Response(url, {"sha": self.sha if url.endswith("/main") else url.rsplit("/", 1)[-1]})
        if url == "https://api.github.com/repos/acme/demo":
            return Response(
                url,
                {
                    "default_branch": "main",
                    "license": {"name": "MIT License", "spdx_id": "MIT"},
                },
            )
        if "/git/trees/" in url:
            sha = url.split("/git/trees/", 1)[1].split("?", 1)[0]
            tree = [
                {"path": "skills/sample/SKILL.md", "type": "blob", "mode": "100644",
                 "size": len(self.frontmatter.encode())},
                {"path": "skills/sample/assets/guide.txt", "type": "blob", "mode": "100644",
                 "size": 12},
            ]
            if self.remove_skill_path:
                tree = []
            return Response(
                url,
                {
                    "tree": tree,
                    "truncated": False,
                },
            )
        if "raw.githubusercontent.com/acme/demo/" in url:
            if self.fail_download:
                raise OSError("simulated interrupted download")
            if url.endswith("/SKILL.md"):
                return Response(url, content=self.frontmatter.encode())
            if url.endswith("/assets/guide.txt"):
                return Response(url, content=b"resource data")
        raise AssertionError(f"Unexpected URL: {url}")


def _installable_manager(tmp_path):
    pytest.importorskip("yaml")
    client = GitHub()
    return SkillManager(tmp_path / "data", client), client


def test_frontmatter_requires_safe_valid_metadata():
    pytest.importorskip("yaml")
    parsed = skills._frontmatter(
        "---\nname: valid-skill\ndescription: Fine.\nextra: retained\n---\n"
    )
    assert parsed["extra"] == "retained"
    assert skills._frontmatter(
        "---\r\nname: windows-skill\r\ndescription: CRLF is supported.\r\n---\r\n"
    )["name"] == "windows-skill"
    for frontmatter in (
        "---\ndescription: Missing name\n---\n",
        "---\nname: Bad_Name\ndescription: Invalid slug\n---\n",
        "---\nname: valid\ndescription: ''\n---\n",
        "---\nname: valid\ndescription: " + ("x" * 1025) + "\n---\n",
    ):
        with pytest.raises(SkillError):
            skills._frontmatter(frontmatter)


def test_rejects_unsafe_urls_and_paths(tmp_path):
    manager = SkillManager(tmp_path / "data", GitHub())
    with pytest.raises(SkillError, match="Only github.com"):
        manager.discover_repository("https://example.com/acme/demo")
    with pytest.raises(SkillError, match="HTTPS"):
        manager.discover_repository("http://github.com/acme/demo")
    for path in ("../escape", "/absolute", "a\\b", ""):
        with pytest.raises(SkillError):
            manager.read_file("sample", path)
    with pytest.raises(SkillError):
        manager.install_skill("https://github.com/acme/demo", "../escape")


def test_install_resource_read_index_search_and_attribution(tmp_path):
    manager, _ = _installable_manager(tmp_path)
    metadata = manager.install_skill("https://github.com/acme/demo", "skills/sample")
    assert metadata["name"] == "sample"
    assert metadata["commit"] == SHA1
    assert metadata["license"]["spdx_id"] == "MIT"
    assert metadata["checksum"] == hashlib.sha256(
        "".join(
            f"{path}:{checksum}\n"
            for path, checksum in sorted(metadata["file_checksums"].items())
        ).encode()
    ).hexdigest()
    assert manager.view_skill("sample")["content"].endswith("Body\n")
    assert manager.read_file("sample", "assets/guide.txt") == {
        "content": "resource data",
        "path": "assets/guide.txt",
    }
    assert manager.skill_index() == [
        {
            "name": "sample",
            "description": "A sample skill.",
            "available": True,
            "dependencies": [],
        }
    ]
    assert manager.search("SAMPLE") == manager.skill_index()
    assert manager.search("not present") == []


def test_install_from_raw_skill_url_resolves_exact_commit(tmp_path):
    manager, _ = _installable_manager(tmp_path)
    raw_url = (
        "https://raw.githubusercontent.com/acme/demo/main/skills/sample/SKILL.md"
    )
    installed = manager.install_skill(raw_url, "SKILL.md")
    assert installed["commit"] == SHA1
    assert installed["skill_path"] == "skills/sample"
    assert manager.read_file("sample", "assets/guide.txt")["content"] == "resource data"


def test_discover_and_install_from_github_subdirectory_url(tmp_path):
    manager, _ = _installable_manager(tmp_path)
    source = "https://github.com/acme/demo/tree/main/skills/sample"
    discovered = manager.discover_repository(source)
    assert [item["name"] for item in discovered] == ["sample"]
    installed = manager.install_skill(source, "SKILL.md")
    assert installed["name"] == "sample"
    assert installed["commit"] == SHA1


def test_install_from_github_blob_skill_url(tmp_path):
    manager, _ = _installable_manager(tmp_path)
    source = "https://github.com/acme/demo/blob/main/skills/sample/SKILL.md"
    discovered = manager.discover_repository(source)
    assert [item["name"] for item in discovered] == ["sample"]
    installed = manager.install_skill(source, "SKILL.md")
    assert installed["skill_path"] == "skills/sample"


def test_dependencies_and_user_invoked_skills(tmp_path):
    manager, client = _installable_manager(tmp_path)
    manager.install_skill("https://github.com/acme/demo", "skills/sample", name="grilling")
    client.frontmatter = (
        "---\nname: grill-me\ndescription: Use another skill.\n"
        "disable-model-invocation: true\n---\nCall the external Skill tool.\n"
    )
    manager.install_skill("https://github.com/acme/demo", "skills/sample", name="grill-me")
    grill = next(item for item in manager.list_installed() if item["name"] == "grill-me")
    assert grill["dependencies"] == ["grilling"]
    assert grill["available"] is False
    assert grill["user_invoked"] is True
    assert grill["user_invocable"] is True
    assert "User-invoked" in grill["reason"]
    assert manager.status()["missing_dependencies"] == {}
    with pytest.raises(SkillError, match="User-invoked"):
        manager.view_skill("grill-me")
    expanded = manager.expand_invocation("/grill-me sharpen the plan")
    assert '<skill name="grill-me">' in expanded
    assert "Call the external Skill tool." in expanded
    assert expanded.endswith("User request: sharpen the plan")
    assert manager.expand_invocation("/not-a-skill hello") is None
    assert manager.expand_invocation("/tmp/file") is None
    manager.set_enabled("grill-me", False)
    assert manager.expand_invocation("/grill-me") is None
    manager.set_enabled("grill-me", True)
    manager.uninstall("grilling")
    assert manager.status()["missing_dependencies"] == {"grill-me": ["grilling"]}
    assert not next(item for item in manager.skill_index() if item["name"] == "grill-me")["available"]
    assert manager.expand_invocation("/grill-me") is None


def test_multiple_manual_skill_invocations_per_prompt(tmp_path):
    manager, client = _installable_manager(tmp_path)
    client.frontmatter = "---\nname: alpha\ndescription: Alpha work.\n---\nALPHA BODY\n"
    manager.install_skill("https://github.com/acme/demo", "skills/sample", name="alpha")
    client.frontmatter = "---\nname: beta\ndescription: Beta work.\n---\nBETA BODY\n"
    manager.install_skill("https://github.com/acme/demo", "skills/sample", name="beta")
    expanded = manager.expand_invocation("/alpha /beta compare both")
    assert '<skill name="alpha">' in expanded and "ALPHA BODY" in expanded
    assert '<skill name="beta">' in expanded and "BETA BODY" in expanded
    assert expanded.index('name="alpha"') < expanded.index('name="beta"')
    assert expanded.endswith("User request: compare both")
    assert "invoked the skills" in expanded
    # Repeating the same skill does not duplicate its body.
    repeated = manager.expand_invocation("/alpha /alpha task")
    assert repeated.count('<skill name="alpha">') == 1
    # An unknown token after a valid skill stays in the user request.
    partial = manager.expand_invocation("/alpha /unknown do it")
    assert '<skill name="alpha">' in partial
    assert partial.endswith("User request: /unknown do it")
    # A first token that is not a valid skill still returns None.
    assert manager.expand_invocation("/unknown /alpha hi") is None


def test_sync_defaults_reuses_repo_data_and_check_updates_falls_back_to_cache(tmp_path, monkeypatch):
    manager, client = _installable_manager(tmp_path)
    calls = []
    original_get = client.get

    def counting_get(url, headers=None):
        if "api.github.com" in url:
            calls.append(url)
        return original_get(url, headers)

    client.get = counting_get
    monkeypatch.setattr(skills, "DEFAULTS", (("acme/demo", "skills/sample", None),))
    result = manager.sync_defaults(check_updates=False)
    assert result["installed"] == ["sample"], result
    assert len(calls) == 3, calls
    assert manager.check_updates() == []

    def offline_get(url, headers=None):
        raise OSError("offline")

    client.get = offline_get
    assert manager.check_updates() == []
    assert manager.status()["updater_error"] is None


class WholeRepoGitHub(GitHub):
    """GitHub double that can grow a second skill to simulate upstream publishes."""

    def __init__(self):
        super().__init__()
        self.extra_skill = False
        self.tree_fetches = 0

    def get(self, url, headers=None):
        if "/git/trees/" in url:
            self.tree_fetches += 1
        if self.extra_skill and url.endswith("/skills/extra/SKILL.md"):
            return Response(
                url,
                content=b"---\nname: extra\ndescription: An extra skill.\n---\nExtra\n",
            )
        if self.extra_skill and "/git/trees/" in url:
            response = super().get(url, headers)
            response._body["tree"] = response._body["tree"] + [
                {"path": "skills/extra/SKILL.md", "type": "blob", "mode": "100644",
                 "size": 60},
            ]
            return response
        return super().get(url, headers)


def test_whole_repository_default_installs_every_skill(tmp_path, monkeypatch):
    pytest.importorskip("yaml")
    client = WholeRepoGitHub()
    monkeypatch.setattr(skills, "DEFAULTS", (("acme/demo", None, None),))
    manager = SkillManager(tmp_path / "data", client)
    result = manager.sync_defaults(check_updates=False)
    assert result["installed"] == ["sample"]
    assert [item["name"] for item in manager.list_installed()] == ["sample"]
    # One repository fetch is shared by cataloguing and staging the install.
    assert client.tree_fetches == 1
    # A skill published upstream later is picked up by the next sync.
    client.extra_skill = True
    result = manager.sync_defaults(check_updates=False)
    assert result["installed"] == ["extra"]
    assert [item["name"] for item in manager.list_installed()] == ["extra", "sample"]
    assert client.tree_fetches == 2


def test_failed_replacement_preserves_old_files(tmp_path):
    manager, client = _installable_manager(tmp_path)
    manager.install_skill("https://github.com/acme/demo", "skills/sample")
    old_content = manager.view_skill("sample")["content"]
    client.frontmatter = "---\nname: sample\ndescription: New content.\n---\nChanged\n"
    client.sha = SHA2
    client.fail_download = True
    with pytest.raises(SkillError, match="simulated interrupted download"):
        manager.update_skill("sample")
    assert manager.view_skill("sample")["content"] == old_content
    assert manager.list_installed()[0]["commit"] == SHA1


def test_offline_startup_enable_and_uninstall(tmp_path):
    manager, _ = _installable_manager(tmp_path)
    manager.install_skill("https://github.com/acme/demo", "skills/sample")
    manager.set_enabled("sample", False)
    assert manager.skill_index() == []
    restarted = SkillManager(tmp_path / "data", GitHub())
    assert restarted.list_installed()[0]["name"] == "sample"
    assert restarted.skill_index() == []
    assert json.loads((tmp_path / "data" / "registry.json").read_text())["skills"]["sample"]
    assert restarted.uninstall("sample") == {"name": "sample", "uninstalled": True}
    assert restarted.list_installed() == []
    with pytest.raises(SkillError, match="not installed"):
        restarted.set_enabled("sample", True)


def test_dependency_cycle_is_reported(tmp_path):
    manager = SkillManager(tmp_path / "data", GitHub())
    report = manager._dependency_report(
        {"one": {"dependencies": ["two"]}, "two": {"dependencies": ["one"]}}
    )
    assert report == {"missing": {}, "circular": ["one", "two"]}


def test_offline_manager_settings_and_empty_catalog(tmp_path):
    class NoNetwork:
        def get(self, *args, **kwargs):
            raise AssertionError("offline manager unexpectedly made a request")

    manager = SkillManager(tmp_path / "data", NoNetwork())
    assert manager.list_installed() == []
    assert manager.skill_index() == []
    assert manager.status()["updater_error"] is None
    assert manager.set_auto_update(False) == {"auto_update_skills": False}
    assert SkillManager(tmp_path / "data", NoNetwork()).status()["auto_update_skills"] is False


def test_symlink_resource_is_rejected(tmp_path):
    manager, _ = _installable_manager(tmp_path)
    manager.install_skill("https://github.com/acme/demo", "skills/sample")
    outside = tmp_path / "outside.txt"
    outside.write_text("not a skill resource")
    (manager.skills_dir / "sample" / "link.txt").symlink_to(outside)
    with pytest.raises(SkillError, match="symlink"):
        manager.read_file("sample", "link.txt")


def test_allowed_tools_must_be_a_list(tmp_path):
    pytest.importorskip("yaml")
    with pytest.raises(SkillError, match="allowed-tools"):
        skills._frontmatter(
            "---\nname: bad\ndescription: Bad.\nallowed-tools: write_file\n---\n"
        )
    parsed = skills._frontmatter(
        "---\nname: ok\ndescription: Fine.\nallowed-tools: [write_file, run_command]\n"
        "compatibility: claude-3-5\nmetadata:\n  category: testing\n---\n"
    )
    assert parsed["allowed-tools"] == ["write_file", "run_command"]
    assert parsed["compatibility"] == "claude-3-5"
    assert parsed["metadata"]["category"] == "testing"


def test_list_resources_and_metadata_fields(tmp_path):
    manager, _ = _installable_manager(tmp_path)
    installed = manager.install_skill("https://github.com/acme/demo", "skills/sample")
    assert "SKILL.md" in installed["frontmatter"] or installed["frontmatter"]["name"] == "sample"
    assert manager.list_resources("sample") == ["SKILL.md", "assets/guide.txt"]
    assert manager.list_installed()[0]["update_history"] == []
    assert manager.list_installed()[0]["last_successful_update"] is None


def test_update_records_history_and_preserves_commit_after_failed_update(tmp_path):
    manager, client = _installable_manager(tmp_path)
    manager.install_skill("https://github.com/acme/demo", "skills/sample")
    client.frontmatter = "---\nname: sample\ndescription: New content.\n---\nChanged\n"
    client.sha = SHA2
    updated = manager.update_skill("sample")
    assert updated["commit"] == SHA2
    assert updated["last_successful_update"] is not None
    assert updated["update_history"][-1]["to"] == SHA2
    # A failed update preserves the previously installed (working) version.
    client.fail_download = True
    with pytest.raises(SkillError, match="simulated interrupted download"):
        manager.update_skill("sample")
    assert manager.list_installed()[0]["commit"] == SHA2
    assert manager.view_skill("sample")["content"].endswith("Changed\n")
    assert len(manager.list_installed()[0]["update_history"]) == 1


def test_update_preserves_working_version_when_skill_removed_upstream(tmp_path):
    manager, client = _installable_manager(tmp_path)
    manager.install_skill("https://github.com/acme/demo", "skills/sample")
    old_content = manager.view_skill("sample")["content"]
    old_commit = manager.list_installed()[0]["commit"]
    client.sha = SHA2
    client.remove_skill_path = True
    with pytest.raises(SkillError, match="No SKILL.md found"):
        manager.update_skill("sample")
    # The previously working installation is preserved.
    assert manager.list_installed()[0]["commit"] == old_commit
    assert manager.view_skill("sample")["content"] == old_content
