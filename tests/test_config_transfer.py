from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from mdcx.config.manager import manager
from mdcx.config.models import Config


@pytest.fixture()
def isolated_transfer_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """隔离 config.json / webdav_profiles.json / vpn 目录，确保测试不污染工作区。"""
    monkeypatch.setenv("MDCX_DEV", "true")
    from mdcx.server.config import API_KEY, API_KEY_HEADER
    from mdcx.storage.registry import webdav_registry
    from mdcx.vpn import vpn_manager
    from server import create_app

    data_dir = tmp_path / "data"
    data_dir.mkdir(parents=True, exist_ok=True)

    orig_path = manager.path
    orig_cfg = manager.config.model_copy(deep=True)
    orig_computed = manager.computed

    monkeypatch.setattr(manager, "_path", data_dir / "config.json")
    monkeypatch.setattr(manager, "data_folder", data_dir)
    monkeypatch.setattr(manager, "file", "config.json")
    monkeypatch.setattr(manager, "write_mark_file", lambda _p: None)
    manager.config = Config(
        media_path="/media",
        media_paths=["/media/incoming"],
        success_output_folder="/media/JAV_output",
        emby_url="http://127.0.0.1:8096",
        thread_number=8,
    )
    manager.save()

    monkeypatch.setattr(webdav_registry, "_override_path", data_dir / "webdav_profiles.json")
    monkeypatch.setattr(vpn_manager, "_override_dir", data_dir / "vpn")
    monkeypatch.setattr(vpn_manager, "_state", None)
    monkeypatch.setattr(vpn_manager, "_loaded_dir", None)

    app = create_app()
    client = TestClient(app)
    headers = {API_KEY_HEADER: API_KEY}
    try:
        yield client, headers, data_dir, webdav_registry, vpn_manager
    finally:
        manager._path = orig_path
        manager.data_folder = orig_path.parent
        manager.file = orig_path.name
        manager.config = orig_cfg
        manager.computed = orig_computed


