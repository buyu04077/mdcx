from __future__ import annotations

import os
import re
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Literal

from fastapi import APIRouter, HTTPException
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
