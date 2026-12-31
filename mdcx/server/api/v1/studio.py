from __future__ import annotations

import asyncio
import ipaddress
import os
import re
import shutil
import time
import urllib.parse
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import Response
from lxml import etree
from pydantic import BaseModel, Field

from mdcx.base.number import remove_escape_string
from mdcx.config.enums import Language, Website
from mdcx.config.extend import deal_url, get_movie_path_setting
from mdcx.config.manager import manager
from mdcx.config.resources import resources
from mdcx.core.file_crawler import MULTI_LANGUAGE_WEBSITES, _extract_crawler_error
from mdcx.core.scraper import again_search, start_new_scrape
from mdcx.crawler import CrawlerProvider
from mdcx.models.enums import FileMode
from mdcx.models.flags import Flags
from mdcx.models.types import CrawlerInput
from mdcx.number import get_file_number, is_uncensored
from mdcx.server.auth_policy import (
    AuthMode,
    evaluate_request_auth,
    get_auth_policy,
    mask_api_key,
    update_auth_policy,
)
from mdcx.server.config import SAFE_DIRS
from mdcx.server.signals import signal as server_signal
from mdcx.storage import (
    WebDavError,
    format_webdav_uri,
    is_webdav_uri,
    normalize_webdav_uri,
    parse_webdav_uri,
    webdav_registry,
)
from mdcx.storage.remote_scraper import resolve_remote_movie_paths
from mdcx.tools.emby_actor_image import _build_emby_base_prefix, _extract_emby_actor_list_url, refresh_emby_library

from .files import get_allowed_media_dirs
from .legacy import NfoData, _parse_cookie_str, _parse_nfo_xml_bytes, _resolve_nfo_path, _update_nfo_xml_bytes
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
    recommended_in_batch: bool = True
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

    cd_part_re = re.compile(r"[-_.\s](cd\d+|part\d+|disc\d+)$", re.IGNORECASE)
    copy_suffix_re = re.compile(r"(?:_\d+|\(\d+\)|\s+copy)$", re.IGNORECASE)

    parsed_rows: list[tuple[ScannedVideoEntry, str, bool, str, str, tuple[str, str]]] = []
    batch_groups: dict[tuple[str, str], list[int]] = defaultdict(list)

    for idx, ent in enumerate(all_entries):
        parent_key = ent.path.rsplit("/", 1)[0] if "/" in ent.path else ""
        sibs = siblings_map.get(parent_key)
        num, has_sub, mosaic_hint, res_hint = parse_video_hints(ent.path, ent.name, sibs)
        key = normalize_number_key(num)
        stem = Path(ent.name).stem
        cd_match = cd_part_re.search(stem)
        cd_key = cd_match.group(1).upper() if cd_match else ""
        group_key = (key, cd_key)
        if key:
            batch_groups[group_key].append(idx)
        parsed_rows.append((ent, num, has_sub, mosaic_hint, res_hint, group_key))

    # 对同批重复组按画质/中字/无码/体积/干净文件名打分，自动选出最优的 1 份，其余副本默认取消勾选
    batch_winner_idx: dict[tuple[str, str], int] = {}
    for gkey, indices in batch_groups.items():
        if len(indices) < 2:
            continue

        def _batch_rank(i: int) -> tuple[int, int, int, int, int]:
            e, _, h_sub, m_hint, r_hint, _ = parsed_rows[i]
            is_too_small = min_bytes > 0 and e.size_bytes > 0 and e.size_bytes < min_bytes
            score = _score_copy(
                size_bytes=e.size_bytes,
                resolution_hint=r_hint,
                has_sub=h_sub,
                mosaic_hint=m_hint,
                has_nfo=False,
                has_poster=False,
            )
            stem_clean = Path(e.name).stem
            no_copy_suffix = 0 if copy_suffix_re.search(stem_clean) else 1
            return (0 if is_too_small else 1, score, e.size_bytes, no_copy_suffix, -len(e.name))

        batch_winner_idx[gkey] = max(indices, key=_batch_rank)

    result_items: list[PreviewScrapeItem] = []
    dup_lib_cnt = 0
    dup_batch_cnt = 0
    missing_cnt = 0
    too_small_cnt = 0

    for idx, (ent, num, has_sub, mosaic_hint, res_hint, group_key) in enumerate(parsed_rows):
        key = group_key[0]
        too_small = min_bytes > 0 and ent.size_bytes > 0 and ent.size_bytes < min_bytes
        lib_matches = lib_index.get(key, []) if key else []
        dup_lib = len(lib_matches) > 0
        dup_batch = bool(key and len(batch_groups.get(group_key, [])) > 1)
        is_batch_winner = not dup_batch or batch_winner_idx.get(group_key) == idx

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
            if is_batch_winner:
                warnings.append(f"待刮削清单中有多部同番号 {num}（已自动勾选画质/体积最优的本份）")
            else:
                warnings.append(f"待刮削清单中与同番号 {num} 重复（已自动取消勾选，可手动删掉）")

        # 默认勾选正常未重复且非过小样片的影片；库内重复、过小样片、同批重复非最优副本默认取消勾选
        default_selected = bool(num) and not too_small and not dup_lib and is_batch_winner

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
                recommended_in_batch=is_batch_winner,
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


# ==================== 阶段4: 多源聚合挑片 & 手动换封面器 ====================

_MULTI_SOURCE_AVAILABLE_SITES: list[str] = [
    "javdb",
    "javbus",
    "dmm",
    "mgstage",
    "jav321",
    "airav_cc",
    "javlibrary",
    "fc2",
    "fc2club",
    "fc2hub",
    "prestige",
    "faleno",
    "theporndb",
]
_SHORT_NUM_RE = re.compile(r"^\d{2,4}([A-Za-z]{2,}-\d+)$")
_MAX_PROXY_IMAGE_BYTES = 10 * 1024 * 1024
_BLOCKED_HOST_SUFFIXES = (".local", ".internal", ".lan", ".home", ".arpa")


