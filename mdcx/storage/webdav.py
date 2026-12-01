from __future__ import annotations

import base64
import posixpath
import time
import urllib.parse
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import datetime
from email.utils import parsedate_to_datetime
from pathlib import Path, PurePosixPath

import aiofiles
import httpx
from lxml import etree

from .uri import normalize_posix_path

DAV_NS = "DAV:"
PROPFIND_BODY = (
    '<?xml version="1.0" encoding="utf-8"?>'
    '<D:propfind xmlns:D="DAV:">'
    "<D:prop>"
    "<D:resourcetype/>"
    "<D:getcontentlength/>"
    "<D:getlastmodified/>"
    "<D:getcontenttype/>"
    "<D:getetag/>"
    "</D:prop>"
    "</D:propfind>"
)


class WebDavError(Exception):
    def __init__(self, message: str, status_code: int | None = None):
        super().__init__(message)
        self.status_code = status_code


@dataclass(slots=True)
class RemoteEntry:
    name: str
    path: PurePosixPath  # 相对于配置 root_path 的规范 POSIX 路径（以 '/' 开头）
    is_dir: bool
    size: int | None = None
    last_modified: datetime | None = None
    content_type: str = ""
    etag: str = ""


@dataclass(slots=True)
class WebDavTestResult:
    ok: bool
    status_code: int
    latency_ms: float
    server: str
    dav_header: str
    item_count: int
    message: str


def _parse_http_datetime(raw: str | None) -> datetime | None:
    if not raw:
        return None
    text = raw.strip()
    if not text:
        return None
    try:
        return parsedate_to_datetime(text)
    except Exception:
        pass
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00"))
    except Exception:
        return None


def _encode_path(posix_path: str) -> str:
    parts = [urllib.parse.quote(seg, safe="") for seg in posix_path.split("/") if seg]
    if not parts:
        return "/"
    return "/" + "/".join(parts)


