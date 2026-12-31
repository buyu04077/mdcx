from __future__ import annotations

import asyncio
import os
import re
import shutil
import time
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from mdcx.config.manager import manager
from mdcx.config.models import VaultConfig, VaultPathMapping
from mdcx.core.file_crawler import FileScraper
from mdcx.core.nfo import write_nfo
from mdcx.core.translate import translate_actor, translate_info, translate_title_outline
from mdcx.core.utils import deal_some_field, replace_special_word, replace_word
from mdcx.core.vault_helpers import (
    apply_strm_path_mappings as _core_apply_strm_mappings,
)
from mdcx.core.vault_helpers import (
    build_clean_flat_video_stem,
    normalize_posix_path_str,
    resolve_unique_flat_target,
)
from mdcx.core.vault_helpers import (
    reverse_strm_path_mappings as _core_reverse_strm_mappings,
)
from mdcx.crawler import CrawlerProvider
from mdcx.models.enums import FileMode
from mdcx.models.types import FileInfo
from mdcx.number import get_number_letters
from mdcx.server.signals import signal as server_signal
from mdcx.storage import is_webdav_uri
from mdcx.tools.emby_actor_image import refresh_emby_library

from .files import get_allowed_media_dirs
from .legacy import _parse_nfo_xml_bytes, _update_nfo_xml_bytes
from .studio import (
    _SHORT_NUM_RE,
    _canonical_javdb_number,
    _detect_image_mime,
    _is_placeholder_strm,
    _sub_exts_lower,
    _video_exts_lower,
    normalize_number_key,
    parse_video_hints,
    resolve_vault_dir,
)
from .utils import check_path_access

router = APIRouter(prefix="/studio/vault", tags=["独立元数据仓库 (.strm 影子库)"])

_MAX_VAULT_SCAN = 6000
_MAX_BATCH_ARCHIVE = 30
_INVALID_FILENAME_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp"}


# ==================== Models ====================


class VaultConfigResponse(BaseModel):
    config: VaultConfig
    effective_vault_dir: str
    vault_exists: bool


class VaultItemInfo(BaseModel):
    number: str
    canonical_number: str
    title: str
    originaltitle: str = ""
    actor: str = ""
    release: str = ""
    year: str = ""
    studio: str = ""
    series: str = ""
    tag: str = ""
    outline: str = ""
    folder_path: str
    nfo_path: str
    strm_path: str = ""
    strm_target: str = ""
    poster_path: str = ""
    thumb_path: str = ""
    has_poster: bool = False
    has_thumb: bool = False
    has_fanart: bool = False
    has_sub: bool = False
    status: Literal["linked", "metadata_only", "placeholder", "broken"]


class VaultItemsResponse(BaseModel):
    effective_vault_dir: str
    vault_exists: bool
    total: int
    linked_count: int
    metadata_only_count: int
    placeholder_count: int
    broken_count: int
    vault_size_mb: float
    items: list[VaultItemInfo]


class ArchiveNumbersRequest(BaseModel):
    numbers: list[str] = Field(..., min_length=1, description="要无视频刮削建档的番号列表")
    download_images: bool = Field(default=True, description="是否同时下载海报/封面/背景图")
    overwrite: bool = Field(default=False, description="仓库已存在同番号时是否覆盖")
    generate_placeholder_strm: bool | None = Field(default=None, description="是否为新建档案生成占位 .strm（留空读仓库配置）")
    refresh_emby: bool = Field(default=False, description="建档后是否通知 Emby 刷新媒体库")


class ArchiveNumberResult(BaseModel):
    number: str
    ok: bool
    status: Literal["created", "skipped", "failed"]
    title: str = ""
    actor: str = ""
    folder_path: str = ""
    error: str = ""


class ArchiveNumbersResponse(BaseModel):
    total: int
    created: int
    skipped: int
    failed: int
    emby_refreshed: bool
    results: list[ArchiveNumberResult]
    message: str


class BindVideosRequest(BaseModel):
    video_dirs: list[str] = Field(default_factory=list, description="待只读扫描的视频目录（留空读仓库配置）")
    dry_run: bool = Field(default=True, description="True=仅预览匹配与映射结果，False=写入 .strm 并同步字幕")
    auto_archive_unmatched: bool = Field(default=False, description="对尚未建档的新视频自动无移动刮削入仓并绑定 .strm")
    sync_subtitles: bool | None = Field(default=None, description="是否同步复制旁车字幕至仓库")
    refresh_emby: bool = Field(default=True, description="绑定完成后是否通知 Emby 刷新媒体库")


class BindMatchPreviewItem(BaseModel):
    number: str
    video_path: str
    strm_target: str
    vault_folder: str = ""
    action: Literal["bind_new", "update_target", "already_linked", "unmatched_video"]
    has_sub: bool = False
    size_mb: float = 0.0


class BindVideosResponse(BaseModel):
    dry_run: bool
    scanned_videos: int
    bind_new_count: int
    update_target_count: int
    already_linked_count: int
    unmatched_count: int
    written_strms: int
    copied_subs: int
    archived_new: int
    emby_refreshed: bool
    items: list[BindMatchPreviewItem]
    errors: list[str]
    message: str


class RewritePrefixRequest(BaseModel):
    old_prefix: str = Field(..., min_length=1, description="待替换的旧路径前缀")
    new_prefix: str = Field(..., min_length=1, description="替换后的新路径前缀")
    dry_run: bool = Field(default=True, description="True=仅预览受影响条目数，False=执行批量改写")


class RewritePrefixResponse(BaseModel):
    dry_run: bool
    matched_count: int
    updated_count: int
    samples: list[dict[str, str]]
    message: str


class MigrateLegacyRequest(BaseModel):
    source_dir: str = Field(default="", description="旧版视频与素材混放目录（留空使用整理成功目录）")
    dry_run: bool = Field(default=True, description="True=仅预览可分家迁移数量与轻量素材体积，False=安全复制素材并生成 .strm")
    overwrite: bool = Field(default=False, description="仓库已存在同番号时是否覆盖")
    refresh_emby: bool = Field(default=True, description="迁移完成后是否通知 Emby 刷新媒体库")


class MigrateLegacyResponse(BaseModel):
    dry_run: bool
    source_dir: str
    effective_vault_dir: str
    total_candidates: int
    migrated_count: int
    skipped_count: int
    estimated_sidecar_mb: float
    emby_refreshed: bool
    sample_numbers: list[str]
    errors: list[str]
    message: str


class DeleteVaultItemsRequest(BaseModel):
    folder_paths: list[str] = Field(..., min_length=1, description="要从元数据仓删除的档案目录路径（绝不删除外部原视频）")


class FlattenVideosRequest(BaseModel):
    target_dir: str = Field(default="", description="要平铺整理的视频目录（即目录 B，留空复用整理成功目录）")
    dry_run: bool = Field(default=True, description="True=仅只读预演计划，False=执行平铺与可选清理")
    rename_by_number: bool = Field(default=True, description="平铺时按番号规范重命名（如 SSIS-001.mp4 / SSIS-001-C.mkv）")
    clean_legacy_sidecars: bool = Field(
        default=False,
        description="安全清理目录 B 中已确认迁入目录 C 的旧 .nfo / 封面 / 剧照 / 字幕与空子目录（未迁入目录 C 的条目绝不删）",
    )
    rebind_vault_strms: bool = Field(default=True, description="平铺完成后自动重绑目录 C 中全部 .strm 路径")
    refresh_emby: bool = Field(default=True, description="完成后通知 Emby 刷新媒体库")


class FlattenVideoPreviewItem(BaseModel):
    number: str
    source_path: str
    dest_path: str
    will_move_or_rename: bool


