from __future__ import annotations

import mimetypes
import os
import shutil
import tempfile
import urllib.parse
from datetime import datetime
from pathlib import Path, PurePosixPath
from typing import Annotated, Literal

import httpx
from fastapi import APIRouter, HTTPException, Query, Request, status
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

from mdcx.config.enums import DrainLeftoverAction
from mdcx.config.manager import manager
from mdcx.server.signals import signal as server_signal
from mdcx.storage import (
    WebDavError,
    WebDavProfilePublic,
    format_webdav_uri,
    is_webdav_uri,
    join_remote_path,
    normalize_webdav_uri,
    parse_webdav_uri,
    webdav_registry,
)

from ...config import SAFE_DIRS
from .utils import check_path_access

router = APIRouter(prefix="/files", tags=["文件管理"])

ALLOWED_IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"}
ALLOWED_TEXT_EXTS = {".nfo", ".txt", ".srt", ".ass", ".ssa", ".vtt", ".xml", ".json", ".log", ".ini", ".md", ".yaml", ".yml"}
MAX_TEXT_BYTES = 2 * 1024 * 1024  # 2MB


class FileItem(BaseModel):
    """Represents a file or directory item (local or WebDAV)."""

    name: str = Field(..., description="The name of the file or directory.")
    path: str = Field(..., description="Absolute local path or canonical webdav://<id>/path URI.")
    type: Literal["file", "directory"] = Field(..., description="The type of the item. 'file' or 'directory'.")
    size: int | None = Field(default=None, description="The size of the file in bytes. Omitted for directories.")
    last_modified: datetime | None = None


class FileListResponse(BaseModel):
    """The response structure for the file list endpoint."""

    items: list[FileItem] = Field(
        ..., description="指定路径下的文件和目录列表. 先目录后文件, 均按名称排序且不区分大小写."
    )
    total: int = Field(..., description="路径下的文件和目录总数. 若大于 len(data) 说明 data 因文件过多被截断.")


class StorageRootItem(BaseModel):
    id: str
    name: str
    kind: Literal["local", "webdav"]
    path: str
    url: str = ""
    enabled: bool = True


class StorageRootsResponse(BaseModel):
    local_roots: list[StorageRootItem]
    webdav_roots: list[StorageRootItem]
    webdav_profiles: list[WebDavProfilePublic]
    current_media_path: str
    current_media_paths: list[str]
    current_success_folder: str
    current_failed_folder: str
    drain_source_dir: bool
    drain_leftover_action: str


class MkdirBody(BaseModel):
    parent: str = Field(..., description="父目录路径（本地或 webdav://）")
    name: str = Field(..., min_length=1, max_length=255, description="新文件夹名称")


class RenameBody(BaseModel):
    path: str = Field(..., description="原文件/目录路径")
    new_name: str = Field(..., min_length=1, max_length=255, description="新名称（不含路径分隔符）")


class MoveBody(BaseModel):
    sources: list[str] = Field(..., min_length=1, description="源文件/目录路径列表")
    destination_dir: str = Field(..., description="目标目录路径")
    overwrite: bool = Field(default=True, description="同名时是否覆盖")


class CopyBody(BaseModel):
    source: str = Field(..., description="源文件/目录路径")
    destination_dir: str = Field(..., description="目标目录路径")
    overwrite: bool = Field(default=True)


class DeleteBody(BaseModel):
    paths: list[str] = Field(..., min_length=1, description="待删除的文件/目录路径列表")


class TextFileResponse(BaseModel):
    path: str
    name: str
    content: str
    size: int


class SaveTextBody(BaseModel):
    path: str
    content: str


class SetMediaPathBody(BaseModel):
    path: str = Field(..., min_length=1, description="新的待刮削目录路径（本地或 webdav://）")


class UpdateScrapeDirsBody(BaseModel):
    media_paths: list[str] | None = Field(default=None, description="全量替换待刮削目录列表（支持多选）")
    add_media_paths: list[str] | None = Field(default=None, description="追加一个或多个待刮削目录")
    remove_media_paths: list[str] | None = Field(default=None, description="移除一个或多个待刮削目录")
    success_output_folder: str | None = Field(default=None, description="整理成功目录（单选）")
    failed_output_folder: str | None = Field(default=None, description="整理失败目录（单选）")
    drain_source_dir: bool | None = Field(default=None, description="刮削完成后是否清空源目录")
    drain_leftover_action: DrainLeftoverAction | None = Field(default=None, description="源目录残留杂文件处理策略")


