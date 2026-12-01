from __future__ import annotations

import json
import os
import secrets
import threading
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from ..config.manager import manager
from .uri import normalize_posix_path, validate_profile_id
from .webdav import WebDavClient


class WebDavProfile(BaseModel):
    id: str = Field(..., description="唯一存储源 ID，用于构造 webdav://<id>/path URI")
    name: str = Field(..., min_length=1, max_length=80, description="显示名称，如 '群晖 NAS 媒体库'")
    url: str = Field(..., min_length=8, description="WebDAV 服务地址，如 https://nas.local:5006")
    username: str = Field(default="", description="WebDAV 用户名")
    password: str = Field(default="", description="WebDAV 密码")
    root_path: str = Field(default="/", description="WebDAV 逻辑根目录，默认为 '/'")
    verify_ssl: bool = Field(default=True, description="是否校验证书（自签名证书可关闭）")
    timeout: float = Field(default=30.0, ge=3.0, le=300.0, description="单次请求超时时间（秒）")
    auth_type: Literal["auto", "basic", "digest"] = Field(default="auto", description="HTTP 认证方式")
    enabled: bool = Field(default=True, description="是否启用该存储源")

    @field_validator("id")
    @classmethod
    def _check_id(cls, v: str) -> str:
        return validate_profile_id(v)

    @field_validator("url")
    @classmethod
    def _check_url(cls, v: str) -> str:
        cleaned = v.strip().rstrip("/")
        if not cleaned.startswith(("http://", "https://")):
            raise ValueError("WebDAV 地址必须以 http:// 或 https:// 开头")
        return cleaned

    @field_validator("root_path")
    @classmethod
    def _check_root_path(cls, v: str) -> str:
        return normalize_posix_path(v or "/").as_posix()

    def to_public(self) -> WebDavProfilePublic:
        return WebDavProfilePublic(
            id=self.id,
            name=self.name,
            url=self.url,
            username=self.username,
            has_password=bool(self.password),
            root_path=self.root_path,
            verify_ssl=self.verify_ssl,
            timeout=self.timeout,
            auth_type=self.auth_type,
            enabled=self.enabled,
        )


class WebDavProfilePublic(BaseModel):
    id: str
    name: str
    url: str
    username: str = ""
    has_password: bool = False
    root_path: str = "/"
    verify_ssl: bool = True
    timeout: float = 30.0
    auth_type: Literal["auto", "basic", "digest"] = "auto"
    enabled: bool = True


class WebDavRegistry:
    """持久化管理多台 NAS WebDAV 存储源配置。"""

    def __init__(self, store_path: Path | None = None):
        self._override_path = store_path
        self._lock = threading.RLock()

    @property
    def store_path(self) -> Path:
        if self._override_path is not None:
            return self._override_path
        return Path(manager.data_folder) / "webdav_profiles.json"

    def _load_unlocked(self) -> dict[str, WebDavProfile]:
        p = self.store_path
        if not p.is_file():
            return {}
        try:
            raw = json.loads(p.read_text(encoding="utf-8"))
            items = raw.get("profiles", []) if isinstance(raw, dict) else []
            result: dict[str, WebDavProfile] = {}
            for item in items:
                try:
                    prof = WebDavProfile.model_validate(item)
                    result[prof.id] = prof
                except Exception:
                    continue
            return result
        except Exception:
            return {}

    def _save_unlocked(self, profiles: dict[str, WebDavProfile]) -> None:
        p = self.store_path
        p.parent.mkdir(parents=True, exist_ok=True)
        payload = {"profiles": [prof.model_dump() for prof in profiles.values()]}
        tmp = p.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, p)

    def list_profiles(self) -> list[WebDavProfile]:
        with self._lock:
            return list(self._load_unlocked().values())

    def list_public_profiles(self) -> list[WebDavProfilePublic]:
        return [p.to_public() for p in self.list_profiles()]

    def get_profile(self, profile_id: str) -> WebDavProfile | None:
        with self._lock:
            return self._load_unlocked().get(profile_id)

    def create_profile(
        self,
        *,
        name: str,
        url: str,
        username: str = "",
        password: str = "",
        root_path: str = "/",
        verify_ssl: bool = True,
        timeout: float = 30.0,
        auth_type: Literal["auto", "basic", "digest"] = "auto",
        enabled: bool = True,
        profile_id: str | None = None,
    ) -> WebDavProfile:
        with self._lock:
            profiles = self._load_unlocked()
            pid = validate_profile_id(profile_id) if profile_id else f"nas-{secrets.token_hex(3)}"
            if pid in profiles:
                raise ValueError(f"存储源 ID 已存在: {pid}")
            prof = WebDavProfile(
                id=pid,
                name=name.strip(),
                url=url,
                username=username,
                password=password,
                root_path=root_path,
                verify_ssl=verify_ssl,
                timeout=timeout,
                auth_type=auth_type,
                enabled=enabled,
            )
            profiles[pid] = prof
            self._save_unlocked(profiles)
            return prof

    def update_profile(
        self,
        profile_id: str,
        *,
        name: str | None = None,
        url: str | None = None,
        username: str | None = None,
        password: str | None = None,
        root_path: str | None = None,
        verify_ssl: bool | None = None,
        timeout: float | None = None,
        auth_type: Literal["auto", "basic", "digest"] | None = None,
        enabled: bool | None = None,
    ) -> WebDavProfile:
        with self._lock:
            profiles = self._load_unlocked()
            existing = profiles.get(profile_id)
            if existing is None:
                raise KeyError(f"未找到 WebDAV 存储源: {profile_id}")
            updated = WebDavProfile(
                id=existing.id,
                name=name.strip() if name is not None else existing.name,
                url=url if url is not None else existing.url,
                username=username if username is not None else existing.username,
                # 传入 None 表示保持原密码不变
                password=password if password is not None else existing.password,
                root_path=root_path if root_path is not None else existing.root_path,
                verify_ssl=verify_ssl if verify_ssl is not None else existing.verify_ssl,
                timeout=timeout if timeout is not None else existing.timeout,
                auth_type=auth_type if auth_type is not None else existing.auth_type,
                enabled=enabled if enabled is not None else existing.enabled,
            )
            profiles[profile_id] = updated
            self._save_unlocked(profiles)
            return updated

    def delete_profile(self, profile_id: str) -> bool:
        with self._lock:
            profiles = self._load_unlocked()
            if profile_id not in profiles:
                return False
            del profiles[profile_id]
            self._save_unlocked(profiles)
            return True

    def create_client(self, profile_id: str) -> WebDavClient:
        prof = self.get_profile(profile_id)
        if prof is None:
            raise KeyError(f"未找到 WebDAV 存储源: {profile_id}")
        if not prof.enabled:
            raise ValueError(f"WebDAV 存储源已禁用: {prof.name}")
        return WebDavClient(
            url=prof.url,
            username=prof.username,
            password=prof.password,
            root_path=prof.root_path,
            verify_ssl=prof.verify_ssl,
            timeout=prof.timeout,
            auth_type=prof.auth_type,
        )


webdav_registry = WebDavRegistry()
