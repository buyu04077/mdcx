from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from mdcx.config.manager import manager
from mdcx.config.models import Config, VaultConfig, VaultPathMapping
from mdcx.models.types import CrawlersResult
from mdcx.server.api.v1 import studio as studio_mod
from mdcx.server.api.v1 import vault as vault_mod
from mdcx.server.config import API_KEY, API_KEY_HEADER
from server import create_app

_FAKE_JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"


@pytest.fixture()
def vault_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("MDCX_DEV", "true")
    vault_dir = tmp_path / "MDCx_Vault"
    raw_videos = tmp_path / "RawVideos"
    legacy_dir = tmp_path / "JAV_output"
    raw_videos.mkdir(parents=True)
    legacy_dir.mkdir(parents=True)

    orig_cfg = manager.config.model_copy(deep=True)
    monkeypatch.setattr(manager, "_path", tmp_path / "config.json")
    monkeypatch.setattr(manager, "data_folder", tmp_path)
    monkeypatch.setattr(manager, "write_mark_file", lambda _p: None)
    monkeypatch.setattr(vault_mod, "get_allowed_media_dirs", lambda: [tmp_path])
    monkeypatch.setattr(studio_mod, "get_allowed_media_dirs", lambda: [tmp_path])
    monkeypatch.setattr(studio_mod, "SAFE_DIRS", [tmp_path])

    manager.config = Config(
        media_path=str(raw_videos),
        media_paths=[str(raw_videos)],
        success_output_folder=str(legacy_dir),
        local_library=[str(legacy_dir)],
        api_key="",
        vault=VaultConfig(
            vault_dir=str(vault_dir),
            video_dirs=[str(raw_videos)],
            path_mappings=[VaultPathMapping(source_prefix=raw_videos.as_posix(), target_prefix="/emby_videos")],
            generate_offline_strm=False,
            sync_subtitles=True,
            organize_by_actor=True,
        ),
    )

    app = create_app()
    client = TestClient(app, headers={API_KEY_HEADER: API_KEY})
    try:
        yield client, tmp_path, vault_dir, raw_videos, legacy_dir
    finally:
        manager.config = orig_cfg


def test_vault_headless_archive_bind_strm_and_actor_radar_separation(vault_env, monkeypatch: pytest.MonkeyPatch):
    client, _tmp, vault_dir, raw_videos, _legacy = vault_env

    # Mock 无视频刮削爬虫与图片拉取
    class _FakeFileScraper:
        def __init__(self, config, provider):
            pass

        async def run(self, task_input, file_mode):
            res = CrawlersResult.empty()
            res.number = task_input.number
            res.title = f"{task_input.number} 精品收藏测试标题"
            res.originaltitle = res.title
            res.actors = ["三上悠亚"]
            res.all_actors = ["三上悠亚"]
            res.release = "2024-08-01"
            res.year = "2024"
            res.studio = "S1"
            res.series = "测试合集系列"
            res.tags = ["单体作品"]
            res.poster = "https://img.example.com/poster.jpg"
            res.thumb = "https://img.example.com/thumb.jpg"
            res.mosaic = "有码"
            return res

    async def _fake_get_content(url, headers=None):
        return _FAKE_JPEG, ""

    async def _noop_translate(*args, **kwargs):
        return None

    monkeypatch.setattr(vault_mod, "FileScraper", _FakeFileScraper)
    monkeypatch.setattr(vault_mod, "translate_title_outline", _noop_translate)
    monkeypatch.setattr(vault_mod, "translate_actor", _noop_translate)
    monkeypatch.setattr(manager.computed, "async_client", SimpleNamespace(get_content=_fake_get_content))

    # 1) 无视频纯番号建档入仓
    r_arch = client.post(
        "/api/v1/studio/vault/archive-numbers",
        json={"numbers": ["SSIS-777"], "download_images": True, "overwrite": False},
    )
    assert r_arch.status_code == 200, r_arch.text
    arch_data = r_arch.json()
    assert arch_data["created"] == 1
    assert arch_data["results"][0]["status"] == "created"

    # 验证列表状态为 metadata_only，且存在 .nfo 和图片、无 .strm
    r_list = client.get("/api/v1/studio/vault/items")
    assert r_list.status_code == 200
    list_data = r_list.json()
    assert list_data["total"] == 1
    assert list_data["metadata_only_count"] == 1
    assert list_data["linked_count"] == 0
    item = list_data["items"][0]
    assert item["number"] == "SSIS-777"
    assert item["status"] == "metadata_only"
    assert item["has_poster"] is True
    assert item["has_fanart"] is True
    assert item["strm_path"] == ""

    # 2) 关键校验：纯资料档案（无视频）绝不被演员收藏雷达误算为“已收藏视频”
    _, owned_before, _ = studio_mod._scan_local_nfo_actors_and_numbers()
    assert "SSIS-777" not in owned_before

    # 3) 现在把真实视频与外挂字幕放到纯视频盘，再执行绑定 .strm
    vid_file = raw_videos / "SSIS-777-C.mkv"
    vid_file.write_bytes(b"v" * 2048)
    sub_file = raw_videos / "SSIS-777-C.srt"
    sub_file.write_text("1\n00:00:01,000 --> 00:00:03,000\n测试字幕\n", encoding="utf-8")

    # 预演扫描
    r_dry = client.post("/api/v1/studio/vault/bind-videos", json={"dry_run": True})
    assert r_dry.status_code == 200
    dry_data = r_dry.json()
    assert dry_data["bind_new_count"] == 1
    assert dry_data["items"][0]["strm_target"] == "/emby_videos/SSIS-777-C.mkv"

    # 正式写入 .strm + 同步字幕
    r_bind = client.post("/api/v1/studio/vault/bind-videos", json={"dry_run": False, "refresh_emby": False})
    assert r_bind.status_code == 200, r_bind.text
    bind_data = r_bind.json()
    assert bind_data["written_strms"] == 1
    assert bind_data["copied_subs"] == 1
    # 原视频丝毫未动！
    assert vid_file.is_file()

    # 重新查列表：已变为 linked 且带有外挂字幕，且 .nfo 自动补上中文字幕标签
    r_list2 = client.get("/api/v1/studio/vault/items")
    item2 = r_list2.json()["items"][0]
    assert item2["status"] == "linked"
    assert item2["strm_target"] == "/emby_videos/SSIS-777-C.mkv"
    assert item2["has_sub"] is True
    assert "中文字幕" in item2["tag"]

    # 现在演员收藏雷达应准确计为已收藏！
    _, owned_after, _ = studio_mod._scan_local_nfo_actors_and_numbers()
    assert "SSIS-777" in owned_after

    # 4) 测试换盘改前缀：改到不存在的目录后状态应检出 broken，改回后恢复 linked
    r_rw1 = client.post(
        "/api/v1/studio/vault/rewrite-prefix",
        json={"old_prefix": "/emby_videos", "new_prefix": "/missing_disk", "dry_run": False},
    )
    assert r_rw1.status_code == 200
    assert r_rw1.json()["updated_count"] == 1
    assert client.get("/api/v1/studio/vault/items").json()["broken_count"] == 1

    r_rw2 = client.post(
        "/api/v1/studio/vault/rewrite-prefix",
        json={"old_prefix": "/missing_disk", "new_prefix": "/emby_videos", "dry_run": False},
    )
    assert r_rw2.json()["updated_count"] == 1
    assert client.get("/api/v1/studio/vault/items").json()["linked_count"] == 1