class ScrapeDirsResponse(BaseModel):
    message: str
    media_paths: list[str]
    success_output_folder: str
    failed_output_folder: str
    drain_source_dir: bool
    drain_leftover_action: str


def _validate_single_name(name: str) -> str:
    cleaned = name.strip()
    if not cleaned or cleaned in (".", "..") or "/" in cleaned or "\\" in cleaned:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="文件名/目录名不合法，不能包含路径分隔符或 '..'")
    return cleaned


def get_allowed_media_dirs() -> list[Path]:
    dirs: list[Path] = list(SAFE_DIRS)
    raw_candidates = [
        *manager.config.get_media_paths(),
        manager.config.success_output_folder,
        manager.config.failed_output_folder,
        manager.config.softlink_path,
    ]
    for raw in raw_candidates:
        if raw and not is_webdav_uri(raw):
            p = Path(raw)
            if not p.is_absolute():
                p = Path(manager.data_folder) / p
            if p.exists():
                dirs.append(p.resolve())
    return dirs


def _resolve_safe_local(path: str, *, strict: bool = True) -> Path:
    p = Path(path)
    try:
        if p.is_absolute():
            target = p.resolve(strict=strict)
        else:
            target = (SAFE_DIRS[0] / p).resolve(strict=strict)
    except OSError:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="路径解析失败, 可能不存在或无访问权限")
    check_path_access(target, *get_allowed_media_dirs())
    return target


def _handle_webdav_exception(e: Exception) -> HTTPException:
    if isinstance(e, KeyError):
        return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e))
    if isinstance(e, ValueError):
        return HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
    if isinstance(e, WebDavError):
        code = e.status_code if e.status_code in (400, 401, 403, 404, 409) else status.HTTP_502_BAD_GATEWAY
        return HTTPException(status_code=code, detail=str(e))
    return HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(e))


@router.get("/roots", summary="获取本地与 WebDAV 存储根列表", operation_id="listStorageRoots")
async def list_storage_roots() -> StorageRootsResponse:
    local_roots = [
        StorageRootItem(
            id=f"local-{idx}",
            name=d.name or d.as_posix(),
            kind="local",
            path=d.as_posix(),
        )
        for idx, d in enumerate(SAFE_DIRS)
    ]
    profiles = webdav_registry.list_public_profiles()
    webdav_roots = [
        StorageRootItem(
            id=p.id,
            name=p.name,
            kind="webdav",
            path=format_webdav_uri(p.id, "/"),
            url=p.url,
            enabled=p.enabled,
        )
        for p in profiles
    ]
    return StorageRootsResponse(
        local_roots=local_roots,
        webdav_roots=webdav_roots,
        webdav_profiles=profiles,
        current_media_path=manager.config.media_path,
        current_media_paths=manager.config.get_media_paths(),
        current_success_folder=manager.config.success_output_folder,
        current_failed_folder=manager.config.failed_output_folder,
        drain_source_dir=manager.config.drain_source_dir,
        drain_leftover_action=manager.config.drain_leftover_action.value,
    )


@router.get("/list", summary="列出文件和目录（支持本地与 WebDAV）", operation_id="listFiles")
async def list_files(
    path: Annotated[str, Query(description="服务器本地路径或 webdav://<profile_id>/path URI")],
) -> FileListResponse:
    if is_webdav_uri(path):
        try:
            profile_id, remote_path = parse_webdav_uri(path)
            async with webdav_registry.create_client(profile_id) as client:
                entries = await client.list_dir(remote_path)
            items = [
                FileItem(
                    name=e.name,
                    path=format_webdav_uri(profile_id, e.path),
                    type="directory" if e.is_dir else "file",
                    size=None if e.is_dir else e.size,
                    last_modified=e.last_modified,
                )
                for e in entries
            ]
            total = len(items)
            return FileListResponse(items=items[:1000], total=total)
        except Exception as e:
            raise _handle_webdav_exception(e)

    target_path = _resolve_safe_local(path, strict=True)
    if not target_path.is_dir():
        target_path = target_path.parent
    if not target_path.exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"指定路径 {path} 不存在.")

    try:
        items = []
        for entry in os.scandir(target_path):
            entry_path = Path(entry.path)
            item_type = "directory" if entry.is_dir() else "file"
            item = FileItem(name=entry.name, path=str(entry_path.as_posix()), type=item_type)
            try:
                stat_result = entry.stat()
                item.last_modified = datetime.fromtimestamp(stat_result.st_mtime)
                if item_type == "file":
                    item.size = stat_result.st_size
            except (OSError, FileNotFoundError):
                pass
            items.append(item)

        items.sort(key=lambda x: (x.type != "directory", x.name.lower()))
        total = len(items)
        return FileListResponse(items=items[:1000], total=total)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=f"An unexpected error occurred: {str(e)}"
        )


