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
