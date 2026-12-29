from __future__ import annotations

import os
import re
import shutil
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Literal

from fastapi import APIRouter, HTTPException
from lxml import etree
from pydantic import BaseModel, Field

from mdcx.base.number import remove_escape_string
from mdcx.config.extend import deal_url, get_movie_path_setting
from mdcx.config.manager import manager
from mdcx.core.scraper import again_search, start_new_scrape
from mdcx.models.enums import FileMode
from mdcx.models.flags import Flags
from mdcx.number import get_file_number, is_uncensored
from mdcx.storage import (
    format_webdav_uri,
    is_webdav_uri,
    normalize_webdav_uri,
    parse_webdav_uri,
    webdav_registry,
)
from mdcx.storage.remote_scraper import resolve_remote_movie_paths

from .files import get_allowed_media_dirs
from .utils import check_path_access

router = APIRouter(prefix="/studio", tags=["手动精品工作台"])

_MAX_PREVIEW_SCAN = 2000
_MAX_LIBRARY_INDEX = 8000
_CN_SUB_RE = re.compile(r"(-c\b|[-_.]c[-_.]|中文|字幕|中字|ch\b|chs|cht)", re.IGNORECASE)
_UNCENSORED_RE = re.compile(r"(-u\b|-uc\b|无码|無碼|流出|破解|uncensored|leaked)", re.IGNORECASE)
_RES_4K_RE = re.compile(r"(4k|2160p|uhd)", re.IGNORECASE)
_RES_1080_RE = re.compile(r"(1080p|fhd)", re.IGNORECASE)
_RES_720_RE = re.compile(r"(720p|\bhd\b)", re.IGNORECASE)


@dataclass(slots=True)
class ScannedVideoEntry:
    path: str
    name: str
    rel_dir: str
    size_bytes: int
    is_webdav: bool


def _video_exts_lower() -> set[str]:
    exts = {e.strip().lower() for e in (manager.config.media_type or []) if e and e.strip()}
    return exts or {".mp4", ".mkv", ".avi", ".wmv", ".mov", ".rmvb", ".flv", ".ts", ".webm", ".iso", ".strm"}


def _sub_exts_lower() -> set[str]:
    exts = {e.strip().lower() for e in (manager.config.sub_type or []) if e and e.strip()}
    return exts or {".srt", ".ass", ".ssa", ".vtt", ".sub", ".idx"}


def normalize_number_key(num: str) -> str:
    return re.sub(r"\s+", "", (num or "").strip().upper())


def guess_resolution_tag(name: str) -> str:
    if _RES_4K_RE.search(name):
        return "4K"
    if _RES_1080_RE.search(name):
        return "1080P"
    if _RES_720_RE.search(name):
        return "720P"
    return ""


def parse_video_hints(full_path: str, name: str, sibling_names: set[str] | None = None) -> tuple[str, bool, str, str]:
    """纯只读快速提取番号、中字标记、马赛克/破解提示与清晰度标签（零文件移动、零联网）。"""
    stem = Path(name).stem
    try:
        cleaned = remove_escape_string(full_path, name)
        number = (get_file_number(cleaned, manager.config.string) or "").strip()
    except Exception:
        number = ""

    has_sub = bool(_CN_SUB_RE.search(name))
    if not has_sub and sibling_names:
        sub_exts = _sub_exts_lower()
        low_stem = stem.lower()
        for sib in sibling_names:
            low_sib = sib.lower()
            if low_sib.startswith(low_stem) and any(low_sib.endswith(ext) for ext in sub_exts):
                has_sub = True
                break

    mosaic_hint = ""
    if _UNCENSORED_RE.search(name):
        if "流出" in name or "leaked" in name.lower():
            mosaic_hint = "无码流出"
        elif "破解" in name or "-uc" in name.lower():
            mosaic_hint = "无码破解"
        else:
            mosaic_hint = "无码"
    elif number and is_uncensored(number):
        mosaic_hint = "无码"

    res_tag = guess_resolution_tag(name)
    return number, has_sub, mosaic_hint, res_tag