class FlattenVideosResponse(BaseModel):
    dry_run: bool
    target_dir: str
    total_videos: int
    moved_count: int
    unchanged_count: int
    cleaned_sidecar_files: int
    removed_empty_dirs: int
    skipped_unmigrated_dirs: list[str]
    rebound_strms: int
    emby_refreshed: bool
    samples: list[FlattenVideoPreviewItem]
    errors: list[str]
    message: str


class LibraryPreviewItem(VaultItemInfo):
    source: Literal["vault", "legacy"] = "vault"
    library_status: Literal["linked", "metadata_only", "placeholder", "broken", "legacy"] = "linked"


class LibraryPreviewResponse(BaseModel):
    total: int
    filtered_total: int
    offset: int
    limit: int
    has_more: bool
    vault_count: int
    legacy_count: int
    linked_count: int
    metadata_only_count: int
    broken_count: int
    effective_vault_dir: str
    items: list[LibraryPreviewItem]


_LIBRARY_CACHE_TTL_SEC = 15.0
_library_cache_state: dict[str, object] = {
    "key": None,
    "ts": 0.0,
    "items": [],
}


def invalidate_library_preview_cache() -> None:
    _library_cache_state["key"] = None
    _library_cache_state["ts"] = 0.0
    _library_cache_state["items"] = []
    try:
        from mdcx.core.ai_helpers import invalidate_ai_library_cache

        invalidate_ai_library_cache()
    except Exception:
        pass


def get_cached_library_preview_count() -> int | None:
    if _library_cache_state["key"] is not None:
        return len(_library_cache_state["items"])  # type: ignore[arg-type]
    return None


# ==================== Pure Helpers ====================


def _sanitize_folder_segment(raw: str, fallback: str = "未分类") -> str:
    cleaned = _INVALID_FILENAME_RE.sub("_", (raw or "").strip()).strip(". ")
    return (cleaned[:48].strip(". ") or fallback)


def _normalize_posix_path_str(p: str) -> str:
    return normalize_posix_path_str(p)


def apply_strm_path_mappings(local_video_path: str, mappings: list[VaultPathMapping]) -> str:
    return _core_apply_strm_mappings(local_video_path, mappings)


def reverse_strm_path_mappings(strm_target: str, mappings: list[VaultPathMapping]) -> str:
    return _core_reverse_strm_mappings(strm_target, mappings)


def _read_strm_target(strm_path: Path) -> str:
    try:
        for line in strm_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            s = line.strip()
            if s and not s.startswith("#"):
                return s
    except OSError:
        return ""
    return ""


def _check_strm_status(strm_path: Path | None, mappings: list[VaultPathMapping]) -> tuple[Literal["linked", "metadata_only", "placeholder", "broken"], str]:
    if strm_path is None or not strm_path.is_file():
        return "metadata_only", ""
    target = _read_strm_target(strm_path)
    if _is_placeholder_strm(strm_path):
        return "placeholder", target
    # 远程 HTTP / WebDAV / SMB URL 无法直接用本地 Path.is_file 判断，默认视为已绑定
    if re.match(r"^(https?|rtsp|smb|nfs|ftp)://", target, re.IGNORECASE):
        return "linked", target
    local_candidate = reverse_strm_path_mappings(target, mappings)
    try:
        if Path(local_candidate).is_file() or Path(target).is_file():
            return "linked", target
    except OSError:
        pass
    return "broken", target


def _scan_vault_entries() -> tuple[list[VaultItemInfo], float]:
    vault_dir = resolve_vault_dir()
    if not vault_dir.is_dir():
        return [], 0.0

    sub_exts = _sub_exts_lower()
    mappings = manager.config.vault.path_mappings or []
    items: list[VaultItemInfo] = []
    total_bytes = 0

    for dirpath, dirnames, filenames in os.walk(vault_dir):
        dirnames[:] = [d for d in dirnames if not d.startswith(".") and d.lower() not in ("extrafanart", "extras", "theme-videos")]
        cur = Path(dirpath)
        for fname in filenames:
            try:
                total_bytes += (cur / fname).stat().st_size
            except OSError:
                pass

        nfo_files = sorted(f for f in filenames if f.lower().endswith(".nfo"))
        if not nfo_files:
            continue
        nfo_path = cur / nfo_files[0]
        try:
            nfo = _parse_nfo_xml_bytes(nfo_path.read_bytes(), nfo_path.as_posix())
        except Exception:
            continue

        strm_files = sorted(f for f in filenames if f.lower().endswith(".strm"))
        strm_path = cur / strm_files[0] if strm_files else None
        status, strm_target = _check_strm_status(strm_path, mappings)

        poster_path = ""
        thumb_path = ""
        has_fanart = False
        has_sub = False
        for f in filenames:
            fl = f.lower()
            ext = Path(f).suffix.lower()
            if ext in sub_exts:
                has_sub = True
            if ext in _IMAGE_EXTS:
                if "poster" in fl and not poster_path:
                    poster_path = (cur / f).as_posix()
                elif "thumb" in fl and not thumb_path:
                    thumb_path = (cur / f).as_posix()
                elif "fanart" in fl:
                    has_fanart = True

        raw_num = (nfo.number or nfo_path.stem).strip()
        canon = _canonical_javdb_number(raw_num) or normalize_number_key(raw_num)
        items.append(
            VaultItemInfo(
                number=raw_num.upper() if raw_num else nfo_path.stem,
                canonical_number=canon,
                title=(nfo.title or raw_num or nfo_path.stem).strip(),
                originaltitle=nfo.originaltitle,
                actor=nfo.actor,
                release=nfo.release,
                year=nfo.year,
                studio=nfo.studio,
                series=nfo.series,
                tag=nfo.tag,
                outline=nfo.outline,
                folder_path=cur.as_posix(),
                nfo_path=nfo_path.as_posix(),
                strm_path=strm_path.as_posix() if strm_path else "",
                strm_target=strm_target,
                poster_path=poster_path,
                thumb_path=thumb_path,
                has_poster=bool(poster_path),
                has_thumb=bool(thumb_path),
                has_fanart=has_fanart,
                has_sub=has_sub,
                status=status,
            )
        )
        if len(items) >= _MAX_VAULT_SCAN:
            break

    items.sort(key=lambda x: (x.release, x.number), reverse=True)
    return items, round(total_bytes / (1024 * 1024), 2)


def _build_headless_file_info(number: str, target_folder: Path) -> FileInfo:
    clean_num = number.strip().upper()
    short_m = _SHORT_NUM_RE.match(clean_num)
    short_num = short_m.group(1) if short_m else ""
    letters = get_number_letters(clean_num)
    fi = FileInfo.empty()
    fi.number = clean_num
    fi.short_number = short_num
    fi.letters = letters
    fi.file_name = clean_num
    fi.file_show_name = clean_num
    fi.folder_path = target_folder
    fi.file_path = target_folder / f"{clean_num}.strm"
    fi.file_show_path = fi.file_path
    return fi


async def _download_vault_image(url: str, dst: Path) -> bool:
    u = (url or "").strip()
    if not u.startswith(("http://", "https://")):
        return False
    raw, _err = await manager.computed.async_client.get_content(u)
    if not raw or _detect_image_mime(raw) is None:
        return False
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_bytes(raw)
    return True


