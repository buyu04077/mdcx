from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from mdcx.config.manager import manager
from mdcx.config.models import Config
from mdcx.models.flags import Flags


@pytest.fixture()
def preview_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("MDCX_DEV", "true")
    from mdcx.server.config import API_KEY, API_KEY_HEADER
    from server import create_app

    media_dir = tmp_path / "incoming"
    succ_dir = tmp_path / "JAV_output"
    media_dir.mkdir(parents=True)
    succ_dir.mkdir(parents=True)

    orig_cfg = manager.config.model_copy(deep=True)
    orig_path = manager.path
    monkeypatch.setattr(manager, "_path", tmp_path / "config.json")
    monkeypatch.setattr(manager, "data_folder", tmp_path)
    monkeypatch.setattr(manager, "file", "config.json")
    monkeypatch.setattr(manager, "write_mark_file", lambda _p: None)
    manager.config = Config(
        media_path=str(media_dir),
        media_paths=[str(media_dir)],
        success_output_folder=str(succ_dir),
        file_size=1.0,
    )
    manager.save()

    app = create_app()
    client = TestClient(app)
    headers = {API_KEY_HEADER: API_KEY}
    try:
        yield client, headers, media_dir, succ_dir
    finally:
        manager._path = orig_path
        manager.data_folder = orig_path.parent
        manager.file = orig_path.name
        manager.config = orig_cfg


def test_preview_scrape_detects_duplicates_and_small_files_without_modifying_disk(preview_client):
    """只读预检：识别番号、中字/无码标记、媒体库重复、批次重复与过小样片，且绝不删除或移动任何文件。"""
    client, headers, media_dir, succ_dir = preview_client

    # 库内已存在 SSIS-001
    existing = succ_dir / "三上悠亜" / "SSIS-001" / "SSIS-001.mp4"
    existing.parent.mkdir(parents=True)
    existing.write_bytes(b"x" * (2 * 1024 * 1024))

    # 待刮目录放 4 个文件：1 个正常、1 个库内重复、1 个过小样片、1 个无码中字
    f_ok = media_dir / "IPX-888-C.mp4"
    f_ok.write_bytes(b"1" * (2 * 1024 * 1024))

    f_dup = media_dir / "SSIS-001-4K.mkv"
    f_dup.write_bytes(b"2" * (2 * 1024 * 1024))

    f_small = media_dir / "promo_ad.mp4"
    f_small.write_bytes(b"3" * (200 * 1024))

    f_uc = media_dir / "ABW-123-UC.mp4"
    f_uc.write_bytes(b"4" * (2 * 1024 * 1024))

    resp = client.post("/api/v1/studio/preview-scrape", headers=headers)
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["total_found"] == 4
    assert data["duplicate_in_library"] == 1
    assert data["too_small_count"] == 1

    by_name = {item["name"]: item for item in data["items"]}
    assert by_name["IPX-888-C.mp4"]["number"] == "IPX-888"
    assert by_name["IPX-888-C.mp4"]["has_sub"] is True
    assert by_name["IPX-888-C.mp4"]["selected"] is True

    assert by_name["SSIS-001-4K.mkv"]["duplicate_in_library"] is True
    assert by_name["SSIS-001-4K.mkv"]["resolution_hint"] == "4K"
    assert by_name["SSIS-001-4K.mkv"]["selected"] is False

    assert by_name["promo_ad.mp4"]["too_small"] is True
    assert by_name["promo_ad.mp4"]["selected"] is False
    assert f_small.exists()  # 预检绝不删除文件

    assert by_name["ABW-123-UC.mp4"]["mosaic_hint"] == "无码破解"