def _scan_local_videos(
    root: Path,
    *,
    ignore_dirs: list[Path],
    limit: int,
) -> tuple[list[ScannedVideoEntry], dict[str, set[str]]]:
    entries: list[ScannedVideoEntry] = []
    siblings_by_dir: dict[str, set[str]] = {}
    if not root.is_dir():
        return entries, siblings_by_dir

    exts = _video_exts_lower()
    root_resolved = root.resolve(strict=False)
    ignored_resolved = [d.resolve(strict=False) for d in ignore_dirs]

    for cur_str, dirnames, filenames in os.walk(root_resolved):
        cur = Path(cur_str)
        # 过滤排除目录（避免扫描成功输出目录形成循环）
        kept_dirs: list[str] = []
        for dn in dirnames:
            if dn.startswith(".") or dn in ("extrafanart", "extrafanart_copy", "extras", "backdrops", ".actors"):
                continue
            cand = (cur / dn).resolve(strict=False)
            if any(cand == ig or cand.is_relative_to(ig) for ig in ignored_resolved):
                continue
            kept_dirs.append(dn)
        dirnames[:] = kept_dirs

        sib_set = set(filenames)
        siblings_by_dir[cur.as_posix()] = sib_set
        try:
            rel_dir = cur.relative_to(root_resolved).as_posix()
        except ValueError:
            rel_dir = "."

        for fn in sorted(filenames):
            ext = Path(fn).suffix.lower()
            if ext not in exts:
                continue
            fp = cur / fn
            try:
                size = fp.stat().st_size
            except OSError:
                size = 0
            entries.append(
                ScannedVideoEntry(
                    path=fp.as_posix(),
                    name=fn,
                    rel_dir=rel_dir,
                    size_bytes=size,
                    is_webdav=False,
                )
            )
            if len(entries) >= limit:
                return entries, siblings_by_dir

    return entries, siblings_by_dir


async def _scan_webdav_videos(
    uri_str: str,
    *,
    ignore_posix_dirs: set[PurePosixPath],
    limit: int,
) -> tuple[list[ScannedVideoEntry], dict[str, set[str]]]:
    entries: list[ScannedVideoEntry] = []
    siblings_by_dir: dict[str, set[str]] = {}
    exts = _video_exts_lower()
    profile_id, root_path = parse_webdav_uri(uri_str)

    try:
        async with webdav_registry.create_client(profile_id) as client:
            async for cur_dir, _, files in client.walk(root_path, ignore_dirs=ignore_posix_dirs):
                sib_set = {f.name for f in files}
                dir_key = format_webdav_uri(profile_id, cur_dir)
                siblings_by_dir[dir_key] = sib_set
                try:
                    rel_dir = cur_dir.relative_to(root_path).as_posix()
                except ValueError:
                    rel_dir = "."
                for f in files:
                    ext = PurePosixPath(f.name).suffix.lower()
                    if ext not in exts:
                        continue
                    entries.append(
                        ScannedVideoEntry(
                            path=format_webdav_uri(profile_id, f.path),
                            name=f.name,
                            rel_dir=rel_dir,
                            size_bytes=int(f.size or 0),
                            is_webdav=True,
                        )
                    )
                    if len(entries) >= limit:
                        return entries, siblings_by_dir
    except Exception:
        return entries, siblings_by_dir
    return entries, siblings_by_dir


async def _build_existing_library_index(success_folder_raw: str, media_paths: list[str]) -> dict[str, list[str]]:
    """只读索引整理成功目录中已有番号，用于预检阶段秒级防撞车查重。"""
    index: dict[str, list[str]] = defaultdict(list)
    if not success_folder_raw:
        return index

    if is_webdav_uri(success_folder_raw):
        vids, _ = await _scan_webdav_videos(success_folder_raw, ignore_posix_dirs=set(), limit=_MAX_LIBRARY_INDEX)
    elif any(is_webdav_uri(p) for p in media_paths):
        first_wd = next(p for p in media_paths if is_webdav_uri(p))
        try:
            setting = resolve_remote_movie_paths(first_wd)
            succ_uri = format_webdav_uri(setting.profile_id, setting.success_folder)
            vids, _ = await _scan_webdav_videos(succ_uri, ignore_posix_dirs=set(), limit=_MAX_LIBRARY_INDEX)
        except Exception:
            vids = []
    else:
        ps = get_movie_path_setting()
        vids, _ = _scan_local_videos(ps.success_folder, ignore_dirs=[], limit=_MAX_LIBRARY_INDEX)

    for v in vids:
        num, _, _, _ = parse_video_hints(v.path, v.name)
        key = normalize_number_key(num)
        if key:
            if len(index[key]) < 5:
                index[key].append(v.path)
    return index