async def _archive_single_number(
    raw_number: str,
    *,
    vault_dir: Path,
    existing_by_canon: dict[str, VaultItemInfo],
    provider: CrawlerProvider,
    download_images: bool,
    overwrite: bool,
    gen_placeholder: bool,
    placeholder_target: str,
    bind_strm_target: str = "",
    source_video_for_subs: Path | None = None,
) -> ArchiveNumberResult:
    num = raw_number.strip().upper()
    if not num:
        return ArchiveNumberResult(number=raw_number, ok=False, status="failed", error="番号不能为空")

    canon = _canonical_javdb_number(num)
    if canon in existing_by_canon and not overwrite:
        ex = existing_by_canon[canon]
        return ArchiveNumberResult(
            number=num,
            ok=True,
            status="skipped",
            title=ex.title,
            actor=ex.actor,
            folder_path=ex.folder_path,
        )

    try:
        fi = _build_headless_file_info(num, vault_dir)
        scraper = FileScraper(manager.config, provider)
        res = await scraper.run(fi.crawl_task(), FileMode.Default)
        if res is None:
            return ArchiveNumberResult(number=num, ok=False, status="failed", error="所有启用站点均未检索到该番号元数据")

        res.letters = fi.letters
        fi.mosaic = res.mosaic
        deal_some_field(res)
        replace_special_word(res)
        await translate_title_outline(res, "", num)
        deal_some_field(res)
        await translate_actor(res)
        has_sub_hint = False
        if source_video_for_subs is not None:
            _, has_sub_hint, _, _ = parse_video_hints(str(source_video_for_subs), source_video_for_subs.name)
        translate_info(res, has_sub_hint)
        replace_word(res)

        safe_num = _sanitize_folder_segment(res.number or num, fallback="UNKNOWN")
        first_actor = res.actors[0] if res.actors else (manager.config.actor_no_name or "未知演员")
        safe_actor = _sanitize_folder_segment(first_actor, fallback="未知演员")

        if manager.config.vault.organize_by_actor:
            target_folder = vault_dir / safe_actor / safe_num
        else:
            target_folder = vault_dir / safe_num
        target_folder.mkdir(parents=True, exist_ok=True)

        nfo_path = target_folder / f"{safe_num}.nfo"
        await write_nfo(fi, res, nfo_path, target_folder, update=True)

        if download_images:
            thumb_ok = False
            poster_ok = False
            if res.thumb:
                thumb_ok = await _download_vault_image(res.thumb, target_folder / "thumb.jpg")
                if thumb_ok:
                    shutil.copyfile(target_folder / "thumb.jpg", target_folder / "fanart.jpg")
            if res.poster:
                poster_ok = await _download_vault_image(res.poster, target_folder / "poster.jpg")
            if not poster_ok and thumb_ok and (target_folder / "thumb.jpg").is_file():
                shutil.copyfile(target_folder / "thumb.jpg", target_folder / "poster.jpg")

        # 写入真实绑定 .strm 或可选离线占位 .strm
        strm_path = target_folder / f"{safe_num}.strm"
        if bind_strm_target:
            strm_path.write_text(bind_strm_target + "\n", encoding="utf-8")
            if source_video_for_subs is not None and manager.config.vault.sync_subtitles:
                _copy_sibling_subtitles(source_video_for_subs, target_folder, safe_num, nfo_path)
        elif gen_placeholder and placeholder_target:
            strm_path.write_text(placeholder_target + "\n", encoding="utf-8")

        return ArchiveNumberResult(
            number=res.number or num,
            ok=True,
            status="created",
            title=res.title,
            actor=",".join(res.actors),
            folder_path=target_folder.as_posix(),
        )
    except Exception as exc:
        return ArchiveNumberResult(
            number=num,
            ok=False,
            status="failed",
            error=str(exc).splitlines()[0].strip() if str(exc) else type(exc).__name__,
        )


def _copy_sibling_subtitles(video_path: Path, vault_folder: Path, strm_stem: str, nfo_path: Path | None = None) -> int:
    """将原视频旁的轻量字幕文件复制到元数据仓 .strm 同级目录，并给 .nfo 补上中文字幕标签。"""
    sub_exts = _sub_exts_lower()
    copied = 0
    if not video_path.parent.is_dir():
        return 0
    vid_stem_low = video_path.stem.lower()
    for sib in video_path.parent.iterdir():
        if not sib.is_file():
            continue
        if sib.suffix.lower() not in sub_exts:
            continue
        if not sib.stem.lower().startswith(vid_stem_low):
            continue
        dst = vault_folder / f"{strm_stem}.zh{sib.suffix.lower()}"
        if not dst.exists() or dst.stat().st_size != sib.stat().st_size:
            shutil.copy2(sib, dst)
            copied += 1

    if copied > 0 and nfo_path is not None and nfo_path.is_file():
        try:
            xml_bytes = nfo_path.read_bytes()
            nfo = _parse_nfo_xml_bytes(xml_bytes, nfo_path.as_posix())
            tags = [t.strip() for t in re.split(r"[,，]", nfo.tag) if t.strip()]
            if "中文字幕" not in tags:
                tags.append("中文字幕")
                nfo.tag = ",".join(tags)
                nfo_path.write_bytes(_update_nfo_xml_bytes(xml_bytes, nfo))
        except Exception:
            pass
    return copied


def _scan_video_dirs_for_binding(video_dirs: list[str], vault_dir: Path) -> list[tuple[str, Path, bool, int]]:
    """只读扫描外部视频目录（自动跳过元数据仓库目录本身），返回 (canonical_number, video_path, has_sub, size_bytes)。"""
    allowed = get_allowed_media_dirs()
    video_exts = {e for e in _video_exts_lower() if e != ".strm"}
    found_by_canon: dict[str, tuple[str, Path, bool, int]] = {}
    resolved_vault = vault_dir.resolve(strict=False)

    for raw_dir in video_dirs:
        cleaned = (raw_dir or "").strip()
        if not cleaned or is_webdav_uri(cleaned):
            continue
        p = Path(cleaned)
        if not p.is_absolute():
            p = Path(manager.data_folder) / p
        check_path_access(p, *allowed)
        if not p.is_dir():
            continue
        for dirpath, dirnames, filenames in os.walk(p):
            cur = Path(dirpath).resolve(strict=False)
            if cur == resolved_vault or resolved_vault in cur.parents:
                dirnames[:] = []
                continue
            dirnames[:] = [
                d
                for d in dirnames
                if not d.startswith(".")
                and (cur / d).resolve(strict=False) != resolved_vault
                and d.lower() not in ("extrafanart", "extras", "theme-videos")
            ]
            sib_set = set(filenames)
            for fname in filenames:
                fpath = Path(dirpath) / fname
                if fpath.suffix.lower() not in video_exts:
                    continue
                num, has_sub, _, _ = parse_video_hints(str(fpath), fname, sib_set)
                if not num:
                    continue
                canon = _canonical_javdb_number(num)
                if not canon:
                    continue
                try:
                    sz = fpath.stat().st_size
                except OSError:
                    sz = 0
                prev = found_by_canon.get(canon)
                # 同番号多副本时优先绑定带中字或体积更大（更清晰）的视频
                if prev is None or (has_sub and not prev[2]) or (has_sub == prev[2] and sz > prev[3]):
                    found_by_canon[canon] = (num.upper(), fpath, has_sub, sz)
    return list(found_by_canon.values())


# ==================== Routes ====================


@router.get("/config", summary="读取独立元数据仓库配置", operation_id="getVaultConfig")
async def get_vault_config() -> VaultConfigResponse:
    vdir = resolve_vault_dir()
    return VaultConfigResponse(
        config=manager.config.vault,
        effective_vault_dir=vdir.as_posix(),
        vault_exists=vdir.is_dir(),
    )