@router.get("/image", summary="安全预览图片（支持本地与 WebDAV）", operation_id="getLocalImage")
async def get_local_image(path: Annotated[str, Query(description="本地图片绝对路径或 webdav:// 图片 URI")]):
    if is_webdav_uri(path):
        try:
            profile_id, remote_path = parse_webdav_uri(path)
            if remote_path.suffix.lower() not in ALLOWED_IMAGE_EXTS:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="仅允许预览图片文件.")
            async with webdav_registry.create_client(profile_id) as client:
                data = await client.read_bytes(remote_path)
            media_type = mimetypes.guess_type(remote_path.name)[0] or "image/jpeg"
            return Response(content=data, media_type=media_type, headers={"Cache-Control": "private, max-age=60"})
        except HTTPException:
            raise
        except Exception as e:
            raise _handle_webdav_exception(e)

    p = Path(path)
    if p.suffix.lower() not in ALLOWED_IMAGE_EXTS:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="仅允许预览图片文件.")
    try:
        resolved = p.resolve(strict=True)
    except OSError:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="图片文件不存在.")

    check_path_access(resolved, *get_allowed_media_dirs())
    if not resolved.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="图片文件不存在.")
    return FileResponse(resolved)


@router.post("/mkdir", summary="新建文件夹（支持本地与 WebDAV）", operation_id="createDirectory")
async def create_directory(body: MkdirBody):
    name = _validate_single_name(body.name)
    if is_webdav_uri(body.parent):
        try:
            profile_id, parent_path = parse_webdav_uri(body.parent)
            target = join_remote_path(parent_path, name)
            async with webdav_registry.create_client(profile_id) as client:
                await client.mkdir(target)
            return {"message": f"已创建远程目录: {name}", "path": format_webdav_uri(profile_id, target)}
        except Exception as e:
            raise _handle_webdav_exception(e)

    parent_local = _resolve_safe_local(body.parent, strict=True)
    if not parent_local.is_dir():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="父路径不是目录")
    target_local = (parent_local / name).resolve()
    check_path_access(target_local, *get_allowed_media_dirs())
    target_local.mkdir(parents=False, exist_ok=True)
    return {"message": f"已创建目录: {name}", "path": target_local.as_posix()}


@router.post("/rename", summary="重命名文件或目录（支持本地与 WebDAV 服务端 MOVE）", operation_id="renameFile")
async def rename_file(body: RenameBody):
    new_name = _validate_single_name(body.new_name)
    if is_webdav_uri(body.path):
        try:
            profile_id, old_path = parse_webdav_uri(body.path)
            if old_path == PurePosixPath("/"):
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="禁止重命名根目录")
            new_path = old_path.with_name(new_name)
            async with webdav_registry.create_client(profile_id) as client:
                await client.move(old_path, new_path, overwrite=False, ensure_parent=False)
            return {"message": f"已重命名为 {new_name}", "path": format_webdav_uri(profile_id, new_path)}
        except HTTPException:
            raise
        except Exception as e:
            raise _handle_webdav_exception(e)

    src = _resolve_safe_local(body.path, strict=True)
    dst = src.with_name(new_name)
    check_path_access(dst, *get_allowed_media_dirs())
    if dst.exists() and dst != src:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"目标名称已存在: {new_name}")
    src.rename(dst)
    return {"message": f"已重命名为 {new_name}", "path": dst.as_posix()}