# ==================== Phase 2: 刮削前预演 & 人工校对台 ====================


class PreviewScrapeItem(BaseModel):
    path: str
    name: str
    rel_dir: str
    size_bytes: int
    size_mb: float
    number: str
    has_sub: bool = False
    mosaic_hint: str = ""
    resolution_hint: str = ""
    too_small: bool = False
    duplicate_in_library: bool = False
    library_matches: list[str] = Field(default_factory=list)
    duplicate_in_batch: bool = False
    selected: bool = True
    warnings: list[str] = Field(default_factory=list)


class PreviewScrapeResponse(BaseModel):
    source_dirs: list[str]
    success_folder: str
    min_file_size_mb: float
    total_found: int
    duplicate_in_library: int
    duplicate_in_batch: int
    missing_number: int
    too_small_count: int
    items: list[PreviewScrapeItem]


class ExecutePreviewItem(BaseModel):
    path: str = Field(..., min_length=1)
    number: str = Field(default="", description="人工核对/修正后的番号（留空则按原文件名识别）")
    original_number: str = Field(default="", description="预检原始识别番号")
    url: str = Field(default="", description="可选手动指定的详情页 URL")


class ExecutePreviewRequest(BaseModel):
    items: list[ExecutePreviewItem] = Field(..., min_length=1, description="人工确认待刮削的文件清单")


@router.post("/preview-scrape", summary="刮削前纯只读预演扫描（识别番号、查重、标出异常）", operation_id="previewScrape")
async def preview_scrape() -> PreviewScrapeResponse:
    """扫描所有待刮削目录并比对现有媒体库，绝不移动、不重命名、不删除任何文件。"""
    manager.load()
    media_paths = manager.config.get_media_paths()
    min_mb = float(manager.config.file_size or 0)
    min_bytes = int(min_mb * 1024 * 1024)

    all_entries: list[ScannedVideoEntry] = []
    siblings_map: dict[str, set[str]] = {}
    seen_paths: set[str] = set()

    for raw_dir in media_paths:
        if is_webdav_uri(raw_dir):
            try:
                setting = resolve_remote_movie_paths(raw_dir)
                ignore_set = set(setting.ignore_dirs)
                if setting.success_folder != setting.movie_path:
                    ignore_set.add(setting.success_folder)
                found, sibs = await _scan_webdav_videos(
                    raw_dir,
                    ignore_posix_dirs=ignore_set,
                    limit=_MAX_PREVIEW_SCAN - len(all_entries),
                )
            except Exception as exc:
                raise HTTPException(status_code=400, detail=f"扫描 WebDAV 待刮削目录失败：{exc}") from exc
        else:
            ps = get_movie_path_setting(Path(raw_dir))
            ignore_dirs = list(ps.ignore_dirs)
            for prot in (ps.success_folder, ps.failed_folder):
                if prot != ps.movie_path and prot not in ignore_dirs:
                    ignore_dirs.append(prot)
            found, sibs = _scan_local_videos(
                ps.movie_path,
                ignore_dirs=ignore_dirs,
                limit=_MAX_PREVIEW_SCAN - len(all_entries),
            )
        siblings_map.update(sibs)
        for item in found:
            if item.path not in seen_paths:
                seen_paths.add(item.path)
                all_entries.append(item)
        if len(all_entries) >= _MAX_PREVIEW_SCAN:
            break

    lib_index = await _build_existing_library_index(manager.config.success_output_folder, media_paths)

    parsed_rows: list[tuple[ScannedVideoEntry, str, bool, str, str]] = []
    batch_num_counts: dict[str, int] = defaultdict(int)

    for ent in all_entries:
        parent_key = ent.path.rsplit("/", 1)[0] if "/" in ent.path else ""
        sibs = siblings_map.get(parent_key)
        num, has_sub, mosaic_hint, res_hint = parse_video_hints(ent.path, ent.name, sibs)
        key = normalize_number_key(num)
        if key:
            batch_num_counts[key] += 1
        parsed_rows.append((ent, num, has_sub, mosaic_hint, res_hint))

    result_items: list[PreviewScrapeItem] = []
    dup_lib_cnt = 0
    dup_batch_cnt = 0
    missing_cnt = 0
    too_small_cnt = 0

    for ent, num, has_sub, mosaic_hint, res_hint in parsed_rows:
        key = normalize_number_key(num)
        too_small = min_bytes > 0 and ent.size_bytes > 0 and ent.size_bytes < min_bytes
        lib_matches = lib_index.get(key, []) if key else []
        dup_lib = len(lib_matches) > 0
        dup_batch = bool(key and batch_num_counts.get(key, 0) > 1)

        warnings: list[str] = []
        if not num:
            missing_cnt += 1
            warnings.append("未能自动识别番号，建议手动填写")
        if too_small:
            too_small_cnt += 1
            warnings.append(f"体积小于过滤阈值 ({min_mb:.0f} MB)，疑似样片/广告")
        if dup_lib:
            dup_lib_cnt += 1
            warnings.append(f"媒体库中已存在番号 {num}（共 {len(lib_matches)} 份）")
        if dup_batch:
            dup_batch_cnt += 1
            warnings.append(f"待刮削清单中有多部同番号 {num}")

        # 默认勾选正常未重复且非过小样片的影片；库内重复或过小样片默认取消勾选防误操作
        default_selected = bool(num) and not too_small and not dup_lib

        result_items.append(
            PreviewScrapeItem(
                path=ent.path,
                name=ent.name,
                rel_dir=ent.rel_dir,
                size_bytes=ent.size_bytes,
                size_mb=round(ent.size_bytes / (1024 * 1024), 1),
                number=num,
                has_sub=has_sub,
                mosaic_hint=mosaic_hint,
                resolution_hint=res_hint,
                too_small=too_small,
                duplicate_in_library=dup_lib,
                library_matches=lib_matches,
                duplicate_in_batch=dup_batch,
                selected=default_selected,
                warnings=warnings,
            )
        )

    # 异常和待关注的排在前面方便人工校对
    result_items.sort(key=lambda x: (0 if x.warnings else 1, x.name.lower()))

    return PreviewScrapeResponse(
        source_dirs=media_paths,
        success_folder=manager.config.success_output_folder,
        min_file_size_mb=min_mb,
        total_found=len(result_items),
        duplicate_in_library=dup_lib_cnt,
        duplicate_in_batch=dup_batch_cnt,
        missing_number=missing_cnt,
        too_small_count=too_small_cnt,
        items=result_items,
    )


