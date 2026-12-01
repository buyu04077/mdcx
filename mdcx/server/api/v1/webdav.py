from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field

from mdcx.storage import WebDavClient, WebDavProfilePublic, webdav_registry

router = APIRouter(prefix="/webdav", tags=["WebDAV 远程存储"])


class WebDavProfileCreate(BaseModel):
    id: str | None = Field(default=None, description="可选自定义 ID（留空自动生成），用于 webdav://<id>/path")
    name: str = Field(..., min_length=1, max_length=80, description="存储源名称")
    url: str = Field(..., min_length=8, description="WebDAV 地址（http:// 或 https://）")
    username: str = Field(default="", description="用户名")
    password: str = Field(default="", description="密码")
    root_path: str = Field(default="/", description="逻辑根目录，默认 '/'")
    verify_ssl: bool = Field(default=True, description="是否验证 SSL 证书")
    timeout: float = Field(default=30.0, ge=3.0, le=300.0, description="超时（秒）")
    auth_type: Literal["auto", "basic", "digest"] = Field(default="auto", description="认证方式")
    enabled: bool = Field(default=True, description="是否启用")


class WebDavProfileUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    url: str | None = Field(default=None, min_length=8)
    username: str | None = None
    password: str | None = Field(default=None, description="留空/null 表示保持原密码不变")
    root_path: str | None = None
    verify_ssl: bool | None = None
    timeout: float | None = Field(default=None, ge=3.0, le=300.0)
    auth_type: Literal["auto", "basic", "digest"] | None = None
    enabled: bool | None = None


class WebDavProfileListResponse(BaseModel):
    profiles: list[WebDavProfilePublic]
    total: int


class WebDavTestRequest(BaseModel):
    profile_id: str | None = Field(default=None, description="测试已保存的存储源 ID（可被下方字段临时覆盖）")
    url: str | None = None
    username: str | None = None
    password: str | None = None
    root_path: str | None = None
    verify_ssl: bool | None = None
    timeout: float | None = Field(default=None, ge=3.0, le=300.0)
    auth_type: Literal["auto", "basic", "digest"] | None = None


class WebDavTestResponse(BaseModel):
    ok: bool
    status_code: int
    latency_ms: float
    server: str = ""
    dav_header: str = ""
    item_count: int = 0
    message: str


@router.get("/profiles", summary="获取已配置的 WebDAV 存储源列表", operation_id="listWebDavProfiles")
async def list_profiles() -> WebDavProfileListResponse:
    profiles = webdav_registry.list_public_profiles()
    return WebDavProfileListResponse(profiles=profiles, total=len(profiles))


@router.post(
    "/profiles",
    summary="新增 WebDAV 存储源",
    operation_id="createWebDavProfile",
    status_code=status.HTTP_201_CREATED,
)
async def create_profile(body: WebDavProfileCreate) -> WebDavProfilePublic:
    try:
        prof = webdav_registry.create_profile(
            profile_id=body.id,
            name=body.name,
            url=body.url,
            username=body.username,
            password=body.password,
            root_path=body.root_path,
            verify_ssl=body.verify_ssl,
            timeout=body.timeout,
            auth_type=body.auth_type,
            enabled=body.enabled,
        )
        return prof.to_public()
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))


@router.put("/profiles/{profile_id}", summary="更新 WebDAV 存储源", operation_id="updateWebDavProfile")
async def update_profile(profile_id: str, body: WebDavProfileUpdate) -> WebDavProfilePublic:
    try:
        prof = webdav_registry.update_profile(
            profile_id,
            name=body.name,
            url=body.url,
            username=body.username,
            password=body.password,
            root_path=body.root_path,
            verify_ssl=body.verify_ssl,
            timeout=body.timeout,
            auth_type=body.auth_type,
            enabled=body.enabled,
        )
        return prof.to_public()
    except KeyError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))


@router.delete("/profiles/{profile_id}", summary="删除 WebDAV 存储源", operation_id="deleteWebDavProfile")
async def delete_profile(profile_id: str):
    deleted = webdav_registry.delete_profile(profile_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"未找到 WebDAV 存储源: {profile_id}")
    return {"message": f"已删除 WebDAV 存储源: {profile_id}"}


@router.post("/test", summary="测试 WebDAV 连通性与权限", operation_id="testWebDavConnection")
async def test_connection(body: WebDavTestRequest) -> WebDavTestResponse:
    base_prof = webdav_registry.get_profile(body.profile_id) if body.profile_id else None
    if body.profile_id and base_prof is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"未找到 WebDAV 存储源: {body.profile_id}")

    url = body.url if body.url is not None else (base_prof.url if base_prof else "")
    if not url:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="请提供 WebDAV 服务地址")

    username = body.username if body.username is not None else (base_prof.username if base_prof else "")
    password = body.password if body.password is not None else (base_prof.password if base_prof else "")
    root_path = body.root_path if body.root_path is not None else (base_prof.root_path if base_prof else "/")
    verify_ssl = body.verify_ssl if body.verify_ssl is not None else (base_prof.verify_ssl if base_prof else True)
    timeout = body.timeout if body.timeout is not None else (base_prof.timeout if base_prof else 15.0)
    auth_type = body.auth_type if body.auth_type is not None else (base_prof.auth_type if base_prof else "auto")

    try:
        async with WebDavClient(
            url=url,
            username=username,
            password=password,
            root_path=root_path,
            verify_ssl=verify_ssl,
            timeout=timeout,
            auth_type=auth_type,
        ) as client:
            res = await client.test_connection()
            return WebDavTestResponse(
                ok=res.ok,
                status_code=res.status_code,
                latency_ms=res.latency_ms,
                server=res.server,
                dav_header=res.dav_header,
                item_count=res.item_count,
                message=res.message,
            )
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