@router.post("/move", summary="批量移动文件或目录（支持本地与 WebDAV 服务端零流量 MOVE）", operation_id="moveFiles")
async def move_files(body: MoveBody):
    dst_is_wd = is_webdav_uri(body.destination_dir)
    moved: list[str] = []

    if dst_is_wd:
        try:
            dst_pid, dst_dir = parse_webdav_uri(body.destination_dir)
            async with webdav_registry.create_client(dst_pid) as client:
                await client.makedirs(dst_dir)
                for src_raw in body.sources:
                    if not is_webdav_uri(src_raw):
                        raise HTTPException(
                            status_code=status.HTTP_400_BAD_REQUEST,
                            detail="暂不支持跨本地与 WebDAV 直接移动，请使用上传或下载。",
                        )
                    src_pid, src_path = parse_webdav_uri(src_raw)
                    if src_pid != dst_pid:
                        raise HTTPException(
                            status_code=status.HTTP_400_BAD_REQUEST,
                            detail="批量移动仅支持同一 WebDAV 存储源内服务端秒移。",
                        )
                    if src_path == PurePosixPath("/"):
                        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="禁止移动根目录")
                    target_path = join_remote_path(dst_dir, src_path.name)
                    await client.move(src_path, target_path, overwrite=body.overwrite, ensure_parent=False)
                    moved.append(format_webdav_uri(dst_pid, target_path))
            return {"message": f"已移动 {len(moved)} 项", "moved": moved}
        except HTTPException:
            raise
        except Exception as e:
            raise _handle_webdav_exception(e)

    dst_local = _resolve_safe_local(body.destination_dir, strict=True)
    if not dst_local.is_dir():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="目标路径不是目录")
    for src_raw in body.sources:
        if is_webdav_uri(src_raw):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="无法将 WebDAV 文件直接移动至本地目录")
        src_local = _resolve_safe_local(src_raw, strict=True)
        target = dst_local / src_local.name
        check_path_access(target, *get_allowed_media_dirs())
        if target.exists() and target != src_local:
            if not body.overwrite:
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"目标已存在: {target.name}")
            if target.is_dir():
                shutil.rmtree(target)
            else:
                target.unlink()
        shutil.move(str(src_local), str(target))
        moved.append(target.as_posix())
    return {"message": f"已移动 {len(moved)} 项", "moved": moved}


@router.post("/copy", summary="复制文件或目录（支持本地与 WebDAV 服务端 COPY）", operation_id="copyFile")
async def copy_file(body: CopyBody):
    if is_webdav_uri(body.source) and is_webdav_uri(body.destination_dir):
        try:
            src_pid, src_path = parse_webdav_uri(body.source)
            dst_pid, dst_dir = parse_webdav_uri(body.destination_dir)
            if src_pid != dst_pid:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="仅支持同一 WebDAV 存储源内复制")
            target = join_remote_path(dst_dir, src_path.name)
            async with webdav_registry.create_client(src_pid) as client:
                await client.copy(src_path, target, overwrite=body.overwrite)
            return {"message": f"已复制至 {target}", "path": format_webdav_uri(src_pid, target)}
        except HTTPException:
            raise
        except Exception as e:
            raise _handle_webdav_exception(e)

    if is_webdav_uri(body.source) or is_webdav_uri(body.destination_dir):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="不支持跨本地与 WebDAV 直接复制")

    src_local = _resolve_safe_local(body.source, strict=True)
    dst_dir_local = _resolve_safe_local(body.destination_dir, strict=True)
    target = dst_dir_local / src_local.name
    check_path_access(target, *get_allowed_media_dirs())
    if src_local.is_dir():
        shutil.copytree(src_local, target, dirs_exist_ok=body.overwrite)
    else:
        shutil.copy2(src_local, target)
    return {"message": f"已复制至 {target.as_posix()}", "path": target.as_posix()}