@router.put("/config", summary="保存独立元数据仓库配置", operation_id="updateVaultConfig")
async def update_vault_config(body: VaultConfig) -> VaultConfigResponse:
    allowed = get_allowed_media_dirs()
    if body.vault_dir.strip() and not is_webdav_uri(body.vault_dir.strip()):
        vp = Path(body.vault_dir.strip())
        if not vp.is_absolute():
            vp = Path(manager.data_folder) / vp
        check_path_access(vp, *allowed)
    if body.video_output_dir.strip() and not is_webdav_uri(body.video_output_dir.strip()):
        vp = Path(body.video_output_dir.strip())
        if not vp.is_absolute():
            vp = Path(manager.data_folder) / vp
        check_path_access(vp, *allowed)
    for vd in body.video_dirs:
        if vd.strip() and not is_webdav_uri(vd.strip()):
            vp = Path(vd.strip())
            if not vp.is_absolute():
                vp = Path(manager.data_folder) / vp
            check_path_access(vp, *allowed)

    manager.config.vault = body
    manager.save()
    invalidate_library_preview_cache()
    vdir = resolve_vault_dir()
    vdir.mkdir(parents=True, exist_ok=True)
    server_signal.show_log_text(f"📦 已更新独立元数据仓库配置：{vdir.as_posix()}")
    return VaultConfigResponse(
        config=manager.config.vault,
        effective_vault_dir=vdir.as_posix(),
        vault_exists=vdir.is_dir(),
    )


@router.get("/items", summary="列出独立元数据仓库中的全部档案条目与 .strm 状态", operation_id="listVaultItems")
async def list_vault_items() -> VaultItemsResponse:
    vdir = resolve_vault_dir()
    items, size_mb = await asyncio.to_thread(_scan_vault_entries)
    linked = sum(1 for i in items if i.status == "linked")
    meta_only = sum(1 for i in items if i.status == "metadata_only")
    placeholder = sum(1 for i in items if i.status == "placeholder")
    broken = sum(1 for i in items if i.status == "broken")
    return VaultItemsResponse(
        effective_vault_dir=vdir.as_posix(),
        vault_exists=vdir.is_dir(),
        total=len(items),
        linked_count=linked,
        metadata_only_count=meta_only,
        placeholder_count=placeholder,
        broken_count=broken,
        vault_size_mb=size_mb,
        items=items,
    )


@router.post("/archive-numbers", summary="无视频纯番号刮削建档入仓", operation_id="archiveNumbersToVault")
async def archive_numbers_to_vault(body: ArchiveNumbersRequest) -> ArchiveNumbersResponse:
    """无需任何本地视频文件，直接按番号刮削完整 .nfo 与封面素材存入独立元数据仓库。"""
    cleaned_numbers = list(dict.fromkeys(n.strip().upper() for n in body.numbers if n and n.strip()))
    if not cleaned_numbers:
        raise HTTPException(status_code=400, detail="请至少输入一个有效番号")
    if len(cleaned_numbers) > _MAX_BATCH_ARCHIVE:
        raise HTTPException(status_code=400, detail=f"单次最多批量建档 {_MAX_BATCH_ARCHIVE} 个番号，请分批提交")

    vault_dir = resolve_vault_dir()
    check_path_access(vault_dir, *get_allowed_media_dirs())
    vault_dir.mkdir(parents=True, exist_ok=True)

    existing_items, _ = await asyncio.to_thread(_scan_vault_entries)
    existing_by_canon = {it.canonical_number: it for it in existing_items}

    gen_placeholder = (
        body.generate_placeholder_strm
        if body.generate_placeholder_strm is not None
        else manager.config.vault.generate_offline_strm
    )
    placeholder_target = (manager.config.vault.placeholder_target or "").strip()

    provider = CrawlerProvider(manager.config, manager.computed.async_client)
    sem = asyncio.Semaphore(3)

    async def _run_one(num: str) -> ArchiveNumberResult:
        async with sem:
            return await _archive_single_number(
                num,
                vault_dir=vault_dir,
                existing_by_canon=existing_by_canon,
                provider=provider,
                download_images=body.download_images,
                overwrite=body.overwrite,
                gen_placeholder=gen_placeholder,
                placeholder_target=placeholder_target,
            )

    try:
        results = list(await asyncio.gather(*(_run_one(n) for n in cleaned_numbers)))
    finally:
        await provider.close()

    created = sum(1 for r in results if r.status == "created")
    skipped = sum(1 for r in results if r.status == "skipped")
    failed = sum(1 for r in results if r.status == "failed")

    emby_refreshed = False
    if body.refresh_emby and created > 0 and str(manager.config.emby_url or "").strip() and (manager.config.api_key or "").strip():
        emby_refreshed, _ = await refresh_emby_library()

    msg = f"无视频建档完成：新建 {created} 部，跳过已存在 {skipped} 部，失败 {failed} 部"
    invalidate_library_preview_cache()
    server_signal.show_log_text(f"📚 {msg}")
    return ArchiveNumbersResponse(
        total=len(results),
        created=created,
        skipped=skipped,
        failed=failed,
        emby_refreshed=emby_refreshed,
        results=results,
        message=msg,
    )


