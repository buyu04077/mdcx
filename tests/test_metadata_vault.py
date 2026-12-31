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


def test_vault_flatten_directory_b_with_unmigrated_guard_and_rebind(vault_env):
    client, _tmp_path, vault_dir, _raw_videos, legacy_dir = vault_env

    # 配置前缀映射：把目录 B 映射为 Emby 的 /emby_b
    manager.config.vault.path_mappings = [
        VaultPathMapping(source_prefix=legacy_dir.as_posix(), target_prefix="/emby_b")
    ]

    # 电影 1：IPX-555（带中字，将先迁入目录 C）
    m1_dir = legacy_dir / "桥本有菜" / "IPX-555"
    m1_dir.mkdir(parents=True)
    (m1_dir / "abc.com@IPX-555-C.mp4").write_bytes(b"v" * 2048)
    (m1_dir / "IPX-555.nfo").write_text(
        '<?xml version="1.0" encoding="utf-8"?><movie><num>IPX-555</num><title>已迁老片</title>'
        "<actor><name>桥本有菜</name></actor></movie>",
        encoding="utf-8",
    )
    (m1_dir / "poster.jpg").write_bytes(_FAKE_JPEG)

    # 先迁移 IPX-555 进目录 C
    r_mig = client.post(
        "/api/v1/studio/vault/migrate-legacy",
        json={"source_dir": str(legacy_dir), "dry_run": False, "refresh_emby": False},
    )
    assert r_mig.status_code == 200
    assert r_mig.json()["migrated_count"] == 1

    # 电影 2：SONE-888（尚未迁入目录 C，用于测试安全护栏绝不删未迁移旧 NFO！）
    m2_dir = legacy_dir / "河北彩花" / "SONE-888"
    m2_dir.mkdir(parents=True)
    (m2_dir / "raw_SONE-888.mkv").write_bytes(b"v" * 2048)
    (m2_dir / "SONE-888.nfo").write_text(
        '<?xml version="1.0" encoding="utf-8"?><movie><num>SONE-888</num><title>未迁老片</title>'
        "<actor><name>河北彩花</name></actor></movie>",
        encoding="utf-8",
    )

    # 1) 预演平铺
    r_dry = client.post(
        "/api/v1/studio/vault/flatten-videos",
        json={
            "target_dir": str(legacy_dir),
            "dry_run": True,
            "rename_by_number": True,
            "clean_legacy_sidecars": True,
            "rebind_vault_strms": True,
        },
    )
    assert r_dry.status_code == 200, r_dry.text
    dry = r_dry.json()
    assert dry["total_videos"] == 2
    assert dry["moved_count"] == 2
    assert len(dry["skipped_unmigrated_dirs"]) == 1  # 保护 SONE-888 未迁目录

    # 2) 正式执行平铺 + 安全清理 + 自动重绑目录 C 的 .strm
    r_go = client.post(
        "/api/v1/studio/vault/flatten-videos",
        json={
            "target_dir": str(legacy_dir),
            "dry_run": False,
            "rename_by_number": True,
            "clean_legacy_sidecars": True,
            "rebind_vault_strms": True,
            "refresh_emby": False,
        },
    )
    assert r_go.status_code == 200, r_go.text
    go = r_go.json()
    assert go["moved_count"] == 2
    assert go["rebound_strms"] == 1
    assert len(go["skipped_unmigrated_dirs"]) == 1

    # 验证两个视频均按番号规范平铺到了目录 B 根部
    assert (legacy_dir / "IPX-555-C.mp4").is_file()
    assert (legacy_dir / "SONE-888.mkv").is_file()

    # 已迁移的 IPX-555 旧子目录与旁车已被清理干净；未迁移的 SONE-888 旧 NFO 被安全保留！
    assert not m1_dir.exists()
    assert (m2_dir / "SONE-888.nfo").is_file()

    # 验证目录 C 里的 IPX-555.strm 已自动更新指向平铺后的新路径 /emby_b/IPX-555-C.mp4
    vault_items = client.get("/api/v1/studio/vault/items").json()["items"]
    assert len(vault_items) == 1
    assert vault_items[0]["status"] == "linked"
    assert vault_items[0]["strm_target"] == "/emby_b/IPX-555-C.mp4"