@router.post("/delete", summary="批量删除文件或目录（支持本地与 WebDAV）", operation_id="deleteFiles")
async def delete_files(body: DeleteBody):
    deleted_count = 0
    for raw in body.paths:
        if is_webdav_uri(raw):
            try:
                profile_id, remote_path = parse_webdav_uri(raw)
                if remote_path == PurePosixPath("/"):
                    raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="禁止删除 WebDAV 根目录")
                async with webdav_registry.create_client(profile_id) as client:
                    await client.delete(remote_path, missing_ok=False)
                deleted_count += 1
            except HTTPException:
                raise
            except Exception as e:
                raise _handle_webdav_exception(e)
        else:
            target = _resolve_safe_local(raw, strict=True)
            if target in SAFE_DIRS:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="禁止删除受保护的根目录")
            if target.is_dir():
                shutil.rmtree(target)
            else:
                target.unlink()
            deleted_count += 1
    return {"message": f"已删除 {deleted_count} 项", "deleted": deleted_count}


@router.get("/text", summary="读取文本/NFO/字幕文件内容（支持本地与 WebDAV）", operation_id="readTextFile")
async def read_text_file(path: Annotated[str, Query(description="本地文件路径或 webdav:// URI")]) -> TextFileResponse:
    if is_webdav_uri(path):
        try:
            profile_id, remote_path = parse_webdav_uri(path)
            if remote_path.suffix.lower() not in ALLOWED_TEXT_EXTS:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="仅支持在线查看文本/NFO/字幕文件")
            async with webdav_registry.create_client(profile_id) as client:
                st = await client.stat(remote_path)
                if st is None or st.is_dir:
                    raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="远程文件不存在")
                if st.size is not None and st.size > MAX_TEXT_BYTES:
                    raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="文本文件超过 2MB 上限")
                data = await client.read_bytes(remote_path)
            return TextFileResponse(
                path=format_webdav_uri(profile_id, remote_path),
                name=remote_path.name,
                content=data.decode("utf-8", errors="replace"),
                size=len(data),
            )
        except HTTPException:
            raise
        except Exception as e:
            raise _handle_webdav_exception(e)

    target = _resolve_safe_local(path, strict=True)
    if target.suffix.lower() not in ALLOWED_TEXT_EXTS:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="仅支持在线查看文本/NFO/字幕文件")
    if not target.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="文件不存在")
    if target.stat().st_size > MAX_TEXT_BYTES:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="文本文件超过 2MB 上限")
    data = target.read_bytes()
    return TextFileResponse(
        path=target.as_posix(),
        name=target.name,
        content=data.decode("utf-8", errors="replace"),
        size=len(data),
    )


@router.put("/text", summary="保存文本/NFO/字幕文件内容（支持本地与 WebDAV）", operation_id="saveTextFile")
async def save_text_file(body: SaveTextBody):
    encoded = body.content.encode("utf-8")
    if len(encoded) > MAX_TEXT_BYTES:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="保存内容超过 2MB 上限")

    if is_webdav_uri(body.path):
        try:
            profile_id, remote_path = parse_webdav_uri(body.path)
            if remote_path.suffix.lower() not in ALLOWED_TEXT_EXTS:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="仅支持保存文本/NFO/字幕文件")
            async with webdav_registry.create_client(profile_id) as client:
                await client.write_bytes(remote_path, encoded, ensure_parent=True)
            server_signal.show_log_text(f"💾 已保存 WebDAV 文本文件: {remote_path}")
            return {"message": f"已保存 {remote_path.name}", "size": len(encoded)}
        except HTTPException:
            raise
        except Exception as e:
            raise _handle_webdav_exception(e)

    target = _resolve_safe_local(body.path, strict=False)
    if target.suffix.lower() not in ALLOWED_TEXT_EXTS:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="仅支持保存文本/NFO/字幕文件")
    target.write_bytes(encoded)
    return {"message": f"已保存 {target.name}", "size": len(encoded)}


@router.get("/download", summary="流式下载文件（支持本地与 WebDAV）", operation_id="downloadFile")
async def download_file(path: Annotated[str, Query(description="本地文件路径或 webdav:// URI")]):
    if is_webdav_uri(path):
        try:
            profile_id, remote_path = parse_webdav_uri(path)
            client = webdav_registry.create_client(profile_id)
            url, auth, verify_ssl, timeout = client.stream_response_args(remote_path)
            await client.close()

            async def _stream():
                async with httpx.AsyncClient(verify=verify_ssl, timeout=timeout, follow_redirects=True) as hc:
                    async with hc.stream("GET", url, auth=auth) as resp:
                        if resp.status_code not in (200, 206):
                            raise WebDavError(f"下载失败: HTTP {resp.status_code}", resp.status_code)
                        async for chunk in resp.aiter_bytes(chunk_size=131072):
                            yield chunk

            encoded_name = urllib.parse.quote(remote_path.name)
            media_type = mimetypes.guess_type(remote_path.name)[0] or "application/octet-stream"
            return StreamingResponse(
                _stream(),
                media_type=media_type,
                headers={"Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}"},
            )
        except Exception as e:
            raise _handle_webdav_exception(e)

    target = _resolve_safe_local(path, strict=True)
    if not target.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="文件不存在")
    return FileResponse(target, filename=target.name)


