from __future__ import annotations

import base64
import io
import os
import shutil
import threading
import urllib.parse
from datetime import timezone
from email.utils import format_datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from mdcx.config.enums import DownloadableFile, DrainLeftoverAction, NoEscape
from mdcx.config.manager import manager
from mdcx.core.scraper import Scraper
from mdcx.models.enums import FileMode
from mdcx.models.flags import Flags
from mdcx.models.types import CrawlersResult
from mdcx.storage import (
    WebDavClient,
    WebDavRegistry,
    WebDavUri,
    format_webdav_uri,
    is_webdav_uri,
    normalize_webdav_uri,
    parse_webdav_uri,
)
from mdcx.storage.uri import normalize_posix_path


class LocalWebDavServer:
    """轻量 RFC 4918 本地 WebDAV 测试服务器（支持 Basic Auth、PROPFIND、MKCOL、GET/Range、PUT、MOVE、COPY、DELETE）。"""

    def __init__(self, root_dir: Path, username: str = "nasuser", password: str = "naspass", prefix: str = "/dav"):
        self.root_dir = root_dir.resolve()
        self.username = username
        self.password = password
        self.prefix = prefix.rstrip("/")
        self.request_log: list[tuple[str, str]] = []
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self.base_url = ""

    def __enter__(self) -> LocalWebDavServer:
        parent = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format, *args):
                return

            def _check_auth(self) -> bool:
                expected = "Basic " + base64.b64encode(f"{parent.username}:{parent.password}".encode()).decode()
                if self.headers.get("Authorization") != expected:
                    self.send_response(401)
                    self.send_header("WWW-Authenticate", 'Basic realm="TestNAS"')
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return False
                return True

            def _resolve_fs_path(self, raw_url_path: str) -> tuple[str, Path] | None:
                decoded = urllib.parse.unquote(urllib.parse.urlsplit(raw_url_path).path)
                if parent.prefix:
                    if decoded == parent.prefix or decoded == parent.prefix + "/":
                        rel = "/"
                    elif decoded.startswith(parent.prefix + "/"):
                        rel = decoded[len(parent.prefix) :]
                    else:
                        return None
                else:
                    rel = decoded
                norm = normalize_posix_path(rel).as_posix()
                fs_path = (parent.root_dir / norm.lstrip("/")).resolve()
                if not str(fs_path).startswith(str(parent.root_dir)):
                    return None
                return norm, fs_path

            def _send_empty(self, code: int, extra_headers: dict[str, str] | None = None):
                self.send_response(code)
                for k, v in (extra_headers or {}).items():
                    self.send_header(k, v)
                self.send_header("Content-Length", "0")
                self.end_headers()

            def _prop_xml(self, rel_posix: str, fs_path: Path) -> str:
                href_path = parent.prefix + ("" if rel_posix == "/" else rel_posix)
                encoded = "/".join(urllib.parse.quote(seg, safe="") for seg in href_path.split("/"))
                if fs_path.is_dir() and not encoded.endswith("/"):
                    encoded += "/"
                st = fs_path.stat()
                from datetime import datetime

                mtime = format_datetime(datetime.fromtimestamp(st.st_mtime, tz=timezone.utc), usegmt=True)
                if fs_path.is_dir():
                    rtype = "<D:resourcetype><D:collection/></D:resourcetype>"
                    clen = ""
                else:
                    rtype = "<D:resourcetype/>"
                    clen = f"<D:getcontentlength>{st.st_size}</D:getcontentlength>"
                return (
                    f"<D:response>"
                    f"<D:href>{encoded}</D:href>"
                    f"<D:propstat><D:prop>{rtype}{clen}<D:getlastmodified>{mtime}</D:getlastmodified></D:prop>"
                    f"<D:status>HTTP/1.1 200 OK</D:status></D:propstat>"
                    f"</D:response>"
                )

            def do_OPTIONS(self):
                if not self._check_auth():
                    return
                parent.request_log.append(("OPTIONS", self.path))
                self._send_empty(200, {"DAV": "1, 2", "Allow": "OPTIONS, PROPFIND, MKCOL, GET, PUT, MOVE, COPY, DELETE"})

            def do_PROPFIND(self):
                if not self._check_auth():
                    return
                # consume optional body
                clen = int(self.headers.get("Content-Length", "0") or 0)
                if clen > 0:
                    self.rfile.read(clen)
                parent.request_log.append(("PROPFIND", self.path))
                resolved = self._resolve_fs_path(self.path)
                if resolved is None:
                    self._send_empty(404)
                    return
                rel, fs_path = resolved
                if not fs_path.exists():
                    self._send_empty(404)
                    return

                depth = self.headers.get("Depth", "1")
                chunks = [self._prop_xml(rel, fs_path)]
                if depth != "0" and fs_path.is_dir():
                    for child in sorted(fs_path.iterdir(), key=lambda p: p.name.lower()):
                        child_rel = f"/{child.name}" if rel == "/" else f"{rel}/{child.name}"
                        chunks.append(self._prop_xml(child_rel, child))
                body = (
                    '<?xml version="1.0" encoding="utf-8"?>'
                    '<D:multistatus xmlns:D="DAV:">'
                    + "".join(chunks)
                    + "</D:multistatus>"
                ).encode("utf-8")
                self.send_response(207)
                self.send_header("Server", "TestNAS-WebDAV/1.0")
                self.send_header("DAV", "1, 2")
                self.send_header("Content-Type", "application/xml; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_MKCOL(self):
                if not self._check_auth():
                    return
                parent.request_log.append(("MKCOL", self.path))
                resolved = self._resolve_fs_path(self.path)
                if resolved is None:
                    self._send_empty(403)
                    return
                _, fs_path = resolved
                if fs_path.exists():
                    self._send_empty(405)
                    return
                if not fs_path.parent.exists():
                    self._send_empty(409)
                    return
                fs_path.mkdir()
                self._send_empty(201)

            def do_GET(self):
                if not self._check_auth():
                    return
                parent.request_log.append(("GET", self.path))
                resolved = self._resolve_fs_path(self.path)
                if resolved is None:
                    self._send_empty(404)
                    return
                _, fs_path = resolved
                if not fs_path.is_file():
                    self._send_empty(404)
                    return
                data = fs_path.read_bytes()
                self.send_response(200)
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Accept-Ranges", "bytes")
                self.end_headers()
                self.wfile.write(data)

            def do_PUT(self):
                if not self._check_auth():
                    return
                clen = int(self.headers.get("Content-Length", "0") or 0)
                data = self.rfile.read(clen) if clen > 0 else b""
                parent.request_log.append(("PUT", self.path))
                resolved = self._resolve_fs_path(self.path)
                if resolved is None:
                    self._send_empty(403)
                    return
                _, fs_path = resolved
                if not fs_path.parent.exists():
                    self._send_empty(409)
                    return
                existed = fs_path.exists()
                fs_path.write_bytes(data)
                self._send_empty(204 if existed else 201)

            def do_MOVE(self):
                if not self._check_auth():
                    return
                parent.request_log.append(("MOVE", self.path))
                src = self._resolve_fs_path(self.path)
                dst_header = self.headers.get("Destination", "")
                dst = self._resolve_fs_path(dst_header) if dst_header else None
                if src is None or dst is None or not src[1].exists():
                    self._send_empty(404)
                    return
                overwrite = self.headers.get("Overwrite", "T").upper() != "F"
                dst_path = dst[1]
                if not dst_path.parent.exists():
                    self._send_empty(409)
                    return
                if dst_path.exists():
                    if not overwrite:
                        self._send_empty(412)
                        return
                    if dst_path.is_dir():
                        shutil.rmtree(dst_path)
                    else:
                        dst_path.unlink()
                shutil.move(str(src[1]), str(dst_path))
                self._send_empty(201)

            def do_COPY(self):
                if not self._check_auth():
                    return
                parent.request_log.append(("COPY", self.path))
                src = self._resolve_fs_path(self.path)
                dst_header = self.headers.get("Destination", "")
                dst = self._resolve_fs_path(dst_header) if dst_header else None
                if src is None or dst is None or not src[1].exists():
                    self._send_empty(404)
                    return
                dst_path = dst[1]
                if src[1].is_dir():
                    shutil.copytree(src[1], dst_path, dirs_exist_ok=True)
                else:
                    shutil.copy2(src[1], dst_path)
                self._send_empty(201)

            def do_DELETE(self):
                if not self._check_auth():
                    return
                parent.request_log.append(("DELETE", self.path))
                resolved = self._resolve_fs_path(self.path)
                if resolved is None or not resolved[1].exists():
                    self._send_empty(404)
                    return
                fs_path = resolved[1]
                if fs_path.is_dir():
                    shutil.rmtree(fs_path)
                else:
                    fs_path.unlink()
                self._send_empty(204)

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        port = self._server.server_address[1]
        self.base_url = f"http://127.0.0.1:{port}{self.prefix}"
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return self

    def __exit__(self, *args):
        if self._server:
            self._server.shutdown()
            self._server.server_close()


def test_webdav_uri_normalization():
    assert is_webdav_uri("webdav://nas1/Movies/ABC-123.mp4")
    assert is_webdav_uri(r"webdav:\nas1\Movies\ABC-123.mp4")
    assert not is_webdav_uri("D:\\Videos\\ABC-123.mp4")

    uri = normalize_webdav_uri(r"webdav:\nas1\Movies\..\Movies\中文片\ABC-123.mp4")
    assert isinstance(uri, WebDavUri)
    assert isinstance(uri, str)
    assert str(uri) == "webdav://nas1/Movies/中文片/ABC-123.mp4"
    assert uri.profile_id == "nas1"
    assert uri.name == "ABC-123.mp4"
    assert uri.stem == "ABC-123"
    assert uri.suffix == ".mp4"
    assert str(uri.parent) == "webdav://nas1/Movies/中文片"
    assert str(uri.with_suffix(".nfo")) == "webdav://nas1/Movies/中文片/ABC-123.nfo"
    assert str(format_webdav_uri("nas1", "/../../escape/test.mkv")) == "webdav://nas1/escape/test.mkv"
    pid, rpath = parse_webdav_uri(uri)
    assert pid == "nas1"
    assert rpath.as_posix() == "/Movies/中文片/ABC-123.mp4"


def test_webdav_registry_crud_and_password_masking(tmp_path: Path):
    reg = WebDavRegistry(store_path=tmp_path / "webdav_profiles.json")
    created = reg.create_profile(
        profile_id="synology",
        name="群晖 NAS",
        url="https://nas.local:5006/dav/",
        username="admin",
        password="secret-password",
        root_path="/media",
    )
    assert created.id == "synology"
    assert created.url == "https://nas.local:5006/dav"
    pub = created.to_public()
    assert pub.has_password is True
    assert not hasattr(pub, "password")

    # password=None 保持原密码不变
    updated = reg.update_profile("synology", name="群晖主库", password=None)
    assert updated.name == "群晖主库"
    assert updated.password == "secret-password"

    assert reg.delete_profile("synology") is True
    assert reg.get_profile("synology") is None


@pytest.mark.asyncio
async def test_webdav_client_full_rfc4918_operations(tmp_path: Path):
    nas_root = tmp_path / "nas"
    nas_root.mkdir()
    with LocalWebDavServer(nas_root) as srv:
        # 1. 认证失败测试
        async with WebDavClient(srv.base_url, username="nasuser", password="wrong") as bad_client:
            res_bad = await bad_client.test_connection()
            assert res_bad.ok is False
            assert res_bad.status_code == 401

        # 2. 全套 RFC 4918 操作（含中文、空格、#、[] 字符）
        async with WebDavClient(srv.base_url, username="nasuser", password="naspass") as client:
            res_ok = await client.test_connection()
            assert res_ok.ok is True
            assert res_ok.status_code == 207
            assert "TestNAS-WebDAV" in res_ok.server

            await client.makedirs("/媒体库/待整理/合集 [4K] #1")
            await client.write_text("/媒体库/待整理/合集 [4K] #1/说明 文档.txt", "你好 WebDAV")
            assert await client.exists("/媒体库/待整理/合集 [4K] #1/说明 文档.txt")
            assert await client.read_text("/媒体库/待整理/合集 [4K] #1/说明 文档.txt") == "你好 WebDAV"

            # 服务端 MOVE（改名+跨目录）
            await client.move("/媒体库/待整理/合集 [4K] #1/说明 文档.txt", "/媒体库/已归档/新说明.txt")
            assert not await client.exists("/媒体库/待整理/合集 [4K] #1/说明 文档.txt")
            assert await client.read_text("/媒体库/已归档/新说明.txt") == "你好 WebDAV"

            # 服务端 COPY
            await client.copy("/媒体库/已归档/新说明.txt", "/媒体库/已归档/副本.txt")
            assert await client.read_text("/媒体库/已归档/副本.txt") == "你好 WebDAV"

            # 列举 & 递归遍历
            entries = await client.list_dir("/媒体库/已归档")
            assert [e.name for e in entries] == ["副本.txt", "新说明.txt"]

            walked = []
            async for cur, dirs, files in client.walk("/媒体库"):
                walked.append((cur.as_posix(), len(dirs), len(files)))
            assert any(c == "/媒体库/已归档" and nf == 2 for c, _, nf in walked)

            # DELETE
            await client.delete("/媒体库/已归档/副本.txt")
            assert not await client.exists("/媒体库/已归档/副本.txt")


def test_webdav_api_endpoints_end_to_end(tmp_path: Path):
    nas_root = tmp_path / "nas_api"
    nas_root.mkdir()
    os.environ["MDCX_DEV"] = "true"

    import server
    from mdcx.server.api.v1 import files as files_api
    from mdcx.server.api.v1 import legacy as legacy_api
    from mdcx.server.api.v1 import webdav as webdav_api

    test_reg = WebDavRegistry(store_path=tmp_path / "profiles.json")
    headers = {"X-API-KEY": "test"}

    with (
        LocalWebDavServer(nas_root) as srv,
        patch.object(webdav_api, "webdav_registry", test_reg),
        patch.object(files_api, "webdav_registry", test_reg),
        patch.object(legacy_api, "webdav_registry", test_reg),
    ):
        client = TestClient(server.app)

        # 1. 新增 WebDAV 源 + 测通
        r = client.post(
            "/api/v1/webdav/profiles",
            headers=headers,
            json={
                "id": "my-nas",
                "name": "测试 NAS",
                "url": srv.base_url,
                "username": "nasuser",
                "password": "naspass",
            },
        )
        assert r.status_code == 201, r.text
        assert r.json()["has_password"] is True

        r_test = client.post("/api/v1/webdav/test", headers=headers, json={"profile_id": "my-nas"})
        assert r_test.status_code == 200
        assert r_test.json()["ok"] is True

        # 2. 存储根包含 my-nas
        r_roots = client.get("/api/v1/files/roots", headers=headers)
        assert r_roots.status_code == 200
        assert any(item["id"] == "my-nas" for item in r_roots.json()["webdav_roots"])

        # 3. 远程建目录、上传图片与 NFO、列举、读写文本、重命名、移动、图片预览、删除
        assert client.post(
            "/api/v1/files/mkdir",
            headers=headers,
            json={"parent": "webdav://my-nas/", "name": "Movies"},
        ).status_code == 200

        img_buf = io.BytesIO()
        Image.new("RGB", (32, 32), color=(40, 120, 200)).save(img_buf, format="JPEG")
        r_up = client.post(
            "/api/v1/files/upload",
            headers={**headers, "Content-Type": "application/octet-stream"},
            params={"dir_path": "webdav://my-nas/Movies", "filename": "poster.jpg"},
            content=img_buf.getvalue(),
        )
        assert r_up.status_code == 200

        # 图片安全预览端点支持 webdav://
        r_img = client.get(
            "/api/v1/files/image",
            headers=headers,
            params={"path": "webdav://my-nas/Movies/poster.jpg"},
        )
        assert r_img.status_code == 200
        assert r_img.headers["content-type"].startswith("image/")

        # 在线写入 + 读取 + NFO 结构化编辑
        nfo_xml = '<?xml version="1.0" encoding="utf-8"?><movie><num>ABC-123</num><title>旧标题</title></movie>'
        assert (
            client.put(
                "/api/v1/files/text",
                headers=headers,
                json={"path": "webdav://my-nas/Movies/ABC-123.nfo", "content": nfo_xml},
            ).status_code
            == 200
        )

        r_nfo = client.get("/api/v1/legacy/nfo", headers=headers, params={"path": "webdav://my-nas/Movies/ABC-123.nfo"})
        assert r_nfo.status_code == 200
        assert r_nfo.json()["title"] == "旧标题"

        updated_nfo = r_nfo.json()
        updated_nfo["title"] = "远程更新后的标题"
        updated_nfo["actor"] = "测试演员"
        assert client.put("/api/v1/legacy/nfo", headers=headers, json=updated_nfo).status_code == 200

        r_nfo2 = client.get("/api/v1/legacy/nfo", headers=headers, params={"path": "webdav://my-nas/Movies/ABC-123.nfo"})
        assert r_nfo2.json()["title"] == "远程更新后的标题"
        assert r_nfo2.json()["actor"] == "测试演员"

        # 重命名 & 批量移动 & 删除
        assert (
            client.post(
                "/api/v1/files/rename",
                headers=headers,
                json={"path": "webdav://my-nas/Movies/poster.jpg", "new_name": "thumb.jpg"},
            ).status_code
            == 200
        )
        assert (
            client.post(
                "/api/v1/files/mkdir",
                headers=headers,
                json={"parent": "webdav://my-nas/", "name": "Archive"},
            ).status_code
            == 200
        )
        assert (
            client.post(
                "/api/v1/files/move",
                headers=headers,
                json={"sources": ["webdav://my-nas/Movies/thumb.jpg"], "destination_dir": "webdav://my-nas/Archive"},
            ).status_code
            == 200
        )
        r_list = client.get("/api/v1/files/list", headers=headers, params={"path": "webdav://my-nas/Archive"})
        assert [i["name"] for i in r_list.json()["items"]] == ["thumb.jpg"]

        assert (
            client.post(
                "/api/v1/files/delete",
                headers=headers,
                json={"paths": ["webdav://my-nas/Archive/thumb.jpg"]},
            ).status_code
            == 200
        )


@pytest.mark.asyncio
async def test_webdav_remote_scraper_full_pipeline(tmp_path: Path):
    """端到端验证完整远程刮削流程：PROPFIND 扫描 -> 爬虫元数据 -> 临时沙盒 NFO -> PUT 上传 -> NAS 服务端零流量 MOVE 视频与字幕。"""
    nas_root = tmp_path / "nas_scrape"
    incoming = nas_root / "Incoming"
    incoming.mkdir(parents=True)

    # 创建远端视频文件与同名字幕
    video_file = incoming / "ABC-123-C.mp4"
    video_file.write_bytes(b"FAKE_VIDEO_PAYLOAD_ZERO_DOWNLOAD_CHECK" * 1024)
    sub_file = incoming / "ABC-123-C.srt"
    sub_file.write_text("1\n00:00:01,000 --> 00:00:03,000\n中文字幕测试\n", encoding="utf-8")

    test_reg = WebDavRegistry(store_path=tmp_path / "scrape_profiles.json")

    fake_result = CrawlersResult.empty()
    fake_result.number = "ABC-123"
    fake_result.title = "测试远程刮削作品"
    fake_result.originaltitle = "テストリモート作品"
    fake_result.actors = ["三上悠亚"]
    fake_result.all_actors = ["三上悠亚"]
    fake_result.studio = "S1"
    fake_result.release = "2025-05-01"
    fake_result.year = "2025"
    fake_result.runtime = "120"
    fake_result.tag = "单体作品,高清"
    fake_result.outline = "这是一条 WebDAV 原生远程刮削端到端测试简介"
    fake_result.mosaic = "有码"

    class DummyProvider:
        async def close(self):
            return None

    from mdcx.storage import remote_scraper as rs_mod

    # 备份并配置 manager.config
    orig_media = manager.config.media_path
    orig_success = manager.config.success_output_folder
    orig_failed = manager.config.failed_output_folder
    orig_main_mode = manager.config.main_mode
    orig_download_files = list(manager.config.download_files)
    orig_no_escape = list(manager.config.no_escape)
    orig_hd_get = manager.config.hd_get
    orig_soft_link = manager.config.soft_link
    orig_folder_name = manager.config.folder_name
    orig_naming_file = manager.config.naming_file
    orig_del_empty = manager.config.del_empty_folder
    orig_success_move = manager.config.success_file_move
    orig_success_rename = manager.config.success_file_rename

    with LocalWebDavServer(nas_root) as srv:
        test_reg.create_profile(
            profile_id="test-nas",
            name="测试远程刮削 NAS",
            url=srv.base_url,
            username="nasuser",
            password="naspass",
        )
        try:
            manager.config.media_path = "webdav://test-nas/Incoming"
            manager.config.success_output_folder = "JAV_output"
            manager.config.failed_output_folder = "failed"
            manager.config.main_mode = 1
            manager.config.soft_link = 0
            manager.config.success_file_move = True
            manager.config.success_file_rename = True
            manager.config.download_files = [DownloadableFile.NFO]
            manager.config.no_escape = [NoEscape.NO_SKIP_SMALL_FILE, NoEscape.RECORD_SUCCESS_FILE]
            manager.config.hd_get = "path"
            manager.config.folder_name = "actor/number"
            manager.config.naming_file = "number"
            manager.config.del_empty_folder = False
            Flags.success_list.clear()

            with (
                patch.object(rs_mod, "webdav_registry", test_reg),
                patch.object(rs_mod.FileScraper, "run", new=AsyncMock(return_value=fake_result)),
                patch.object(rs_mod, "translate_title_outline", new=AsyncMock(return_value=None)),
                patch.object(rs_mod, "translate_actor", new=AsyncMock(return_value=None)),
            ):
                scraper = Scraper(DummyProvider())  # type: ignore[arg-type]
                await scraper.run(FileMode.Default, None)

            assert Flags.succ_count == 1
            assert Flags.fail_count == 0

            # 1. 原视频与字幕已通过 NAS 服务端 MOVE 移走
            assert not video_file.exists()
            assert not sub_file.exists()

            # 2. 验证零视频下载：请求日志中对 .mp4 不应有任何 GET 请求，且存在 MOVE 请求
            mp4_gets = [p for m, p in srv.request_log if m == "GET" and p.endswith(".mp4")]
            mp4_moves = [p for m, p in srv.request_log if m == "MOVE" and p.endswith(".mp4")]
            assert mp4_gets == [], f"不应下载大视频文件，实际 GET: {mp4_gets}"
            assert len(mp4_moves) == 1

            # 3. 验证目标目录已生成整理后的视频、字幕与有效 NFO
            out_dir = incoming / "JAV_output"
            moved_mp4s = list(out_dir.rglob("*.mp4"))
            moved_srts = list(out_dir.rglob("*.srt"))
            uploaded_nfos = list(out_dir.rglob("*.nfo"))
            assert len(moved_mp4s) == 1
            assert len(moved_srts) == 1
            assert len(uploaded_nfos) == 1

            nfo_text = uploaded_nfos[0].read_text(encoding="utf-8")
            assert "<num>ABC-123</num>" in nfo_text
            assert "测试远程刮削作品" in nfo_text
            assert "中文字幕" in nfo_text

            # 4. 成功列表已记录规范 webdav:// URI
            assert any(str(p).startswith("webdav://test-nas/Incoming/JAV_output/") for p in Flags.success_list)
        finally:
            manager.config.media_path = orig_media
            manager.config.success_output_folder = orig_success
            manager.config.failed_output_folder = orig_failed
            manager.config.main_mode = orig_main_mode
            manager.config.download_files = orig_download_files
            manager.config.no_escape = orig_no_escape
            manager.config.hd_get = orig_hd_get
            manager.config.soft_link = orig_soft_link
            manager.config.folder_name = orig_folder_name
            manager.config.naming_file = orig_naming_file
            manager.config.del_empty_folder = orig_del_empty
            manager.config.success_file_move = orig_success_move
            manager.config.success_file_rename = orig_success_rename


@pytest.mark.asyncio
async def test_webdav_multi_dir_scrape_and_drain_move_to_failed(tmp_path: Path):
    """验证多选待刮削目录 + 单选成功/失败目录 + 清空源目录（移入失败目录策略），且保留入口空文件夹本身。"""
    nas_root = tmp_path / "nas_multi"
    inbox_a = nas_root / "InboxA"
    inbox_b = nas_root / "InboxB"
    (inbox_a / "sub1").mkdir(parents=True)
    (inbox_b / "nested").mkdir(parents=True)
    (nas_root / "Organized" / "Success").mkdir(parents=True)
    (nas_root / "Organized" / "Failed").mkdir(parents=True)

    # InboxA: 1 个成功视频 + 杂文件 + OS 隐藏文件
    (inbox_a / "sub1" / "OK-001.mp4").write_bytes(b"OK_VIDEO" * 512)
    (inbox_a / "sub1" / "readme.txt").write_text("附带说明", encoding="utf-8")
    (inbox_a / "sub1" / ".DS_Store").write_bytes(b"mac")

    # InboxB: 1 个失败视频 + 宣传广告图
    (inbox_b / "nested" / "FAIL-999.mp4").write_bytes(b"FAIL_VIDEO" * 512)
    (inbox_b / "nested" / "ad_banner.jpg").write_bytes(b"FAKE_JPG")

    test_reg = WebDavRegistry(store_path=tmp_path / "multi_profiles.json")

    ok_res = CrawlersResult.empty()
    ok_res.number = "OK-001"
    ok_res.title = "多目录测试成功作品"
    ok_res.actors = ["演员甲"]
    ok_res.all_actors = ["演员甲"]
    ok_res.year = "2025"
    ok_res.release = "2025-06-01"
    ok_res.mosaic = "有码"

    async def fake_crawl(task, file_mode):
        if "OK-001" in task.number:
            return ok_res
        return None

    class DummyProvider:
        async def close(self):
            return None

    from mdcx.storage import remote_scraper as rs_mod

    backup = manager.config.model_copy(deep=True)
    with LocalWebDavServer(nas_root) as srv:
        test_reg.create_profile(
            profile_id="multi-nas",
            name="多目录测试 NAS",
            url=srv.base_url,
            username="nasuser",
            password="naspass",
        )
        try:
            manager.config.media_paths = ["webdav://multi-nas/InboxA", "webdav://multi-nas/InboxB"]
            manager.config.media_path = "webdav://multi-nas/InboxA"
            manager.config.success_output_folder = "webdav://multi-nas/Organized/Success"
            manager.config.failed_output_folder = "webdav://multi-nas/Organized/Failed"
            manager.config.drain_source_dir = True
            manager.config.drain_leftover_action = DrainLeftoverAction.MOVE_TO_FAILED
            # 刻意关闭原开关，验证 drain_source_dir=True 强制保证源目录不留东西
            manager.config.success_file_move = False
            manager.config.failed_file_move = False
            manager.config.main_mode = 1
            manager.config.soft_link = 0
            manager.config.download_files = [DownloadableFile.NFO]
            manager.config.no_escape = [NoEscape.NO_SKIP_SMALL_FILE, NoEscape.RECORD_SUCCESS_FILE]
            manager.config.hd_get = "path"
            manager.config.folder_name = "actor/number"
            manager.config.naming_file = "number"
            Flags.success_list.clear()

            with (
                patch.object(rs_mod, "webdav_registry", test_reg),
                patch.object(rs_mod.FileScraper, "run", side_effect=fake_crawl),
                patch.object(rs_mod, "translate_title_outline", new=AsyncMock(return_value=None)),
                patch.object(rs_mod, "translate_actor", new=AsyncMock(return_value=None)),
            ):
                await Scraper(DummyProvider()).run(FileMode.Default, None)  # type: ignore[arg-type]

            assert Flags.succ_count == 1
            assert Flags.fail_count == 1

            # 1. 两个待刮削入口目录本身保留，但内部彻底为空（不留任何文件或子目录）
            assert inbox_a.is_dir()
            assert list(inbox_a.iterdir()) == []
            assert inbox_b.is_dir()
            assert list(inbox_b.iterdir()) == []

            # 2. 成功目录包含整理好的 OK-001 视频与 NFO
            succ_dir = nas_root / "Organized" / "Success"
            assert len(list(succ_dir.rglob("*.mp4"))) == 1
            assert len(list(succ_dir.rglob("*.nfo"))) == 1

            # 3. 失败目录包含 FAIL-999 视频以及两份残留杂文件（.DS_Store 已被清理）
            fail_dir = nas_root / "Organized" / "Failed"
            assert (fail_dir / "FAIL-999.mp4").is_file()
            assert (fail_dir / "_未处理杂文件" / "InboxA" / "sub1" / "readme.txt").is_file()
            assert (fail_dir / "_未处理杂文件" / "InboxB" / "nested" / "ad_banner.jpg").is_file()
            assert not list(fail_dir.rglob(".DS_Store"))

            # 4. 零视频下载
            assert [p for m, p in srv.request_log if m == "GET" and p.endswith(".mp4")] == []
        finally:
            manager.config = backup


@pytest.mark.asyncio
async def test_webdav_drain_delete_leftovers_mode(tmp_path: Path):
    """验证清空源目录选择 '直接删除非视频杂文件' 策略。"""
    nas_root = tmp_path / "nas_del"
    inbox = nas_root / "Inbox"
    (inbox / "pack").mkdir(parents=True)
    (nas_root / "OutSucc").mkdir()
    (nas_root / "OutFail").mkdir()

    (inbox / "pack" / "MISS-404.mp4").write_bytes(b"MISS_VIDEO" * 256)
    (inbox / "pack" / "junk.url").write_text("[InternetShortcut]", encoding="utf-8")

    test_reg = WebDavRegistry(store_path=tmp_path / "del_profiles.json")

    class DummyProvider:
        async def close(self):
            return None

    from mdcx.storage import remote_scraper as rs_mod

    backup = manager.config.model_copy(deep=True)
    with LocalWebDavServer(nas_root) as srv:
        test_reg.create_profile(profile_id="del-nas", name="删除杂文件测试", url=srv.base_url, username="nasuser", password="naspass")
        try:
            manager.config.media_paths = ["webdav://del-nas/Inbox"]
            manager.config.media_path = "webdav://del-nas/Inbox"
            manager.config.success_output_folder = "webdav://del-nas/OutSucc"
            manager.config.failed_output_folder = "webdav://del-nas/OutFail"
            manager.config.drain_source_dir = True
            manager.config.drain_leftover_action = DrainLeftoverAction.DELETE
            manager.config.main_mode = 1
            manager.config.no_escape = [NoEscape.NO_SKIP_SMALL_FILE]
            manager.config.hd_get = "path"

            with (
                patch.object(rs_mod, "webdav_registry", test_reg),
                patch.object(rs_mod.FileScraper, "run", new=AsyncMock(return_value=None)),
            ):
                await Scraper(DummyProvider()).run(FileMode.Default, None)  # type: ignore[arg-type]

            assert inbox.is_dir()
            assert list(inbox.iterdir()) == []
            assert (nas_root / "OutFail" / "MISS-404.mp4").is_file()
            assert not (nas_root / "OutFail" / "_未处理杂文件").exists()
        finally:
            manager.config = backup


def test_scrape_dirs_api_and_spa_fallback(tmp_path: Path):
    """验证多目录配置接口防呆校验与 8000 端口 SPA 子路由刷新回退。"""
    nas_root = tmp_path / "nas_dirs"
    (nas_root / "Dir1").mkdir(parents=True)
    (nas_root / "Dir2").mkdir(parents=True)
    (nas_root / "Succ").mkdir(parents=True)
    (nas_root / "Fail").mkdir(parents=True)
    os.environ["MDCX_DEV"] = "true"

    import server
    from mdcx.server.api.v1 import files as files_api
    from mdcx.server.api.v1 import webdav as webdav_api

    test_reg = WebDavRegistry(store_path=tmp_path / "dirs_profiles.json")
    headers = {"X-API-KEY": "test"}
    backup = manager.config.model_copy(deep=True)

    with (
        LocalWebDavServer(nas_root) as srv,
        patch.object(webdav_api, "webdav_registry", test_reg),
        patch.object(files_api, "webdav_registry", test_reg),
    ):
        test_reg.create_profile(profile_id="nas-cfg", name="NAS", url=srv.base_url, username="nasuser", password="naspass")
        client = TestClient(server.app)
        try:
            # 1. 合法多目录 + 成功/失败目录保存
            r_ok = client.put(
                "/api/v1/files/scrape-dirs",
                headers=headers,
                json={
                    "media_paths": ["webdav://nas-cfg/Dir1", "webdav://nas-cfg/Dir2"],
                    "success_output_folder": "webdav://nas-cfg/Succ",
                    "failed_output_folder": "webdav://nas-cfg/Fail",
                    "drain_source_dir": True,
                    "drain_leftover_action": "delete",
                },
            )
            assert r_ok.status_code == 200, r_ok.text
            assert r_ok.json()["media_paths"] == ["webdav://nas-cfg/Dir1", "webdav://nas-cfg/Dir2"]
            assert r_ok.json()["drain_leftover_action"] == "delete"

            # 2. 防呆：成功目录不能等于失败目录
            r_bad1 = client.put(
                "/api/v1/files/scrape-dirs",
                headers=headers,
                json={
                    "success_output_folder": "webdav://nas-cfg/Succ",
                    "failed_output_folder": "webdav://nas-cfg/Succ",
                },
            )
            assert r_bad1.status_code == 400

            # 3. 防呆：待刮削目录不能等于成功目录
            r_bad2 = client.put(
                "/api/v1/files/scrape-dirs",
                headers=headers,
                json={"add_media_paths": ["webdav://nas-cfg/Succ"]},
            )
            assert r_bad2.status_code == 400

            # 4. 8000 端口 SPA 回退验证：刷新 /files 与 /settings 返回 HTML 200，未知 /api/ 返回 404
            r_spa = client.get("/files")
            assert r_spa.status_code == 200
            assert "text/html" in r_spa.headers.get("content-type", "")
            r_api_404 = client.get("/api/v1/not-exist", headers=headers)
            assert r_api_404.status_code == 404
        finally:
            manager.config = backup
            manager.save()


@pytest.mark.asyncio
async def test_webdav_prefilter_deletes_small_ad_videos_without_failing(tmp_path: Path):
    """验证扫描期预过滤小于 file_size 的广告小视频：默认直接删除，不计入失败任务、不污染失败目录。"""
    nas_root = tmp_path / "nas_small_filter"
    inbox = nas_root / "Inbox"
    (inbox / "pack").mkdir(parents=True)
    (nas_root / "OutSucc").mkdir()
    (nas_root / "OutFail").mkdir()

    # 1 个极小广告视频（约 4 KB）+ 1 个超过阈值（设阈值 0.01 MB ≈ 10 KB）的正常视频（32 KB）
    ad_video = inbox / "pack" / "台湾uu美少女直播.mp4"
    real_video = inbox / "pack" / "REAL-001.mp4"
    ad_video.write_bytes(b"AD" * 2048)
    real_video.write_bytes(b"REAL" * 8192)

    ok_res = CrawlersResult.empty()
    ok_res.number = "REAL-001"
    ok_res.title = "正常影片"
    ok_res.actors = ["演员乙"]
    ok_res.all_actors = ["演员乙"]
    ok_res.year = "2025"
    ok_res.release = "2025-07-01"
    ok_res.mosaic = "有码"

    class DummyProvider:
        async def close(self):
            return None

    from mdcx.storage import remote_scraper as rs_mod

    test_reg = WebDavRegistry(store_path=tmp_path / "small_profiles.json")
    backup = manager.config.model_copy(deep=True)
    with LocalWebDavServer(nas_root) as srv:
        test_reg.create_profile(
            profile_id="small-nas",
            name="小文件过滤测试",
            url=srv.base_url,
            username="nasuser",
            password="naspass",
        )
        try:
            manager.config.media_paths = ["webdav://small-nas/Inbox"]
            manager.config.media_path = "webdav://small-nas/Inbox"
            manager.config.success_output_folder = "webdav://small-nas/OutSucc"
            manager.config.failed_output_folder = "webdav://small-nas/OutFail"
            manager.config.drain_source_dir = True
            manager.config.drain_leftover_action = DrainLeftoverAction.MOVE_TO_FAILED
            manager.config.main_mode = 1
            manager.config.download_files = [DownloadableFile.NFO]
            # 启用小文件过滤（不含 NO_SKIP_SMALL_FILE），阈值 0.01 MB（约 10 KB）
            manager.config.no_escape = [NoEscape.RECORD_SUCCESS_FILE]
            manager.config.file_size = 0.01
            manager.config.hd_get = "path"
            manager.config.folder_name = "actor/number"
            manager.config.naming_file = "number"
            Flags.success_list.clear()

            with (
                patch.object(rs_mod, "webdav_registry", test_reg),
                patch.object(rs_mod.FileScraper, "run", new=AsyncMock(return_value=ok_res)),
                patch.object(rs_mod, "translate_title_outline", new=AsyncMock(return_value=None)),
                patch.object(rs_mod, "translate_actor", new=AsyncMock(return_value=None)),
            ):
                await Scraper(DummyProvider()).run(FileMode.Default, None)  # type: ignore[arg-type]

            # 广告小视频被预过滤并直接删除，不计入总任务与失败，不进入失败目录
            assert Flags.total_count == 1
            assert Flags.succ_count == 1
            assert Flags.fail_count == 0
            assert Flags.failed_list == []
            assert list(inbox.iterdir()) == []
            assert list((nas_root / "OutFail").iterdir()) == []
            assert len(list((nas_root / "OutSucc").rglob("*.mp4"))) == 1
        finally:
            manager.config = backup