@router.post("/execute-preview", summary="按人工校对清单精准执行刮削", operation_id="executePreviewScrape")
async def execute_preview_scrape(body: ExecutePreviewRequest):
    """严格仅刮削人工勾选的文件，并将手动修正后的番号/URL 精准注入本次刮削任务。"""
    errors = manager.load()
    if errors:
        raise HTTPException(status_code=500, detail=f"配置错误：{', '.join(errors)}")

    resolved_targets: list[tuple[Path, str, str, str]] = []
    has_override = False
    allowed_dirs = get_allowed_media_dirs()

    for row in body.items:
        raw_path = row.path.strip()
        if is_webdav_uri(raw_path):
            target: Path = normalize_webdav_uri(raw_path)  # type: ignore[assignment]
        else:
            p = Path(raw_path)
            check_path_access(p, *allowed_dirs)
            if not p.is_file():
                raise HTTPException(status_code=404, detail=f"待刮削文件不存在：{raw_path}")
            target = p

        custom_num = row.number.strip()
        orig_num = row.original_number.strip()
        custom_url = row.url.strip()
        website = ""
        if custom_url:
            website, _ = deal_url(custom_url)
            if not website:
                raise HTTPException(status_code=400, detail=f"不支持的目标网站 URL：{custom_url}")
            has_override = True
        if custom_num and custom_num != orig_num:
            has_override = True

        resolved_targets.append((target, custom_num, custom_url, website))

    Flags.stop_other = False
    if has_override:
        Flags.again_dic.clear()
        for target, custom_num, custom_url, website in resolved_targets:
            Flags.again_dic[target] = (custom_num, custom_url, website)
        again_search()
        mode_used: Literal["again", "default"] = "again"
    else:
        movie_list = [t[0] for t in resolved_targets]
        start_new_scrape(FileMode.Default, movie_list=movie_list)
        mode_used = "default"

    return {
        "message": f"已按人工校对清单启动刮削，共 {len(resolved_targets)} 部影片",
        "count": len(resolved_targets),
        "mode": mode_used,
    }


# ==================== Phase 3: 媒体库体检与洗版中心 ====================