class MultiSourceSearchRequest(BaseModel):
    number: str = Field(..., min_length=1, description="要检索的番号，例如 SSIS-001")
    sites: list[str] = Field(default_factory=list, description="要并发查询的站点列表，留空按番号类型自动选取常用站点")
    timeout_sec: float = Field(default=15.0, ge=3.0, le=30.0, description="单站点最大等待超时秒数")


class MultiSourceCandidate(BaseModel):
    site: str
    ok: bool
    elapsed_ms: int = 0
    error: str = ""
    detail_url: str = ""
    number: str = ""
    title: str = ""
    originaltitle: str = ""
    actor: str = ""
    release: str = ""
    year: str = ""
    runtime: str = ""
    studio: str = ""
    series: str = ""
    tag: str = ""
    outline: str = ""
    originalplot: str = ""
    poster: str = ""
    thumb: str = ""
    extrafanart: list[str] = Field(default_factory=list)


class CoverCandidate(BaseModel):
    url: str
    site: str
    kind: Literal["poster", "thumb", "fanart"]
    label: str


class MultiSourceSearchResponse(BaseModel):
    number: str
    queried_sites: list[str]
    available_sites: list[str]
    succeeded_count: int
    candidates: list[MultiSourceCandidate]
    cover_candidates: list[CoverCandidate]


class ApplySourceFields(BaseModel):
    number: str | None = None
    title: str | None = None
    originaltitle: str | None = None
    actor: str | None = None
    year: str | None = None
    release: str | None = None
    runtime: str | None = None
    studio: str | None = None
    series: str | None = None
    tag: str | None = None
    outline: str | None = None
    originalplot: str | None = None


class ApplySourceRequest(BaseModel):
    video_path: str = Field(..., min_length=1, description="目标视频路径或 .nfo 路径（本地或 webdav://）")
    fields: ApplySourceFields | None = Field(default=None, description="需更新的 NFO 元数据字段（仅覆写非空字段）")
    poster_url: str = Field(default="", description="待替换的竖版海报 URL（留空不改）")
    thumb_url: str = Field(default="", description="待替换的横版封面/背景图 URL（留空不改）")
    sync_fanart_from_thumb: bool = Field(default=True, description="替换 thumb 时同步更新 fanart.jpg")
    refresh_emby: bool = Field(default=True, description="应用后是否通知 Emby/Jellyfin 刷新媒体库")


class ApplySourceResponse(BaseModel):
    nfo_updated: bool
    nfo_path: str
    written_images: list[str]
    emby_refreshed: bool
    emby_message: str
    message: str


def _default_sites_for_number(number: str) -> list[str]:
    upper = number.strip().upper()
    if "FC2" in upper:
        return ["fc2", "fc2club", "fc2hub", "javdb"]
    if _SHORT_NUM_RE.match(upper):
        return ["mgstage", "javdb", "javbus", "dmm", "jav321"]
    return ["javdb", "javbus", "dmm", "mgstage", "jav321", "airav_cc"]


def _validate_remote_image_url(raw_url: str) -> str:
    url = (raw_url or "").strip()
    if not url:
        raise HTTPException(status_code=400, detail="图片 URL 不能为空")
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise HTTPException(status_code=400, detail="仅允许 http/https 远程图片地址")
    if parsed.username or parsed.password or "@" in (parsed.netloc or ""):
        raise HTTPException(status_code=400, detail="图片 URL 不允许包含认证信息")
    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise HTTPException(status_code=400, detail="无效的图片主机地址")
    if host == "localhost" or host.endswith(_BLOCKED_HOST_SUFFIXES):
        raise HTTPException(status_code=403, detail="禁止代理访问局域网或本机地址")
    try:
        ip = ipaddress.ip_address(host)
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved:
            raise HTTPException(status_code=403, detail="禁止代理访问内网保留 IP 地址")
    except ValueError:
        pass
    return url


