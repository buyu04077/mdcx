from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from mdcx.config.enums import Website
from mdcx.config.manager import manager
from mdcx.models.types import CrawlerDebugInfo, CrawlerResponse, CrawlerResult
from mdcx.server.api.v1 import studio as studio_mod
from mdcx.server.config import API_KEY, API_KEY_HEADER
from server import create_app


@pytest.fixture()
def api_client(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("MDCX_DEV", "true")
    app = create_app()
    return TestClient(app, headers={API_KEY_HEADER: API_KEY})

# 最小有效 JPEG 字节流（包含 SOI + 12+ 字节长度）
_FAKE_JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"


class _FakeCrawler:
    def __init__(self, site: Website):
        self.site = site

    async def run(self, task_input):
        if self.site == Website.JAVDB:
            data = CrawlerResult(
                number=task_input.number,
                mosaic="有码",
                image_download=True,
                actors=["三上悠亚"],
                all_actors=["三上悠亚"],
                directors=[],
                extrafanart=["https://img.example.com/extra1.jpg"],
                originalplot="原版简介",
                originaltitle="原版标题",
                outline="JavDB 中文简介",
                poster="https://img.example.com/javdb-poster.jpg",
                publisher="S1",
                release="2024-05-01",
                runtime="120",
                score="4.8",
                series="精选系列",
                studio="S1",
                tags=["单体作品", "中文字幕"],
                thumb="https://img.example.com/javdb-thumb.jpg",
                title="JavDB 标题",
                trailer="",
                wanted="",
                year="2024",
                image_cut="",
                source="javdb",
                external_id="https://javdb.com/v/abc",
            )
            return CrawlerResponse(debug_info=CrawlerDebugInfo(), data=data)
        if self.site == Website.DMM:
            data = CrawlerResult(
                number=task_input.number,
                mosaic="有码",
                image_download=True,
                actors=["三上悠亜"],
                all_actors=["三上悠亜"],
                directors=[],
                extrafanart=["https://img.example.com/extra1.jpg", "https://img.example.com/dmm-extra2.jpg"],
                originalplot="DMM 官方日文简介",
                originaltitle="DMM 官方标题",
                outline="DMM 官方简介",
                poster="https://img.example.com/dmm-poster.jpg",
                publisher="S1 NO.1 STYLE",
                release="2024/05/01",
                runtime="120",
                score="",
                series="",
                studio="S1 NO.1 STYLE",
                tags=["ハイビジョン"],
                thumb="https://img.example.com/dmm-thumb.jpg",
                title="DMM 标题",
                trailer="",
                wanted="",
                year="",
                image_cut="",
                source="dmm",
                external_id="https://www.dmm.co.jp/digital/videoa/-/detail/=/cid=ssis00001/",
            )
            return CrawlerResponse(debug_info=CrawlerDebugInfo(), data=data)
        return CrawlerResponse(debug_info=CrawlerDebugInfo(error="未匹配到番号"), data=None)

    async def close(self):
        return None


class _FakeProvider:
    def __init__(self, config, client):
        self.closed = False

    async def get(self, site: Website):
        return _FakeCrawler(site)

    async def close(self):
        self.closed = True


def test_multi_source_search_aggregates_and_deduplicates_covers(api_client: TestClient, monkeypatch):
    monkeypatch.setattr(studio_mod, "CrawlerProvider", _FakeProvider)

    resp = api_client.post(
        "/api/v1/studio/search-sources",
        json={"number": "SSIS-001", "sites": ["javdb", "dmm", "mgstage"]},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["number"] == "SSIS-001"
    assert body["succeeded_count"] == 2
    by_site = {c["site"]: c for c in body["candidates"]}
    assert by_site["javdb"]["ok"] is True
    assert by_site["javdb"]["title"] == "JavDB 标题"
    assert by_site["dmm"]["ok"] is True
    assert by_site["dmm"]["release"] == "2024-05-01"
    assert by_site["dmm"]["year"] == "2024"
    assert by_site["mgstage"]["ok"] is False

    # 剧照 extra1.jpg 跨站重复应被去重
    cover_urls = [c["url"] for c in body["cover_candidates"]]
    assert cover_urls.count("https://img.example.com/extra1.jpg") == 1
    assert "https://img.example.com/dmm-poster.jpg" in cover_urls
    assert "https://img.example.com/javdb-thumb.jpg" in cover_urls


def test_image_proxy_blocks_ssrf_and_serves_valid_image(api_client: TestClient, monkeypatch):
    # SSRF 拦截测试：本机、内网、非法协议、带认证信息
    for bad_url, expected in [
        ("http://127.0.0.1:8000/secret.jpg", 403),
        ("http://192.168.1.10/cover.jpg", 403),
        ("http://localhost/cover.jpg", 403),
        ("http://nas.local/cover.jpg", 403),
        ("file:///etc/passwd", 400),
        ("https://user:pass@img.example.com/a.jpg", 400),
    ]:
        r = api_client.get("/api/v1/studio/image-proxy", params={"url": bad_url})
        assert r.status_code == expected, f"Expected {expected} for {bad_url}, got {r.status_code}"

    # 有效图片代理放行
    async def _fake_get_content(url, headers=None):
        if "not-image" in url:
            return b"<html>hello</html>", ""
        return _FAKE_JPEG, ""

    monkeypatch.setattr(manager.computed, "async_client", SimpleNamespace(get_content=_fake_get_content))

    bad_mime = api_client.get("/api/v1/studio/image-proxy", params={"url": "https://img.example.com/not-image.jpg"})
    assert bad_mime.status_code == 415

    ok_resp = api_client.get("/api/v1/studio/image-proxy", params={"url": "https://img.example.com/ok.jpg"})
    assert ok_resp.status_code == 200
    assert ok_resp.headers["content-type"] == "image/jpeg"
    assert ok_resp.content == _FAKE_JPEG


def test_apply_source_updates_nfo_and_replaces_covers(api_client: TestClient, tmp_path: Path, monkeypatch):
    movie_dir = tmp_path / "SSIS-001"
    movie_dir.mkdir()
    video = movie_dir / "SSIS-001.mp4"
    video.write_bytes(b"0" * 1024)
    nfo = movie_dir / "SSIS-001.nfo"
    nfo.write_text(
        '<?xml version="1.0" encoding="utf-8"?><movie><num>SSIS-001</num><title>旧标题</title><studio>旧片商</studio></movie>',
        encoding="utf-8",
    )
    # 预先放一个带前缀的旧海报，验证智能兼容双命名
    prefixed_poster = movie_dir / "SSIS-001-poster.jpg"
    prefixed_poster.write_bytes(b"old-poster")

    monkeypatch.setattr(studio_mod, "get_allowed_media_dirs", lambda: [tmp_path])
    monkeypatch.setattr("mdcx.server.api.v1.legacy.get_allowed_media_dirs", lambda: [tmp_path])

    async def _fake_get_content(url, headers=None):
        return _FAKE_JPEG, ""

    monkeypatch.setattr(manager.computed, "async_client", SimpleNamespace(get_content=_fake_get_content))

    emby_called = {"count": 0}

    async def _fake_refresh():
        emby_called["count"] += 1
        return True, "已通知 Emby 刷新"

    monkeypatch.setattr(studio_mod, "refresh_emby_library", _fake_refresh)
    old_emby_url, old_api_key = manager.config.emby_url, manager.config.api_key
    manager.config.emby_url = "http://127.0.0.1:8096"
    manager.config.api_key = "test-key"

    try:
        resp = api_client.post(
            "/api/v1/studio/apply-source",
            json={
                "video_path": str(video),
                "fields": {"title": "精选新标题", "actor": "三上悠亚"},
                "poster_url": "https://img.example.com/new-poster.jpg",
                "thumb_url": "https://img.example.com/new-thumb.jpg",
                "sync_fanart_from_thumb": True,
                "refresh_emby": True,
            },
        )
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["nfo_updated"] is True
        assert data["emby_refreshed"] is True
        assert emby_called["count"] == 1
        assert "SSIS-001-poster.jpg" in data["written_images"]
        assert "thumb.jpg" in data["written_images"]
        assert "fanart.jpg" in data["written_images"]

        # 验证 NFO 仅覆盖选中字段，未修改字段（studio=旧片商）被保留
        updated_xml = nfo.read_text(encoding="utf-8")
        assert "<title>精选新标题</title>" in updated_xml
        assert "<name>三上悠亚</name>" in updated_xml
        assert "<studio>旧片商</studio>" in updated_xml

        # 验证封面文件均已替换为新字节流
        assert prefixed_poster.read_bytes() == _FAKE_JPEG
        assert (movie_dir / "thumb.jpg").read_bytes() == _FAKE_JPEG
        assert (movie_dir / "fanart.jpg").read_bytes() == _FAKE_JPEG
    finally:
        manager.config.emby_url = old_emby_url
        manager.config.api_key = old_api_key