_POSTER_NAMES = frozenset({"poster.jpg", "poster.png", "poster.webp", "folder.jpg", "folder.png"})
_IMAGE_EXTS = frozenset({".jpg", ".jpeg", ".png", ".webp"})
_ORPHAN_EXTS = frozenset({".nfo", ".jpg", ".jpeg", ".png", ".webp", ".srt", ".ass", ".ssa", ".vtt", ".bif", ".txt"})


class LibraryAuditRequest(BaseModel):
    target_dir: str = Field(default="", description="待体检目录（留空默认扫描当前整理成功目录）")


class AuditCopyItem(BaseModel):
    path: str
    name: str
    rel_dir: str
    size_bytes: int
    size_mb: float
    resolution_hint: str = ""
    has_sub: bool = False
    mosaic_hint: str = ""
    has_nfo: bool = False
    has_poster: bool = False
    quality_score: int = 0
    recommended_keep: bool = False


class AuditDuplicateGroup(BaseModel):
    number: str
    count: int
    reclaimable_mb: float
    copies: list[AuditCopyItem]


class AuditMissingItem(BaseModel):
    path: str
    name: str
    rel_dir: str
    number: str
    size_mb: float
    issues: list[str]


class AuditOrphanItem(BaseModel):
    path: str
    name: str
    kind: Literal["empty_dir", "orphan_file"]
    size_mb: float = 0.0
    reason: str


class LibraryAuditResponse(BaseModel):
    target_dir: str
    total_videos: int
    duplicate_groups: list[AuditDuplicateGroup]
    total_duplicate_files: int
    reclaimable_mb: float
    missing_items: list[AuditMissingItem]
    orphan_items: list[AuditOrphanItem]


class LibraryDeleteRequest(BaseModel):
    paths: list[str] = Field(..., min_length=1, description="人工确认待删除的文件或空目录路径")
    delete_sidecars: bool = Field(
        default=True,
        description="删除视频副本时同步清理同名 .nfo / 海报 / 字幕，并在目录变空时移除该影片空目录",
    )


class BatchRescrapeRequest(BaseModel):
    items: list[ExecutePreviewItem] = Field(..., min_length=1, description="待原位补刮的视频列表")


def _score_copy(
    *,
    size_bytes: int,
    resolution_hint: str,
    has_sub: bool,
    mosaic_hint: str,
    has_nfo: bool,
    has_poster: bool,
) -> int:
    score = 0
    if resolution_hint == "4K":
        score += 400
    elif resolution_hint == "1080P":
        score += 220
    elif resolution_hint == "720P":
        score += 100
    if has_sub:
        score += 180
    if mosaic_hint:
        score += 90
    if has_nfo:
        score += 30
    if has_poster:
        score += 20
    # 体积作为细粒度区分（每 GB 加 15 分，上限 150 分）
    score += min(150, int((size_bytes / (1024 * 1024 * 1024)) * 15))
    return score


def _check_sidecars_in_dir(stem: str, sibling_names: set[str]) -> tuple[bool, bool]:
    low_sibs = {s.lower() for s in sibling_names}
    low_stem = stem.lower()
    has_nfo = f"{low_stem}.nfo" in low_sibs or any(s.endswith(".nfo") for s in low_sibs)
    has_poster = (
        any(p in low_sibs for p in _POSTER_NAMES)
        or any(f"{low_stem}-poster{ext}" in low_sibs for ext in _IMAGE_EXTS)
        or any(f"{low_stem}-thumb{ext}" in low_sibs for ext in _IMAGE_EXTS)
        or any(s.endswith("-poster.jpg") or s.endswith("-poster.png") for s in low_sibs)
    )
    return has_nfo, has_poster


def _inspect_local_nfo_issues(video_path: Path) -> list[str]:
    issues: list[str] = []
    nfo_path = video_path.with_suffix(".nfo")
    if not nfo_path.is_file():
        return issues
    try:
        tree = etree.parse(str(nfo_path))
        root = tree.getroot()
        title = (root.findtext("title") or "").strip()
        actors = [a.findtext("name") or "" for a in root.findall("actor")]
        has_actor = any(a.strip() for a in actors)
        if not title:
            issues.append("NFO 缺少标题")
        if not has_actor:
            issues.append("NFO 缺少演员信息")
    except Exception:
        issues.append("NFO 文件损坏或无法解析")
    return issues