def test_import_old_docker_config_json_with_migration_guards(isolated_transfer_client):
    """导入旧 Docker config.json 时：保留本机 /media 目录、清空旧 clash:7890 外部代理，并完整迁移业务参数。"""
    client, headers, _, _, _ = isolated_transfer_client

    old_docker_cfg = {
        "media_path": "/app/old_movies",
        "media_paths": ["/app/old_movies"],
        "success_output_folder": "/app/old_output",
        "use_proxy": True,
        "proxy": "clash:7890",
        "thread_number": 16,
        "emby_url": "http://192.168.1.99:8096",
        "api_key": "emby-secret-token",
        "folder_name": "first_actor/number",
        "naming_file": "number - title",
        "javdb": "old_javdb_cookie=123",
        "deprecated_unknown_field": "should_be_ignored",
    }

    resp = client.post(
        "/api/v1/config/import",
        headers=headers,
        json={
            "content": json.dumps(old_docker_cfg),
            "filename": "config.json",
            "target_mode": "overwrite",
            "keep_local_paths": True,
            "clear_external_proxy": True,
        },
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["detected_format"] == "config_json"
    assert body["active_profile"] == "config"
    assert body["kept_local_paths"] is True
    assert body["cleared_external_proxy"] is True

    # 验证业务参数已迁入，且本机目录与外部代理保护均生效
    assert manager.config.thread_number == 16
    assert str(manager.config.emby_url).rstrip("/") == "http://192.168.1.99:8096"
    assert manager.config.api_key == "emby-secret-token"
    assert manager.config.folder_name == "first_actor/number"
    assert manager.config.naming_file == "number - title"
    assert manager.config.javdb == "old_javdb_cookie=123"
    assert manager.config.media_paths == ["/media/incoming"]
    assert manager.config.success_output_folder == "/media/JAV_output"
    assert manager.config.use_proxy is False
    assert manager.config.proxy == ""


def test_import_as_new_profile_preserves_original_and_switches(isolated_transfer_client):
    """选择另存为新方案时，保留原 config.json 并自动切换激活至新导入方案。"""
    client, headers, data_dir, _, _ = isolated_transfer_client

    old_cfg = {"thread_number": 22, "media_path": "/nas/av", "success_output_folder": "/nas/done"}
    resp = client.post(
        "/api/v1/config/import",
        headers=headers,
        json={
            "content": json.dumps(old_cfg),
            "filename": "my_docker.json",
            "target_mode": "new_profile",
            "profile_name": "old_docker",
            "keep_local_paths": False,
            "clear_external_proxy": True,
        },
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["active_profile"] == "old_docker"
    assert (data_dir / "config.json").is_file()
    assert (data_dir / "old_docker.json").is_file()
    assert manager.config.thread_number == 22
    assert manager.config.media_path == "/nas/av"
    assert manager.config.success_output_folder == "/nas/done"


def test_import_legacy_v1_config_ini(isolated_transfer_client):
    """支持直接导入早期旧版 config.ini（v1 格式）并自动转换为新版配置。"""
    client, headers, _, _, _ = isolated_transfer_client

    legacy_ini = """
[media]
media_path = /old/v1/movies
success_output_folder = /old/v1/out

[common]
thread_number = 12
main_mode = 2

[proxy]
type = http
proxy = 127.0.0.1:7890
"""
    resp = client.post(
        "/api/v1/config/import",
        headers=headers,
        json={
            "content": legacy_ini,
            "filename": "config.ini",
            "target_mode": "overwrite",
            "keep_local_paths": True,
            "clear_external_proxy": True,
        },
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["detected_format"] == "config_ini"
    assert manager.config.thread_number == 12
    assert manager.config.main_mode == 2
    assert manager.config.media_paths == ["/media/incoming"]
    assert manager.config.use_proxy is False


@pytest.mark.asyncio
async def test_export_and_reimport_full_bundle_with_webdav_and_vpn(isolated_transfer_client):
    """导出完整迁移包（含 config + WebDAV + VPN 订阅快照）并在清空后一键完整还原。"""
    client, headers, _, webdav_registry, vpn_manager = isolated_transfer_client

    # 预先写入 WebDAV 源与内置 VPN 订阅
    webdav_registry.create_profile(
        profile_id="fnos-nas",
        name="飞牛主盘",
        url="http://192.168.1.5:5005",
        username="admin",
        password="secret",
        root_path="/media",
    )
    with patch("mdcx.vpn.manager.find_mihomo_binary", return_value=None):
        await vpn_manager.import_subscription(
            "vless://11111111-1111-1111-1111-111111111111@jp.example.com:443#JP-Fast-01\n"
            "trojan://pass@hk.example.com:443#HK-Backup-02",
            auto_enable=False,
        )

    # 1. 导出纯 config.json
    r_cfg = client.get("/api/v1/config/export", headers=headers, params={"mode": "config"})
    assert r_cfg.status_code == 200
    d_cfg = r_cfg.json()
    assert d_cfg["summary"]["mode"] == "config"
    assert "mdcx_export" not in json.loads(d_cfg["content_text"])

    # 2. 导出完整迁移包
    r_bundle = client.get(
        "/api/v1/config/export",
        headers=headers,
        params={"mode": "bundle", "include_webdav": "true", "include_vpn": "true"},
    )
    assert r_bundle.status_code == 200
    d_bundle = r_bundle.json()
    assert d_bundle["summary"]["mode"] == "bundle"
    assert d_bundle["summary"]["webdav_count"] == 1
    assert d_bundle["summary"]["has_vpn"] is True
    bundle_text = d_bundle["content_text"]

    # 清空当前 WebDAV 与 VPN，模拟迁入全新 NAS
    webdav_registry.delete_profile("fnos-nas")
    await vpn_manager.clear_subscription()
    assert webdav_registry.list_profiles() == []
    assert vpn_manager.get_state().nodes_meta == []

    # 3. 一键导入完整迁移包还原
    with patch("mdcx.vpn.manager.find_mihomo_binary", return_value=None):
        r_imp = client.post(
            "/api/v1/config/import",
            headers=headers,
            json={
                "content": bundle_text,
                "filename": d_bundle["filename"],
                "target_mode": "overwrite",
                "keep_local_paths": True,
                "clear_external_proxy": True,
                "import_webdav": True,
                "import_vpn": True,
            },
        )
    assert r_imp.status_code == 200, r_imp.text
    res = r_imp.json()
    assert res["detected_format"] == "bundle"
    assert res["webdav_imported"] == 1
    assert res["vpn_restored"] is True
    restored_wd = webdav_registry.get_profile("fnos-nas")
    assert restored_wd is not None and restored_wd.password == "secret"
    assert len(vpn_manager.get_state().nodes_meta) == 2
    assert vpn_manager.get_state().selected_node == "JP-Fast-01"


def test_import_invalid_content_returns_400(isolated_transfer_client):
    client, headers, _, _, _ = isolated_transfer_client
    resp = client.post(
        "/api/v1/config/import",
        headers=headers,
        json={"content": "not json and not ini at all", "target_mode": "overwrite"},
    )
    assert resp.status_code == 400
    assert "无法识别" in resp.json()["detail"]


def test_export_save_to_nas_and_reimport_from_source_path(isolated_transfer_client):
    """导出直存 NAS backups 目录 -> /config/backups 可列出 -> 通过 source_path 一键重新导入。"""
    client, headers, data_dir, _, _ = isolated_transfer_client

    manager.config.thread_number = 25
    manager.save()

    r_exp = client.get(
        "/api/v1/config/export",
        headers=headers,
        params={"mode": "bundle", "save_to_nas": "true"},
    )
    assert r_exp.status_code == 200, r_exp.text
    exp = r_exp.json()
    saved_path = Path(exp["saved_path"])
    assert saved_path.is_file()
    assert saved_path.parent == data_dir / "backups"

    r_list = client.get("/api/v1/config/backups", headers=headers)
    assert r_list.status_code == 200
    names = [i["name"] for i in r_list.json()["items"]]
    assert exp["filename"] in names

    # 改掉当前配置，再用 source_path 直接从 NAS 文件还原
    manager.config.thread_number = 5
    manager.save()

    r_imp = client.post(
        "/api/v1/config/import",
        headers=headers,
        json={
            "source_path": exp["saved_path"],
            "target_mode": "overwrite",
            "keep_local_paths": True,
            "clear_external_proxy": True,
        },
    )
    assert r_imp.status_code == 200, r_imp.text
    assert r_imp.json()["detected_format"] == "bundle"
    assert manager.config.thread_number == 25


def test_import_unmounted_host_path_gives_clear_guidance(isolated_transfer_client):
    """粘贴未挂载宿主机路径（如 /vol1/1000/Docker/MDCx/data/config.json）时给出明确容器挂载指引。"""
    client, headers, _, _, _ = isolated_transfer_client
    resp = client.post(
        "/api/v1/config/import",
        headers=headers,
        json={
            "content": "/vol1/1000/Docker/MDCx/data/config.json",
            "target_mode": "overwrite",
        },
    )
    assert resp.status_code == 400
    detail = resp.json()["detail"]
    assert "容器无法直接访问宿主机路径" in detail
    assert "/media" in detail