@router.post("/upload", summary="流式上传文件到指定目录（支持本地与 WebDAV）", operation_id="uploadFile")
async def upload_file(
    request: Request,
    dir_path: Annotated[str, Query(description="目标目录路径（本地或 webdav://）")],
    filename: Annotated[str, Query(description="上传文件名")],
):
    safe_name = _validate_single_name(filename)
    if is_webdav_uri(dir_path):
        try:
            profile_id, remote_dir = parse_webdav_uri(dir_path)
            target_remote = join_remote_path(remote_dir, safe_name)
            with tempfile.NamedTemporaryFile(prefix="mdcx_up_", delete=False) as tf:
                tmp_path = Path(tf.name)
            try:
                size = 0
                with open(tmp_path, "wb") as f:
                    async for chunk in request.stream():
                        if chunk:
                            f.write(chunk)
                            size += len(chunk)
                async with webdav_registry.create_client(profile_id) as client:
                    await client.upload_file(tmp_path, target_remote, ensure_parent=True)
            finally:
                tmp_path.unlink(missing_ok=True)
            return {
                "message": f"已上传 {safe_name} ({size} bytes)",
                "path": format_webdav_uri(profile_id, target_remote),
                "size": size,
            }
        except Exception as e:
            raise _handle_webdav_exception(e)

    target_dir = _resolve_safe_local(dir_path, strict=True)
    if not target_dir.is_dir():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="目标路径不是目录")
    dst = (target_dir / safe_name).resolve()
    check_path_access(dst, *get_allowed_media_dirs())
    size = 0
    with open(dst, "wb") as f:
        async for chunk in request.stream():
            if chunk:
                f.write(chunk)
                size += len(chunk)
    return {"message": f"已上传 {safe_name} ({size} bytes)", "path": dst.as_posix(), "size": size}


async def _validate_and_normalize_dir(raw: str, *, allow_nonexistent_output: bool = False) -> str:
    cleaned = raw.strip()
    if not cleaned:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="目录路径不能为空")
    if is_webdav_uri(cleaned):
        try:
            profile_id, remote_path = parse_webdav_uri(cleaned)
            async with webdav_registry.create_client(profile_id) as client:
                st = await client.stat(remote_path)
                if st is None:
                    if not allow_nonexistent_output:
                        raise HTTPException(
                            status_code=status.HTTP_404_NOT_FOUND,
                            detail=f"指定的 WebDAV 目录不存在: {cleaned}",
                        )
                elif not st.is_dir:
                    raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"指定路径不是目录: {cleaned}")
            return str(format_webdav_uri(profile_id, remote_path))
        except HTTPException:
            raise
        except Exception as e:
            raise _handle_webdav_exception(e)

    # 兼容相对输出目录名（如 JAV_output / failed）
    p = Path(cleaned)
    if allow_nonexistent_output and not p.is_absolute():
        return cleaned
    target = _resolve_safe_local(cleaned, strict=not allow_nonexistent_output)
    if target.exists() and not target.is_dir():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"指定路径不是有效目录: {cleaned}")
    return target.as_posix()