def _resolve_audit_target(raw_target: str) -> tuple[str, bool]:
    """解析体检目标目录（返回规范路径/URI 以及是否为 WebDAV）。"""
    cleaned = (raw_target or "").strip()
    media_paths = manager.config.get_media_paths()
    if not cleaned:
        cleaned = (manager.config.success_output_folder or "").strip()
    if not cleaned:
        cleaned = media_paths[0] if media_paths else "./media"

    if is_webdav_uri(cleaned):
        return str(normalize_webdav_uri(cleaned)), True

    if any(is_webdav_uri(p) for p in media_paths) and not Path(cleaned).is_absolute():
        first_wd = next(p for p in media_paths if is_webdav_uri(p))
        setting = resolve_remote_movie_paths(first_wd)
        return format_webdav_uri(setting.profile_id, setting.success_folder), True

    p = Path(cleaned)
    if not p.is_absolute():
        p = get_movie_path_setting().success_folder if cleaned == manager.config.success_output_folder else Path(manager.data_folder) / p
    resolved = p.resolve(strict=False)
    allowed_dirs = [d.resolve(strict=False) for d in get_allowed_media_dirs()]
    if allowed_dirs and not any(resolved == root or resolved.is_relative_to(root) for root in allowed_dirs):
        raise HTTPException(status_code=403, detail=f"禁止体检非允许目录：{cleaned}")
    return resolved.as_posix(), False