def test_execute_preview_injects_manual_number_override(preview_client):
    """人工在预检台修改番号后，execute-preview 必须通过 FileMode.Again 精准下发修正后的番号。"""
    client, headers, media_dir, _ = preview_client

    f1 = media_dir / "weird_name_001.mp4"
    f1.write_bytes(b"1" * (2 * 1024 * 1024))

    with (
        patch("mdcx.server.api.v1.studio.again_search") as mock_again,
        patch("mdcx.server.api.v1.studio.start_new_scrape") as mock_start,
    ):
        resp = client.post(
            "/api/v1/studio/execute-preview",
            headers=headers,
            json={
                "items": [
                    {
                        "path": str(f1),
                        "number": "SSIS-999",
                        "original_number": "WEIRD-001",
                    }
                ]
            },
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["mode"] == "again"
        assert mock_again.call_count == 1
        assert mock_start.call_count == 0
        assert Flags.again_dic[f1] == ("SSIS-999", "", "")
        Flags.again_dic.clear()


def test_library_audit_detects_duplicates_missing_and_orphans_and_deletes_safely(preview_client):
    """媒体库体检：识别同番号 4K+中字 vs 1080P 洗版推荐、缺 NFO/缺海报、空目录与孤儿文件，并安全清理旧版与伴随文件。"""
    client, headers, _, succ_dir = preview_client

    # 1. 同番号 SSIS-001 两份副本：A=1080P(2MB) 无字幕，B=4K(4MB) 中字 + NFO + 海报
    dir_old = succ_dir / "old" / "SSIS-001"
    dir_old.mkdir(parents=True)
    old_vid = dir_old / "SSIS-001-1080P.mp4"
    old_vid.write_bytes(b"a" * (2 * 1024 * 1024))
    old_nfo = dir_old / "SSIS-001-1080P.nfo"
    old_nfo.write_text("<movie><title>Old</title><actor><name>A</name></actor></movie>", encoding="utf-8")

    dir_new = succ_dir / "三上悠亜" / "SSIS-001"
    dir_new.mkdir(parents=True)
    new_vid = dir_new / "SSIS-001-4K-C.mkv"
    new_vid.write_bytes(b"b" * (4 * 1024 * 1024))
    (dir_new / "SSIS-001-4K-C.nfo").write_text(
        "<movie><title>New</title><actor><name>三上悠亜</name></actor></movie>", encoding="utf-8"
    )
    (dir_new / "poster.jpg").write_bytes(b"jpg")

    # 2. 缺 NFO 与海报的影片
    dir_miss = succ_dir / "miss" / "IPX-777"
    dir_miss.mkdir(parents=True)
    (dir_miss / "IPX-777.mp4").write_bytes(b"c" * (2 * 1024 * 1024))

    # 3. 孤儿 NFO 目录 + 空目录
    dir_orphan = succ_dir / "orphan_dir"
    dir_orphan.mkdir(parents=True)
    orphan_nfo = dir_orphan / "GONE-001.nfo"
    orphan_nfo.write_text("<movie/>", encoding="utf-8")

    dir_empty = succ_dir / "empty_dir"
    dir_empty.mkdir(parents=True)

    r_audit = client.post("/api/v1/studio/library-audit", headers=headers, json={})
    assert r_audit.status_code == 200, r_audit.text
    rep = r_audit.json()
    assert rep["total_videos"] == 3
    assert len(rep["duplicate_groups"]) == 1

    grp = rep["duplicate_groups"][0]
    assert grp["number"] == "SSIS-001"
    assert grp["copies"][0]["name"] == "SSIS-001-4K-C.mkv"
    assert grp["copies"][0]["recommended_keep"] is True
    assert grp["copies"][1]["name"] == "SSIS-001-1080P.mp4"
    assert grp["copies"][1]["recommended_keep"] is False

    miss_nums = {m["number"]: m["issues"] for m in rep["missing_items"]}
    assert "IPX-777" in miss_nums
    assert "缺少 NFO" in miss_nums["IPX-777"]
    assert "缺少海报封面" in miss_nums["IPX-777"]

    orphan_names = {o["name"]: o["kind"] for o in rep["orphan_items"]}
    assert orphan_names["empty_dir"] == "empty_dir"
    assert orphan_names["GONE-001.nfo"] == "orphan_file"

    # 执行人工确认删除旧版（连带清理旧 NFO 和变空父目录）
    r_del = client.post(
        "/api/v1/studio/library-delete",
        headers=headers,
        json={"paths": [old_vid.as_posix(), dir_empty.as_posix()], "delete_sidecars": True},
    )
    assert r_del.status_code == 200, r_del.text
    assert r_del.json()["deleted"] == 2
    assert not old_vid.exists()
    assert not old_nfo.exists()
    assert not dir_old.exists()
    assert not dir_empty.exists()
    assert new_vid.exists()  # 推荐保留的新版完好无损


def test_preview_batch_duplicate_auto_picks_best_copy_and_preserves_multipart(preview_client):
    """同批重复默认仅勾选画质/体积最优的 1 份，其余自动取消勾选；但 -cd1/-cd2 多盘分集不误判为重复。"""
    client, headers, media_dir, _ = preview_client

    # 同批重复组 1：MIDE-666.mp4 (2MB) vs MIDE-666_1.mp4 (2MB) -> MIDE-666.mp4 胜出（无 _1 后缀）
    (media_dir / "MIDE-666.mp4").write_bytes(b"1" * (2 * 1024 * 1024))
    (media_dir / "MIDE-666_1.mp4").write_bytes(b"2" * (2 * 1024 * 1024))

    # 同批重复组 2：SONE-100.mp4 (2MB) vs SONE-100-4K-C.mkv (3MB) -> 4K 中字胜出
    (media_dir / "SONE-100.mp4").write_bytes(b"3" * (2 * 1024 * 1024))
    (media_dir / "SONE-100-4K-C.mkv").write_bytes(b"4" * (3 * 1024 * 1024))

    # 多盘分集：MIDV-433-cd1.mp4 与 MIDV-433-cd2.mp4 -> 两者均保留勾选且不标同批重复
    (media_dir / "MIDV-433-cd1.mp4").write_bytes(b"5" * (2 * 1024 * 1024))
    (media_dir / "MIDV-433-cd2.mp4").write_bytes(b"6" * (2 * 1024 * 1024))

    resp = client.post("/api/v1/studio/preview-scrape", headers=headers)
    assert resp.status_code == 200, resp.text
    by_name = {it["name"]: it for it in resp.json()["items"]}

    assert by_name["MIDE-666.mp4"]["duplicate_in_batch"] is True
    assert by_name["MIDE-666.mp4"]["recommended_in_batch"] is True
    assert by_name["MIDE-666.mp4"]["selected"] is True

    assert by_name["MIDE-666_1.mp4"]["duplicate_in_batch"] is True
    assert by_name["MIDE-666_1.mp4"]["recommended_in_batch"] is False
    assert by_name["MIDE-666_1.mp4"]["selected"] is False

    assert by_name["SONE-100-4K-C.mkv"]["recommended_in_batch"] is True
    assert by_name["SONE-100-4K-C.mkv"]["selected"] is True
    assert by_name["SONE-100.mp4"]["recommended_in_batch"] is False
    assert by_name["SONE-100.mp4"]["selected"] is False

    assert by_name["MIDV-433-cd1.mp4"]["duplicate_in_batch"] is False
    assert by_name["MIDV-433-cd1.mp4"]["selected"] is True
    assert by_name["MIDV-433-cd2.mp4"]["duplicate_in_batch"] is False
    assert by_name["MIDV-433-cd2.mp4"]["selected"] is True


@pytest.mark.asyncio
async def test_drain_local_source_dir_protects_unchecked_large_videos_while_cleaning_ads(tmp_path: Path):
    """开启 protect_large_videos 时，源目录清理保护预演未勾选大视频与失败视频，但照常清理广告小视频、杂文件与空子目录。"""
    from mdcx.base.file import drain_local_source_dir

    src_dir = tmp_path / "dir_a"
    succ_dir = tmp_path / "dir_b"
    sub_junk = src_dir / "nested_pack"
    sub_junk.mkdir(parents=True)
    succ_dir.mkdir(parents=True)

    failed_vid = src_dir / "FAIL-001.mp4"
    failed_vid.write_bytes(b"f" * (2 * 1024 * 1024))

    unchecked_dup_vid = src_dir / "MIDE-666_1.mp4"
    unchecked_dup_vid.write_bytes(b"u" * (2 * 1024 * 1024))

    small_ad = sub_junk / "ad_promo.mp4"
    small_ad.write_bytes(b"a" * (200 * 1024))  # 200 KB < 1 MB

    junk_txt = sub_junk / "read_me.txt"
    junk_txt.write_text("spam", encoding="utf-8")

    kept, deleted = await drain_local_source_dir(
        src_dir,
        succ_dir,
        preserved_files={failed_vid},
        protect_large_videos=True,
        video_exts={".mp4", ".mkv"},
        min_video_bytes=1 * 1024 * 1024,
    )
    assert kept == 2
    assert deleted == 2
    assert failed_vid.is_file()
    assert unchecked_dup_vid.is_file()  # 取消勾选的大视频完好无损
    assert not small_ad.exists()  # 广告小视频已自动清理
    assert not junk_txt.exists()  # 文本杂文件已清理
    assert not sub_junk.exists()  # 变空的嵌套子目录已清理