def _detect_image_mime(raw: bytes) -> str | None:
    if len(raw) < 12:
        return None
    if raw[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if raw[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image/webp"
    if raw[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    return None


async def _download_remote_image_checked(raw_url: str) -> tuple[bytes, str]:
    url = _validate_remote_image_url(raw_url)
    parsed = urllib.parse.urlparse(url)
    referer = f"{parsed.scheme}://{parsed.netloc}/"
    raw, err = await manager.computed.async_client.get_content(
        url,
        headers={"Referer": referer, "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8"},
    )
    if raw is None:
        raise HTTPException(status_code=502, detail=f"拉取远程图片失败：{err or '网络不可达'}")
    if len(raw) > _MAX_PROXY_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="远程图片体积超过 10MB 上限")
    mime = _detect_image_mime(raw)
    if mime is None:
        raise HTTPException(status_code=415, detail="远端返回内容并非有效图片格式")
    return raw, mime


@router.post("/search-sources", summary="多站点并发搜源比对（手动挑片）", operation_id="searchMultiSources")
async def search_multi_sources(body: MultiSourceSearchRequest) -> MultiSourceSearchResponse:
    """按番号并发查询多个元数据站点，返回结构化文本元数据与候选封面图列表（不修改任何本地文件）。"""
    number = body.number.strip()
    if not number:
        raise HTTPException(status_code=400, detail="请填写要检索的番号")

    requested = [s.strip().lower() for s in body.sites if s and s.strip()] or _default_sites_for_number(number)
    sites_to_run: list[Website] = []
    seen_sites: set[Website] = set()
    for raw_site in requested:
        try:
            w = Website(raw_site)
        except ValueError:
            continue
        if w not in seen_sites:
            seen_sites.add(w)
            sites_to_run.append(w)

    if not sites_to_run:
        raise HTTPException(status_code=400, detail="未匹配到任何有效数据源站点")

    short_match = _SHORT_NUM_RE.match(number.upper())
    short_number = short_match.group(1) if short_match else ""

    provider = CrawlerProvider(manager.config, manager.computed.async_client)
    sem = asyncio.Semaphore(4)

    async def _query_one(site: Website) -> MultiSourceCandidate:
        t0 = time.monotonic()
        async with sem:
            try:
                query_num = short_number if (short_number and site not in (Website.MGSTAGE, Website.AVSEX)) else number
                lang = Language.ZH_CN if site in MULTI_LANGUAGE_WEBSITES else Language.JP
                task_input = CrawlerInput(
                    appoint_number="",
                    appoint_url="",
                    file_path=None,
                    mosaic="",
                    number=query_num,
                    short_number=short_number,
                    language=lang,
                    org_language=lang,
                )
                crawler = await provider.get(site)
                resp = await asyncio.wait_for(crawler.run(task_input), timeout=body.timeout_sec)
                elapsed_ms = int((time.monotonic() - t0) * 1000)
                data = resp.data
                if data is None or not (data.title or data.poster or data.thumb or data.actors):
                    err_msg = _extract_crawler_error(site, resp)
                    return MultiSourceCandidate(site=site.value, ok=False, elapsed_ms=elapsed_ms, error=err_msg)

                release = (data.release or "").replace("/", "-").strip()
                year = (data.year or "").strip()
                if not year and release:
                    ym = re.search(r"\d{4}", release)
                    if ym:
                        year = ym.group()

                ext_id = str(getattr(data, "external_id", "") or "").strip()
                detail_url = ext_id if ext_id.startswith(("http://", "https://")) else ""
                extras = [u.strip() for u in (data.extrafanart or []) if isinstance(u, str) and u.strip().startswith("http")][:12]

                return MultiSourceCandidate(
                    site=site.value,
                    ok=True,
                    elapsed_ms=elapsed_ms,
                    detail_url=detail_url,
                    number=(data.number or number).strip(),
                    title=(data.title or "").strip(),
                    originaltitle=(data.originaltitle or "").strip(),
                    actor=",".join(a.strip() for a in (data.actors or []) if a and a.strip()),
                    release=release,
                    year=year,
                    runtime=str(data.runtime or "").strip(),
                    studio=(data.studio or "").strip(),
                    series=(data.series or "").strip(),
                    tag=",".join(t.strip() for t in (data.tags or []) if t and t.strip()),
                    outline=(data.outline or "").strip(),
                    originalplot=(data.originalplot or "").strip(),
                    poster=(data.poster or "").strip(),
                    thumb=(data.thumb or "").strip(),
                    extrafanart=extras,
                )
            except TimeoutError:
                return MultiSourceCandidate(
                    site=site.value,
                    ok=False,
                    elapsed_ms=int((time.monotonic() - t0) * 1000),
                    error=f"超过 {int(body.timeout_sec)}s 超时",
                )
            except Exception as exc:
                msg = str(exc).splitlines()[0].strip() if str(exc) else type(exc).__name__
                return MultiSourceCandidate(
                    site=site.value,
                    ok=False,
                    elapsed_ms=int((time.monotonic() - t0) * 1000),
                    error=msg,
                )

    try:
        candidates = list(await asyncio.gather(*(_query_one(s) for s in sites_to_run)))
    finally:
        await provider.close()

    # 聚合去重所有站点的候选海报/横版封面/剧照
    cover_candidates: list[CoverCandidate] = []
    seen_urls: set[str] = set()
    for c in candidates:
        if not c.ok:
            continue
        if c.poster and c.poster.startswith(("http://", "https://")) and c.poster not in seen_urls:
            seen_urls.add(c.poster)
            cover_candidates.append(CoverCandidate(url=c.poster, site=c.site, kind="poster", label=f"{c.site.upper()} · 竖版海报"))
        if c.thumb and c.thumb.startswith(("http://", "https://")) and c.thumb not in seen_urls:
            seen_urls.add(c.thumb)
            cover_candidates.append(CoverCandidate(url=c.thumb, site=c.site, kind="thumb", label=f"{c.site.upper()} · 横版封面"))
        for idx, extra_url in enumerate(c.extrafanart[:6], start=1):
            if extra_url not in seen_urls:
                seen_urls.add(extra_url)
                cover_candidates.append(
                    CoverCandidate(url=extra_url, site=c.site, kind="fanart", label=f"{c.site.upper()} · 剧照 #{idx}")
                )

    succeeded = sum(1 for c in candidates if c.ok)
    return MultiSourceSearchResponse(
        number=number,
        queried_sites=[s.value for s in sites_to_run],
        available_sites=_MULTI_SOURCE_AVAILABLE_SITES,
        succeeded_count=succeeded,
        candidates=candidates,
        cover_candidates=cover_candidates,
    )


@router.get("/image-proxy", summary="经由内置 VPN 代理预览候选封面图", operation_id="proxyRemoteImage")
async def proxy_remote_image(url: Annotated[str, Query(description="远程候选图片 URL")]):
    """经由服务端内置智能分流客户端拉取候选封面，防盗链、防直连暴露并严格阻断 SSRF 内网访问。"""
    raw, mime = await _download_remote_image_checked(url)
    return Response(content=raw, media_type=mime, headers={"Cache-Control": "private, max-age=300"})


def _merge_nfo_fields(base: NfoData, patch: ApplySourceFields) -> NfoData:
    data = base.model_dump()
    for key, val in patch.model_dump(exclude_none=True).items():
        data[key] = val
    if not data.get("year") and data.get("release"):
        ym = re.search(r"\d{4}", str(data["release"]))
        if ym:
            data["year"] = ym.group()
    return NfoData(**data)


def _select_image_targets(existing_names: set[str], stem: str, kind: Literal["poster", "thumb", "fanart"]) -> list[str]:
    targets: list[str] = []
    prefixed = f"{stem}-{kind}.jpg"
    simple = f"{kind}.jpg"
    low_map = {n.lower(): n for n in existing_names}
    if prefixed.lower() in low_map:
        targets.append(low_map[prefixed.lower()])
    if simple.lower() in low_map:
        targets.append(low_map[simple.lower()])
    if not targets:
        targets.append(simple)
    return list(dict.fromkeys(targets))


@router.post("/apply-source", summary="应用选定多源元数据与封面并刷新 Emby", operation_id="applyMultiSource")
async def apply_multi_source(body: ApplySourceRequest) -> ApplySourceResponse:
    """将人工挑选的元数据字段写入 .nfo，替换 poster/thumb/fanart，并可选通知 Emby/Jellyfin 刷新。"""
    raw_path = body.video_path.strip()
    has_field_patch = body.fields is not None and bool(body.fields.model_dump(exclude_none=True))
    poster_url = body.poster_url.strip()
    thumb_url = body.thumb_url.strip()

    if not has_field_patch and not poster_url and not thumb_url:
        raise HTTPException(status_code=400, detail="请至少选择一项元数据字段或候选封面图后再应用")

    # 预先通过内置代理下载所选图片，确保下载失败时不产生半写入状态
    poster_bytes: bytes | None = None
    thumb_bytes: bytes | None = None
    if poster_url:
        poster_bytes, _ = await _download_remote_image_checked(poster_url)
    if thumb_url:
        thumb_bytes, _ = await _download_remote_image_checked(thumb_url)

    nfo_updated = False
    nfo_path_str = ""
    written_images: list[str] = []

    if is_webdav_uri(raw_path):
        uri = normalize_webdav_uri(raw_path)
        pid, rpath = parse_webdav_uri(uri)
        nfo_rpath = rpath if rpath.suffix.lower() == ".nfo" else rpath.with_suffix(".nfo")
        parent_rpath = nfo_rpath.parent
        stem = nfo_rpath.stem
        nfo_path_str = str(format_webdav_uri(pid, nfo_rpath))

        try:
            async with webdav_registry.create_client(pid) as wd:
                if has_field_patch and body.fields is not None:
                    try:
                        existing_xml = await wd.read_bytes(nfo_rpath)
                        base_nfo = _parse_nfo_xml_bytes(existing_xml, nfo_path_str)
                    except (WebDavError, ValueError):
                        existing_xml = b"<movie/>"
                        base_nfo = NfoData(nfo_path=nfo_path_str)
                    merged = _merge_nfo_fields(base_nfo, body.fields)
                    updated_xml = _update_nfo_xml_bytes(existing_xml, merged)
                    await wd.write_bytes(nfo_rpath, updated_xml, ensure_parent=True)
                    nfo_updated = True

                if poster_bytes is not None or thumb_bytes is not None:
                    entries = await wd.list_dir(parent_rpath)
                    existing_names = {e.name for e in entries if not e.is_dir}
                    if poster_bytes is not None:
                        for fname in _select_image_targets(existing_names, stem, "poster"):
                            target = parent_rpath / fname
                            await wd.write_bytes(target, poster_bytes, ensure_parent=True)
                            written_images.append(fname)
                    if thumb_bytes is not None:
                        for fname in _select_image_targets(existing_names, stem, "thumb"):
                            target = parent_rpath / fname
                            await wd.write_bytes(target, thumb_bytes, ensure_parent=True)
                            written_images.append(fname)
                        if body.sync_fanart_from_thumb:
                            for fname in _select_image_targets(existing_names, stem, "fanart"):
                                target = parent_rpath / fname
                                await wd.write_bytes(target, thumb_bytes, ensure_parent=True)
                                written_images.append(fname)
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"写入远程 WebDAV 元数据/封面失败：{exc}")
    else:
        nfo_path = _resolve_nfo_path(raw_path)
        parent_dir = nfo_path.parent
        check_path_access(parent_dir, *get_allowed_media_dirs())
        stem = nfo_path.stem
        nfo_path_str = nfo_path.as_posix()
        parent_dir.mkdir(parents=True, exist_ok=True)

        try:
            if has_field_patch and body.fields is not None:
                if nfo_path.is_file():
                    existing_xml = nfo_path.read_bytes()
                    try:
                        base_nfo = _parse_nfo_xml_bytes(existing_xml, nfo_path_str)
                    except ValueError:
                        existing_xml = b"<movie/>"
                        base_nfo = NfoData(nfo_path=nfo_path_str)
                else:
                    existing_xml = b"<movie/>"
                    base_nfo = NfoData(nfo_path=nfo_path_str)
                merged = _merge_nfo_fields(base_nfo, body.fields)
                updated_xml = _update_nfo_xml_bytes(existing_xml, merged)
                nfo_path.write_bytes(updated_xml)
                nfo_updated = True

            if poster_bytes is not None or thumb_bytes is not None:
                existing_names = {f.name for f in parent_dir.iterdir() if f.is_file()}
                if poster_bytes is not None:
                    for fname in _select_image_targets(existing_names, stem, "poster"):
                        (parent_dir / fname).write_bytes(poster_bytes)
                        written_images.append(fname)
                if thumb_bytes is not None:
                    for fname in _select_image_targets(existing_names, stem, "thumb"):
                        (parent_dir / fname).write_bytes(thumb_bytes)
                        written_images.append(fname)
                    if body.sync_fanart_from_thumb:
                        for fname in _select_image_targets(existing_names, stem, "fanart"):
                            (parent_dir / fname).write_bytes(thumb_bytes)
                            written_images.append(fname)
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"写入本地元数据/封面失败：{exc}")

    written_images = list(dict.fromkeys(written_images))
    emby_refreshed = False
    emby_message = ""
    if body.refresh_emby and str(manager.config.emby_url or "").strip() and (manager.config.api_key or "").strip():
        emby_refreshed, emby_message = await refresh_emby_library()
        if emby_refreshed:
            server_signal.show_log_text(f"🔄 {emby_message}")

    parts: list[str] = []
    if nfo_updated:
        parts.append("已更新 .nfo")
    if written_images:
        parts.append(f"已替换封面 ({', '.join(written_images)})")
    if emby_refreshed:
        parts.append("已通知 Emby/Jellyfin 刷新")
    msg = "，".join(parts) if parts else "已完成应用"
    server_signal.show_log_text(f"✨ 多源挑片应用完成：{nfo_path_str} -> {msg}")

    return ApplySourceResponse(
        nfo_updated=nfo_updated,
        nfo_path=nfo_path_str,
        written_images=written_images,
        emby_refreshed=emby_refreshed,
        emby_message=emby_message,
        message=msg,
    )