@router.post("/library-audit", summary="媒体库手动体检（洗版查重、缺损元数据、孤儿残留）", operation_id="auditLibrary")
async def audit_library(body: LibraryAuditRequest | None = None) -> LibraryAuditResponse:
    """手动触发扫描整理库（本地或 WebDAV），输出重复洗版组、缺损条目与孤儿残留，纯只读不删文件。"""
    manager.load()
    target_str, is_wd = _resolve_audit_target(body.target_dir if body else "")
    exts = _video_exts_lower()

    videos: list[ScannedVideoEntry] = []
    siblings_by_dir: dict[str, set[str]] = {}
    orphan_items: list[AuditOrphanItem] = []

    if is_wd:
        profile_id, root_posix = parse_webdav_uri(target_str)
        try:
            async with webdav_registry.create_client(profile_id) as wd:
                async for cur_dir, dirs, files in wd.walk(root_posix):
                    sib_set = {f.name for f in files}
                    dir_key = format_webdav_uri(profile_id, cur_dir)
                    siblings_by_dir[dir_key] = sib_set
                    dir_videos = [f for f in files if PurePosixPath(f.name).suffix.lower() in exts]
                    try:
                        rel_dir = cur_dir.relative_to(root_posix).as_posix()
                    except ValueError:
                        rel_dir = "."

                    if cur_dir != root_posix and not dirs and not files and len(orphan_items) < 300:
                        orphan_items.append(
                            AuditOrphanItem(
                                path=dir_key,
                                name=cur_dir.name,
                                kind="empty_dir",
                                reason="空目录（无视频与子目录）",
                            )
                        )
                    elif cur_dir != root_posix and not dirs and not dir_videos and files:
                        for f in files:
                            if PurePosixPath(f.name).suffix.lower() in _ORPHAN_EXTS and len(orphan_items) < 300:
                                orphan_items.append(
                                    AuditOrphanItem(
                                        path=format_webdav_uri(profile_id, f.path),
                                        name=f.name,
                                        kind="orphan_file",
                                        size_mb=round((f.size or 0) / (1024 * 1024), 2),
                                        reason=f"所在目录 ({rel_dir}) 已无视频文件",
                                    )
                                )

                    for f in dir_videos:
                        videos.append(
                            ScannedVideoEntry(
                                path=format_webdav_uri(profile_id, f.path),
                                name=f.name,
                                rel_dir=rel_dir,
                                size_bytes=int(f.size or 0),
                                is_webdav=True,
                            )
                        )
                        if len(videos) >= 6000:
                            break
                    if len(videos) >= 6000:
                        break
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"扫描 WebDAV 媒体库失败：{exc}") from exc
    else:
        root_path = Path(target_str)
        if not root_path.is_dir():
            return LibraryAuditResponse(
                target_dir=target_str,
                total_videos=0,
                duplicate_groups=[],
                total_duplicate_files=0,
                reclaimable_mb=0.0,
                missing_items=[],
                orphan_items=[],
            )
        for cur_str, dirnames, filenames in os.walk(root_path):
            cur = Path(cur_str)
            dirnames[:] = [
                dn
                for dn in dirnames
                if not dn.startswith(".") and dn not in ("extrafanart", "extrafanart_copy", "extras", "backdrops")
            ]
            sib_set = set(filenames)
            siblings_by_dir[cur.as_posix()] = sib_set
            try:
                rel_dir = cur.relative_to(root_path).as_posix()
            except ValueError:
                rel_dir = "."

            dir_videos = [fn for fn in sorted(filenames) if Path(fn).suffix.lower() in exts]
            if cur != root_path and not dirnames and not filenames and len(orphan_items) < 300:
                orphan_items.append(
                    AuditOrphanItem(
                        path=cur.as_posix(),
                        name=cur.name,
                        kind="empty_dir",
                        reason="空目录（无视频与子目录）",
                    )
                )
            elif cur != root_path and not dirnames and not dir_videos and filenames:
                for fn in sorted(filenames):
                    if Path(fn).suffix.lower() in _ORPHAN_EXTS and len(orphan_items) < 300:
                        fp = cur / fn
                        try:
                            sz = fp.stat().st_size
                        except OSError:
                            sz = 0
                        orphan_items.append(
                            AuditOrphanItem(
                                path=fp.as_posix(),
                                name=fn,
                                kind="orphan_file",
                                size_mb=round(sz / (1024 * 1024), 2),
                                reason=f"所在目录 ({rel_dir}) 已无视频文件",
                            )
                        )

            for fn in dir_videos:
                fp = cur / fn
                try:
                    sz = fp.stat().st_size
                except OSError:
                    sz = 0
                videos.append(
                    ScannedVideoEntry(
                        path=fp.as_posix(),
                        name=fn,
                        rel_dir=rel_dir,
                        size_bytes=sz,
                        is_webdav=False,
                    )
                )
                if len(videos) >= 6000:
                    break
            if len(videos) >= 6000:
                break

    # 按番号分组查重 + 缺损检查
    groups_map: dict[str, list[AuditCopyItem]] = defaultdict(list)
    missing_items: list[AuditMissingItem] = []

    for v in videos:
        parent_key = v.path.rsplit("/", 1)[0] if "/" in v.path else ""
        sibs = siblings_by_dir.get(parent_key, set())
        num, has_sub, mosaic_hint, res_hint = parse_video_hints(v.path, v.name, sibs)
        has_nfo, has_poster = _check_sidecars_in_dir(Path(v.name).stem, sibs)
        score = _score_copy(
            size_bytes=v.size_bytes,
            resolution_hint=res_hint,
            has_sub=has_sub,
            mosaic_hint=mosaic_hint,
            has_nfo=has_nfo,
            has_poster=has_poster,
        )
        copy_item = AuditCopyItem(
            path=v.path,
            name=v.name,
            rel_dir=v.rel_dir,
            size_bytes=v.size_bytes,
            size_mb=round(v.size_bytes / (1024 * 1024), 1),
            resolution_hint=res_hint,
            has_sub=has_sub,
            mosaic_hint=mosaic_hint,
            has_nfo=has_nfo,
            has_poster=has_poster,
            quality_score=score,
        )
        num_key = normalize_number_key(num)
        if num_key:
            groups_map[num_key].append(copy_item)

        issues: list[str] = []
        if not has_nfo:
            issues.append("缺少 NFO")
        elif not v.is_webdav:
            issues.extend(_inspect_local_nfo_issues(Path(v.path)))
        if not has_poster:
            issues.append("缺少海报封面")
        if issues and len(missing_items) < 400:
            missing_items.append(
                AuditMissingItem(
                    path=v.path,
                    name=v.name,
                    rel_dir=v.rel_dir,
                    number=num,
                    size_mb=copy_item.size_mb,
                    issues=issues,
                )
            )

    duplicate_groups: list[AuditDuplicateGroup] = []
    total_dup_files = 0
    total_reclaimable_mb = 0.0

    for num_key, copies in groups_map.items():
        if len(copies) < 2:
            continue
        copies.sort(key=lambda c: (c.quality_score, c.size_bytes), reverse=True)
        copies[0].recommended_keep = True
        reclaim_mb = round(sum(c.size_mb for c in copies[1:]), 1)
        total_dup_files += len(copies)
        total_reclaimable_mb += reclaim_mb
        duplicate_groups.append(
            AuditDuplicateGroup(
                number=num_key,
                count=len(copies),
                reclaimable_mb=reclaim_mb,
                copies=copies,
            )
        )

    duplicate_groups.sort(key=lambda g: g.reclaimable_mb, reverse=True)

    return LibraryAuditResponse(
        target_dir=target_str,
        total_videos=len(videos),
        duplicate_groups=duplicate_groups[:200],
        total_duplicate_files=total_dup_files,
        reclaimable_mb=round(total_reclaimable_mb, 1),
        missing_items=missing_items,
        orphan_items=orphan_items,
    )