@router.post("/bind-videos", summary="扫描视频目录并自动绑定/更新 .strm（绝不移动原视频）", operation_id="bindVideosToVault")
async def bind_videos_to_vault(body: BindVideosRequest) -> BindVideosResponse:
    """只读扫描大视频目录，按番号匹配元数据仓库生成 .strm 指针并可选同步旁车字幕。"""
    vault_dir = resolve_vault_dir()
    check_path_access(vault_dir, *get_allowed_media_dirs())

    target_video_dirs = [d.strip() for d in body.video_dirs if d and d.strip()] or list(manager.config.vault.video_dirs or [])
    if not target_video_dirs:
        target_video_dirs = [p for p in manager.config.get_media_paths() if p and not is_webdav_uri(p)]
    if not target_video_dirs:
        raise HTTPException(status_code=400, detail="请先配置至少一个本地视频仓库目录")

    vault_items, _ = await asyncio.to_thread(_scan_vault_entries)
    vault_by_canon = {it.canonical_number: it for it in vault_items}
    scanned = await asyncio.to_thread(_scan_video_dirs_for_binding, target_video_dirs, vault_dir)
    mappings = manager.config.vault.path_mappings or []
    do_sync_subs = body.sync_subtitles if body.sync_subtitles is not None else manager.config.vault.sync_subtitles

    preview_items: list[BindMatchPreviewItem] = []
    bind_new = 0
    update_target = 0
    already_linked = 0
    unmatched_records: list[tuple[str, Path, str]] = []

    written_strms = 0
    copied_subs = 0
    archived_new = 0
    errors: list[str] = []

    for num, vpath, has_sub, sz in scanned:
        canon = _canonical_javdb_number(num)
        strm_target = apply_strm_path_mappings(vpath.as_posix(), mappings)
        size_mb = round(sz / (1024 * 1024), 1)
        matched = vault_by_canon.get(canon)

        if matched is None:
            unmatched_records.append((num, vpath, strm_target))
            preview_items.append(
                BindMatchPreviewItem(
                    number=num,
                    video_path=vpath.as_posix(),
                    strm_target=strm_target,
                    action="unmatched_video",
                    has_sub=has_sub,
                    size_mb=size_mb,
                )
            )
            continue

        if matched.status == "linked" and matched.strm_target == strm_target:
            already_linked += 1
            action: Literal["bind_new", "update_target", "already_linked", "unmatched_video"] = "already_linked"
        elif matched.strm_path and matched.status != "placeholder":
            update_target += 1
            action = "update_target"
        else:
            bind_new += 1
            action = "bind_new"

        preview_items.append(
            BindMatchPreviewItem(
                number=matched.number,
                video_path=vpath.as_posix(),
                strm_target=strm_target,
                vault_folder=matched.folder_path,
                action=action,
                has_sub=has_sub,
                size_mb=size_mb,
            )
        )

        if not body.dry_run and action in ("bind_new", "update_target"):
            try:
                folder = Path(matched.folder_path)
                nfo_p = Path(matched.nfo_path)
                strm_stem = nfo_p.stem
                strm_file = Path(matched.strm_path) if matched.strm_path else (folder / f"{strm_stem}.strm")
                strm_file.write_text(strm_target + "\n", encoding="utf-8")
                written_strms += 1
                if do_sync_subs:
                    copied_subs += _copy_sibling_subtitles(vpath, folder, strm_stem, nfo_p)
            except Exception as exc:
                errors.append(f"{matched.number}: {exc}")

    # 非预演且开启“未建档新视频自动分离刮削入仓”
    if not body.dry_run and body.auto_archive_unmatched and unmatched_records:
        vault_dir.mkdir(parents=True, exist_ok=True)
        provider = CrawlerProvider(manager.config, manager.computed.async_client)
        sem = asyncio.Semaphore(3)

        async def _archive_and_bind(rec: tuple[str, Path, str]) -> ArchiveNumberResult:
            n, vp, target = rec
            async with sem:
                return await _archive_single_number(
                    n,
                    vault_dir=vault_dir,
                    existing_by_canon=vault_by_canon,
                    provider=provider,
                    download_images=True,
                    overwrite=False,
                    gen_placeholder=False,
                    placeholder_target="",
                    bind_strm_target=target,
                    source_video_for_subs=vp,
                )

        try:
            batch_res = list(await asyncio.gather(*(_archive_and_bind(r) for r in unmatched_records[:_MAX_BATCH_ARCHIVE])))
            for r in batch_res:
                if r.status == "created":
                    archived_new += 1
                    written_strms += 1
                elif r.status == "failed":
                    errors.append(f"{r.number} 建档失败：{r.error}")
        finally:
            await provider.close()

    emby_refreshed = False
    if (
        not body.dry_run
        and body.refresh_emby
        and (written_strms > 0 or archived_new > 0)
        and str(manager.config.emby_url or "").strip()
        and (manager.config.api_key or "").strip()
    ):
        emby_refreshed, _ = await refresh_emby_library()

    if body.dry_run:
        msg = (
            f"预演扫描 {len(scanned)} 个视频：可新绑定 {bind_new} 部，待更新路径 {update_target} 部，"
            f"已绑定 {already_linked} 部，仓库尚未建档 {len(unmatched_records)} 部"
        )
    else:
        msg = f"绑定完成：写入/更新 {written_strms} 份 .strm，同步 {copied_subs} 份字幕，新分离建档 {archived_new} 部"
        invalidate_library_preview_cache()
        server_signal.show_log_text(f"🔗 {msg}")

    return BindVideosResponse(
        dry_run=body.dry_run,
        scanned_videos=len(scanned),
        bind_new_count=bind_new,
        update_target_count=update_target,
        already_linked_count=already_linked,
        unmatched_count=len(unmatched_records),
        written_strms=written_strms,
        copied_subs=copied_subs,
        archived_new=archived_new,
        emby_refreshed=emby_refreshed,
        items=preview_items[:500],
        errors=errors,
        message=msg,
    )


@router.post("/rewrite-prefix", summary="批量替换仓库内 .strm 路径前缀（换硬盘/换挂载一键修复）", operation_id="rewriteVaultStrmPrefix")
async def rewrite_vault_strm_prefix(body: RewritePrefixRequest) -> RewritePrefixResponse:
    vault_dir = resolve_vault_dir()
    if not vault_dir.is_dir():
        return RewritePrefixResponse(
            dry_run=body.dry_run,
            matched_count=0,
            updated_count=0,
            samples=[],
            message="元数据仓库目录尚未创建，无 .strm 可改写",
        )

    old_p = _normalize_posix_path_str(body.old_prefix).rstrip("/")
    new_p = _normalize_posix_path_str(body.new_prefix).rstrip("/")
    if not old_p or not new_p:
        raise HTTPException(status_code=400, detail="旧前缀与新前缀均不能为空")

    matched = 0
    updated = 0
    samples: list[dict[str, str]] = []

    for dirpath, dirnames, filenames in os.walk(vault_dir):
        dirnames[:] = [d for d in dirnames if not d.startswith(".")]
        for fname in filenames:
            if not fname.lower().endswith(".strm"):
                continue
            sp = Path(dirpath) / fname
            target = _normalize_posix_path_str(_read_strm_target(sp))
            if not target or not (target == old_p or target.startswith(old_p + "/")):
                continue
            new_target = new_p + target[len(old_p) :]
            matched += 1
            if len(samples) < 10:
                samples.append({"file": fname, "before": target, "after": new_target})
            if not body.dry_run:
                sp.write_text(new_target + "\n", encoding="utf-8")
                updated += 1

    msg = (
        f"预演命中 {matched} 份 .strm（点击确认后将全部切换前缀）"
        if body.dry_run
        else f"已批量改写 {updated} 份 .strm 路径前缀"
    )
    if not body.dry_run and updated > 0:
        invalidate_library_preview_cache()
        server_signal.show_log_text(f"🔁 {msg} ({old_p} -> {new_p})")
    return RewritePrefixResponse(
        dry_run=body.dry_run,
        matched_count=matched,
        updated_count=updated,
        samples=samples,
        message=msg,
    )