# ==================== 阶段5: Emby / Jellyfin 演员收藏雷达 ====================

_JAVDB_PREFIX_STRIP_RE = re.compile(r"^\d{3,}([A-Za-z]+-\d+)$")
_MAX_RADAR_NFO_SCAN = 6000


class ActorRadarSummaryItem(BaseModel):
    name: str
    emby_id: str = ""
    has_photo: bool = False
    owned_count: int = 0
    sample_numbers: list[str] = Field(default_factory=list)
    javdb_url: str = ""
    source: Literal["emby", "local", "both"] = "local"


class ActorRadarActorsResponse(BaseModel):
    emby_connected: bool
    emby_message: str
    scanned_local_movies: int
    total_actors: int
    actors: list[ActorRadarSummaryItem]


class ActorFilmItem(BaseModel):
    number: str
    title: str
    release: str
    url: str
    owned: bool
    has_magnet: bool = False
    has_sub: bool = False


class ActorMissingRadarRequest(BaseModel):
    actor_name: str = Field(..., min_length=1, description="演员姓名或 JavDB 演员主页链接")
    emby_id: str = Field(default="", description="可选：Emby/Jellyfin 演员 ID，用于直接拉取库内关联影片")
    max_pages: int = Field(default=6, ge=1, le=20, description="最多抓取的 JavDB 作品页数（每页约 40 部）")


