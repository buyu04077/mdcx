from __future__ import annotations

import re
from pathlib import Path
from typing import TYPE_CHECKING

from ..config.manager import manager
from ..storage import is_webdav_uri

if TYPE_CHECKING:
    from ..config.models import VaultPathMapping

_INVALID_FILENAME_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_CD_PART_RE = re.compile(r"[-_.\s](cd\d+|part\d+|disc\d+)$", re.IGNORECASE)


def normalize_posix_path_str(p: str) -> str:
    return (p or "").strip().replace("\\", "/")


def sanitize_filename_segment(raw: str, fallback: str = "UNKNOWN") -> str:
    cleaned = _INVALID_FILENAME_RE.sub("_", (raw or "").strip()).strip(". ")
    return cleaned[:80].strip(". ") or fallback


def resolve_vault_dir_core(default_root: Path | None = None) -> Path:
    """解析独立元数据仓库目录（目录 C）：优先取 vault.vault_dir，留空默认 <媒体根目录>/MDCx_Vault。"""
    raw = (manager.config.vault.vault_dir or "").strip()
    if raw and not is_webdav_uri(raw):
        p = Path(raw)
        if not p.is_absolute():
            p = Path(manager.data_folder) / p
        return p.resolve(strict=False)
    base = default_root if default_root is not None else Path(manager.data_folder)
    return (base / "MDCx_Vault").resolve(strict=False)


def resolve_flat_video_dir_core(fallback_success_folder: Path) -> Path:
    """解析纯视频平铺输出目录（目录 B）：优先取 vault.video_output_dir，留空复用整理成功目录。"""
    raw = (manager.config.vault.video_output_dir or "").strip()
    if raw and not is_webdav_uri(raw):
        p = Path(raw)
        if not p.is_absolute():
            p = Path(manager.data_folder) / p
        return p.resolve(strict=False)
    return fallback_success_folder.resolve(strict=False)


def apply_strm_path_mappings(local_video_path: str, mappings: list[VaultPathMapping]) -> str:
    """将 MDCx 容器内视频路径按前缀映射规则换算为 Emby 可直接读取的路径/URL。"""
    norm = normalize_posix_path_str(local_video_path)
    for m in mappings:
        src = normalize_posix_path_str(m.source_prefix).rstrip("/")
        dst = normalize_posix_path_str(m.target_prefix).rstrip("/")
        if not src or not dst:
            continue
        if norm == src:
            return dst
        if norm.startswith(src + "/"):
            return dst + norm[len(src) :]
    return norm


def reverse_strm_path_mappings(strm_target: str, mappings: list[VaultPathMapping]) -> str:
    """反向还原 Emby 侧 .strm 目标路径为 MDCx 侧本地路径，用于断链体检。"""
    norm = normalize_posix_path_str(strm_target)
    for m in mappings:
        src = normalize_posix_path_str(m.source_prefix).rstrip("/")
        dst = normalize_posix_path_str(m.target_prefix).rstrip("/")
        if not src or not dst:
            continue
        if norm == dst:
            return src
        if norm.startswith(dst + "/"):
            return src + norm[len(dst) :]
    return norm


def build_clean_flat_video_stem(
    number: str,
    *,
    original_stem: str = "",
    has_sub: bool = False,
    mosaic: str = "",
    cd_part: str = "",
) -> str:
    """为平铺到目录 B 的纯视频生成整洁规范文件名主干（如 SSIS-001 / SSIS-001-C / SSIS-001-CD1）。"""
    base = sanitize_filename_segment((number or "").strip().upper(), fallback="")
    if not base:
        base = sanitize_filename_segment(original_stem, fallback="VIDEO")

    suffixes: list[str] = []
    upper_base = base.upper()
    if has_sub and not upper_base.endswith("-C"):
        suffixes.append("-C")
    if mosaic == "无码破解" and "-UC" not in upper_base:
        suffixes.append("-UC")
    elif mosaic == "无码流出" and "-U" not in upper_base and "-LEAK" not in upper_base:
        suffixes.append("-U")

    clean_cd = (cd_part or "").strip()
    if not clean_cd and original_stem:
        m = _CD_PART_RE.search(original_stem)
        if m:
            clean_cd = "-" + m.group(1).upper()
    if clean_cd:
        norm_cd = clean_cd if clean_cd.startswith("-") else f"-{clean_cd}"
        if norm_cd.upper() not in upper_base:
            suffixes.append(norm_cd.upper())

    return base + "".join(suffixes)


def resolve_unique_flat_target(
    dest_dir: Path,
    desired_stem: str,
    ext: str,
    *,
    source_path: Path | None = None,
    reserved_lower: set[str] | None = None,
) -> Path:
    """在目录 B 根部生成不覆盖已有其他文件的目标路径（若就是自身则原位保留）。"""
    safe_stem = sanitize_filename_segment(desired_stem, fallback="VIDEO")
    clean_ext = ext.lower() if ext.startswith(".") else f".{ext.lower()}"
    src_resolved = source_path.resolve(strict=False) if source_path is not None else None
    taken = reserved_lower if reserved_lower is not None else set()

    candidate = dest_dir / f"{safe_stem}{clean_ext}"
    idx = 2
    while True:
        cand_key = candidate.name.lower()
        same_as_source = src_resolved is not None and candidate.resolve(strict=False) == src_resolved
        if same_as_source:
            taken.add(cand_key)
            return candidate
        if cand_key not in taken and not candidate.exists():
            taken.add(cand_key)
            return candidate
        candidate = dest_dir / f"{safe_stem}_{idx}{clean_ext}"
        idx += 1