def test_split_scrape_moves_flat_video_to_b_and_metadata_strm_to_c(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """验证 A→B(纯视频平铺规范改名)+C(元数据+.strm) 完整分离刮削核心路径。"""
    import asyncio

    from mdcx.core import scraper as scraper_mod

    dir_a = tmp_path / "dir_a_incoming"
    dir_b = tmp_path / "dir_b_videos"
    dir_c = tmp_path / "dir_c_vault"
    dir_a.mkdir()
    dir_b.mkdir()
    dir_c.mkdir()

    src_vid = dir_a / "hhd800.com@SSIS-321.mkv"
    src_vid.write_bytes(b"v" * 2048)
    src_sub = dir_a / "hhd800.com@SSIS-321.srt"
    src_sub.write_text("1\n00:00:01,000 --> 00:00:02,000\n中字测试\n", encoding="utf-8")

    orig_cfg = manager.config.model_copy(deep=True)
    monkeypatch.setattr(manager, "_path", tmp_path / "config.json")
    monkeypatch.setattr(manager, "data_folder", tmp_path)
    monkeypatch.setattr(manager, "write_mark_file", lambda _p: None)
    monkeypatch.setattr(scraper_mod, "SAFE_DIRS", [tmp_path])

    manager.config = Config(
        media_path=str(dir_a),
        media_paths=[str(dir_a)],
        success_output_folder=str(dir_b),
        failed_output_folder=str(tmp_path / "failed"),
        file_size=0.0,
        download_files=[],  # 单测跳过外网图片下载，专注验证 NFO + 字幕 + 视频分离落盘与 .strm
        vault=VaultConfig(
            vault_dir=str(dir_c),
            video_output_dir=str(dir_b),
            path_mappings=[VaultPathMapping(source_prefix=dir_b.as_posix(), target_prefix="/emby_b")],
            split_scrape_enabled=True,
            rename_flat_video=True,
        ),
    )

    class _FakeFileScraper:
        def __init__(self, config, provider):
            pass

        async def run(self, task_input, file_mode):
            res = CrawlersResult.empty()
            res.number = "SSIS-321"
            res.title = "分离刮削测试标题"
            res.originaltitle = "分离刮削测试标题"
            res.actors = ["三上悠亚"]
            res.all_actors = ["三上悠亚"]
            res.release = "2024-09-01"
            res.year = "2024"
            res.studio = "S1"
            res.series = "分离测试系列"
            res.mosaic = "有码"
            return res

    async def _noop(*args, **kwargs):
        return None

    async def _fake_vid_size(_p):
        return "1080P", "H264"

    monkeypatch.setattr(scraper_mod, "FileScraper", _FakeFileScraper)
    monkeypatch.setattr(scraper_mod, "translate_title_outline", _noop)
    monkeypatch.setattr(scraper_mod, "translate_actor", _noop)
    monkeypatch.setattr(scraper_mod, "get_video_size", _fake_vid_size)
    monkeypatch.setattr(scraper_mod, "save_success_list", _noop)

    class _DummyProvider:
        async def close(self):
            return None

    try:
        from mdcx.config.enums import DownloadableFile
        from mdcx.models.enums import FileMode
        from mdcx.models.flags import Flags

        manager.config.download_files = [DownloadableFile.NFO]
        Flags.reset()
        sc = scraper_mod.Scraper(_DummyProvider())  # type: ignore[arg-type]
        asyncio.run(sc._run(FileMode.Default, [src_vid]))

        # 1) 纯视频按番号规范重命名并平铺到了目录 B 根部（无任何子文件夹或 NFO）
        flat_vid = dir_b / "SSIS-321-C.mkv"
        assert flat_vid.is_file()
        assert not src_vid.exists()
        assert list(dir_b.rglob("*.nfo")) == []

        # 2) 全套 NFO + 外挂字幕 + .strm 全部落盘到了目录 C
        nfos_in_c = list(dir_c.rglob("*.nfo"))
        strms_in_c = list(dir_c.rglob("*.strm"))
        subs_in_c = list(dir_c.rglob("*.srt"))
        assert len(nfos_in_c) == 1
        assert len(strms_in_c) == 1
        assert len(subs_in_c) == 1
        assert strms_in_c[0].read_text(encoding="utf-8").strip() == "/emby_b/SSIS-321-C.mkv"
    finally:
        manager.config = orig_cfg


def test_unified_library_preview_merges_vault_and_legacy_with_pagination(vault_env):
    client, _tmp_path, vault_dir, raw_videos, legacy_dir = vault_env

    # 1) Directory C Vault: SSIS-001 (linked) + SSIS-002 (metadata_only)
    raw_vid = raw_videos / "SSIS-001.mp4"
    raw_vid.write_bytes(b"v" * 2048)

    v1 = vault_dir / "三上悠亚" / "SSIS-001"
    v1.mkdir(parents=True)
    (v1 / "SSIS-001.nfo").write_text(
        "<movie><num>SSIS-001</num><title>仓库已绑标题</title><actor><name>三上悠亚</name></actor><premiered>2024-06-01</premiered><set><name>S1系列</name></set></movie>",
        encoding="utf-8",
    )
    (v1 / "SSIS-001.strm").write_text("/emby_videos/SSIS-001.mp4\n", encoding="utf-8")
    (v1 / "poster.jpg").write_bytes(_FAKE_JPEG)

    v2 = vault_dir / "桥本有菜" / "SSIS-002"
    v2.mkdir(parents=True)
    (v2 / "SSIS-002.nfo").write_text(
        "<movie><num>SSIS-002</num><title>纯资料建档标题</title><actor><name>桥本有菜</name></actor><premiered>2024-07-01</premiered></movie>",
        encoding="utf-8",
    )

    # 2) Directory B Legacy: duplicate SSIS-001 (should be deduplicated in favor of Vault) + IPX-888 (legacy-only)
    l_dup = legacy_dir / "三上悠亚" / "SSIS-001"
    l_dup.mkdir(parents=True)
    (l_dup / "SSIS-001.nfo").write_text(
        "<movie><num>SSIS-001</num><title>旧库重复条目</title></movie>",
        encoding="utf-8",
    )
    l_only = legacy_dir / "桃乃木香奈" / "IPX-888"
    l_only.mkdir(parents=True)
    (l_only / "IPX-888.nfo").write_text(
        "<movie><num>IPX-888</num><title>传统整理库独有</title><actor><name>桃乃木香奈</name></actor><premiered>2024-05-01</premiered></movie>",
        encoding="utf-8",
    )
    (l_only / "poster.jpg").write_bytes(_FAKE_JPEG)

    vault_mod.invalidate_library_preview_cache()

    # Full unified listing with pagination limit=2
    r1 = client.get("/api/v1/studio/vault/library-preview", params={"limit": 2, "offset": 0})
    assert r1.status_code == 200
    d1 = r1.json()
    assert d1["total"] == 3
    assert d1["filtered_total"] == 3
    assert d1["vault_count"] == 2
    assert d1["legacy_count"] == 1
    assert d1["linked_count"] == 1
    assert d1["metadata_only_count"] == 1
    assert d1["has_more"] is True
    assert len(d1["items"]) == 2
    # SSIS-001 must come from Vault, not Legacy
    all_r = client.get("/api/v1/studio/vault/library-preview", params={"limit": 20})
    by_num = {it["number"]: it for it in all_r.json()["items"]}
    assert by_num["SSIS-001"]["source"] == "vault"
    assert by_num["SSIS-001"]["title"] == "仓库已绑标题"
    assert by_num["IPX-888"]["source"] == "legacy"
    assert by_num["IPX-888"]["library_status"] == "legacy"

    # Server-side status & search filtering
    r_legacy = client.get("/api/v1/studio/vault/library-preview", params={"status": "legacy"})
    assert [it["number"] for it in r_legacy.json()["items"]] == ["IPX-888"]

    r_q = client.get("/api/v1/studio/vault/library-preview", params={"q": "桥本"})
    assert [it["number"] for it in r_q.json()["items"]] == ["SSIS-002"]

    # Refresh bypasses TTL cache and picks up newly created legacy entry
    l_new = legacy_dir / "新演员" / "ABP-999"
    l_new.mkdir(parents=True)
    (l_new / "ABP-999.nfo").write_text("<movie><num>ABP-999</num><title>新入库</title></movie>", encoding="utf-8")
    r_refreshed = client.get("/api/v1/studio/vault/library-preview", params={"refresh": "true"})
    assert r_refreshed.json()["total"] == 4