@router.post("/migrate-legacy", summary="老库安全分家：复制 NFO/封面/字幕进仓并生成 .strm（不删原文件）", operation_id="migrateLegacyToVault")
async def migrate_legacy_to_vault(body: MigrateLegacyRequest) -> MigrateLegacyResponse:
    """将旧版视频与素材混放目录安全分家：原视频原地不动、不删除任何旧文件，仅复制轻量素材入仓并生成 .strm。"""
    raw_src = body.source_dir.strip() or (manager.config.success_output_folder or "").strip()
    if not raw_src or is_webdav_uri(raw_src):
        raise HTTPException(status_code=400, detail="请指定本地旧媒体库目录")
    src_dir = Path(raw_src)
    if not src_dir.is_absolute():
        src_dir = Path(manager.data_folder) / src_dir
    allowed = get_allowed_media_dirs()
    check_path_access(src_dir, *allowed)
    if not src_dir.is_dir():
        raise HTTPException(status_code=404, detail=f"旧媒体库目录不存在：{src_dir.as_posix()}")

    vault_dir = resolve_vault_dir()
    check_path_access(vault_dir, *allowed)
    resolved_vault = vault_dir.resolve(strict=False)
    if src_dir.resolve(strict=False) == resolved_vault:
        raise HTTPException(status_code=400, detail="源目录与元数据仓库目录不能相同")

    existing_items, _ = await asyncio.to_thread(_scan_vault_entries)
    existing_by_canon = {it.canonical_number: it for it in existing_items}
    video_exts = {e for e in _video_exts_lower() if e != ".strm"}
    sub_exts = _sub_exts_lower()
    mappings = manager.config.vault.path_mappings or []

    total_candidates = 0
    migrated = 0
    skipped = 0
    sidecar_bytes = 0
    sample_numbers: list[str] = []
    errors: list[str] = []

    if not body.dry_run:
        vault_dir.mkdir(parents=True, exist_ok=True)

    for dirpath, dirnames, filenames in os.walk(src_dir):
        cur = Path(dirpath).resolve(strict=False)
        if cur == resolved_vault or resolved_vault in cur.parents:
            dirnames[:] = []
            continue
        dirnames[:] = [
            d
            for d in dirnames
            if not d.startswith(".")
            and (cur / d).resolve(strict=False) != resolved_vault
            and d.lower() not in ("extrafanart", "extras", "theme-videos")
        ]
        nfo_files = sorted(f for f in filenames if f.lower().endswith(".nfo"))
        vid_files = sorted(f for f in filenames if Path(f).suffix.lower() in video_exts)
        if not nfo_files or not vid_files:
            continue

        nfo_src = cur / nfo_files[0]
        vid_src = cur / vid_files[0]
        try:
            nfo = _parse_nfo_xml_bytes(nfo_src.read_bytes(), nfo_src.as_posix())
        except Exception:
            continue

        raw_num = (nfo.number or nfo_src.stem).strip()
        canon = _canonical_javdb_number(raw_num) or normalize_number_key(raw_num)
        total_candidates += 1
        if len(sample_numbers) < 12:
            sample_numbers.append(raw_num.upper())

        sidecar_files = [
            cur / f
            for f in filenames
            if Path(f).suffix.lower() in ({".nfo"} | _IMAGE_EXTS | sub_exts)
        ]
        for sf in sidecar_files:
            try:
                sidecar_bytes += sf.stat().st_size
            except OSError:
                pass

        if canon in existing_by_canon and not body.overwrite:
            skipped += 1
            continue

        if body.dry_run:
            migrated += 1
            continue

        try:
            safe_num = _sanitize_folder_segment(raw_num.upper(), fallback="UNKNOWN")
            first_actor = (re.split(r"[,，/]", nfo.actor or "")[0] or "").strip() or (manager.config.actor_no_name or "未知演员")
            safe_actor = _sanitize_folder_segment(first_actor, fallback="未知演员")
            dst_folder = (vault_dir / safe_actor / safe_num) if manager.config.vault.organize_by_actor else (vault_dir / safe_num)
            dst_folder.mkdir(parents=True, exist_ok=True)

            for sf in sidecar_files:
                shutil.copy2(sf, dst_folder / sf.name)

            # 轻量剧照目录一并安全复制
            extra_src = cur / "extrafanart"
            if extra_src.is_dir():
                extra_dst = dst_folder / "extrafanart"
                extra_dst.mkdir(exist_ok=True)
                for img in extra_src.iterdir():
                    if img.is_file() and img.suffix.lower() in _IMAGE_EXTS:
                        shutil.copy2(img, extra_dst / img.name)

            strm_target = apply_strm_path_mappings(vid_src.as_posix(), mappings)
            (dst_folder / f"{nfo_src.stem}.strm").write_text(strm_target + "\n", encoding="utf-8")
            migrated += 1
        except Exception as exc:
            errors.append(f"{raw_num}: {exc}")

    emby_refreshed = False
    if (
        not body.dry_run
        and body.refresh_emby
        and migrated > 0
        and str(manager.config.emby_url or "").strip()
        and (manager.config.api_key or "").strip()
    ):
        emby_refreshed, _ = await refresh_emby_library()

    est_mb = round(sidecar_bytes / (1024 * 1024), 2)
    if body.dry_run:
        msg = f"预演扫描到 {total_candidates} 部可分家影片（将新迁入 {migrated} 部，跳过已存在 {skipped} 部，素材仅约 {est_mb} MB，原视频零移动）"
    else:
        msg = f"安全分家完成：已复制 {migrated} 部素材进仓并生成 .strm（跳过 {skipped} 部，原目录视频与文件完整保留）"
        invalidate_library_preview_cache()
        server_signal.show_log_text(f"📦 {msg}")

    return MigrateLegacyResponse(
        dry_run=body.dry_run,
        source_dir=src_dir.as_posix(),
        effective_vault_dir=vault_dir.as_posix(),
        total_candidates=total_candidates,
        migrated_count=migrated,
        skipped_count=skipped,
        estimated_sidecar_mb=est_mb,
        emby_refreshed=emby_refreshed,
        sample_numbers=sample_numbers,
        errors=errors,
        message=msg,
    )


@router.delete("/items", summary="安全删除元数据仓库内的指定档案目录（绝不触碰外部视频）", operation_id="deleteVaultItems")
async def delete_vault_items(body: DeleteVaultItemsRequest):
    vault_dir = resolve_vault_dir().resolve(strict=False)
    deleted = 0
    errors: list[str] = []
    for raw in body.folder_paths:
        p = Path(raw.strip()).resolve(strict=False)
        if p == vault_dir or vault_dir not in p.parents:
            errors.append(f"拒绝删除仓库外路径：{raw}")
            continue
        if not p.exists():
            continue
        try:
            shutil.rmtree(p)
            deleted += 1
            # 若演员父目录变空且不是仓库根，顺手清理空目录
            parent = p.parent.resolve(strict=False)
            if parent != vault_dir and vault_dir in parent.parents and not any(parent.iterdir()):
                parent.rmdir()
        except Exception as exc:
            errors.append(f"{raw}: {exc}")

    invalidate_library_preview_cache()
    return {"deleted": deleted, "errors": errors, "message": f"已从元数据仓库安全移除 {deleted} 份档案（原视频未受影响）"}


_FLATTEN_SIDECAR_EXTS = {".nfo", ".jpg", ".jpeg", ".png", ".webp", ".gif", ".srt", ".ass", ".ssa", ".vtt", ".sub", ".idx", ".bif", ".txt", ".url"}
_FLATTEN_ASSET_SUBDIRS = {"extrafanart", "extras", "theme-videos", ".actors"}