class ActorMissingRadarResponse(BaseModel):
    actor_name: str
    resolved_name: str
    javdb_url: str
    total_known: int
    owned_count: int
    missing_count: int
    pages_fetched: int
    truncated: bool
    owned_numbers: list[str]
    missing_items: list[ActorFilmItem]
    owned_items: list[ActorFilmItem]
    warning: str = ""


def _canonical_javdb_number(raw: str) -> str:
    norm = normalize_number_key(raw)
    m = _JAVDB_PREFIX_STRIP_RE.match(norm)
    return m.group(1).upper() if m else norm


def resolve_vault_dir() -> Path:
    """解析独立元数据仓库目录：优先取用户配置，留空默认使用 <媒体根目录>/MDCx_Vault。"""
    raw = (manager.config.vault.vault_dir or "").strip()
    if raw and not is_webdav_uri(raw):
        p = Path(raw)
        if not p.is_absolute():
            p = Path(manager.data_folder) / p
        return p.resolve(strict=False)
    base = SAFE_DIRS[0] if SAFE_DIRS else Path(manager.data_folder)
    return (base / "MDCx_Vault").resolve(strict=False)


def _is_placeholder_strm(strm_path: Path) -> bool:
    """判断 .strm 是否为无视频离线占位文件，避免在演员雷达中误计为已收藏视频。"""
    try:
        content = strm_path.read_text(encoding="utf-8", errors="ignore").strip()
    except OSError:
        return True
    if not content:
        return True
    lines = [ln.strip() for ln in content.splitlines() if ln.strip()]
    if not lines or all(ln.startswith("#") for ln in lines):
        return True
    target = next((ln for ln in lines if not ln.startswith("#")), "")
    placeholder = (manager.config.vault.placeholder_target or "").strip()
    if placeholder and target == placeholder:
        return True
    if target.startswith("mdcx://offline") or "_offline_placeholder" in target.lower():
        return True
    return False


def _folder_has_playable_media(folder: Path, video_exts: set[str]) -> bool:
    real_video_exts = {e for e in video_exts if e != ".strm"}
    try:
        for child in folder.iterdir():
            if not child.is_file():
                continue
            suf = child.suffix.lower()
            if suf in real_video_exts:
                return True
            if suf == ".strm" and not _is_placeholder_strm(child):
                return True
    except OSError:
        return False
    return False


def _collect_local_library_roots() -> list[Path]:
    candidates: list[str] = []
    if manager.config.success_output_folder:
        candidates.append(str(manager.config.success_output_folder))
    for p in manager.config.local_library or []:
        if p and str(p).strip():
            candidates.append(str(p).strip())
    for p in manager.config.get_media_paths():
        if p and str(p).strip():
            candidates.append(str(p).strip())
    vault_dir = resolve_vault_dir()
    if vault_dir.is_dir():
        candidates.append(vault_dir.as_posix())

    roots: list[Path] = []
    seen: set[Path] = set()
    for raw in candidates:
        if is_webdav_uri(raw):
            continue
        p = Path(raw)
        if not p.is_absolute():
            p = Path(manager.data_folder) / p
        if p.is_dir():
            resolved = p.resolve(strict=False)
            if resolved not in seen:
                seen.add(resolved)
                roots.append(resolved)
    return roots