class WebDavClient:
    """RFC 4918 异步 WebDAV 客户端，基于 httpx + lxml，支持 Basic/Digest 认证。"""

    def __init__(
        self,
        url: str,
        username: str = "",
        password: str = "",
        root_path: str = "/",
        verify_ssl: bool = True,
        timeout: float = 30.0,
        auth_type: str = "auto",
    ):
        clean_url = url.strip().rstrip("/")
        if not clean_url.startswith(("http://", "https://")):
            raise ValueError("WebDAV 地址必须以 http:// 或 https:// 开头")

        parsed = urllib.parse.urlsplit(clean_url)
        self.origin = f"{parsed.scheme}://{parsed.netloc}"
        # 服务器基础路径前缀（如 https://nas:5006/dav 中的 /dav）
        self.base_url_path = normalize_posix_path(parsed.path or "/").as_posix().rstrip("/")
        # 用户配置的逻辑根目录（如 /Media）
        self.root_path = normalize_posix_path(root_path).as_posix().rstrip("/")

        self.url = clean_url
        self.username = username
        self.password = password
        self.verify_ssl = verify_ssl
        self.timeout = timeout
        self.auth_type = auth_type
        self._resolved_auth_mode: str | None = None if auth_type == "auto" else auth_type
        self._client: httpx.AsyncClient | None = None

    def _build_auth(self, mode: str | None = None) -> httpx.Auth | None:
        if not self.username and not self.password:
            return None
        effective = mode or self._resolved_auth_mode or "basic"
        if effective == "digest":
            return httpx.DigestAuth(self.username, self.password)
        return httpx.BasicAuth(self.username, self.password)

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            self._client = httpx.AsyncClient(
                verify=self.verify_ssl,
                timeout=httpx.Timeout(self.timeout, connect=min(self.timeout, 15.0)),
                follow_redirects=True,
                limits=httpx.Limits(max_connections=32, max_keepalive_connections=16),
            )
        return self._client

    async def close(self) -> None:
        if self._client is not None and not self._client.is_closed:
            await self._client.aclose()
        self._client = None

    async def __aenter__(self) -> WebDavClient:
        return self

    async def __aexit__(self, *args) -> None:
        await self.close()

    def _full_server_posix_path(self, remote_path: str | PurePosixPath) -> str:
        rel = normalize_posix_path(remote_path).as_posix()
        prefix = f"{self.base_url_path}{self.root_path}"
        if rel == "/":
            return prefix or "/"
        return f"{prefix}{rel}" if prefix else rel

    def build_url(self, remote_path: str | PurePosixPath, *, trailing_slash: bool = False) -> str:
        server_path = self._full_server_posix_path(remote_path)
        encoded = _encode_path(server_path)
        if trailing_slash and not encoded.endswith("/"):
            encoded += "/"
        return f"{self.origin}{encoded}"

    def build_probe_url_and_headers(self, remote_path: str | PurePosixPath) -> tuple[str, dict[str, str]]:
        """供 PyAV / ffprobe 通过 HTTP Range 探测视频分辨率与编码使用。"""
        url = self.build_url(remote_path)
        headers: dict[str, str] = {}
        if self.username or self.password:
            token = base64.b64encode(f"{self.username}:{self.password}".encode("utf-8")).decode("ascii")
            headers["Authorization"] = f"Basic {token}"
        return url, headers

    def _href_to_logical_path(self, href: str) -> PurePosixPath | None:
        parsed = urllib.parse.urlsplit(href)
        decoded = urllib.parse.unquote(parsed.path)
        decoded_norm = normalize_posix_path(decoded).as_posix()

        prefix = f"{self.base_url_path}{self.root_path}".rstrip("/")
        if prefix:
            if decoded_norm == prefix:
                return PurePosixPath("/")
            if decoded_norm.startswith(prefix + "/"):
                rel = decoded_norm[len(prefix) :]
                return normalize_posix_path(rel)
            # 某些服务器返回不包含 base 前缀或大小写轻微差异时做宽松匹配
            if decoded_norm.lower().startswith(prefix.lower() + "/"):
                rel = decoded_norm[len(prefix) :]
                return normalize_posix_path(rel)
            return None
        return normalize_posix_path(decoded_norm)

    async def _request(self, method: str, url: str, **kwargs) -> httpx.Response:
        client = self._get_client()
        auth = self._build_auth()
        resp = await client.request(method, url, auth=auth, **kwargs)
        # 自动探测 Digest 认证（Synology/Apache/Nginx 常见配置）
        if (
            resp.status_code == 401
            and self.auth_type == "auto"
            and (self.username or self.password)
            and "digest" in resp.headers.get("www-authenticate", "").lower()
            and self._resolved_auth_mode != "digest"
        ):
            self._resolved_auth_mode = "digest"
            resp = await client.request(method, url, auth=self._build_auth("digest"), **kwargs)
        return resp

    def _parse_propfind(self, xml_bytes: bytes, target_path: PurePosixPath, *, include_self: bool = False) -> list[RemoteEntry]:
        parser = etree.XMLParser(recover=True, resolve_entities=False, no_network=True)
        root = etree.fromstring(xml_bytes, parser=parser)
        if root is None:
            return []

        entries: list[RemoteEntry] = []
        target_norm = normalize_posix_path(target_path)

        for resp_el in root.xpath(".//*[local-name()='response']"):
            href_el = resp_el.xpath("./*[local-name()='href'][1]")
            if not href_el or not href_el[0].text:
                continue
            href_text = href_el[0].text.strip()
            logical_path = self._href_to_logical_path(href_text)
            if logical_path is None:
                continue

            is_self = logical_path == target_norm
            if is_self and not include_self:
                continue

            # 取 200 OK 的 propstat，若无则回退首个 propstat
            prop_el = None
            for ps in resp_el.xpath("./*[local-name()='propstat']"):
                status_nodes = ps.xpath("./*[local-name()='status']/text()")
                status_text = status_nodes[0] if status_nodes else ""
                if " 200 " in status_text or prop_el is None:
                    p_nodes = ps.xpath("./*[local-name()='prop']")
                    if p_nodes:
                        prop_el = p_nodes[0]
                    if " 200 " in status_text:
                        break
            if prop_el is None:
                continue

            is_dir = bool(prop_el.xpath("./*[local-name()='resourcetype']/*[local-name()='collection']"))
            if not is_dir and href_text.endswith("/") and logical_path != PurePosixPath("/"):
                # 兜底识别某些精简 WebDAV 实现
                is_dir = True

            size_val: int | None = None
            if not is_dir:
                len_nodes = prop_el.xpath("./*[local-name()='getcontentlength']/text()")
                if len_nodes and len_nodes[0].strip().isdigit():
                    size_val = int(len_nodes[0].strip())

            mtime_nodes = prop_el.xpath("./*[local-name()='getlastmodified']/text()")
            mtime = _parse_http_datetime(mtime_nodes[0] if mtime_nodes else None)

            ctype_nodes = prop_el.xpath("./*[local-name()='getcontenttype']/text()")
            ctype = (ctype_nodes[0] or "").strip() if ctype_nodes else ""

            etag_nodes = prop_el.xpath("./*[local-name()='getetag']/text()")
            etag = (etag_nodes[0] or "").strip().strip('"') if etag_nodes else ""

            name = logical_path.name if logical_path != PurePosixPath("/") else "/"
            entries.append(
                RemoteEntry(
                    name=name,
                    path=logical_path,
                    is_dir=is_dir,
                    size=size_val,
                    last_modified=mtime,
                    content_type=ctype,
                    etag=etag,
                )
            )
        return entries

    async def test_connection(self) -> WebDavTestResult:
        t0 = time.perf_counter()
        try:
            url = self.build_url("/", trailing_slash=True)
            resp = await self._request(
                "PROPFIND",
                url,
                headers={"Depth": "1", "Content-Type": "application/xml; charset=utf-8"},
                content=PROPFIND_BODY.encode("utf-8"),
            )
            latency_ms = round((time.perf_counter() - t0) * 1000, 1)
            server = resp.headers.get("server", "")
            dav_header = resp.headers.get("dav", "")
            if resp.status_code in (200, 207):
                items = self._parse_propfind(resp.content, PurePosixPath("/"), include_self=False)
                return WebDavTestResult(
                    ok=True,
                    status_code=resp.status_code,
                    latency_ms=latency_ms,
                    server=server,
                    dav_header=dav_header,
                    item_count=len(items),
                    message=f"连接成功，根目录包含 {len(items)} 项",
                )
            if resp.status_code in (401, 403):
                return WebDavTestResult(
                    ok=False,
                    status_code=resp.status_code,
                    latency_ms=latency_ms,
                    server=server,
                    dav_header=dav_header,
                    item_count=0,
                    message=f"认证失败（HTTP {resp.status_code}），请检查用户名、密码或 WebDAV 权限",
                )
            if resp.status_code == 404:
                return WebDavTestResult(
                    ok=False,
                    status_code=404,
                    latency_ms=latency_ms,
                    server=server,
                    dav_header=dav_header,
                    item_count=0,
                    message="路径不存在（HTTP 404），请检查 URL 或根目录配置",
                )
            return WebDavTestResult(
                ok=False,
                status_code=resp.status_code,
                latency_ms=latency_ms,
                server=server,
                dav_header=dav_header,
                item_count=0,
                message=f"服务器返回 HTTP {resp.status_code}: {resp.reason_phrase}",
            )
        except Exception as e:
            latency_ms = round((time.perf_counter() - t0) * 1000, 1)
            return WebDavTestResult(
                ok=False,
                status_code=0,
                latency_ms=latency_ms,
                server="",
                dav_header="",
                item_count=0,
                message=f"连接异常: {e}",
            )

    async def stat(self, remote_path: str | PurePosixPath) -> RemoteEntry | None:
        target = normalize_posix_path(remote_path)
        url = self.build_url(target)
        resp = await self._request(
            "PROPFIND",
            url,
            headers={"Depth": "0", "Content-Type": "application/xml; charset=utf-8"},
            content=PROPFIND_BODY.encode("utf-8"),
        )
        if resp.status_code == 404:
            return None
        if resp.status_code not in (200, 207):
            raise WebDavError(f"PROPFIND {target} 失败: HTTP {resp.status_code}", resp.status_code)
        entries = self._parse_propfind(resp.content, target, include_self=True)
        return entries[0] if entries else None

    async def exists(self, remote_path: str | PurePosixPath) -> bool:
        try:
            return (await self.stat(remote_path)) is not None
        except WebDavError:
            return False

    async def list_dir(self, remote_path: str | PurePosixPath = "/") -> list[RemoteEntry]:
        target = normalize_posix_path(remote_path)
        url = self.build_url(target, trailing_slash=True)
        resp = await self._request(
            "PROPFIND",
            url,
            headers={"Depth": "1", "Content-Type": "application/xml; charset=utf-8"},
            content=PROPFIND_BODY.encode("utf-8"),
        )
        if resp.status_code == 404:
            raise WebDavError(f"远程目录不存在: {target}", 404)
        if resp.status_code in (401, 403):
            raise WebDavError(f"无权限访问远程目录: {target} (HTTP {resp.status_code})", resp.status_code)
        if resp.status_code not in (200, 207):
            raise WebDavError(f"列举目录 {target} 失败: HTTP {resp.status_code}", resp.status_code)

        entries = self._parse_propfind(resp.content, target, include_self=False)
        entries.sort(key=lambda e: (not e.is_dir, e.name.lower()))
        return entries

    async def walk(
        self,
        remote_path: str | PurePosixPath,
        ignore_dirs: set[PurePosixPath] | None = None,
    ) -> AsyncIterator[tuple[PurePosixPath, list[RemoteEntry], list[RemoteEntry]]]:
        """异步递归遍历 WebDAV 目录，产出 (current_dir, dir_entries, file_entries)。"""
        root = normalize_posix_path(remote_path)
        ignored = {normalize_posix_path(d) for d in (ignore_dirs or set())}
        queue: list[PurePosixPath] = [root]

        while queue:
            current = queue.pop(0)
            if current in ignored:
                continue
            entries = await self.list_dir(current)
            dirs = [e for e in entries if e.is_dir]
            files = [e for e in entries if not e.is_dir]
            yield current, dirs, files
            for d in dirs:
                if d.path not in ignored and "behind the scenes" not in d.name:
                    queue.append(d.path)

    async def mkdir(self, remote_path: str | PurePosixPath) -> None:
        target = normalize_posix_path(remote_path)
        if target == PurePosixPath("/"):
            return
        url = self.build_url(target, trailing_slash=True)
        resp = await self._request("MKCOL", url)
        # RFC 4918: 201 Created, 405 Method Not Allowed (already exists), 301/200/204
        if resp.status_code in (200, 201, 204, 301, 405):
            return
        raise WebDavError(f"创建远程目录失败 {target}: HTTP {resp.status_code}", resp.status_code)

    async def makedirs(self, remote_path: str | PurePosixPath) -> None:
        target = normalize_posix_path(remote_path)
        if target == PurePosixPath("/"):
            return
        # 先直接尝试创建目标目录（大多数情况父目录已存在，省去逐级探测）
        url = self.build_url(target, trailing_slash=True)
        resp = await self._request("MKCOL", url)
        if resp.status_code in (200, 201, 204, 301, 405):
            return
        # 409 Conflict 表示父目录不存在，逐级递归创建
        cur = PurePosixPath("/")
        for part in target.parts[1:]:
            cur = cur / part
            await self.mkdir(cur)

    async def read_bytes(self, remote_path: str | PurePosixPath) -> bytes:
        target = normalize_posix_path(remote_path)
        url = self.build_url(target)
        resp = await self._request("GET", url)
        if resp.status_code == 404:
            raise WebDavError(f"远程文件不存在: {target}", 404)
        if resp.status_code not in (200, 206):
            raise WebDavError(f"读取远程文件失败 {target}: HTTP {resp.status_code}", resp.status_code)
        return resp.content

    async def read_text(self, remote_path: str | PurePosixPath, encoding: str = "utf-8") -> str:
        data = await self.read_bytes(remote_path)
        return data.decode(encoding, errors="replace")

    async def write_bytes(self, remote_path: str | PurePosixPath, data: bytes, *, ensure_parent: bool = True) -> None:
        target = normalize_posix_path(remote_path)
        if ensure_parent and target.parent != PurePosixPath("/"):
            await self.makedirs(target.parent)
        url = self.build_url(target)
        resp = await self._request("PUT", url, content=data)
        if resp.status_code not in (200, 201, 204):
            raise WebDavError(f"写入远程文件失败 {target}: HTTP {resp.status_code}", resp.status_code)

    async def write_text(
        self,
        remote_path: str | PurePosixPath,
        text: str,
        *,
        encoding: str = "utf-8",
        ensure_parent: bool = True,
    ) -> None:
        await self.write_bytes(remote_path, text.encode(encoding), ensure_parent=ensure_parent)

    async def download_file(self, remote_path: str | PurePosixPath, local_path: Path) -> None:
        target = normalize_posix_path(remote_path)
        url = self.build_url(target)
        local_path.parent.mkdir(parents=True, exist_ok=True)
        client = self._get_client()
        auth = self._build_auth()
        async with client.stream("GET", url, auth=auth) as resp:
            if resp.status_code == 401 and self.auth_type == "auto" and "digest" in resp.headers.get("www-authenticate", "").lower():
                self._resolved_auth_mode = "digest"
                async with client.stream("GET", url, auth=self._build_auth("digest")) as resp2:
                    if resp2.status_code not in (200, 206):
                        raise WebDavError(f"下载失败 {target}: HTTP {resp2.status_code}", resp2.status_code)
                    async with aiofiles.open(local_path, "wb") as f:
                        async for chunk in resp2.aiter_bytes(chunk_size=131072):
                            await f.write(chunk)
                    return
            if resp.status_code not in (200, 206):
                raise WebDavError(f"下载失败 {target}: HTTP {resp.status_code}", resp.status_code)
            async with aiofiles.open(local_path, "wb") as f:
                async for chunk in resp.aiter_bytes(chunk_size=131072):
                    await f.write(chunk)

    async def upload_file(self, local_path: Path, remote_path: str | PurePosixPath, *, ensure_parent: bool = True) -> None:
        target = normalize_posix_path(remote_path)
        if ensure_parent and target.parent != PurePosixPath("/"):
            await self.makedirs(target.parent)
        url = self.build_url(target)
        file_size = local_path.stat().st_size

        # 小于 8MB 直接内存 PUT（更快且兼容 Digest 重试），大文件走流式上传
        if file_size <= 8 * 1024 * 1024:
            async with aiofiles.open(local_path, "rb") as f:
                data = await f.read()
            resp = await self._request("PUT", url, content=data)
            if resp.status_code not in (200, 201, 204):
                raise WebDavError(f"上传失败 {target}: HTTP {resp.status_code}", resp.status_code)
            return

        async def _file_chunks() -> AsyncIterator[bytes]:
            async with aiofiles.open(local_path, "rb") as f:
                while chunk := await f.read(262144):
                    yield chunk

        resp = await self._request(
            "PUT",
            url,
            content=_file_chunks(),
            headers={"Content-Length": str(file_size)},
        )
        if resp.status_code not in (200, 201, 204):
            raise WebDavError(f"流式上传失败 {target}: HTTP {resp.status_code}", resp.status_code)

    async def move(
        self,
        src_path: str | PurePosixPath,
        dst_path: str | PurePosixPath,
        *,
        overwrite: bool = True,
        ensure_parent: bool = True,
    ) -> None:
        """原生服务端 WebDAV MOVE（NAS 内部瞬间移动/重命名，不消耗客户端带宽）。"""
        src = normalize_posix_path(src_path)
        dst = normalize_posix_path(dst_path)
        if src == dst:
            return
        if ensure_parent and dst.parent != PurePosixPath("/"):
            await self.makedirs(dst.parent)

        src_url = self.build_url(src)
        dst_url = self.build_url(dst)
        headers = {
            "Destination": dst_url,
            "Overwrite": "T" if overwrite else "F",
        }
        resp = await self._request("MOVE", src_url, headers=headers)
        # 某些服务器移动目录时要求源和目标均带尾部斜杠
        if resp.status_code in (301, 400, 409):
            src_url_dir = self.build_url(src, trailing_slash=True)
            dst_url_dir = self.build_url(dst, trailing_slash=True)
            resp = await self._request(
                "MOVE",
                src_url_dir,
                headers={"Destination": dst_url_dir, "Overwrite": "T" if overwrite else "F"},
            )
        if resp.status_code not in (200, 201, 204):
            raise WebDavError(f"服务端移动失败 {src} -> {dst}: HTTP {resp.status_code}", resp.status_code)

    async def copy(
        self,
        src_path: str | PurePosixPath,
        dst_path: str | PurePosixPath,
        *,
        overwrite: bool = True,
        ensure_parent: bool = True,
    ) -> None:
        src = normalize_posix_path(src_path)
        dst = normalize_posix_path(dst_path)
        if src == dst:
            return
        if ensure_parent and dst.parent != PurePosixPath("/"):
            await self.makedirs(dst.parent)

        src_url = self.build_url(src)
        dst_url = self.build_url(dst)
        headers = {
            "Destination": dst_url,
            "Overwrite": "T" if overwrite else "F",
            "Depth": "infinity",
        }
        resp = await self._request("COPY", src_url, headers=headers)
        if resp.status_code not in (200, 201, 204):
            raise WebDavError(f"服务端复制失败 {src} -> {dst}: HTTP {resp.status_code}", resp.status_code)

    async def delete(self, remote_path: str | PurePosixPath, *, missing_ok: bool = True) -> None:
        target = normalize_posix_path(remote_path)
        if target == PurePosixPath("/"):
            raise WebDavError("禁止删除 WebDAV 根目录 '/'", 400)
        url = self.build_url(target)
        resp = await self._request("DELETE", url)
        if resp.status_code == 404 and missing_ok:
            return
        if resp.status_code in (301, 400):
            resp = await self._request("DELETE", self.build_url(target, trailing_slash=True))
            if resp.status_code == 404 and missing_ok:
                return
        if resp.status_code not in (200, 202, 204):
            raise WebDavError(f"删除远程路径失败 {target}: HTTP {resp.status_code}", resp.status_code)

    def stream_response_args(self, remote_path: str | PurePosixPath) -> tuple[str, httpx.Auth | None, bool, float]:
        return (self.build_url(remote_path), self._build_auth(), self.verify_ssl, self.timeout)

    def parent_rel_posix(self, remote_path: str | PurePosixPath) -> str:
        return posixpath.dirname(normalize_posix_path(remote_path).as_posix())