@router.post(
    "/flatten-videos",
    summary="目录 B 一键平铺纯视频、安全清理已迁移旧旁车并自动重绑 .strm",
    operation_id="flattenVaultVideos",
)
async def flatten_vault_videos(body: FlattenVideosRequest) -> FlattenVideosResponse:
    """将目录 B 嵌套子目录中的大视频安全平铺到目录 B 根部（可选按番号规范重命名），并可安全清理已迁入目录 C 的旧旁车与空目录。"""
    raw_target = (
        body.target_dir.strip()
        or (manager.config.vault.video_output_dir or "").strip()
        or (manager.config.success_output_folder or "").strip()
    )
    if not raw_target or is_webdav_uri(raw_target):
        raise HTTPException(status_code=400, detail="请指定本地目录 B（纯视频存放目录）")

    target_dir = Path(raw_target)
    if not target_dir.is_absolute():
        target_dir = Path(manager.data_folder) / target_dir
    allowed = get_allowed_media_dirs()
    check_path_access(target_dir, *allowed)
    if not target_dir.is_dir():
        raise HTTPException(status_code=404, detail=f"目标目录不存在：{target_dir.as_posix()}")

    vault_dir = resolve_vault_dir().resolve(strict=False)
    resolved_target = target_dir.resolve(strict=False)
    if resolved_target == vault_dir:
        raise HTTPException(status_code=400, detail="目录 B 不能与独立元数据仓库目录 C 相同")

    # 预先扫描目录 C，确认哪些番号已安全落盘进目录 C（作为旧旁车清理的安全护栏！）
    vault_items, _ = await asyncio.to_thread(_scan_vault_entries)
    migrated_canons = {it.canonical_number for it in vault_items if it.canonical_number}

    video_exts = {e for e in _video_exts_lower() if e != ".strm"}
    all_videos: list[tuple[Path, str, bool, str]] = []

    for dirpath, dirnames, filenames in os.walk(resolved_target):
        cur = Path(dirpath).resolve(strict=False)
        if cur == vault_dir or vault_dir in cur.parents:
            dirnames[:] = []
            continue
        dirnames[:] = [
            d
            for d in dirnames
            if not d.startswith(".")
            and (cur / d).resolve(strict=False) != vault_dir
            and d.lower() not in _FLATTEN_ASSET_SUBDIRS
        ]
        # 若同目录有 .nfo，优先读 <num> 确保番号准确
        sibling_nfo_num = ""
        for fn in filenames:
            if fn.lower().endswith(".nfo"):
                try:
                    sibling_nfo_num = _parse_nfo_xml_bytes((cur / fn).read_bytes(), (cur / fn).as_posix()).number
                except Exception:
                    sibling_nfo_num = ""
                break

        sib_set = set(filenames)
        for fname in sorted(filenames):
            fpath = cur / fname
            if fpath.suffix.lower() not in video_exts:
                continue
            parsed_num, has_sub, mosaic_hint, _ = parse_video_hints(str(fpath), fname, sib_set)
            final_num = (parsed_num or sibling_nfo_num or "").strip().upper()
            all_videos.append((fpath, final_num, has_sub, mosaic_hint))

    # 规划每个视频在目录 B 根目录的唯一目标名（先保护已在根部保留不动的文件名）
    reserved_lower: set[str] = set()
    plan: list[tuple[Path, Path, str, bool]] = []
    for fpath, num, has_sub, mosaic_hint in all_videos:
        desired_stem = (
            build_clean_flat_video_stem(num, original_stem=fpath.stem, has_sub=has_sub, mosaic=mosaic_hint)
            if body.rename_by_number
            else fpath.stem
        )
        dst = resolve_unique_flat_target(
            resolved_target,
            desired_stem,
            fpath.suffix,
            source_path=fpath,
            reserved_lower=reserved_lower,
        )
        will_change = fpath.resolve(strict=False) != dst.resolve(strict=False)
        plan.append((fpath, dst, num or fpath.stem, will_change))

    moved_count = 0
    unchanged_count = 0
    samples: list[FlattenVideoPreviewItem] = []
    errors: list[str] = []

    for src, dst, num, will_change in plan:
        if len(samples) < 30:
            samples.append(
                FlattenVideoPreviewItem(
                    number=num,
                    source_path=src.as_posix(),
                    dest_path=dst.as_posix(),
                    will_move_or_rename=will_change,
                )
            )
        if not will_change:
            unchanged_count += 1
            continue
        if body.dry_run:
            moved_count += 1
            continue
        try:
            shutil.move(str(src), str(dst))
            moved_count += 1
        except Exception as exc:
            errors.append(f"移动失败 ({src.name}): {exc}")

    # 安全清理目录 B 中的旧旁车文件与空子目录（强护栏：仅当对应番号已确认存在于目录 C 时才删旧 NFO/图片）
    cleaned_sidecars = 0
    removed_dirs = 0
    skipped_unmigrated: list[str] = []

    if body.clean_legacy_sidecars:
        # 自底向上遍历子目录
        for dirpath, dirnames, filenames in os.walk(resolved_target, topdown=False):
            cur = Path(dirpath).resolve(strict=False)
            if cur == vault_dir or vault_dir in cur.parents:
                continue

            # 目录 B 根部：仅删除孤立旧 .nfo/.jpg 等旁车（若该 .nfo 番号已确认在目录 C）
            if cur == resolved_target:
                for fname in filenames:
                    fp = cur / fname
                    if fp.suffix.lower() not in _FLATTEN_SIDECAR_EXTS:
                        continue
                    if fp.suffix.lower() == ".nfo":
                        try:
                            n = _parse_nfo_xml_bytes(fp.read_bytes(), fp.as_posix()).number
                            canon = _canonical_javdb_number(n or fp.stem)
                        except Exception:
                            canon = _canonical_javdb_number(fp.stem)
                        if canon and canon not in migrated_canons:
                            skipped_unmigrated.append(fp.name)
                            continue
                    if body.dry_run:
                        cleaned_sidecars += 1
                    else:
                        try:
                            fp.unlink()
                            cleaned_sidecars += 1
                        except OSError:
                            pass
                continue

            # 剧照/演员子目录（extrafanart / extras 等）先检查父目录是否允许清理
            if cur.name.lower() in _FLATTEN_ASSET_SUBDIRS:
                continue

            # 检查子目录里是否还残留视频（预演时排除计划将被移走的视频）
            moving_srcs = {s.resolve(strict=False) for s, _, _, wc in plan if wc}
            remaining_vids = [
                f
                for f in filenames
                if Path(f).suffix.lower() in video_exts
                and not (body.dry_run and (cur / f).resolve(strict=False) in moving_srcs)
            ]
            if remaining_vids:
                continue

            # 检查该子目录内 .nfo 对应的番号是否已经安全迁入目录 C
            nfo_files = [f for f in filenames if f.lower().endswith(".nfo")]
            unmigrated_here = False
            for nf in nfo_files:
                try:
                    n = _parse_nfo_xml_bytes((cur / nf).read_bytes(), (cur / nf).as_posix()).number
                    canon = _canonical_javdb_number(n or Path(nf).stem)
                except Exception:
                    canon = _canonical_javdb_number(Path(nf).stem)
                if canon and canon not in migrated_canons:
                    unmigrated_here = True
                    skipped_unmigrated.append(cur.relative_to(resolved_target).as_posix())
                    break
            if unmigrated_here:
                continue

            # 安全放行：清理旧旁车文件与剧照子目录
            for sub_name in list(dirnames):
                sub_p = cur / sub_name
                if sub_p.resolve(strict=False) == vault_dir:
                    continue
                if sub_name.lower() in _FLATTEN_ASSET_SUBDIRS and sub_p.is_dir():
                    if body.dry_run:
                        cleaned_sidecars += sum(1 for _ in sub_p.rglob("*") if _.is_file())
                    else:
                        try:
                            cleaned_sidecars += sum(1 for _ in sub_p.rglob("*") if _.is_file())
                            shutil.rmtree(sub_p)
                        except OSError:
                            pass

            for fname in filenames:
                fp = cur / fname
                if fp.suffix.lower() in _FLATTEN_SIDECAR_EXTS:
                    if body.dry_run:
                        cleaned_sidecars += 1
                    else:
                        try:
                            fp.unlink()
                            cleaned_sidecars += 1
                        except OSError:
                            pass

            # 目录变空则删除
            if body.dry_run:
                removed_dirs += 1
            else:
                try:
                    if not any(cur.iterdir()):
                        cur.rmdir()
                        removed_dirs += 1
                except OSError:
                    pass

    rebound_strms = 0
    emby_refreshed = False
    if not body.dry_run and body.rebind_vault_strms and vault_dir.is_dir():
        bind_resp = await bind_videos_to_vault(
            BindVideosRequest(
                video_dirs=[resolved_target.as_posix()],
                dry_run=False,
                auto_archive_unmatched=False,
                refresh_emby=body.refresh_emby,
            )
        )
        rebound_strms = bind_resp.written_strms
        emby_refreshed = bind_resp.emby_refreshed
    elif not body.dry_run and body.refresh_emby and moved_count > 0:
        if str(manager.config.emby_url or "").strip() and (manager.config.api_key or "").strip():
            emby_refreshed, _ = await refresh_emby_library()

    if body.dry_run:
        msg = (
            f"预演扫描目录 B 共 {len(all_videos)} 个视频：将平铺/规范重命名 {moved_count} 个，"
            f"预计清理 {cleaned_sidecars} 个已迁入 C 库的旧旁车与 {removed_dirs} 个空目录"
        )
        if skipped_unmigrated:
            msg += f"（安全保护：跳过 {len(skipped_unmigrated)} 个尚未迁入目录 C 的目录）"
    else:
        msg = (
            f"目录 B 平铺完成：移动/规范重命名 {moved_count} 个视频，"
            f"安全清理 {cleaned_sidecars} 个旧旁车与 {removed_dirs} 个空目录，重绑 {rebound_strms} 份 .strm"
        )
        invalidate_library_preview_cache()
        server_signal.show_log_text(f"🧹 {msg}")

    return FlattenVideosResponse(
        dry_run=body.dry_run,
        target_dir=resolved_target.as_posix(),
        total_videos=len(all_videos),
        moved_count=moved_count,
        unchanged_count=unchanged_count,
        cleaned_sidecar_files=cleaned_sidecars,
        removed_empty_dirs=removed_dirs,
        skipped_unmigrated_dirs=skipped_unmigrated[:30],
        rebound_strms=rebound_strms,
        emby_refreshed=emby_refreshed,
        samples=samples,
        errors=errors,
        message=msg,
    )