def _scan_local_nfo_actors_and_numbers() -> tuple[dict[str, set[str]], set[str], int]:
    """只读扫描本地媒体库中的 .nfo 文件，提取演员 -> 已收藏番号集合与全局已收藏番号集合。"""
    actor_numbers: dict[str, set[str]] = defaultdict(set)
    all_owned: set[str] = set()
    scanned_movies = 0
    seen_nfos: set[Path] = set()
    vault_root = resolve_vault_dir()
    video_exts = _video_exts_lower()

    for root in _collect_local_library_roots():
        is_vault_root = root == vault_root
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if not d.startswith(".") and d.lower() not in ("extrafanart", "extras", "theme-videos")]
            cur_dir = Path(dirpath)
            for fname in filenames:
                if not fname.lower().endswith(".nfo"):
                    continue
                nfo_path = cur_dir / fname
                if nfo_path in seen_nfos:
                    continue
                seen_nfos.add(nfo_path)
                # 独立元数据仓内若无真实视频且无有效（非占位）.strm，属于“纯资料档案”，不误计为已收藏视频
                if is_vault_root and not _folder_has_playable_media(cur_dir, video_exts):
                    continue
                scanned_movies += 1
                try:
                    raw = nfo_path.read_bytes()
                    nfo = _parse_nfo_xml_bytes(raw, nfo_path.as_posix())
                except Exception:
                    continue
                num = _canonical_javdb_number(nfo.number or nfo_path.stem)
                if num:
                    all_owned.add(num)
                for raw_actor in re.split(r"[,，/]", nfo.actor or ""):
                    name = raw_actor.strip()
                    if name and num:
                        actor_numbers[name].add(num)
                if scanned_movies >= _MAX_RADAR_NFO_SCAN:
                    return actor_numbers, all_owned, scanned_movies

    # 补充扫描本地库中尚无 NFO 的视频文件名提取番号，避免漏计已收作品
    for root in _collect_local_library_roots():
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if not d.startswith(".") and d.lower() not in ("extrafanart", "extras", "theme-videos")]
            for fname in filenames:
                fpath = Path(dirpath) / fname
                suf = fpath.suffix.lower()
                if suf not in video_exts:
                    continue
                if suf == ".strm" and _is_placeholder_strm(fpath):
                    continue
                num_raw, _, _, _ = parse_video_hints(str(fpath), fname)
                if num_raw:
                    all_owned.add(_canonical_javdb_number(num_raw))
                if len(all_owned) >= _MAX_LIBRARY_INDEX:
                    return actor_numbers, all_owned, scanned_movies

    return actor_numbers, all_owned, scanned_movies


async def _fetch_emby_actors_direct() -> tuple[bool, str, list[dict]]:
    """直连拉取 Emby / Jellyfin 演员列表（不走外网代理）。"""
    import httpx

    eff_type = (manager.config.server_type or "emby").lower()
    eff_url = str(manager.config.emby_url or "").strip().rstrip("/")
    eff_key = (manager.config.api_key or "").strip()
    eff_uid = (manager.config.user_id or "").strip()
    if not eff_url or not eff_key:
        return False, "未配置 Emby/Jellyfin，当前展示本地 NFO 媒体库演员", []

    url, server_label = _extract_emby_actor_list_url(eff_type, eff_url, eff_key, eff_uid)
    try:
        async with httpx.AsyncClient(verify=False, trust_env=False, timeout=10.0) as hc:
            resp = await hc.get(url)
        if resp.status_code >= 400:
            return False, f"{server_label} 响应异常 (HTTP {resp.status_code})，已回退本地 NFO 统计", []
        payload = resp.json()
        items = payload.get("Items", []) if isinstance(payload, dict) else []
        return True, f"已联动 {server_label}（{len(items)} 位演员）", items
    except Exception as exc:
        return False, f"{server_label} 连接失败（{exc}），已回退本地 NFO 统计", []


async def _fetch_emby_actor_owned_numbers(emby_id: str) -> set[str]:
    """直连查询 Emby/Jellyfin 中指定演员名下的影片番号集合。"""
    import httpx

    eff_type = (manager.config.server_type or "emby").lower()
    eff_url = str(manager.config.emby_url or "").strip().rstrip("/")
    eff_key = (manager.config.api_key or "").strip()
    if not emby_id or not eff_url or not eff_key:
        return set()

    base, prefix, _ = _build_emby_base_prefix(eff_type, eff_url)
    url = (
        f"{base}{prefix}/Items?api_key={urllib.parse.quote(eff_key, safe='')}"
        f"&PersonIds={urllib.parse.quote(emby_id, safe='')}"
        f"&Recursive=true&IncludeItemTypes=Movie&Fields=OriginalTitle,Path"
    )
    found: set[str] = set()
    try:
        async with httpx.AsyncClient(verify=False, trust_env=False, timeout=10.0) as hc:
            resp = await hc.get(url)
        if resp.status_code >= 400:
            return found
        data = resp.json()
        for item in data.get("Items", []) if isinstance(data, dict) else []:
            for candidate_str in (item.get("Name") or "", item.get("OriginalTitle") or "", item.get("Path") or ""):
                if not candidate_str:
                    continue
                num_raw = get_file_number(str(candidate_str), manager.config.string)
                if num_raw:
                    found.add(_canonical_javdb_number(num_raw))
                    break
    except Exception:
        return found
    return found


def _javdb_base_and_cookies() -> tuple[str, dict[str, str]]:
    base = str(manager.config.get_site_url(Website.JAVDB) or "https://javdb.com").strip().rstrip("/")
    raw_cookie = (manager.config.javdb or "").strip()
    return base, _parse_cookie_str(raw_cookie) if raw_cookie else {}


def _normalize_javdb_actor_url(raw_url: str, javdb_base: str) -> str:
    url = (raw_url or "").strip()
    if not url:
        return ""
    if url.startswith("/"):
        return f"{javdb_base}{url}"
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme in ("http", "https") and parsed.path:
        # 将内置字典里的默认 javdb.com 替换为当前配置的镜像域
        if "javdb" in (parsed.hostname or "").lower():
            return f"{javdb_base}{parsed.path}"
        return url
    return ""


