import base64
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from parsel import Selector
from PIL import Image

from mdcx.config.enums import EmbyAction
from mdcx.tools import emby_actor_image as img_mod


def _make_jpeg(path: Path, size: tuple[int, int] = (360, 540), color=(180, 90, 90)) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", size, color).save(path, format="JPEG", quality=90)
    return path


def test_extract_graphis_match_exact_and_dvd_fallback():
    html = Selector(
        """
        <html><body>
          <div class="gp-model-box">
            <ul>
              <li><a href="#"><img src="https://data.graphis.ne.jp/free/model/1/prof.jpg" /></a></li>
              <li class="name-jp"><span>夢乃あいか（DVD）</span></li>
            </ul>
          </div>
          <div class="gp-model-box">
            <ul>
              <li><a href="#"><img src="//data.graphis.ne.jp/free/model/2/prof.jpg" /></a></li>
              <li class="name-jp"><span>夢乃あいか</span></li>
            </ul>
          </div>
          <div class="gp-model-box">
            <ul>
              <li><a href="#"><img src="/free/model/3/prof.jpg" /></a></li>
              <li class="name-jp"><span>三上 悠亜（DVD）</span></li>
            </ul>
          </div>
        </body></html>
        """
    )
    # 精确匹配优先于带 (DVD) 的首项，且规范化 // 协议头
    assert img_mod._extract_graphis_match(html, "夢乃あいか") == "https://data.graphis.ne.jp/free/model/2/prof.jpg"
    # 容错匹配带空格与 (DVD) 后缀，并规范化相对路径
    assert img_mod._extract_graphis_match(html, "三上悠亜") == "https://graphis.ne.jp/free/model/3/prof.jpg"
    assert img_mod._extract_graphis_match(html, "不存在演员") is None


def test_lookup_actor_pic_supports_aliases_spaces_and_png():
    mapping = {
        "夢乃あいか.jpg": "https://raw.githubusercontent.com/gfriends/gfriends/master/Content/a/yumeno.jpg",
        "三上悠亜.png": "https://raw.githubusercontent.com/gfriends/gfriends/master/Content/a/mikami.png",
        "Eva Elfie.jpg": "https://raw.githubusercontent.com/gfriends/gfriends/master/Content/a/eva.jpg",
    }
    assert img_mod._lookup_actor_pic(mapping, "梦乃爱华", "夢乃あいか", ["梦乃爱华"]).endswith("yumeno.jpg")
    assert img_mod._lookup_actor_pic(mapping, "鬼头桃菜", "鬼头桃菜", ["三上悠亜"]).endswith("mikami.png")
    assert img_mod._lookup_actor_pic(mapping, "夢乃 あいか", "夢乃 あいか", []).endswith("yumeno.jpg")
    assert img_mod._lookup_actor_pic(mapping, "Eva Elfie", "Eva Elfie", []).endswith("eva.jpg")


@pytest.mark.asyncio
async def test_upload_actor_photo_forces_no_proxy(tmp_path: Path):
    pic = _make_jpeg(tmp_path / "avatar.JPG")
    mock_client = MagicMock()
    mock_client.post_content = AsyncMock(return_value=(b"", ""))

    with patch.object(img_mod.manager, "computed", SimpleNamespace(async_client=mock_client)):
        ok, err = await img_mod._upload_actor_photo("http://192.168.1.10:8096/emby/Items/1/Images/Primary?api_key=k", pic)

    assert ok is True
    assert err == ""
    mock_client.post_content.assert_awaited_once()
    kwargs = mock_client.post_content.call_args.kwargs
    assert kwargs["use_proxy"] is False
    assert kwargs["headers"]["Content-Type"] == "image/jpeg"
    assert base64.b64decode(kwargs["data"]) == pic.read_bytes()

    # 缺失文件应安全返回 False 而不是抛异常
    ok2, err2 = await img_mod._upload_actor_photo("http://192.168.1.10:8096/emby/Items/1/Images/Primary", tmp_path / "missing.jpg")
    assert ok2 is False
    assert "不存在" in err2


