import os
from datetime import datetime
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from mdcx.config.manager import manager

from ...config import SAFE_DIRS
from .utils import check_path_access

router = APIRouter(prefix="/files", tags=["文件管理"])

ALLOWED_IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"}


class FileItem(BaseModel):
    """Represents a file or directory item."""

    name: str = Field(..., description="The name of the file or directory.")
    path: str = Field(..., description="The absolute path of the file or directory.")
    type: Literal["file", "directory"] = Field(..., description="The type of the item. 'file' or 'directory'.")
    size: int | None = Field(default=None, description="The size of the file in bytes. Omitted for directories.")
    last_modified: datetime | None = None


class FileListResponse(BaseModel):
    """The response structure for the file list endpoint."""

    items: list[FileItem] = Field(
        ..., description="指定路径下的文件和目录列表. 先目录后文件, 均按名称排序且不区分大小写."
    )
    total: int = Field(..., description="路径下的文件和目录总数. 若大于 len(data) 说明 data 因文件过多被截断.")


def get_allowed_media_dirs() -> list[Path]:
    dirs: list[Path] = list(SAFE_DIRS)
    for raw in (
        manager.config.media_path,
        manager.config.success_output_folder,
        manager.config.failed_output_folder,
        manager.config.softlink_path,
    ):
        if raw:
            p = Path(raw)
            if not p.is_absolute():
                p = Path(manager.data_folder) / p
            if p.exists():
                dirs.append(p.resolve())
    return dirs


@router.get("/list", operation_id="listFiles", summary="列出文件和目录")
async def list_files(
    path: Annotated[str, Query(description="服务器路径. 相对路径将基于 SAFE_DIRS 中的首个路径解析.")],
) -> FileListResponse:
    p = Path(path)
    try:
        if p.is_absolute():
            target_path = p.resolve(strict=True)
        else:
            target_path = (SAFE_DIRS[0] / p).resolve(strict=True)
    except OSError:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="路径解析失败, 可能不存在或无访问权限")

    check_path_access(target_path, *SAFE_DIRS)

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
                mtime = datetime.fromtimestamp(stat_result.st_mtime)
                item.last_modified = mtime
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


@router.get("/image", operation_id="getLocalImage", summary="安全预览本地封面图片")
async def get_local_image(path: Annotated[str, Query(description="本地图片绝对路径")]):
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