async def _resolve_javdb_actor_url(actor_input: str, javdb_base: str, cookies: dict[str, str]) -> tuple[str, str]:
    """解析演员名称对应的 JavDB 演员主页链接：支持直接填 URL、查内置演员字典、或在线搜索 JavDB 演员页。"""
    cleaned = actor_input.strip()
    if cleaned.startswith(("http://", "https://")):
        return cleaned, cleaned

    actor_data = resources.get_actor_data(cleaned)
    resolved_name = str(actor_data.get("zh_cn") or cleaned).strip()
    mapped_href = str(actor_data.get("href") or "").strip()
    if mapped_href:
        normalized = _normalize_javdb_actor_url(mapped_href, javdb_base)
        if normalized:
            return normalized, resolved_name

    # 回退在线搜索 JavDB 演员入口（走内置智能分流客户端）
    search_url = f"{javdb_base}/search?q={urllib.parse.quote(cleaned)}&f=actor"
    html, _ = await manager.computed.async_client.get_text(search_url, cookies=cookies)
    if html:
        tree = etree.fromstring(html, etree.HTMLParser(encoding="utf-8"))
        hrefs = tree.xpath('//div[@id="actors"]//a[starts-with(@href, "/actors/")]/@href')
        if not hrefs:
            hrefs = tree.xpath('//a[starts-with(@href, "/actors/")]/@href')
        if hrefs:
            return f"{javdb_base}{hrefs[0]}", resolved_name

    return "", resolved_name


def _parse_javdb_actor_page(html: str, javdb_base: str) -> tuple[list[dict], bool]:
    """解析单页 JavDB 演员作品 HTML，返回作品条目列表与是否存在下一页。"""
    if not html:
        return [], False
    has_next = "pagination-next" in html
    tree = etree.fromstring(html, etree.HTMLParser(encoding="utf-8"))
    boxes = tree.xpath('//a[@class="box"]')
    items: list[dict] = []
    for box in boxes:
        nums = box.xpath('.//div[@class="video-title"]/strong/text()')
        if not nums:
            continue
        video_number = nums[0].strip()
        title_parts = [t.strip() for t in box.xpath('.//div[@class="video-title"]/text()') if t and t.strip()]
        video_title = " ".join(title_parts)
        meta_parts = [m.strip() for m in box.xpath('.//div[@class="meta"]/text()') if m and m.strip()]
        raw_date = meta_parts[0] if meta_parts else ""
        # 标准化日期为 YYYY-MM-DD
        date_parts = [p for p in re.split(r"[./-]", raw_date) if p.isdigit()]
        if len(date_parts) == 3:
            if len(date_parts[0]) == 2 and len(date_parts[2]) == 4:
                video_date = f"{date_parts[2]}-{date_parts[0].zfill(2)}-{date_parts[1].zfill(2)}"
            else:
                video_date = f"{date_parts[0]}-{date_parts[1].zfill(2)}-{date_parts[2].zfill(2)}"
        else:
            video_date = raw_date
        href = (box.get("href") or "").strip()
        video_url = f"{javdb_base}{href}" if href.startswith("/") else href
        has_magnet = bool(box.xpath('.//span[contains(@class, "tag") and contains(@class, "is-success")]'))
        has_sub = bool(box.xpath('.//span[contains(@class, "tag") and contains(@class, "is-warning")]'))
        items.append(
            {
                "number": video_number,
                "title": video_title,
                "release": video_date,
                "url": video_url,
                "has_magnet": has_magnet,
                "has_sub": has_sub,
            }
        )
    return items, has_next


@router.get("/actor-radar/actors", summary="获取 Emby 与本地库演员收藏总览", operation_id="getActorRadarActors")
async def get_actor_radar_actors() -> ActorRadarActorsResponse:
    """合并 Emby/Jellyfin 演员列表与本地 NFO 收藏统计，返回可视化演员雷达列表。"""
    (emby_ok, emby_msg, emby_items), (local_actors, _all_owned, scanned_movies) = await asyncio.gather(
        _fetch_emby_actors_direct(),
        asyncio.to_thread(_scan_local_nfo_actors_and_numbers),
    )

    javdb_base, _ = _javdb_base_and_cookies()
    merged: dict[str, ActorRadarSummaryItem] = {}

    for emby_item in emby_items:
        name = str(emby_item.get("Name") or "").strip()
        if not name:
            continue
        nums = sorted(local_actors.get(name, set()))
        href = _normalize_javdb_actor_url(str(resources.get_actor_data(name).get("href") or ""), javdb_base)
        merged[name] = ActorRadarSummaryItem(
            name=name,
            emby_id=str(emby_item.get("Id") or ""),
            has_photo=bool(emby_item.get("ImageTags")),
            owned_count=len(nums),
            sample_numbers=nums[:5],
            javdb_url=href,
            source="both" if nums else "emby",
        )

    for name, num_set in local_actors.items():
        if name in merged:
            continue
        nums = sorted(num_set)
        href = _normalize_javdb_actor_url(str(resources.get_actor_data(name).get("href") or ""), javdb_base)
        merged[name] = ActorRadarSummaryItem(
            name=name,
            emby_id="",
            has_photo=False,
            owned_count=len(nums),
            sample_numbers=nums[:5],
            javdb_url=href,
            source="local",
        )

    actors_sorted = sorted(
        merged.values(),
        key=lambda a: (a.owned_count, 1 if a.has_photo else 0, a.name),
        reverse=True,
    )

    return ActorRadarActorsResponse(
        emby_connected=emby_ok,
        emby_message=emby_msg,
        scanned_local_movies=scanned_movies,
        total_actors=len(actors_sorted),
        actors=actors_sorted[:500],
    )