def _validate_scrape_dir_relations(media_paths: list[str], success_folder: str, failed_folder: str) -> None:
    def _norm_key(p: str) -> str:
        if is_webdav_uri(p):
            return str(normalize_webdav_uri(p)).rstrip("/")
        return p.replace("\\", "/").rstrip("/")

    succ_key = _norm_key(success_folder) if success_folder else ""
    fail_key = _norm_key(failed_folder) if failed_folder else ""
    if succ_key and fail_key and succ_key == fail_key:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="整理成功目录与整理失败目录不能是同一个目录。")

    wd_profiles = {parse_webdav_uri(p)[0] for p in media_paths if is_webdav_uri(p)}
    for mp in media_paths:
        mk = _norm_key(mp)
        if succ_key and mk == succ_key:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"待刮削目录不能与整理成功目录相同: {mp}")
        if fail_key and mk == fail_key:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"待刮削目录不能与整理失败目录相同: {mp}")

    if wd_profiles:
        if len(wd_profiles) > 1:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="多个 WebDAV 待刮削目录需位于同一个 NAS 存储源下，才能统一通过服务端零流量 MOVE 整理。",
            )
        src_pid = next(iter(wd_profiles))
        if is_webdav_uri(success_folder) and parse_webdav_uri(success_folder)[0] != src_pid:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="整理成功目录与待刮削目录不在同一个 WebDAV 存储源下，无法执行服务端零流量移动。",
            )
        if is_webdav_uri(failed_folder) and parse_webdav_uri(failed_folder)[0] != src_pid:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="整理失败目录与待刮削目录不在同一个 WebDAV 存储源下，无法执行服务端零流量移动。",
            )


@router.put("/scrape-dirs", summary="更新多选待刮削目录、成功/失败输出目录与清空策略", operation_id="updateScrapeDirs")
async def update_scrape_dirs(body: UpdateScrapeDirsBody) -> ScrapeDirsResponse:
    current_paths = list(manager.config.get_media_paths())

    if body.media_paths is not None:
        next_paths: list[str] = []
        for raw in body.media_paths:
            norm = await _validate_and_normalize_dir(raw, allow_nonexistent_output=False)
            if norm not in next_paths:
                next_paths.append(norm)
    else:
        next_paths = current_paths
        if body.add_media_paths:
            for raw in body.add_media_paths:
                norm = await _validate_and_normalize_dir(raw, allow_nonexistent_output=False)
                if norm not in next_paths:
                    next_paths.append(norm)
        if body.remove_media_paths:
            remove_keys = {
                str(normalize_webdav_uri(r)) if is_webdav_uri(r) else r.replace("\\", "/").rstrip("/")
                for r in body.remove_media_paths
            }
            next_paths = [
                p
                for p in next_paths
                if (str(normalize_webdav_uri(p)) if is_webdav_uri(p) else p.replace("\\", "/").rstrip("/")) not in remove_keys
            ]

    next_success = (
        await _validate_and_normalize_dir(body.success_output_folder, allow_nonexistent_output=True)
        if body.success_output_folder is not None
        else manager.config.success_output_folder
    )
    next_failed = (
        await _validate_and_normalize_dir(body.failed_output_folder, allow_nonexistent_output=True)
        if body.failed_output_folder is not None
        else manager.config.failed_output_folder
    )

    _validate_scrape_dir_relations(next_paths, next_success, next_failed)

    manager.config.media_paths = next_paths
    if next_paths:
        manager.config.media_path = next_paths[0]
    manager.config.success_output_folder = next_success
    manager.config.failed_output_folder = next_failed
    if body.drain_source_dir is not None:
        manager.config.drain_source_dir = body.drain_source_dir
    if body.drain_leftover_action is not None:
        manager.config.drain_leftover_action = body.drain_leftover_action

    manager.save()
    server_signal.show_log_text(
        f"📂 已更新目录配置：待刮削 {len(next_paths)} 个，成功 -> {next_success}，失败 -> {next_failed}"
    )
    return ScrapeDirsResponse(
        message=f"目录配置已保存（待刮削目录 {len(next_paths)} 个）",
        media_paths=next_paths,
        success_output_folder=next_success,
        failed_output_folder=next_failed,
        drain_source_dir=manager.config.drain_source_dir,
        drain_leftover_action=manager.config.drain_leftover_action.value,
    )


@router.post("/set-media-path", summary="将指定本地或 WebDAV 目录设为当前待刮削媒体目录", operation_id="setMediaPath")
async def set_media_path(body: SetMediaPathBody):
    canonical = await _validate_and_normalize_dir(body.path, allow_nonexistent_output=False)
    manager.config.media_paths = [canonical]
    manager.config.media_path = canonical
    manager.save()
    server_signal.show_log_text(f"📂 已切换待刮削媒体目录为: {canonical}")
    return {"message": f"已将待刮削目录切换为 {canonical}", "media_path": canonical}