def _scan_unified_library_preview() -> list[LibraryPreviewItem]:
    """合并扫描目录 C（独立元数据仓库）与目录 B（传统整理成功目录）中全部已刮削作品（按番号去重，仓库优先）。"""
    vault_dir = resolve_vault_dir().resolve(strict=False)
    vault_entries, _ = _scan_vault_entries()

    combined: list[LibraryPreviewItem] = []
    seen_canons: set[str] = set()
    for v in vault_entries:
        seen_canons.add(v.canonical_number)
        combined.append(
            LibraryPreviewItem(
                **v.model_dump(),
                source="vault",
                library_status=v.status,
            )
        )

    # 补充扫描传统整理成功目录（目录 B），方便老库未分家前也能在同一片库页统一预览
    legacy_candidates: list[str] = []
    if manager.config.success_output_folder:
        legacy_candidates.append(str(manager.config.success_output_folder))
    if manager.config.vault.video_output_dir:
        legacy_candidates.append(str(manager.config.vault.video_output_dir))

    sub_exts = _sub_exts_lower()
    seen_roots: set[Path] = set()
    for raw in legacy_candidates:
        cleaned = raw.strip()
        if not cleaned or is_webdav_uri(cleaned):
            continue
        p = Path(cleaned)
        if not p.is_absolute():
            p = Path(manager.data_folder) / p
        if not p.is_dir():
            continue
        rp = p.resolve(strict=False)
        if rp == vault_dir or rp in seen_roots:
            continue
        seen_roots.add(rp)

        for dirpath, dirnames, filenames in os.walk(rp):
            cur = Path(dirpath).resolve(strict=False)
            if cur == vault_dir or vault_dir in cur.parents:
                dirnames[:] = []
                continue
            dirnames[:] = [
                d
                for d in dirnames
                if not d.startswith(".")
                and (cur / d).resolve(strict=False) != vault_dir
                and d.lower() not in ("extrafanart", "extras", "theme-videos")
            ]
            nfo_files = sorted(f for f in filenames if f.lower().endswith(".nfo"))
            if not nfo_files:
                continue
            nfo_path = cur / nfo_files[0]
            try:
                nfo = _parse_nfo_xml_bytes(nfo_path.read_bytes(), nfo_path.as_posix())
            except Exception:
                continue
            raw_num = (nfo.number or nfo_path.stem).strip()
            canon = _canonical_javdb_number(raw_num) or normalize_number_key(raw_num)
            if canon and canon in seen_canons:
                continue
            if canon:
                seen_canons.add(canon)

            poster_path = ""
            thumb_path = ""
            has_fanart = False
            has_sub = False
            for f in filenames:
                fl = f.lower()
                ext = Path(f).suffix.lower()
                if ext in sub_exts:
                    has_sub = True
                if ext in _IMAGE_EXTS:
                    if "poster" in fl and not poster_path:
                        poster_path = (cur / f).as_posix()
                    elif "thumb" in fl and not thumb_path:
                        thumb_path = (cur / f).as_posix()
                    elif "fanart" in fl:
                        has_fanart = True

            combined.append(
                LibraryPreviewItem(
                    number=raw_num.upper() if raw_num else nfo_path.stem,
                    canonical_number=canon,
                    title=(nfo.title or raw_num or nfo_path.stem).strip(),
                    originaltitle=nfo.originaltitle,
                    actor=nfo.actor,
                    release=nfo.release,
                    year=nfo.year,
                    studio=nfo.studio,
                    series=nfo.series,
                    tag=nfo.tag,
                    outline=nfo.outline,
                    folder_path=cur.as_posix(),
                    nfo_path=nfo_path.as_posix(),
                    strm_path="",
                    strm_target="",
                    poster_path=poster_path,
                    thumb_path=thumb_path,
                    has_poster=bool(poster_path),
                    has_thumb=bool(thumb_path),
                    has_fanart=has_fanart,
                    has_sub=has_sub,
                    status="linked",
                    source="vault" if cur == vault_dir else "legacy",
                    library_status="legacy",
                )
            )
            if len(combined) >= _MAX_VAULT_SCAN:
                break

    combined.sort(key=lambda x: (x.release, x.number), reverse=True)
    return combined


@router.get(
    "/library-preview",
    summary="统一分页浏览全库已刮削作品（合并目录 C 元数据仓与目录 B 整理库，含 15s 内存缓存）",
    operation_id="getUnifiedLibraryPreview",
)
async def get_unified_library_preview(
    q: Annotated[str, Query(description="搜索番号、标题、演员、系列或片商")] = "",
    status: Annotated[
        Literal["all", "linked", "metadata_only", "legacy", "broken", "placeholder"],
        Query(description="按状态筛选"),
    ] = "all",
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 40,
    refresh: Annotated[bool, Query(description="True=强制重新扫描磁盘")] = False,
) -> LibraryPreviewResponse:
    vdir = resolve_vault_dir().resolve(strict=False)
    cache_key = (
        vdir.as_posix(),
        str(manager.config.success_output_folder or ""),
        str(manager.config.vault.video_output_dir or ""),
    )
    now = time.monotonic()
    cached_items: list[LibraryPreviewItem]
    if (
        not refresh
        and _library_cache_state["key"] == cache_key
        and (now - float(_library_cache_state["ts"])) < _LIBRARY_CACHE_TTL_SEC
    ):
        cached_items = _library_cache_state["items"]  # type: ignore[assignment]
    else:
        cached_items = await asyncio.to_thread(_scan_unified_library_preview)
        _library_cache_state["key"] = cache_key
        _library_cache_state["ts"] = now
        _library_cache_state["items"] = cached_items

    kw = q.strip().lower()
    filtered = [
        it
        for it in cached_items
        if (status == "all" or it.library_status == status)
        and (
            not kw
            or kw in it.number.lower()
            or kw in it.title.lower()
            or kw in it.originaltitle.lower()
            or kw in it.actor.lower()
            or kw in it.series.lower()
            or kw in it.studio.lower()
            or kw in it.tag.lower()
        )
    ]

    page_items = filtered[offset : offset + limit]
    return LibraryPreviewResponse(
        total=len(cached_items),
        filtered_total=len(filtered),
        offset=offset,
        limit=limit,
        has_more=(offset + limit) < len(filtered),
        vault_count=sum(1 for it in cached_items if it.source == "vault"),
        legacy_count=sum(1 for it in cached_items if it.source == "legacy"),
        linked_count=sum(1 for it in cached_items if it.library_status == "linked"),
        metadata_only_count=sum(1 for it in cached_items if it.library_status == "metadata_only"),
        broken_count=sum(1 for it in cached_items if it.library_status == "broken"),
        effective_vault_dir=vdir.as_posix(),
        items=page_items,
    )
