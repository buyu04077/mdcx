from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from mdcx.config.manager import manager
from mdcx.config.models import Config
from mdcx.server.api.v1 import studio as studio_mod
from mdcx.server.config import API_KEY, API_KEY_HEADER
from server import create_app


@pytest.fixture()
def radar_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("MDCX_DEV", "true")
    lib_dir = tmp_path / "JAV_output"
    m1 = lib_dir / "三上悠亚" / "SSIS-001"
    m2 = lib_dir / "三上悠亚" / "259LUXU-1111"
    m1.mkdir(parents=True)
    m2.mkdir(parents=True)

    (m1 / "SSIS-001.mp4").write_bytes(b"0" * 128)
    (m1 / "SSIS-001.nfo").write_text(
        '<?xml version="1.0" encoding="utf-8"?><movie><num>SSIS-001</num><title>作品1</title>'
        "<actor><name>三上悠亚</name></actor></movie>",
        encoding="utf-8",
    )
    (m2 / "259LUXU-1111.mp4").write_bytes(b"0" * 128)
    (m2 / "259LUXU-1111.nfo").write_text(
        '<?xml version="1.0" encoding="utf-8"?><movie><num>259LUXU-1111</num><title>作品2</title>'
        "<actor><name>三上悠亚</name></actor><actor><name>桥本有菜</name></actor></movie>",
        encoding="utf-8",
    )

    orig_cfg = manager.config.model_copy(deep=True)
    monkeypatch.setattr(manager, "_path", tmp_path / "config.json")
    monkeypatch.setattr(manager, "data_folder", tmp_path)
    monkeypatch.setattr(manager, "write_mark_file", lambda _p: None)
    manager.config = Config(
        media_path=str(lib_dir),
        media_paths=[str(lib_dir)],
        success_output_folder=str(lib_dir),
        local_library=[str(lib_dir)],
        api_key="",
    )

    app = create_app()
    client = TestClient(app, headers={API_KEY_HEADER: API_KEY})
    try:
        yield client, lib_dir
    finally:
        manager.config = orig_cfg


def test_actor_radar_lists_merged_emby_and_local_actors(radar_env, monkeypatch: pytest.MonkeyPatch):
    client, _ = radar_env

    # 1) 未配置 Emby 时，回退本地 NFO 统计
    resp_local = client.get("/api/v1/studio/actor-radar/actors")
    assert resp_local.status_code == 200
    body_local = resp_local.json()
    assert body_local["emby_connected"] is False
    assert body_local["scanned_local_movies"] == 2
    by_name = {a["name"]: a for a in body_local["actors"]}
    assert by_name["三上悠亚"]["owned_count"] == 2
    assert "SSIS-001" in by_name["三上悠亚"]["sample_numbers"]
    assert "LUXU-1111" in by_name["三上悠亚"]["sample_numbers"]
    assert by_name["桥本有菜"]["owned_count"] == 1

    # 2) 配置并联动 Emby 时，合并头像状态与本地收藏数
    async def _fake_emby():
        return (
            True,
            "已联动 Emby（2 位演员）",
            [
                {"Name": "三上悠亚", "Id": "emby-101", "ImageTags": {"Primary": "abc"}},
                {"Name": "河北彩花", "Id": "emby-102", "ImageTags": {}},
            ],
        )

    monkeypatch.setattr(studio_mod, "_fetch_emby_actors_direct", _fake_emby)
    resp_emby = client.get("/api/v1/studio/actor-radar/actors")
    assert resp_emby.status_code == 200
    body_emby = resp_emby.json()
    assert body_emby["emby_connected"] is True
    merged = {a["name"]: a for a in body_emby["actors"]}
    assert merged["三上悠亚"]["source"] == "both"
    assert merged["三上悠亚"]["has_photo"] is True
    assert merged["三上悠亚"]["emby_id"] == "emby-101"
    assert merged["三上悠亚"]["owned_count"] == 2
    assert merged["河北彩花"]["source"] == "emby"
    assert merged["河北彩花"]["has_photo"] is False
    assert merged["河北彩花"]["owned_count"] == 0


def test_actor_missing_radar_parses_javdb_and_computes_missing(radar_env, monkeypatch: pytest.MonkeyPatch):
    client, _ = radar_env

    search_html = """
    <html><body>
      <div id="actors"><a href="/actors/test-mikami">三上悠亚</a></div>
    </body></html>
    """
    page1_html = """
    <html><body>
      <a class="box" href="/v/001">
        <div class="video-title"><strong>SSIS-001</strong> 已收藏作品一</div>
        <div class="meta">2024-05-01</div>
        <div class="tags has-addons"><span class="tag is-success">磁力</span></div>
      </a>
      <a class="box" href="/v/002">
        <div class="video-title"><strong>LUXU-1111</strong> 前缀去重已收作品</div>
        <div class="meta">04/12/2024</div>
      </a>
      <a class="box" href="/v/003">
        <div class="video-title"><strong>SSIS-999</strong> 尚未收藏的中字新作</div>
        <div class="meta">2024-06-15</div>
        <div class="tags has-addons">
          <span class="tag is-success">磁力</span>
          <span class="tag is-warning">中字</span>
        </div>
      </a>
    </body></html>
    """

    async def _fake_get_text(url: str, cookies=None):
        if "/search?" in url:
            return search_html, ""
        if "/actors/test-mikami" in url:
            return page1_html, ""
        return "", "not found"

    monkeypatch.setattr(manager.computed, "async_client", SimpleNamespace(get_text=_fake_get_text))
    # 强制测试动态搜索 JavDB 演员入口回退分支
    monkeypatch.setattr(
        studio_mod.resources,
        "get_actor_data",
        lambda name: {"zh_cn": name, "href": "", "has_name": False},
    )

    resp = client.post(
        "/api/v1/studio/actor-radar/missing",
        json={"actor_name": "三上悠亚", "max_pages": 3},
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["javdb_url"] == "https://javdb.com/actors/test-mikami"
    assert data["total_known"] == 3
    assert data["owned_count"] == 2
    assert data["missing_count"] == 1
    assert data["pages_fetched"] == 1
    assert data["truncated"] is False

    missing = data["missing_items"][0]
    assert missing["number"] == "SSIS-999"
    assert missing["release"] == "2024-06-15"
    assert missing["has_sub"] is True
    assert missing["has_magnet"] is True
    assert missing["owned"] is False

    owned_nums = {x["number"] for x in data["owned_items"]}
    assert owned_nums == {"SSIS-001", "LUXU-1111"}