@pytest.mark.asyncio
async def test_execute_uploads_both_primary_and_graphis_backdrop_without_proxy(tmp_path: Path):
    actor_dir = tmp_path / "actor"
    graphis_pic = _make_jpeg(actor_dir / "graphis" / "夢乃あいか-org-new.jpg", size=(360, 508))
    graphis_bg = _make_jpeg(actor_dir / "graphis" / "夢乃あいか-big-new.jpg", size=(1185, 835))

    mock_client = MagicMock()
    mock_client.post_content = AsyncMock(return_value=(b"", ""))
    mock_client.request = AsyncMock(return_value=(MagicMock(status_code=204), ""))

    fake_cfg = SimpleNamespace(
        server_type="emby",
        emby_url="http://192.168.1.10:8096",
        api_key="testkey",
        user_id="",
        emby_on=[
            EmbyAction.ACTOR_PHOTO_NET,
            EmbyAction.ACTOR_PHOTO_MISS,
            EmbyAction.GRAPHIS_FACE,
            EmbyAction.GRAPHIS_BACKDROP,
            EmbyAction.GRAPHIS_NEW,
        ],
    )
    actor_list = [
        {
            "Id": "101",
            "ServerId": "srv1",
            "Name": "梦乃爱华",
            "ImageTags": {},
            "BackdropImageTags": ["old-tag-1"],
        }
    ]

    with (
        patch.object(img_mod, "manager", SimpleNamespace(config=fake_cfg, computed=SimpleNamespace(async_client=mock_client))),
        patch.object(img_mod.resources, "u", side_effect=lambda rel: tmp_path / rel),
        patch.object(
            img_mod.resources,
            "get_actor_data",
            return_value={"has_name": True, "jp": "夢乃あいか", "keyword": ["梦乃爱华", "夢乃あいか"]},
        ),
        patch.object(
            img_mod,
            "_get_graphis_pic",
            new=AsyncMock(return_value=(graphis_pic, graphis_bg, "🍊 使用 graphis.ne.jp 高清头像与背景！")),
        ),
    ):
        await img_mod._update_emby_actor_photo_execute(actor_list, {})

    # 必须同时上传 Primary 和 Backdrop（修复旧版 if not r 写反导致漏传背景图的 Bug）
    assert mock_client.post_content.await_count == 2
    urls = [c.kwargs["url"] for c in mock_client.post_content.call_args_list]
    assert "/Images/Primary" in urls[0]
    assert "/Images/Backdrop" in urls[1]
    assert all(c.kwargs["use_proxy"] is False for c in mock_client.post_content.call_args_list)

    # 删除旧背景图也必须直连不走代理
    mock_client.request.assert_awaited_once()
    assert mock_client.request.call_args.args[0] == "DELETE"
    assert "/Images/Backdrop/0" in mock_client.request.call_args.args[1]
    assert mock_client.request.call_args.kwargs["use_proxy"] is False


@pytest.mark.asyncio
async def test_graphis_download_failure_falls_back_to_gfriends(tmp_path: Path):
    """Graphis 下载失败时不应返回不存在的 Path，应安全回退至 Gfriends。"""
    fake_cfg = SimpleNamespace(
        emby_on=[
            EmbyAction.ACTOR_PHOTO_NET,
            EmbyAction.GRAPHIS_FACE,
            EmbyAction.GRAPHIS_BACKDROP,
            EmbyAction.GRAPHIS_NEW,
        ],
    )
    sample_html = """
    <div class="gp-model-box"><ul>
      <li><a href="#"><img src="https://data.graphis.ne.jp/free/model/1/prof.jpg" /></a></li>
      <li class="name-jp"><span>夢乃あいか</span></li>
    </ul></div>
    """
    mock_client = MagicMock()
    mock_client.get_text = AsyncMock(return_value=(sample_html, ""))

    with (
        patch.object(img_mod, "manager", SimpleNamespace(config=fake_cfg, computed=SimpleNamespace(async_client=mock_client))),
        patch.object(img_mod.resources, "u", side_effect=lambda rel: tmp_path / rel),
        patch.object(img_mod, "download_file_with_filepath", new=AsyncMock(return_value=False)),
    ):
        pic_p, bg_p, logs = await img_mod._get_graphis_pic("夢乃あいか")

    assert pic_p is None
    assert bg_p is None
    assert "头像获取失败" in logs
    assert "背景获取失败" in logs