@router.post("/library-delete", summary="安全删除人工确认的重复旧版或孤儿残留", operation_id="deleteLibraryItems")
async def delete_library_items(body: LibraryDeleteRequest):
    """严格经由安全路径校验后执行删除；删除视频副本时可选连带清理同名 NFO/封面与变空的影片子目录。"""
    allowed_dirs = get_allowed_media_dirs()
    video_exts = _video_exts_lower()
    deleted_count = 0
    freed_bytes = 0
    errors: list[str] = []

    for raw in body.paths:
        cleaned = raw.strip()
        if not cleaned:
            continue
        if is_webdav_uri(cleaned):
            try:
                pid, rpath = parse_webdav_uri(cleaned)
                async with webdav_registry.create_client(pid) as wd:
                    st = await wd.stat(rpath)
                    if st is None:
                        continue
                    freed_bytes += int(st.size or 0)
                    await wd.delete(rpath)
                    deleted_count += 1
                    if body.delete_sidecars and not st.is_dir and rpath.suffix.lower() in video_exts:
                        stem_low = rpath.stem.lower()
                        parent_entries = await wd.list_dir(rpath.parent)
                        remaining_videos = [
                            e for e in parent_entries if not e.is_dir and PurePosixPath(e.name).suffix.lower() in video_exts
                        ]
                        for e in parent_entries:
                            if e.is_dir:
                                continue
                            if e.name.lower().startswith(stem_low) and PurePosixPath(e.name).suffix.lower() in _ORPHAN_EXTS:
                                await wd.delete(e.path)
                        if not remaining_videos:
                            after = await wd.list_dir(rpath.parent)
                            if not after:
                                await wd.delete(rpath.parent)
            except Exception as exc:
                errors.append(f"{cleaned}: {exc}")
            continue

        p = Path(cleaned)
        check_path_access(p, *allowed_dirs)
        if not p.exists():
            continue
        try:
            if p.is_dir():
                shutil.rmtree(p)
                deleted_count += 1
            else:
                sz = p.stat().st_size
                parent_dir = p.parent
                stem_low = p.stem.lower()
                is_vid = p.suffix.lower() in video_exts
                p.unlink()
                freed_bytes += sz
                deleted_count += 1

                if body.delete_sidecars and is_vid and parent_dir.is_dir():
                    for sib in list(parent_dir.iterdir()):
                        if sib.is_file() and sib.name.lower().startswith(stem_low) and sib.suffix.lower() in _ORPHAN_EXTS:
                            try:
                                freed_bytes += sib.stat().st_size
                                sib.unlink()
                            except OSError:
                                pass
                    # 若父目录变空且本身不是安全根目录，顺手清理空目录
                    resolved_parent = parent_dir.resolve(strict=False)
                    allowed_roots = {d.resolve(strict=False) for d in allowed_dirs}
                    if resolved_parent not in allowed_roots and not any(parent_dir.iterdir()):
                        try:
                            parent_dir.rmdir()
                        except OSError:
                            pass
        except Exception as exc:
            errors.append(f"{cleaned}: {exc}")

    freed_mb = round(freed_bytes / (1024 * 1024), 1)
    return {
        "deleted": deleted_count,
        "freed_mb": freed_mb,
        "errors": errors,
        "message": f"已安全清理 {deleted_count} 项，释放约 {freed_mb} MB 空间",
    }


@router.post("/batch-rescrape", summary="对选中的缺损影片执行精准补刮", operation_id="batchRescrapeLibrary")
async def batch_rescrape_library(body: BatchRescrapeRequest):
    """复用于体检缺损列表的批量精准补刮（严格仅处理用户勾选条目）。"""
    return await execute_preview_scrape(ExecutePreviewRequest(items=body.items))
