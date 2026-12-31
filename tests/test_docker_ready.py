import os
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from mdcx.base.file import get_movie_list
from mdcx.config.enums import NoEscape
from mdcx.config.manager import manager
from mdcx.models.enums import FileMode
from mdcx.models.flags import Flags

REPO_ROOT = Path(__file__).resolve().parent.parent


def test_mdcx_data_dir_redirects_all_persistent_files(tmp_path: Path):
    """设置 MDCX_DATA_DIR 时，配置、标记文件、数据库、WebDAV 与 userdata 全部统一落盘到该目录。"""
    data_dir = tmp_path / "nas_data"
    media_dir = tmp_path / "nas_media"
    media_dir.mkdir(parents=True)

    env = os.environ.copy()
    env.pop("MDCX_DEV", None)
    env["MDCX_DATA_DIR"] = str(data_dir)
    env["MDCX_API_KEY"] = "unit-test-secret"
    env["MDCX_SAFE_DIRS"] = str(media_dir)
    env["MDCX_HOST"] = "0.0.0.0"
    env["MDCX_CORS_ORIGINS"] = "*"

    script = (
        "import server; "
        "from mdcx.consts import DATA_ROOT, MARK_FILE; "
        "from mdcx.config.manager import manager; "
        "from mdcx.config.resources import resources; "
        "from mdcx.storage.history_db import history_db; "
        "from mdcx.storage.registry import webdav_registry; "
        "from mdcx.server.config import settings; "
        "assert settings.data_dir == str(DATA_ROOT); "
        "assert settings.api_key == 'unit-test-secret'; "
        "assert settings.host == '0.0.0.0'; "
        "assert MARK_FILE == DATA_ROOT / 'MDCx.config'; "
        "assert manager.path == DATA_ROOT / 'config.json'; "
        "assert manager.data_folder == DATA_ROOT; "
        "assert history_db.db_path == DATA_ROOT / 'mdcx_history.db'; "
        "assert webdav_registry.store_path == DATA_ROOT / 'webdav_profiles.json'; "
        "assert resources.u('success.txt').parent == DATA_ROOT / 'userdata'; "
        "assert server.app is not None; "
        "print('OK')"
    )
    proc = subprocess.run(
        [sys.executable, "-c", script],
        cwd=str(REPO_ROOT),
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"stdout={proc.stdout}\nstderr={proc.stderr}"
    assert "OK" in proc.stdout
    assert (data_dir / "MDCx.config").is_file()
    assert (data_dir / "config.json").is_file()
    assert (data_dir / "userdata").is_dir()


def test_mdcx_data_dir_recovers_stale_mark_file(tmp_path: Path):
    """迁移旧宿主机 MDCx.config（指向不存在目录）到容器 /data 时，自动回落到 DATA_ROOT 下同名配置。"""
    data_dir = tmp_path / "migrated_data"
    data_dir.mkdir(parents=True)
    # 模拟从其它机器复制过来的 MDCx.config，其中指向不存在的旧绝对路径
    stale_mark = tmp_path / "nonexistent_old_host_dir" / "custom_nas.json"
    (data_dir / "MDCx.config").write_text(str(stale_mark), encoding="utf-8")

    env = os.environ.copy()
    env["MDCX_DATA_DIR"] = str(data_dir)
    script = (
        "from mdcx.consts import DATA_ROOT; "
        "from mdcx.config.manager import manager; "
        "assert manager.path == DATA_ROOT / 'custom_nas.json', manager.path; "
        "assert manager.path.is_file(); "
        "print('RECOVERED')"
    )
    proc = subprocess.run(
        [sys.executable, "-c", script],
        cwd=str(REPO_ROOT),
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"stdout={proc.stdout}\nstderr={proc.stderr}"
    assert "RECOVERED" in proc.stdout
    assert (data_dir / "custom_nas.json").is_file()


@pytest.mark.asyncio
async def test_local_scan_prefilters_small_ads_and_protects_success_folder(tmp_path: Path):
    """本地 /media 扫描：预过滤并删除广告小视频、嵌套成功目录防循环、drain 模式下不漏删历史成功视频。"""
    source_dir = tmp_path / "incoming"
    nested_ad_dir = source_dir / "pack_a"
    success_dir = source_dir / "JAV_output"
    nested_ad_dir.mkdir(parents=True)
    success_dir.mkdir(parents=True)

    ad_video = nested_ad_dir / "promo_ad.mp4"
    ad_video.write_bytes(b"0" * (200 * 1024))  # 200 KB (< 1 MB)

    real_video = nested_ad_dir / "ABC-123.mp4"
    real_video.write_bytes(b"1" * (2 * 1024 * 1024))  # 2 MB (>= 1 MB)

    already_scraped = success_dir / "DONE-999.mp4"
    already_scraped.write_bytes(b"2" * (2 * 1024 * 1024))

    orig_cfg = manager.config.model_copy(deep=True)
    orig_success_list = set(Flags.success_list)
    try:
        manager.config.media_path = str(source_dir)
        manager.config.success_output_folder = str(success_dir)
        manager.config.file_size = 1.0  # 1 MB 阈值
        manager.config.main_mode = 1
        manager.config.soft_link = 0
        # 故意开启 NoEscape.FOLDER + SKIP_SUCCESS_FILE，验证保护逻辑依然生效
        manager.config.no_escape = [NoEscape.FOLDER, NoEscape.SKIP_SUCCESS_FILE]

        # 场景 1：drain_source_dir = False -> 仅跳过广告小视频，不删除；嵌套成功目录被保护；历史成功文件跳过
        manager.config.drain_source_dir = False
        Flags.success_list = {real_video}
        found_skip = await get_movie_list(FileMode.Default, source_dir, [])
        assert found_skip == []
        assert ad_video.exists()
        assert already_scraped.exists()

        # 场景 2：drain_source_dir = True -> 直接删除广告小视频；保留正式视频进入队列；嵌套成功目录仍被保护
        manager.config.drain_source_dir = True
        found_drain = await get_movie_list(FileMode.Default, source_dir, [])
        assert found_drain == [real_video]
        assert not ad_video.exists()
        assert already_scraped.exists()
    finally:
        manager.config = orig_cfg
        Flags.success_list = orig_success_list


def test_health_endpoint_without_api_key():
    """/health 端点无需 X-API-KEY 鉴权，直接返回 200 OK 供 Docker HEALTHCHECK 使用。"""
    import server

    client = TestClient(server.app)
    resp = client.get("/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"


def test_put_config_saves_proxy_without_500():
    """PUT /api/v1/config/ 保存配置（含代理设置）不再因参数不匹配报 500，并即时刷新 computed。"""
    import server
    from mdcx.server.config import API_KEY

    orig_cfg = manager.config.model_copy(deep=True)
    orig_computed = manager.computed
    try:
        client = TestClient(server.app)
        headers = {"X-API-KEY": API_KEY}
        payload = orig_cfg.model_dump(mode="json")
        payload["use_proxy"] = True
        payload["proxy"] = "mihomo:7890"

        resp = client.put("/api/v1/config/", json=payload, headers=headers)
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["use_proxy"] is True
        assert data["proxy"] == "http://mihomo:7890"
        assert manager.computed.async_client.proxy == "http://mihomo:7890"
    finally:
        manager.config = orig_cfg
        manager.computed = orig_computed
        manager.save()


def test_docker_and_fnos_deploy_artifacts_present_and_clean():
    """校验飞牛 fnOS 部署模板、.fpk 应用包、内置 mihomo 与 GitHub Actions 工作流关键配置完整。"""
    import json

    import yaml

    dockerfile = (REPO_ROOT / "Dockerfile").read_text(encoding="utf-8")
    assert "MDCX_DATA_DIR=/data" in dockerfile
    assert "gosu" in dockerfile
    assert "metacubex/mihomo" in dockerfile
    assert "/usr/local/bin/mihomo" in dockerfile
    assert "sed -i 's/\\r$//' /app/docker/entrypoint.sh" in dockerfile
    assert "/health" in dockerfile

    entrypoint = (REPO_ROOT / "docker" / "entrypoint.sh").read_text(encoding="utf-8")
    assert entrypoint.startswith("#!/bin/sh")
    assert 'exec gosu "$RUN_USER"' in entrypoint
    assert "EXTRA_GIDS" in entrypoint
    assert "MDCX_LEGACY_DATA_DIR" in entrypoint
    assert 'chown -R "$PUID:$PGID" "$MDCX_DATA_DIR"' in entrypoint

    compose = (REPO_ROOT / "docker-compose.yml").read_text(encoding="utf-8")
    assert "ghcr.io/buyu04077/mdcx:latest" in compose
    assert "MDCX_DATA_DIR=/data" in compose
    assert "./data:/data" in compose

    # 校验飞牛 fnOS .fpk 应用目录结构与 JSON/YAML 语法合法性
    fnos_dir = REPO_ROOT / "fnos"
    manifest = (fnos_dir / "manifest").read_text(encoding="utf-8")
    assert "appname" in manifest and "mdcx" in manifest
    assert "desktop_uidir" in manifest
    assert (fnos_dir / "ICON.PNG").is_file()
    assert (fnos_dir / "ICON_256.PNG").is_file()
    assert (fnos_dir / "app" / "ui" / "images" / "icon_64.png").is_file()
    assert (fnos_dir / "app" / "ui" / "images" / "icon_256.png").is_file()

    privilege = json.loads((fnos_dir / "config" / "privilege").read_text(encoding="utf-8"))
    assert privilege["defaults"]["run-as"] == "package"

    resource = json.loads((fnos_dir / "config" / "resource").read_text(encoding="utf-8"))
    assert resource["docker-project"]["projects"][0]["path"] == "docker"
    assert "data-share" in resource

    ui_cfg = json.loads((fnos_dir / "app" / "ui" / "config").read_text(encoding="utf-8"))
    assert ui_cfg[".url"]["mdcx.Application"]["feature"]["app"]["orientation"] == "portrait"

    for script_name in (
        "main",
        "sync_mounts.sh",
        "install_init",
        "install_callback",
        "uninstall_init",
        "uninstall_callback",
        "upgrade_init",
        "upgrade_callback",
        "config_init",
        "config_callback",
    ):
        assert (fnos_dir / "cmd" / script_name).is_file(), f"missing fnos/cmd/{script_name}"
    sync_script = (fnos_dir / "cmd" / "sync_mounts.sh").read_text(encoding="utf-8")
    assert "TRIM_DATA_ACCESSIBLE_PATHS" in sync_script
    assert "MDCX_SAFE_DIRS" in sync_script
    assert "/vol1/1000/Video" not in sync_script
    assert "/vol1/1000/Docker/MDCx" in sync_script
    assert "MDCX_LEGACY_DATA_DIR" in sync_script

    wizard_text = (fnos_dir / "wizard" / "install").read_text(encoding="utf-8")
    assert "/vol1/1000/Video" not in wizard_text
    assert "MDCX_DATA_HOST_DIR" in wizard_text
    wizard = json.loads(wizard_text)
    assert len(wizard) >= 2

    fpk_compose_text = (fnos_dir / "app" / "docker" / "docker-compose.yaml").read_text(encoding="utf-8")
    assert "/vol1/1000/Video" not in fpk_compose_text
    assert ":/media" not in fpk_compose_text
    assert "/vol1/1000/Docker/MDCx" in fpk_compose_text
    fpk_compose = yaml.safe_load(fpk_compose_text)
    assert "mdcx" in fpk_compose["services"]
    assert fpk_compose["services"]["mdcx"].get("pull_policy") == "always"
    assert len(fpk_compose["services"]["mdcx"]["ports"]) == 1  # 仅暴露 WebUI 端口，绝不暴露内置代理端口

    workflow = (REPO_ROOT / ".github" / "workflows" / "docker-build.yml").read_text(encoding="utf-8")
    assert "linux/amd64" in workflow
    assert "mdcx-linux-amd64.tar.gz" in workflow
    assert "fnpack" in workflow
    assert "mdcx-fnos-fpk" in workflow
    assert "actions/upload-artifact@v4" in workflow
    assert "ghcr.io" in workflow
    assert workflow.index("Push verified image tags to GHCR") < workflow.index("Package fnOS native application (.fpk)")


def test_websocket_query_auth_fallback_and_signal_snapshot_progression():
    """验证 WebSocket 支持子协议与 query api_key 双通道鉴权、无测试刷屏循环，且信号快照完整记录进度。"""
    import base64

    import server
    from mdcx.server.config import API_KEY
    from mdcx.server.signals import signal as server_signal

    client = TestClient(server.app)

    # 1) 方式 A：子协议鉴权
    b64_key = base64.urlsafe_b64encode(API_KEY.encode("utf-8")).decode("ascii").rstrip("=")
    with client.websocket_connect("/api/v1/ws/", subprotocols=["v1.mdcx", f"base64.ws.key.{b64_key}"]) as ws:
        hello = ws.receive_json()
        assert hello["type"] == "connect"
        assert hello["data"]["status"] == "connected"

    # 2) 方式 B：query api_key 鉴权（兼容剥离 Sec-WebSocket-Protocol 的反代/App WebView）
    with client.websocket_connect(f"/api/v1/ws/?api_key={API_KEY}") as ws:
        hello = ws.receive_json()
        assert hello["type"] == "connect"
        assert hello["data"]["status"] == "connected"

    # 3) ServerSignals 进度推进与快照同步
    server_signal.change_buttons_status.emit()
    server_signal.exec_set_processbar.emit(0)
    server_signal.show_scrape_info("🔎 已刮削 1/4")
    server_signal.exec_set_processbar.emit(25)
    snap_mid = server_signal.get_snapshot()
    assert snap_mid["running"] is True
    assert snap_mid["progress"] == 25
    assert "1/4" in snap_mid["status_text"]

    server_signal.exec_set_processbar.emit(100)
    server_signal.reset_buttons_status.emit()
    snap_end = server_signal.get_snapshot()
    assert snap_end["running"] is False
    assert snap_end["progress"] == 100


def test_empty_api_key_enables_passwordless_lan_mode(tmp_path: Path):
    """生产模式下不设置 MDCX_API_KEY（或留空）时，后端正常启动并关闭访问密钥鉴权（HTTP 与 WebSocket 均免密直连）。"""
    data_dir = tmp_path / "lan_data"
    media_dir = tmp_path / "lan_media"
    media_dir.mkdir(parents=True)

    env = os.environ.copy()
    env.pop("MDCX_DEV", None)
    env["MDCX_API_KEY"] = ""
    env["MDCX_DATA_DIR"] = str(data_dir)
    env["MDCX_SAFE_DIRS"] = str(media_dir)
    env["MDCX_HOST"] = "0.0.0.0"
    env["MDCX_CORS_ORIGINS"] = "*"

    script = "\n".join(
        [
            "from fastapi.testclient import TestClient",
            "import server",
            "from mdcx.server.config import API_KEY, AUTH_REQUIRED",
            "assert API_KEY == ''",
            "assert AUTH_REQUIRED is False",
            "c = TestClient(server.app)",
            "h = c.get('/health')",
            "assert h.status_code == 200 and h.json()['auth_required'] is False",
            "r = c.get('/api/v1/ws/connections')",
            "assert r.status_code == 200, r.text",
            "with c.websocket_connect('/api/v1/ws/') as ws:",
            "    hello = ws.receive_json()",
            "    assert hello['type'] == 'connect'",
            "print('PASSWORDLESS_OK')",
        ]
    )
    proc = subprocess.run(
        [sys.executable, "-c", script],
        cwd=str(REPO_ROOT),
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"stdout={proc.stdout}\nstderr={proc.stderr}"
    assert "PASSWORDLESS_OK" in proc.stdout