@pytest.mark.asyncio
async def test_gfriends_falls_back_to_local_cache_when_github_unreachable(tmp_path: Path):
    cache_file = tmp_path / "gfriends.json"
    cached = {"夢乃あいか.jpg": "https://raw.githubusercontent.com/gfriends/gfriends/master/Content/a/yumeno.jpg"}
    cache_file.write_text(json.dumps(cached, ensure_ascii=False), encoding="utf-8")

    fake_cfg = SimpleNamespace(
        emby_on=[EmbyAction.ACTOR_PHOTO_NET],
        gfriends_github="https://github.com/gfriends/gfriends/",
    )
    mock_client = MagicMock()
    mock_client.get_json = AsyncMock(return_value=(None, "timeout"))
    mock_client.get_text = AsyncMock(return_value=(None, "timeout"))
    mock_client.get_content = AsyncMock(return_value=(None, "timeout"))

    with (
        patch.object(img_mod, "manager", SimpleNamespace(config=fake_cfg, computed=SimpleNamespace(async_client=mock_client))),
        patch.object(img_mod.resources, "u", side_effect=lambda rel: tmp_path / rel),
    ):
        result = await img_mod._get_gfriends_actor_data()

    assert result == cached


@pytest.mark.asyncio
async def test_test_emby_connection_and_refresh():
    info_resp = MagicMock(status_code=200)
    info_resp.json.return_value = {"ServerName": "HomeNAS-Emby", "Version": "4.8.10.0"}

    persons_resp = MagicMock(status_code=200)
    persons_resp.json.return_value = {
        "Items": [
            {"Id": "1", "Name": "演员A", "ImageTags": {"Primary": "abc"}},
            {"Id": "2", "Name": "演员B", "ImageTags": {}},
            {"Id": "3", "Name": "演员C"},
        ]
    }
    refresh_resp = MagicMock(status_code=204)

    mock_httpx_client = AsyncMock()
    mock_httpx_client.__aenter__.return_value = mock_httpx_client
    mock_httpx_client.get = AsyncMock(side_effect=[info_resp, persons_resp])
    mock_httpx_client.post = AsyncMock(return_value=refresh_resp)

    with patch.object(img_mod.httpx, "AsyncClient", return_value=mock_httpx_client):
        res = await img_mod.test_emby_connection(
            server_type="emby",
            emby_url="http://192.168.1.10:8096/",
            api_key="my-key",
        )
        ok_refresh, msg_refresh = await img_mod.refresh_emby_library(
            server_type="emby",
            emby_url="http://192.168.1.10:8096/",
            api_key="my-key",
        )

    assert res["ok"] is True
    assert res["server_name"] == "HomeNAS-Emby"
    assert res["version"] == "4.8.10.0"
    assert res["total_actors"] == 3
    assert res["missing_photo_actors"] == 2
    assert ok_refresh is True
    assert "刷新媒体库" in msg_refresh

    # 验证 /Persons 请求包含 PersonTypes=Actor 过滤导演/男优噪音
    persons_url, _ = img_mod._extract_emby_actor_list_url("emby", "http://192.168.1.10:8096", "my-key")
    assert "PersonTypes=Actor" in persons_url


def test_legacy_actors_mode_mapping():
    import os

    os.environ["MDCX_DEV"] = "true"
    from fastapi.testclient import TestClient

    from server import app

    called_modes: list[int] = []

    def fake_show(m: int):
        called_modes.append(m)

        async def _noop():
            return None

        return _noop()

    def fake_submit(coro):
        coro.close()

    with (
        patch("mdcx.server.api.v1.legacy.show_emby_actor_list", new=fake_show),
        patch("mdcx.server.api.v1.legacy.executor.submit", new=fake_submit),
        patch(
            "mdcx.server.api.v1.legacy.test_emby_connection",
            new=AsyncMock(return_value={"ok": True, "server_name": "Emby", "total_actors": 10, "missing_photo_actors": 3, "message": "ok"}),
        ),
        patch(
            "mdcx.server.api.v1.legacy.refresh_emby_library",
            new=AsyncMock(return_value=(True, "已通知 Emby 开始后台扫描刷新媒体库")),
        ),
    ):
        client = TestClient(app)
        headers = {"X-API-KEY": "test"}
        assert client.get("/api/v1/legacy/actors?mode=0", headers=headers).status_code == 200
        assert client.get("/api/v1/legacy/actors?mode=1", headers=headers).status_code == 200
        assert client.get("/api/v1/legacy/actors?mode=2", headers=headers).status_code == 200

        r_test = client.post("/api/v1/legacy/emby/test", headers=headers, json={"emby_url": "http://192.168.1.10:8096", "api_key": "abc"})
        assert r_test.status_code == 200
        assert r_test.json()["ok"] is True
        assert r_test.json()["missing_photo_actors"] == 3

        r_ref = client.post("/api/v1/legacy/emby/refresh", headers=headers, json={})
        assert r_ref.status_code == 200
        assert r_ref.json()["ok"] is True

    assert called_modes == [0, 6, 8]