def test_vault_legacy_migration_and_safe_delete_boundaries(vault_env):
    client, tmp_path, vault_dir, _raw_videos, legacy_dir = vault_env

    # 准备一套混放视频与素材的老库影片
    old_movie_dir = legacy_dir / "桥本有菜" / "IPX-555"
    old_movie_dir.mkdir(parents=True)
    old_vid = old_movie_dir / "IPX-555.mp4"
    old_vid.write_bytes(b"0" * 4096)
    (old_movie_dir / "IPX-555.nfo").write_text(
        '<?xml version="1.0" encoding="utf-8"?><movie><num>IPX-555</num><title>老库经典</title>'
        "<actor><name>桥本有菜</name></actor></movie>",
        encoding="utf-8",
    )
    (old_movie_dir / "poster.jpg").write_bytes(_FAKE_JPEG)

    # 1) 预演迁移
    r_pre = client.post("/api/v1/studio/vault/migrate-legacy", json={"source_dir": str(legacy_dir), "dry_run": True})
    assert r_pre.status_code == 200, r_pre.text
    assert r_pre.json()["total_candidates"] == 1
    assert r_pre.json()["migrated_count"] == 1
    assert not vault_dir.exists()

    # 2) 正式安全迁移（仅复制轻量素材+生成 .strm，原视频与老文件完整保留）
    r_go = client.post(
        "/api/v1/studio/vault/migrate-legacy",
        json={"source_dir": str(legacy_dir), "dry_run": False, "refresh_emby": False},
    )
    assert r_go.status_code == 200, r_go.text
    assert r_go.json()["migrated_count"] == 1
    assert old_vid.is_file()
    assert (old_movie_dir / "IPX-555.nfo").is_file()

    items = client.get("/api/v1/studio/vault/items").json()["items"]
    assert len(items) == 1
    assert items[0]["number"] == "IPX-555"
    assert items[0]["status"] == "linked"
    assert items[0]["has_poster"] is True

    # 3) 安全删除边界校验：拒绝删除仓库外路径，允许删除仓库内档案且绝不删外部原视频
    r_del = client.request(
        "DELETE",
        "/api/v1/studio/vault/items",
        json={"folder_paths": [str(old_movie_dir), items[0]["folder_path"]]},
    )
    assert r_del.status_code == 200
    del_data = r_del.json()
    assert del_data["deleted"] == 1
    assert len(del_data["errors"]) == 1  # old_movie_dir 被拒绝删除
    assert old_vid.is_file()  # 外部原视频安然无恙
    assert client.get("/api/v1/studio/vault/items").json()["total"] == 0
