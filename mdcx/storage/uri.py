from __future__ import annotations

import posixpath
import re
from pathlib import Path, PurePosixPath

WEBDAV_PREFIX = "webdav://"
_WEBDAV_MANGLED_RE = re.compile(r"^webdav:[\\/]+([^\\/]+)(.*)$", re.IGNORECASE)
_PROFILE_ID_RE = re.compile(r"^[a-zA-Z0-9._-]{1,64}$")


def validate_profile_id(profile_id: str) -> str:
    cleaned = profile_id.strip()
    if not _PROFILE_ID_RE.match(cleaned):
        raise ValueError("存储源 ID 仅支持 1-64 位字母、数字、点、下划线和短横线")
    return cleaned


def normalize_posix_path(path: str | PurePosixPath) -> PurePosixPath:
    """将远程路径规范化为以 '/' 开头的安全 POSIX 路径，防止 '..' 目录穿越。"""
    raw = str(path).replace("\\", "/").strip()
    if not raw or raw in (".", "/"):
        return PurePosixPath("/")
    norm = posixpath.normpath("/" + raw.lstrip("/"))
    if norm in (".", "//"):
        norm = "/"
    # 防止任何残余 .. 段
    parts = [p for p in norm.split("/") if p and p not in (".", "..")]
    return PurePosixPath("/" + "/".join(parts)) if parts else PurePosixPath("/")


def join_remote_path(base: str | PurePosixPath, *parts: str | PurePosixPath) -> PurePosixPath:
    base_norm = normalize_posix_path(base)
    joined = str(base_norm)
    for part in parts:
        seg = str(part).replace("\\", "/").strip("/")
        if seg:
            joined = posixpath.join(joined, seg)
    return normalize_posix_path(joined)


def is_webdav_uri(value: str | Path | None) -> bool:
    if value is None:
        return False
    s = str(value).strip()
    if not s:
        return False
    return bool(_WEBDAV_MANGLED_RE.match(s))


def parse_webdav_uri(value: str | Path) -> tuple[str, PurePosixPath]:
    s = str(value).strip()
    m = _WEBDAV_MANGLED_RE.match(s)
    if not m:
        raise ValueError(f"无效的 WebDAV URI: {value}")
    profile_id = validate_profile_id(m.group(1))
    remote_part = m.group(2) or "/"
    return profile_id, normalize_posix_path(remote_part)


def format_webdav_uri(profile_id: str, remote_path: str | PurePosixPath = "/") -> WebDavUri:
    pid = validate_profile_id(profile_id)
    rpath = normalize_posix_path(remote_path)
    return WebDavUri(f"{WEBDAV_PREFIX}{pid}{rpath.as_posix()}")


def normalize_webdav_uri(value: str | Path) -> WebDavUri:
    profile_id, remote_path = parse_webdav_uri(value)
    return format_webdav_uri(profile_id, remote_path)


class WebDavUri(str):
    """不可变 str 子类，表示规范化的 webdav://<profile_id>/<path> URI。

    同时兼容 str 序列化（避免 Windows Path 将 '//' 折叠为 '\\'）
    以及常用 Path 属性（name/stem/suffix/parent/as_posix/truediv）。
    """

    profile_id: str
    remote_path: PurePosixPath

    def __new__(cls, raw: str | Path) -> WebDavUri:
        profile_id, remote_path = parse_webdav_uri(raw)
        canonical = f"{WEBDAV_PREFIX}{profile_id}{remote_path.as_posix()}"
        obj = super().__new__(cls, canonical)
        obj.profile_id = profile_id
        obj.remote_path = remote_path
        return obj

    @property
    def name(self) -> str:
        return self.remote_path.name

    @property
    def stem(self) -> str:
        return self.remote_path.stem

    @property
    def suffix(self) -> str:
        return self.remote_path.suffix

    @property
    def parent(self) -> WebDavUri:
        return format_webdav_uri(self.profile_id, self.remote_path.parent)

    def as_posix(self) -> str:
        return str(self)

    def with_suffix(self, suffix: str) -> WebDavUri:
        return format_webdav_uri(self.profile_id, self.remote_path.with_suffix(suffix))

    def with_name(self, name: str) -> WebDavUri:
        return format_webdav_uri(self.profile_id, self.remote_path.with_name(name))

    def __truediv__(self, other: str | PurePosixPath) -> WebDavUri:
        return format_webdav_uri(self.profile_id, join_remote_path(self.remote_path, other))