@router.post("/actor-radar/missing", summary="查询指定演员结构化缺失番号清单", operation_id="queryActorMissingRadar")
async def query_actor_missing_radar(body: ActorMissingRadarRequest) -> ActorMissingRadarResponse:
    """联网拉取指定演员的 JavDB 作品清单并与本地库/Emby 比对，返回结构化已收与缺失列表（零下载器）。"""
    actor_input = body.actor_name.strip()
    if not actor_input:
        raise HTTPException(status_code=400, detail="请填写演员姓名或 JavDB 演员主页链接")

    javdb_base, cookies = _javdb_base_and_cookies()

    # 并行获取本地已收番号、Emby 演员名下番号与演员 JavDB 主页链接
    (local_actors, local_all_owned, _), emby_owned, (actor_url, resolved_name) = await asyncio.gather(
        asyncio.to_thread(_scan_local_nfo_actors_and_numbers),
        _fetch_emby_actor_owned_numbers(body.emby_id.strip()),
        _resolve_javdb_actor_url(actor_input, javdb_base, cookies),
    )

    owned_set = set(local_all_owned) | set(emby_owned)
    if actor_input in local_actors:
        owned_set |= local_actors[actor_input]
    if resolved_name in local_actors:
        owned_set |= local_actors[resolved_name]

    if not actor_url:
        return ActorMissingRadarResponse(
            actor_name=actor_input,
            resolved_name=resolved_name,
            javdb_url="",
            total_known=0,
            owned_count=len(local_actors.get(actor_input, set()) | emby_owned),
            missing_count=0,
            pages_fetched=0,
            truncated=False,
            owned_numbers=sorted(local_actors.get(actor_input, set()) | emby_owned),
            missing_items=[],
            owned_items=[],
            warning=f"未能自动定位 [{actor_input}] 的 JavDB 主页，可直接粘贴该演员的 JavDB 链接再查，或检查代理/Cookie 配置。",
        )

    films_by_num: dict[str, dict] = {}
    pages_fetched = 0
    truncated = False
    warning = ""

    for page in range(1, body.max_pages + 1):
        sep = "&" if "?" in actor_url else "?"
        page_url = f"{actor_url}{sep}page={page}"
        html, err = await manager.computed.async_client.get_text(page_url, cookies=cookies)
        if html is None:
            warning = f"抓取第 {page} 页失败：{err or '网络请求异常'}"
            break
        if "The owner of this website has banned your access" in html:
            warning = "JavDB 暂时限制了当前出口 IP 访问，请前往「代理」页切换非日本节点后重试。"
            break
        if "Cloudflare" in html and 'class="box"' not in html:
            warning = "遇到 Cloudflare 验证拦截，请在设置中更新 JavDB Cookie 或更换出口节点。"
            break

        pages_fetched += 1
        page_items, has_next = _parse_javdb_actor_page(html, javdb_base)
        for item in page_items:
            canon = _canonical_javdb_number(item["number"])
            if canon and canon not in films_by_num:
                films_by_num[canon] = item

        if not has_next:
            break
        if page == body.max_pages:
            truncated = True

    missing_items: list[ActorFilmItem] = []
    owned_items: list[ActorFilmItem] = []
    for canon, item in films_by_num.items():
        is_owned = canon in owned_set or normalize_number_key(item["number"]) in owned_set
        film = ActorFilmItem(
            number=item["number"],
            title=item["title"],
            release=item["release"],
            url=item["url"],
            owned=is_owned,
            has_magnet=item["has_magnet"],
            has_sub=item["has_sub"],
        )
        if is_owned:
            owned_items.append(film)
        else:
            missing_items.append(film)

    missing_items.sort(key=lambda x: (x.release, x.number), reverse=True)
    owned_items.sort(key=lambda x: (x.release, x.number), reverse=True)

    return ActorMissingRadarResponse(
        actor_name=actor_input,
        resolved_name=resolved_name,
        javdb_url=actor_url,
        total_known=len(films_by_num),
        owned_count=len(owned_items),
        missing_count=len(missing_items),
        pages_fetched=pages_fetched,
        truncated=truncated,
        owned_numbers=[f.number for f in owned_items],
        missing_items=missing_items,
        owned_items=owned_items,
        warning=warning,
    )


# ==================== 智能内外网访问安全策略 ====================


class AuthPolicyResponse(BaseModel):
    mode: AuthMode
    has_api_key: bool
    key_masked: str
    trusted_relay_domains: list[str]
    current_exempt: bool
    current_channel: str
    client_ip: str
    request_host: str


class UpdateAuthPolicyRequest(BaseModel):
    mode: AuthMode | None = Field(default=None, description="lan_bypass=内网/飞牛免密外网需密, always=全量需密, none=关闭")
    api_key: str | None = Field(default=None, description="传入非空字符串更新密钥；传空字符串清空密钥；不传则保持原密钥")
    trusted_relay_domains: list[str] | None = Field(default=None, description="信任的飞牛中继域名后缀列表")


def _build_auth_policy_response(request: Request) -> AuthPolicyResponse:
    pol = get_auth_policy()
    exempt, channel = evaluate_request_auth(request, policy=pol)
    peer_ip = request.client.host if request.client else ""
    req_host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").strip()
    return AuthPolicyResponse(
        mode=pol.mode,
        has_api_key=bool(pol.api_key),
        key_masked=mask_api_key(pol.api_key),
        trusted_relay_domains=pol.trusted_relay_domains,
        current_exempt=exempt,
        current_channel=channel,
        client_ip=peer_ip,
        request_host=req_host,
    )


@router.get("/auth-policy", summary="获取当前内外网访问安全策略与连接通道", operation_id="getAuthPolicy")
async def api_get_auth_policy(request: Request) -> AuthPolicyResponse:
    return _build_auth_policy_response(request)


@router.put("/auth-policy", summary="热更新内外网访问安全策略与外网密钥（无需重启）", operation_id="updateAuthPolicy")
async def api_update_auth_policy(body: UpdateAuthPolicyRequest, request: Request) -> AuthPolicyResponse:
    cur = get_auth_policy()
    next_mode = body.mode if body.mode is not None else cur.mode
    next_key = body.api_key.strip() if body.api_key is not None else cur.api_key
    if next_mode in ("lan_bypass", "always") and not next_key:
        raise HTTPException(
            status_code=400,
            detail="启用外网或全量密钥保护前，请先设置一个非空的访问密钥。",
        )
    update_auth_policy(
        mode=body.mode,
        api_key=body.api_key,
        trusted_relay_domains=body.trusted_relay_domains,
    )
    return _build_auth_policy_response(request)

