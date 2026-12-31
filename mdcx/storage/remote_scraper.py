from __future__ import annotations

import asyncio
import os
import re
import tempfile
import time
import traceback
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import TYPE_CHECKING

from ..base.file import copy_trailer_to_theme_videos, pic_some_deal, save_success_list
from ..base.image import extrafanart_copy2, extrafanart_extras_copy
from ..config.enums import (
    DownloadableFile,
    EmbyAction,
    KeepableFile,
    NoEscape,
    ReadMode,
    Switch,
)
from ..config.manager import manager
from ..config.models import CleanAction
from ..core.file import _generate_file_name, _get_folder_path, get_file_info_v2
from ..core.file_crawler import FileScraper
from ..core.image import add_mark
from ..core.nfo import get_nfo_data, write_nfo
from ..core.translate import translate_actor, translate_info, translate_title_outline
from ..core.utils import (
    add_definition_tag,
    deal_some_field,
    replace_special_word,
    replace_word,
    show_movie_info,
    show_result,
)
from ..core.web import (
    extrafanart_download,
    fanart_download,
    poster_download,
    thumb_download,
    trailer_download,
)
from ..models.enums import FileMode
from ..models.flags import FileDoneDict, Flags
from ..models.log_buffer import LogBuffer
from ..models.types import CrawlersResult, FileInfo, OtherInfo, ScrapeResult, ShowData
from ..signals import signal
from ..tools.emby_actor_image import refresh_emby_library, update_emby_actor_photo
from ..tools.emby_actor_info import creat_kodi_actors
from ..utils import get_current_time, get_real_time, get_used_time
from ..utils.dataclass import update
from ..utils.video import get_video_metadata_url
from .registry import webdav_registry
from .uri import (
    WebDavUri,
    format_webdav_uri,
    is_webdav_uri,
    join_remote_path,
    normalize_posix_path,
    normalize_webdav_uri,
    parse_webdav_uri,
)
from .webdav import RemoteEntry, WebDavClient

if TYPE_CHECKING:
    from ..crawler import CrawlerProviderProtocol


class StopRemoteScrape(Exception): ...


@dataclass(slots=True)
class RemoteMoviePathSetting:
    profile_id: str
    movie_path: PurePosixPath
    success_folder: PurePosixPath
    failed_folder: PurePosixPath
    ignore_dirs: list[PurePosixPath]


def _is_same_or_descendant(path: PurePosixPath, ancestor: PurePosixPath) -> bool:
    p_str = path.as_posix().rstrip("/") or "/"
    a_str = ancestor.as_posix().rstrip("/") or "/"
    if p_str == a_str:
        return True
    if a_str == "/":
        return True
    return p_str.startswith(a_str + "/")


def _resolve_remote_subpath(
    raw: str,
    profile_id: str,
    base_movie_path: PurePosixPath,
    end_folder_name: str,
    *,
    field_label: str = "目录",
) -> PurePosixPath:
    replaced = (raw or "").replace("end_folder_name", end_folder_name).strip()
    if not replaced:
        return base_movie_path
    if is_webdav_uri(replaced):
        pid, rpath = parse_webdav_uri(replaced)
        if pid != profile_id:
            raise ValueError(
                f"{field_label}（webdav://{pid}{rpath}）与待刮削目录（webdav://{profile_id}{base_movie_path}）不在同一个 WebDAV 存储源，"
                "无法执行 NAS 服务端零流量移动，请确保源目录、成功目录、失败目录位于同一个 WebDAV 源下。"
            )
        return rpath
    posix_raw = replaced.replace("\\", "/")
    if posix_raw.startswith("/"):
        return normalize_posix_path(posix_raw)
    return join_remote_path(base_movie_path, posix_raw)


def resolve_remote_movie_paths(
    media_uri: str | Path,
    file_uri: WebDavUri | None = None,
) -> RemoteMoviePathSetting:
    """将配置中的待刮削目录、成功目录、失败目录、排除目录解析为同一 WebDAV 源下的 PurePosixPath。"""
    if is_webdav_uri(media_uri):
        profile_id, movie_path = parse_webdav_uri(media_uri)
    elif file_uri is not None:
        profile_id, file_rpath = parse_webdav_uri(file_uri)
        movie_path = file_rpath.parent
    else:
        raise ValueError("未指定有效的 WebDAV 路径")

    end_folder_name = movie_path.name or "root"
    success_folder = _resolve_remote_subpath(
        manager.config.success_output_folder,
        profile_id,
        movie_path,
        end_folder_name,
        field_label="整理成功目录",
    )
    # 失败视频统一平铺保留在原待刮削目录根部，不再使用独立的整理失败目录
    failed_folder = movie_path
    ignore_dirs: list[PurePosixPath] = []
    for folder in manager.config.folders:
        if folder:
            try:
                ignore_dirs.append(
                    _resolve_remote_subpath(folder, profile_id, movie_path, end_folder_name, field_label="排除目录")
                )
            except ValueError:
                continue

    if file_uri is not None:
        _, file_rpath = parse_webdav_uri(file_uri)
        if "first_folder_name" in success_folder.as_posix():
            try:
                rel_parts = file_rpath.relative_to(movie_path).parts
                first_folder_name = rel_parts[0] if len(rel_parts) > 1 else ""
            except ValueError:
                first_folder_name = ""
            success_folder = normalize_posix_path(
                success_folder.as_posix().replace("first_folder_name", first_folder_name)
            )

    # 防循环：自动排除位于源目录内部的成功输出目录
    if (
        success_folder != movie_path
        and _is_same_or_descendant(success_folder, movie_path)
        and success_folder not in ignore_dirs
    ):
        ignore_dirs.append(success_folder)

    return RemoteMoviePathSetting(
        profile_id=profile_id,
        movie_path=movie_path,
        success_folder=success_folder,
        failed_folder=failed_folder,
        ignore_dirs=ignore_dirs,
    )


def _need_clean_remote(entry: RemoteEntry) -> bool:
    if not manager.computed.can_clean:
        return False
    file_name = entry.name
    file_ext = PurePosixPath(file_name).suffix
    if CleanAction.CLEAN_IGNORE_EXT in manager.config.clean_enable and file_ext in manager.config.clean_ignore_ext:
        return False
    if CleanAction.CLEAN_IGNORE_CONTAINS in manager.config.clean_enable:
        for each in manager.config.clean_ignore_contains:
            if each in file_name:
                return False
    if CleanAction.CLEAN_EXT in manager.config.clean_enable and file_ext in manager.config.clean_ext:
        return True
    if CleanAction.CLEAN_NAME in manager.config.clean_enable and file_name in manager.config.clean_name:
        return True
    if CleanAction.CLEAN_CONTAINS in manager.config.clean_enable:
        for each in manager.config.clean_contains:
            if each in file_name:
                return True
    if CleanAction.CLEAN_SIZE in manager.config.clean_enable and entry.size is not None:
        return entry.size <= manager.config.clean_size * 1024
    return False


async def clean_remote_empty_folders(
    client: WebDavClient,
    root_path: PurePosixPath,
    ignore_dirs: list[PurePosixPath],
    file_mode: FileMode,
    *,
    force: bool = False,
) -> None:
    """清理 root_path 内部的所有空子目录（始终保留 root_path 入口目录本身）。"""
    start_time = time.time()
    if (not force and not manager.config.del_empty_folder) or file_mode == FileMode.Again:
        return
    signal.set_label_file_path.emit("🗑 正在清理 WebDAV 远程空子目录，请等待...")
    signal.show_log_text(f" ⏳ Cleaning remote WebDAV empty folders under {root_path}...")

    ignored = set(ignore_dirs)
    all_dirs: list[PurePosixPath] = []
    skip_dirs: set[PurePosixPath] = set()

    try:
        async for current, dirs, files in client.walk(root_path, ignore_dirs=ignored):
            file_names = {f.name for f in files}
            if not force and ("skip" in file_names or ".skip" in file_names or ".ignore" in file_names):
                skip_dirs.add(current)
                continue
            if current != root_path:
                all_dirs.append(current)
    except Exception as e:
        signal.show_log_text(f" 🔴 遍历远程空目录失败: {e}")
        return

    all_dirs.sort(key=lambda p: len(p.parts), reverse=True)
    for folder in all_dirs:
        if any(_is_same_or_descendant(folder, sd) for sd in skip_dirs):
            continue
        # 若某目录本身是受保护目录（如 success/failed）或其祖先目录，绝不删除
        if any(_is_same_or_descendant(prot, folder) or _is_same_or_descendant(folder, prot) for prot in ignored):
            continue
        try:
            entries = await client.list_dir(folder)
            remaining = []
            for e in entries:
                if not e.is_dir and e.name in (".DS_Store", "Thumbs.db"):
                    await client.delete(e.path)
                else:
                    remaining.append(e)
            if not remaining:
                await client.delete(folder)
                signal.show_log_text(f" 🗑 Clean remote empty folder: {folder}")
        except Exception as e:
            signal.show_log_text(f" 🔴 Delete remote empty folder error ({folder}): {e}")

    signal.show_log_text(f" 🍀 Remote clean done! ({get_used_time(start_time)}s)")
    signal.show_log_text("=" * 80)


async def drain_remote_source_dir(
    client: WebDavClient,
    setting: RemoteMoviePathSetting,
    *,
    preserved_files: set[PurePosixPath] | None = None,
    multi_source: bool = False,
    protect_large_videos: bool = False,
    min_video_bytes: int = 0,
) -> tuple[int, int]:
    """刮削收尾清扫：保留失败视频与受保护的未勾选大视频，删除广告小视频、其余杂文件与空子目录。

    Returns:
        (kept_count, deleted_count)
    """
    _ = multi_source
    root_path = setting.movie_path
    protected_dirs = [setting.success_folder]
    preserved = preserved_files or set()
    protected_exts = {
        (e.lower() if e.startswith(".") else f".{e.lower()}") for e in manager.config.media_type if e
    }

    # 安全防呆：若用户错误把成功目录设成了待刮削目录本身，绝不执行清扫
    if root_path == setting.success_folder:
        signal.show_log_text(f" ⚠️ 待刮削目录 {root_path} 与整理成功目录相同，已跳过源目录清理操作以防误删数据。")
        return 0, 0

    ignore_set = {d for d in protected_dirs if _is_same_or_descendant(d, root_path)}
    leftover_files: list[RemoteEntry] = []
    try:
        async for current, _, files in client.walk(root_path, ignore_dirs=ignore_set):
            if any(_is_same_or_descendant(current, prot) for prot in ignore_set):
                continue
            leftover_files.extend(files)
    except Exception as e:
        signal.show_log_text(f" 🔴 扫描源目录残留失败 ({root_path}): {e}")
        return 0, 0

    kept_count = 0
    protected_video_count = 0
    deleted_count = 0

    for entry in leftover_files:
        # 保留本轮刮削失败的视频文件本身（平铺在源目录根部）
        if entry.path in preserved:
            kept_count += 1
            continue
        if protect_large_videos and PurePosixPath(entry.name).suffix.lower() in protected_exts:
            if int(entry.size or 0) >= max(0, min_video_bytes):
                protected_video_count += 1
                continue
        try:
            await client.delete(entry.path)
            deleted_count += 1
        except Exception as e:
            signal.show_log_text(f" ⚠️ 删除源目录残留文件失败 ({entry.name}): {e}")

    # 清理入口目录内的空子目录，明确保留入口目录 root_path 本身及其内保留的视频
    await clean_remote_empty_folders(client, root_path, list(ignore_set), FileMode.Default, force=True)
    extra_note = f"，保护未刮削大视频 {protected_video_count} 个" if protected_video_count > 0 else ""
    signal.show_log_text(
        f" ✨ 源目录清理完成（{root_path}）：保留失败视频 {kept_count} 个{extra_note}，已删除其余杂文件 {deleted_count} 项及全部空子目录"
    )
    return kept_count + protected_video_count, deleted_count


async def check_and_clean_remote_files(media_uris: list[str] | str) -> None:
    """工具箱：清理一个或多个 WebDAV 远程目录的垃圾文件与空文件夹。"""
    uris = [media_uris] if isinstance(media_uris, str) else [u for u in media_uris if is_webdav_uri(u)]
    signal.change_buttons_status.emit()
    start_time = time.time()
    signal.show_log_text("🍯 🍯 🍯 NOTE: START CHECKING AND CLEAN REMOTE WEBDAV FILES!!!")
    signal.show_log_text(f"\n ⏰ Start time: {time.strftime('%Y-%m-%d %H:%M:%S', time.localtime())}")
    total = succ = fail = 0
    try:
        for media_uri in uris:
            path_setting = resolve_remote_movie_paths(media_uri)
            signal.show_log_text(f" 🌐 Remote WebDAV path: {media_uri}")
            async with webdav_registry.create_client(path_setting.profile_id) as client:
                async for _, _, files in client.walk(
                    path_setting.movie_path, ignore_dirs=set(path_setting.ignore_dirs)
                ):
                    for entry in files:
                        if _need_clean_remote(entry):
                            total += 1
                            try:
                                await client.delete(entry.path)
                                succ += 1
                                signal.show_log_text(f" 🗑 Clean remote: {entry.path}")
                            except Exception as e:
                                fail += 1
                                signal.show_log_text(f" 🗑 Clean remote error ({entry.path}): {e}")
                await clean_remote_empty_folders(
                    client, path_setting.movie_path, path_setting.ignore_dirs, FileMode.Default
                )
    except Exception:
        signal.show_traceback_log(traceback.format_exc())
        signal.show_log_text(traceback.format_exc())
    finally:
        signal.set_label_file_path.emit("🗑 远程清理完成！")
        signal.show_log_text(
            f" 🎉🎉🎉 All finished!!! ({get_used_time(start_time)}s) Total {total}, Success {succ}, Failed {fail}"
        )
        signal.show_log_text("=" * 80)
        signal.reset_buttons_status.emit()


async def _probe_remote_video_size(client: WebDavClient, remote_path: PurePosixPath) -> tuple[str, str]:
    """通过 HTTP Range 探测远程视频分辨率与编码，失败时回退至文件名/路径识别。"""
    height = 0
    codec = ""
    hd_get = manager.config.hd_get

    if hd_get == "video":
        try:
            probe_url, headers = client.build_probe_url_and_headers(remote_path)
            height, codec = await asyncio.to_thread(
                get_video_metadata_url,
                probe_url,
                headers,
                timeout=12.0,
                verify_ssl=client.verify_ssl,
            )
        except Exception as e:
            signal.show_log_text(f" 💡 远程视频头探测失败（已自动回退按文件名识别分辨率）: {remote_path.name} ({e})")
            hd_get = "path"

    if hd_get == "path" or not height:
        upper = remote_path.as_posix().upper()
        if "8K" in upper:
            height = 4000
        elif "4K" in upper or "UHD" in upper:
            height = 2000
        elif "1440P" in upper or "QHD" in upper:
            height = 1440
        elif "1080P" in upper or "FHD" in upper:
            height = 1080
        elif "960P" in upper:
            height = 960
        elif "720P" in upper or "HD" in upper:
            height = 720

    hd_name = manager.config.hd_name
    definition = ""
    if height >= 4000:
        definition = "8K" if hd_name == "height" else "UHD8"
    elif height >= 2000:
        definition = "4K" if hd_name == "height" else "UHD"
    elif height >= 1400:
        definition = "1440P" if hd_name == "height" else "QHD"
    elif height >= 1000:
        definition = "1080P" if hd_name == "height" else "FHD"
    elif height >= 900:
        definition = "960P" if hd_name == "height" else "HD"
    elif height >= 700:
        definition = "720P" if hd_name == "height" else "HD"
    elif height >= 500:
        definition = "540P" if hd_name == "height" else "qHD"
    elif height >= 400:
        definition = "480P"
    elif height >= 300:
        definition = "360P"
    elif height >= 100:
        definition = "144P"
    return definition, codec


def _compute_remote_output_paths(
    file_info: FileInfo,
    res: CrawlersResult,
    remote_old_dir: PurePosixPath,
    remote_success_folder: PurePosixPath,
    file_ex: str,
    *,
    force_move: bool = False,
) -> tuple[
    PurePosixPath,
    PurePosixPath,
    PurePosixPath,
    str,
    PurePosixPath,
    PurePosixPath,
    PurePosixPath,
]:
    """复用核心 _get_folder_path 与 _generate_file_name 计算远程 POSIX 输出路径。"""
    orig_fp = file_info.file_path
    orig_soft_link = manager.config.soft_link
    orig_success_move = manager.config.success_file_move
    try:
        if orig_soft_link != 0:
            manager.config.soft_link = 0
        if force_move:
            manager.config.success_file_move = True

        fake_root = Path("__webdav_root__")
        fake_success = fake_root / remote_success_folder.as_posix().lstrip("/")
        fake_old_dir = fake_root / remote_old_dir.as_posix().lstrip("/")
        file_info.file_path = fake_old_dir / (file_info.file_name + file_ex)

        folder_new_fake, folder_name = _get_folder_path(fake_success, file_info, res)
        naming_rule = _generate_file_name(file_info.cd_part, file_info, res)

        try:
            rel_folder = folder_new_fake.relative_to(fake_root).as_posix()
        except ValueError:
            rel_folder = folder_new_fake.as_posix()
        remote_folder_new = normalize_posix_path("/" + rel_folder.lstrip("/"))
    finally:
        file_info.file_path = orig_fp
        manager.config.soft_link = orig_soft_link
        manager.config.success_file_move = orig_success_move

    file_new_name = naming_rule + file_ex.lower()
    nfo_new_name = naming_rule + ".nfo"
    remote_file_new = remote_folder_new / file_new_name
    remote_nfo_new = remote_folder_new / nfo_new_name

    if manager.config.pic_simple_name and folder_name:
        poster_final_name = "poster.jpg"
        thumb_final_name = "thumb.jpg"
        fanart_final_name = "fanart.jpg"
    else:
        poster_final_name = naming_rule + "-poster.jpg"
        thumb_final_name = naming_rule + "-thumb.jpg"
        fanart_final_name = naming_rule + "-fanart.jpg"

    return (
        remote_folder_new,
        remote_file_new,
        remote_nfo_new,
        naming_rule,
        remote_folder_new / poster_final_name,
        remote_folder_new / thumb_final_name,
        remote_folder_new / fanart_final_name,
    )


class WebDavScraper:
    """MDCx 原生 WebDAV 完整远程刮削引擎（支持多目录聚合扫描 + 刮削完成后彻底清空源目录）。"""

    def __init__(self, crawler_provider: CrawlerProviderProtocol):
        self.crawler_provider = crawler_provider
        self._clients: dict[str, WebDavClient] = {}
        self._entry_sizes: dict[WebDavUri, int | None] = {}
        self._dir_entries_cache: dict[tuple[str, PurePosixPath], list[RemoteEntry]] = {}
        self._source_root_by_file: dict[WebDavUri, WebDavUri] = {}
        self._preserved_failed_files: set[tuple[str, PurePosixPath]] = set()
        self._softlink_warned = False

    def _get_client(self, profile_id: str) -> WebDavClient:
        if profile_id not in self._clients:
            self._clients[profile_id] = webdav_registry.create_client(profile_id)
        return self._clients[profile_id]

    async def _close_clients(self) -> None:
        for client in self._clients.values():
            try:
                await client.close()
            except Exception:
                pass
        self._clients.clear()

    async def _list_remote_dir_cached(self, profile_id: str, remote_dir: PurePosixPath) -> list[RemoteEntry]:
        key = (profile_id, remote_dir)
        if key not in self._dir_entries_cache:
            client = self._get_client(profile_id)
            try:
                self._dir_entries_cache[key] = await client.list_dir(remote_dir)
            except Exception:
                self._dir_entries_cache[key] = []
        return self._dir_entries_cache[key]

    def _invalidate_dir_cache(self, profile_id: str, remote_dir: PurePosixPath) -> None:
        self._dir_entries_cache.pop((profile_id, remote_dir), None)

    async def _discover_remote_movies_in_dir(
        self,
        path_setting: RemoteMoviePathSetting,
        *,
        drain_enabled: bool,
    ) -> list[WebDavUri]:
        profile_id = path_setting.profile_id
        client = self._get_client(profile_id)
        start_time = time.time()
        movie_path = path_setting.movie_path
        source_root_uri = format_webdav_uri(profile_id, movie_path)

        root_entry = await client.stat(movie_path)
        if root_entry is None or not root_entry.is_dir:
            signal.show_log_text(f"\n 🔴 Remote WebDAV folder does not exist: {source_root_uri}")
            return []

        signal.show_log_text(f" 🌐 Remote WebDAV path: {source_root_uri}")
        signal.show_log_text(" 🔎 Searching remote videos via WebDAV PROPFIND, please wait...")
        signal.set_label_file_path.emit(f"正在扫描 WebDAV 远程目录...\n {source_root_uri}")

        # 输出目录始终受保护排除，即使勾选了 NoEscape.FOLDER 也绝不回扫输出目录
        protected_outputs = {
            d
            for d in (path_setting.success_folder, path_setting.failed_folder)
            if d != movie_path and _is_same_or_descendant(d, movie_path)
        }
        ignore_dirs = (
            protected_outputs
            if (NoEscape.FOLDER in manager.config.no_escape or manager.config.main_mode in (3, 4))
            else (set(path_setting.ignore_dirs) | protected_outputs)
        )

        skip_markers = {"skip", ".skip", ".ignore"}
        media_exts = {ext.lower() for ext in manager.config.media_type}
        not_skip_success = NoEscape.SKIP_SUCCESS_FILE not in manager.config.no_escape
        success_str_set = {str(p) for p in Flags.success_list}
        skip_small_enabled = (
            NoEscape.NO_SKIP_SMALL_FILE not in manager.config.no_escape and float(manager.config.file_size) > 0
        )
        min_size_bytes = int(float(manager.config.file_size) * 1024 * 1024) if skip_small_enabled else 0

        total: list[WebDavUri] = []
        skipped_success = 0
        skipped_small = 0
        deleted_small = 0
        cleaned_junk = 0
        skip_subtrees: list[PurePosixPath] = []

        async for current, dirs, files in client.walk(movie_path, ignore_dirs=ignore_dirs):
            if any(_is_same_or_descendant(current, st) for st in skip_subtrees):
                continue
            self._dir_entries_cache[(profile_id, current)] = dirs + files
            names = {f.name for f in files}
            if names & skip_markers:
                skip_subtrees.append(current)
                continue

            for entry in files:
                fname = entry.name
                stem, ext = os.path.splitext(fname)
                if re.search(r"^\..+", stem):
                    continue
                if "trailer." in fname or "trailers." in fname or "theme_video." in fname:
                    continue

                if CleanAction.AUTO_CLEAN in manager.config.clean_enable and _need_clean_remote(entry):
                    try:
                        await client.delete(entry.path)
                        cleaned_junk += 1
                    except Exception as e:
                        signal.show_log_text(f" ⚠️ 清理远端垃圾文件失败 ({entry.name}): {e}")
                    continue

                if ext.lower() in media_exts:
                    # 扫描阶段直接预过滤小于阈值的广告/样片视频（WebDAV PROPFIND 自带文件大小，零额外流量）
                    if min_size_bytes > 0 and entry.size is not None and entry.size < min_size_bytes:
                        skipped_small += 1
                        if drain_enabled:
                            try:
                                await client.delete(entry.path)
                                deleted_small += 1
                            except Exception as e:
                                signal.show_log_text(f" ⚠️ 删除小文件广告视频失败 ({entry.name}): {e}")
                        continue

                    uri = format_webdav_uri(profile_id, entry.path)
                    self._entry_sizes[uri] = entry.size
                    self._source_root_by_file[uri] = source_root_uri
                    # 清空源目录模式启用时，不允许把匹配成功历史的源视频留在原地，直接进入流程（或转入失败目录）
                    if not_skip_success or drain_enabled or str(uri) not in success_str_set:
                        total.append(uri)
                    else:
                        skipped_success += 1

        total.sort()
        summary_parts = [f"待刮削 {len(total)} 部"]
        if skipped_success:
            summary_parts.append(f"跳过历史成功 {skipped_success} 部")
        if skipped_small:
            min_mb = manager.config.file_size
            if deleted_small:
                summary_parts.append(f"预过滤并直接删除 <{min_mb}MB 广告/样片 {deleted_small} 个")
            else:
                summary_parts.append(f"预过滤跳过 <{min_mb}MB 广告/样片 {skipped_small} 个")
        if cleaned_junk:
            summary_parts.append(f"清理垃圾文件 {cleaned_junk} 个")
        signal.show_log_text(
            f" 🔎 WebDAV 扫描完成 ({source_root_uri})：{' · '.join(summary_parts)}（{get_used_time(start_time)}s）"
        )
        return total

    async def run(self, file_mode: FileMode, movie_list: list[Path | str] | None = None) -> None:
        try:
            await self._run(file_mode, movie_list)
        finally:
            await self._close_clients()
            await self.crawler_provider.close()

    async def _run(self, file_mode: FileMode, movie_list: list[Path | str] | None = None) -> None:
        Flags.reset()
        Flags.rest_time_convert = max(0, int(manager.config.rest_time.total_seconds()))
        Flags.scrape_start_time = time.time()
        Flags.file_mode = file_mode
        self._preserved_failed_files.clear()
        drain_enabled = bool(manager.config.drain_source_dir) and file_mode == FileMode.Default

        signal.show_scrape_info("🌐 正在执行 WebDAV 远程刮削...")
        signal.set_main_info()
        thread_number = manager.config.thread_number
        thread_time = manager.config.thread_time
        signal.label_result.emit(f" 刮削中：0 成功：{Flags.succ_count} 失败：{Flags.fail_count}")
        signal.logs_failed_settext.emit("\n\n\n")
        Flags.start_time = time.time()

        if manager.config.soft_link != 0 and not self._softlink_warned:
            self._softlink_warned = True
            signal.show_log_text(" 💡 WebDAV 协议不支持软/硬链接，远程刮削将自动采用 NAS 服务端原位 MOVE 整理。")
        if drain_enabled:
            signal.show_log_text(
                " 🧹 已启用「刮削后清理源目录」：成功视频移入成功目录，失败视频以单独文件保留在原待刮削目录根部，其余杂文件与空子目录全部自动删除。"
            )

        if file_mode == FileMode.Single:
            signal.show_log_text("🍯 🍯 🍯 NOTE: 当前是 WebDAV 远程单文件刮削模式！")
        elif file_mode == FileMode.Again:
            signal.show_log_text(f"🍯 🍯 🍯 NOTE: 开始 WebDAV 远程重新刮削！文件数量（{len(movie_list or [])}）")

        source_settings: list[RemoteMoviePathSetting] = []
        remote_list: list[WebDavUri] = []

        if movie_list:
            remote_list = [normalize_webdav_uri(p) for p in movie_list if is_webdav_uri(p)]
            signal.show_log_text("\n ⏰ Start time: " + time.strftime("%Y-%m-%d %H:%M:%S", time.localtime()))
            first_uri = remote_list[0] if remote_list else None
            configured_wd = [p for p in manager.config.get_media_paths() if is_webdav_uri(p)]
            base_uri = configured_wd[0] if configured_wd else (first_uri.parent if first_uri else "")
            if base_uri:
                source_settings.append(resolve_remote_movie_paths(base_uri, first_uri))
        elif file_mode == FileMode.Single:
            single_uri = normalize_webdav_uri(Flags.single_file_path)
            configured_wd = [p for p in manager.config.get_media_paths() if is_webdav_uri(p)]
            base_uri = configured_wd[0] if configured_wd else str(single_uri.parent)
            setting = resolve_remote_movie_paths(base_uri, single_uri)
            source_settings.append(setting)
            signal.show_log_text("\n ⏰ Start time: " + time.strftime("%Y-%m-%d %H:%M:%S", time.localtime()))
            client = self._get_client(single_uri.profile_id)
            entry = await client.stat(single_uri.remote_path)
            if entry is None or entry.is_dir:
                signal.show_log_text(f" 🔴 Remote WebDAV movie file does not exist: {single_uri}")
            else:
                self._entry_sizes[single_uri] = entry.size
                self._source_root_by_file[single_uri] = format_webdav_uri(setting.profile_id, setting.movie_path)
                signal.show_log_text(f" 🌐 Remote WebDAV file: {single_uri}")
                if Flags.appoint_url:
                    signal.show_log_text(" 🌐 File url: " + Flags.appoint_url)
                remote_list = [single_uri]
        else:
            configured_wd = [normalize_webdav_uri(p) for p in manager.config.get_media_paths() if is_webdav_uri(p)]
            signal.show_log_text("\n ⏰ Start time: " + time.strftime("%Y-%m-%d %H:%M:%S", time.localtime()))
            signal.show_log_text(f" 📂 本轮待刮削 WebDAV 目录共 {len(configured_wd)} 个：")
            for idx, wd_dir in enumerate(configured_wd, 1):
                signal.show_log_text(f"    {idx}. {wd_dir}")

            seen_files: set[WebDavUri] = set()
            for wd_dir in configured_wd:
                try:
                    setting = resolve_remote_movie_paths(wd_dir)
                except ValueError as e:
                    signal.show_log_text(f" 🔴 目录配置校验失败: {e}")
                    signal.reset_buttons_status.emit()
                    return
                source_settings.append(setting)
                found = await self._discover_remote_movies_in_dir(setting, drain_enabled=drain_enabled)
                for f_uri in found:
                    if f_uri not in seen_files:
                        seen_files.add(f_uri)
                        remote_list.append(f_uri)
            signal.show_log_text(f" 📺 Find {len(remote_list)} remote movies in total")

        Flags.remain_list = list(remote_list)  # type: ignore[assignment]
        Flags.can_save_remain = True

        task_count = len(remote_list)
        Flags.total_count = task_count
        task_list = [(uri, i, task_count) for i, uri in enumerate(remote_list, 1)]

        if task_count:
            Flags.count_claw += 1
            if manager.config.main_mode == 4:
                signal.show_log_text(f" 🕷 WebDAV 读取模式，并发数（{thread_number}），线程延时（0）秒...")
            else:
                if task_count < thread_number:
                    thread_number = task_count
                signal.show_log_text(
                    f" 🕷 开启 WebDAV 异步并发刮削，并发数（{thread_number}），线程延时（{thread_time}）秒..."
                )

            Flags.next_start_time = time.time()
            semaphore = asyncio.Semaphore(max(1, thread_number))

            async def limited_task(task: tuple[WebDavUri, int, int]) -> None:
                async with semaphore:
                    await self._process_one_task(task, drain_enabled=drain_enabled)

            await asyncio.gather(*[limited_task(t) for t in task_list])
            signal.label_result.emit(f" 刮削中：0 成功：{Flags.succ_count} 失败：{Flags.fail_count}")
            await save_success_list()
            if signal.stop:
                return

        if file_mode == FileMode.Default and not signal.stop:
            multi_source = len(source_settings) > 1
            for setting in source_settings:
                client = self._get_client(setting.profile_id)
                if drain_enabled:
                    kept_for_root = {
                        p
                        for pid, p in self._preserved_failed_files
                        if pid == setting.profile_id and _is_same_or_descendant(p, setting.movie_path)
                    }
                    min_vid_bytes = int(max(0.0, float(manager.config.file_size or 0)) * 1024 * 1024)
                    await drain_remote_source_dir(
                        client,
                        setting,
                        preserved_files=kept_for_root,
                        multi_source=multi_source,
                        protect_large_videos=True,
                        min_video_bytes=min_vid_bytes,
                    )
                else:
                    await clean_remote_empty_folders(client, setting.movie_path, setting.ignore_dirs, file_mode)

        end_time = time.time()
        used_time = str(round(end_time - Flags.start_time, 2))
        average_time = str(round((end_time - Flags.start_time) / task_count, 2)) if task_count else used_time
        signal.exec_set_processbar.emit(100 if task_count else 0)
        signal.set_label_file_path.emit(f"🎉 WebDAV 远程刮削全部完成！共 {task_count} 部，用时 {used_time}s")
        signal.show_traceback_log(
            f"🎉 WebDAV All finished!!! Total {task_count}, Success {Flags.succ_count}, Failed {Flags.fail_count}"
        )
        signal.show_log_text(
            f" 🎉 WebDAV 远程刮削完成：共 {task_count} 部 · 成功 {Flags.succ_count} · 失败 {Flags.fail_count} · 用时 {used_time}s（平均 {average_time}s/部）"
        )
        if Flags.failed_list:
            failed_lines = [f" 🔴 本轮失败清单（共 {len(Flags.failed_list)} 项）："]
            for idx, (fail_path, fail_reason) in enumerate(Flags.failed_list, 1):
                failed_lines.append(f"  {idx}. {fail_path} — {fail_reason}")
            signal.show_log_text("\n".join(failed_lines))
        signal.show_scrape_info(f"🎉 远程刮削完成 {task_count}/{task_count}")

        if EmbyAction.ACTOR_PHOTO_AUTO in manager.config.emby_on and manager.config.api_key.strip():
            if Flags.succ_count > 0:
                ok, refresh_msg = await refresh_emby_library()
                if ok:
                    signal.show_log_text(f" 🔄 {refresh_msg}，等待 5 秒待新入库演员就绪后自动补全头像...")
                    await asyncio.sleep(5)
            await update_emby_actor_photo(emit_button_status=False)
        if manager.config.actor_photo_kodi_auto:
            await creat_kodi_actors(True)

        signal.reset_buttons_status.emit()

    def _check_stop(self, show_name: str) -> None:
        if signal.stop:
            Flags.now_kill += 1
            signal.show_log_text(
                f" 🕷 {get_current_time()} 已停止 WebDAV 刮削：{Flags.now_kill}/{Flags.total_kills} {show_name}"
            )
            raise StopRemoteScrape("手动停止刮削")

    async def _keep_remote_failed_in_source_root(
        self,
        client: WebDavClient,
        profile_id: str,
        source_root_path: PurePosixPath,
        remote_video_path: PurePosixPath,
        remote_old_dir: PurePosixPath,
    ) -> WebDavUri:
        """刮削失败的视频平铺保留在原始待刮削目录根部（单独文件，不建子目录、不附带杂文件）。"""
        main_mode = manager.config.main_mode
        if main_mode in (3, 4):
            self._preserved_failed_files.add((profile_id, remote_video_path))
            return format_webdav_uri(profile_id, remote_video_path)

        try:
            if not await client.exists(remote_video_path):
                return format_webdav_uri(profile_id, remote_video_path)

            if remote_old_dir == source_root_path:
                self._preserved_failed_files.add((profile_id, remote_video_path))
                LogBuffer.log().write(f"\n 📌 刮削失败，已保留原视频于待刮削目录根部: {remote_video_path}")
                return format_webdav_uri(profile_id, remote_video_path)

            await client.makedirs(source_root_path)
            dst = source_root_path / remote_video_path.name
            idx = 1
            while dst != remote_video_path and await client.exists(dst):
                dst = dst.with_name(f"{remote_video_path.stem}_{idx}{remote_video_path.suffix}")
                idx += 1
            await client.move(remote_video_path, dst)
            self._invalidate_dir_cache(profile_id, remote_old_dir)
            self._invalidate_dir_cache(profile_id, source_root_path)
            self._preserved_failed_files.add((profile_id, dst))
            LogBuffer.log().write(f"\n 📌 刮削失败，已将视频平铺保留至待刮削目录根部: {dst}")
            return format_webdav_uri(profile_id, dst)
        except Exception as e:
            self._preserved_failed_files.add((profile_id, remote_video_path))
            LogBuffer.log().write(f"\n 🔴 保留失败视频至待刮削目录根部异常: {e}")
            return format_webdav_uri(profile_id, remote_video_path)

    async def _process_one_task(self, task: tuple[WebDavUri, int, int], *, drain_enabled: bool = False) -> None:
        remote_uri, _, count_all = task
        Flags.counting_order += 1
        count = Flags.counting_order
        show_name = remote_uri.name[:40] + ("..." if len(remote_uri.name) > 40 else "")

        while (
            manager.config.main_mode != 4
            and Switch.REST_SCRAPE in manager.config.switch_on
            and Flags.rest_time_convert > 0
            and manager.config.rest_count > 0
            and count - Flags.rest_now_begin_count > manager.config.rest_count
        ):
            self._check_stop(show_name)
            await asyncio.sleep(1)

        Flags.scrape_starting += 1
        count = Flags.scrape_starting
        thread_time = manager.config.thread_time
        if count == 1 or thread_time == 0 or manager.config.main_mode == 4:
            Flags.next_start_time = time.time()
            thread_time = 0
        else:
            Flags.next_start_time += thread_time

        remain_time = int(Flags.next_start_time - time.time())
        if remain_time > 0:
            for _ in range(remain_time):
                self._check_stop(show_name)
                await asyncio.sleep(1)

        Flags.scrape_started += 1
        start_time = time.time()
        file_mode = Flags.file_mode

        profile_id = remote_uri.profile_id
        remote_video_path = remote_uri.remote_path
        remote_old_dir = remote_video_path.parent
        client = self._get_client(profile_id)
        source_root_uri = self._source_root_by_file.get(remote_uri) or (
            manager.config.get_media_paths()[0] if manager.config.get_media_paths() else str(remote_uri.parent)
        )
        path_setting = resolve_remote_movie_paths(source_root_uri, remote_uri)

        done_pct = (Flags.scrape_done / count_all * 100) if count_all else 0.0
        signal.set_label_file_path.emit(
            f"正在远程刮削：{Flags.scrape_done}/{count_all} ({done_pct:.1f}%)\n {remote_uri}"
        )
        signal.label_result.emit(
            f" 刮削中：{Flags.scrape_started - Flags.succ_count - Flags.fail_count} 成功：{Flags.succ_count} 失败：{Flags.fail_count}"
        )

        file_info: FileInfo | None = None
        json_data: CrawlersResult | None = None
        other: OtherInfo | None = None
        claimed_numbers: list[str] = []
        single_timeout = max(240, int(manager.config.timeout or 10) * 18)
        try:
            file_info, json_data, other = await asyncio.wait_for(
                self._process_one_remote_file(
                    client,
                    remote_uri,
                    path_setting,
                    file_mode,
                    start_time,
                    force_move=drain_enabled,
                    claimed_numbers=claimed_numbers,
                ),
                timeout=single_timeout,
            )
            if file_info and json_data and other:
                number = json_data.number if manager.config.main_mode == 4 else file_info.number
                Flags.json_data_dic.update({number: ScrapeResult(file_info, json_data, other)})
                if file_info.number and file_info.number != number:
                    Flags.json_data_dic.update({file_info.number: ScrapeResult(file_info, json_data, other)})
        except StopRemoteScrape:
            return
        except TimeoutError:
            self._check_stop(show_name)
            LogBuffer.error().write(f"单文件远程刮削超时（>{single_timeout}s），已自动跳过以避免阻塞后续队列")
            LogBuffer.log().write(f"\n ⏱ 单文件远程刮削超时（>{single_timeout}s），自动跳过")
        except Exception as e:
            self._check_stop(show_name)
            signal.show_traceback_log(traceback.format_exc())
            signal.show_log_text(traceback.format_exc())
            LogBuffer.error().write("remote scrape error: " + str(e))
            LogBuffer.log().write("\n" + traceback.format_exc())
        finally:
            for claimed_num in claimed_numbers:
                Flags.release_number(claimed_num)

        try:
            show_data = ShowData.empty()
            if file_info is not None:
                show_data.file_info = file_info
            else:
                show_data.file_info.file_path = remote_uri  # type: ignore[assignment]
                show_data.file_info.file_name = remote_uri.stem
                show_data.file_info.number = remote_uri.stem
            if file_info and json_data and other:
                show_data.data = json_data
                show_data.other = other
                Flags.succ_count += 1
                show_data.show_name = f"{Flags.count_claw}-{Flags.succ_count}.{file_info.file_show_name}" + (
                    f"-{file_info.definition}" if file_info.definition else ""
                )
                signal.show_list_name("succ", show_data, json_data.number or file_info.number)
            else:
                Flags.fail_count += 1
                base_name = file_info.file_show_name if file_info else remote_uri.stem
                show_data.show_name = f"{Flags.count_claw}-{Flags.fail_count}.{base_name}"
                signal.show_list_name("fail", show_data, file_info.number if file_info else remote_uri.stem)
                if err := LogBuffer.error().get():
                    LogBuffer.log().write(f"\n 🔴 [Failed] Reason: {err}")
                fail_uri = await self._keep_remote_failed_in_source_root(
                    client,
                    profile_id,
                    path_setting.movie_path,
                    remote_video_path,
                    remote_old_dir,
                )
                Flags.failed_list.append((fail_uri, LogBuffer.error().get()))  # type: ignore[arg-type]
                info_str = f"{'🔴 ' + str(Flags.fail_count) + '.':<3} {fail_uri}\n    所在目录: {fail_uri.parent}\n    失败原因: {LogBuffer.error().get()}\n"
                signal.logs_failed_show.emit(info_str)
                signal.view_failed_list_settext.emit(f"失败 {Flags.fail_count}")
        except Exception as e:
            signal.show_log_text(f" 🔴 展示远程刮削结果异常: {e}\n{traceback.format_exc()}")

        try:
            Flags.scrape_done += 1
            done_n = Flags.scrape_done
            done_pct = done_n / count_all * 100
            pct = f"{done_pct:.1f}%"
            signal.exec_set_processbar.emit(int(done_pct))
            signal.set_label_file_path.emit(f"已完成：{done_n}/{count_all} ({pct})\n {remote_uri}")
            used = get_used_time(start_time)
            detail_body = LogBuffer.log().get().strip()
            if file_info and json_data and other:
                number_label = json_data.number or file_info.number or remote_uri.stem
                headline = f"✅ [{done_n}/{count_all} · {pct}] {number_label} ({remote_uri.name}) 刮削成功（{used}s）"
            else:
                fail_reason = (LogBuffer.error().get() or "未知错误").splitlines()[0].strip()
                headline = f"🔴 [{done_n}/{count_all} · {pct}] {remote_uri.name} 刮削失败：{fail_reason}（{used}s）"
            signal.show_log_text(f"{headline}\n{detail_body}" if detail_body else headline)
            remain_n = Flags.scrape_started - done_n
            signal.label_result.emit(f" 刮削中：{remain_n} 成功：{Flags.succ_count} 失败：{Flags.fail_count}")
            signal.show_scrape_info(f"🌐 已刮削 {done_n}/{count_all}")
        except Exception as e:
            signal.show_log_text(str(e))

        try:
            if remote_uri in Flags.remain_list:
                Flags.remain_list.remove(remote_uri)  # type: ignore[arg-type]
                Flags.can_save_remain = True
        except Exception:
            pass

        try:
            if (
                manager.config.main_mode != 4
                and Switch.REST_SCRAPE in manager.config.switch_on
                and Flags.rest_time_convert > 0
                and manager.config.rest_count > 0
            ):
                done_n = Flags.scrape_done
                if done_n - Flags.rest_now_begin_count >= manager.config.rest_count:
                    if Flags.scrape_starting > done_n:
                        while not Flags.sleep_end.is_set() and not signal.stop:
                            try:
                                await asyncio.wait_for(Flags.sleep_end.wait(), timeout=1.0)
                            except TimeoutError:
                                continue
                    elif Flags.sleep_end.is_set() and done_n < count_all:
                        Flags.sleep_end.clear()
                        try:
                            Flags.rest_next_begin_time = time.time()
                            signal.show_log_text(
                                f"\n ⏸ 休息 {Flags.rest_time_convert} 秒，将在 {get_real_time(Flags.rest_next_begin_time + Flags.rest_time_convert)} 继续..."
                            )
                            while (
                                not signal.stop
                                and Switch.REST_SCRAPE in manager.config.switch_on
                                and time.time() - Flags.rest_next_begin_time < Flags.rest_time_convert
                            ):
                                if Flags.scrape_starting > done_n:
                                    break
                                await asyncio.sleep(1)
                        finally:
                            Flags.rest_now_begin_count = done_n
                            Flags.sleep_end.set()
                            Flags.next_start_time = time.time() - manager.config.thread_time
        except Exception:
            pass

        LogBuffer.clear_thread()

    async def _process_one_remote_file(
        self,
        client: WebDavClient,
        remote_uri: WebDavUri,
        path_setting: RemoteMoviePathSetting,
        file_mode: FileMode,
        start_time: float,
        *,
        force_move: bool = False,
        claimed_numbers: list[str] | None = None,
    ) -> tuple[FileInfo | None, CrawlersResult | None, OtherInfo | None]:
        profile_id = remote_uri.profile_id
        remote_video_path = remote_uri.remote_path
        remote_old_dir = remote_video_path.parent
        file_escape_size = float(manager.config.file_size)

        # 1. 检查远端文件是否存在及大小过滤（零下载）
        size_bytes = self._entry_sizes.get(remote_uri)
        if size_bytes is None:
            st = await client.stat(remote_video_path)
            if st is None or st.is_dir:
                LogBuffer.error().write("WebDAV 远程文件不存在")
                return None, None, None
            size_bytes = st.size
            self._entry_sizes[remote_uri] = size_bytes

        if NoEscape.NO_SKIP_SMALL_FILE not in manager.config.no_escape and size_bytes is not None:
            size_mb = size_bytes / float(1024 * 1024)
            if size_mb < file_escape_size:
                LogBuffer.error().write(
                    f"文件小于 {file_escape_size} MB 被过滤!（实际大小 {round(size_mb, 2)} MB）已跳过刮削！"
                )
                return None, None, None

        # 2. 创建单任务隔离沙盒（仅暂存 KB 级 NFO/封面/剧照/字幕占位，绝不下载大视频）
        with tempfile.TemporaryDirectory(prefix="mdcx_wd_") as tmp_root_str:
            tmp_root = Path(tmp_root_str)
            rel_parts = [p for p in remote_old_dir.parts[1:] if p and p not in (".", "..")]
            safe_rel_parts = [re.sub(r'[<>:"|?*]', "_", seg) for seg in rel_parts[-4:]]
            stage_old_dir = tmp_root / "src"
            for seg in safe_rel_parts:
                stage_old_dir = stage_old_dir / seg
            stage_old_dir.mkdir(parents=True, exist_ok=True)
            stage_video_path = stage_old_dir / remote_video_path.name
            stage_video_path.touch()

            old_entries = await self._list_remote_dir_cached(profile_id, remote_old_dir)
            old_file_map = {e.name: e for e in old_entries if not e.is_dir}

            stem = remote_video_path.stem
            for sub_ext in manager.config.sub_type:
                for cand in (stem + sub_ext, stem + ".chs" + sub_ext):
                    if cand in old_file_map:
                        (stage_old_dir / cand).touch()

            old_nfo_name = stem + ".nfo"
            if old_nfo_name in old_file_map:
                try:
                    await client.download_file(old_file_map[old_nfo_name].path, stage_old_dir / old_nfo_name)
                except Exception:
                    pass

            file_info = await get_file_info_v2(stage_video_path, copy_sub=False)
            again_entry = Flags.new_again_dic.get(remote_uri) or Flags.new_again_dic.get(str(remote_uri))  # type: ignore[arg-type]
            if file_mode == FileMode.Again and again_entry:
                temp_number, temp_url, temp_website = again_entry
                if temp_number:
                    file_info.number = temp_number
                    file_info.appoint_number = temp_number
                if temp_url:
                    file_info.appoint_url = temp_url
                    file_info.website_name = temp_website
            elif file_mode == FileMode.Single and Flags.appoint_url:
                file_info.appoint_url = Flags.appoint_url
                file_info.website_name = Flags.website_name

            file_info.file_path = remote_uri  # type: ignore[assignment]
            file_info.folder_path = remote_uri.parent  # type: ignore[assignment]
            file_info.file_show_path = remote_uri  # type: ignore[assignment]

            movie_number = file_info.number
            file_name = file_info.file_name
            file_ex = file_info.file_ex
            sub_list = file_info.sub_list

            LogBuffer.log().write("\n" + "👆" * 50)
            LogBuffer.log().write(f"\n 🌐 [WebDAV] {remote_uri}")
            LogBuffer.log().write(f"\n 🚘 [number] {movie_number}")

            read_mode = manager.config.read_mode
            is_nfo_existed = False
            file_can_download = True
            res = CrawlersResult.empty()

            # 3. 读取模式（从暂存的远端 NFO 读取）
            if manager.config.main_mode == 4:
                nfo_data, nfo_info = await get_nfo_data(stage_video_path, movie_number)
                if nfo_data:
                    is_nfo_existed = True
                    res = nfo_data
                    movie_number = nfo_data.number
                    if "has_nfo_update" not in read_mode and not force_move:
                        show_result(res, start_time)
                        show_movie_info(file_info, nfo_data)
                        LogBuffer.log().write(f"\n 🙉 [Movie] {remote_uri}")
                        await save_success_list(remote_uri, remote_uri)  # type: ignore[arg-type]
                        return file_info, nfo_data, nfo_info
                    if "read_download_again" not in read_mode:
                        file_can_download = False
                elif "no_nfo_scrape" not in read_mode:
                    return file_info, None, None

            update_nfo = True
            if manager.config.main_mode == 2 and Switch.SORT_DEL in manager.config.switch_on:
                update_nfo = False
            elif manager.config.main_mode in (1, 2, 3) or (
                manager.config.main_mode == 4 and not is_nfo_existed and ReadMode.NO_NFO_SCRAPE in read_mode
            ):
                if DownloadableFile.NFO not in manager.config.download_files:
                    update_nfo = False
                if DownloadableFile.NFO in manager.config.keep_files and is_nfo_existed:
                    update_nfo = False
            elif manager.config.main_mode == 4:
                update_nfo = False
                if is_nfo_existed and ReadMode.HAS_NFO_UPDATE in read_mode and ReadMode.READ_UPDATE_NFO in read_mode:
                    update_nfo = True

            # 4. 复用同批次番号缓存或调用全部线上爬虫（带 finally 释放事件，杜绝前置失败引发同番号死锁）
            if "." in movie_number or file_info.mosaic in ["国产"]:
                pass
            elif Flags.claim_number(movie_number):
                if claimed_numbers is not None:
                    claimed_numbers.append(movie_number)
            elif not Flags.json_data_dic.get(movie_number):
                await Flags.wait_number(
                    movie_number,
                    check_stop=lambda: self._check_stop(file_info.file_name),
                )

            pre_data = Flags.json_data_dic.get(movie_number)
            if pre_data and "." not in movie_number and file_info.mosaic not in ["国产"]:
                res = update(pre_data.data, file_info)
            elif not is_nfo_existed:
                scraper = FileScraper(manager.config, self.crawler_provider)
                crawled = await scraper.run(file_info.crawl_task(), file_mode)
                if crawled is None:
                    return file_info, None, None
                res = crawled
                res.letters = file_info.letters
                file_info.mosaic = res.mosaic

            show_result(res, start_time)

            # 5. 字段清洗与翻译
            if not pre_data and update_nfo:
                deal_some_field(res)
                replace_special_word(res)
                await translate_title_outline(res, file_info.cd_part, movie_number)
                deal_some_field(res)
                await translate_actor(res)
                translate_info(res, file_info.has_sub)
                replace_word(res)

            # 6. 通过 HTTP Range 探测远程视频分辨率与编码
            definition, codec = await _probe_remote_video_size(client, remote_video_path)
            file_info.definition, file_info.codec = definition, codec
            add_definition_tag(res, definition, codec)
            show_movie_info(file_info, res)

            # 7. 计算远程输出目录与文件名
            (
                remote_folder_new,
                remote_file_new,
                remote_nfo_new,
                naming_rule,
                remote_poster_final,
                remote_thumb_final,
                remote_fanart_final,
            ) = _compute_remote_output_paths(
                file_info,
                res,
                remote_old_dir,
                path_setting.success_folder,
                file_ex,
                force_move=force_move,
            )

            remote_file_new_uri = format_webdav_uri(profile_id, remote_file_new)
            remote_folder_new_uri = format_webdav_uri(profile_id, remote_folder_new)

            done_list = Flags.file_new_path_dic.get(remote_file_new_uri)  # type: ignore[arg-type]
            if not done_list:
                Flags.file_new_path_dic[remote_file_new_uri] = [remote_uri]  # type: ignore[index,list-item]
            else:
                done_list.append(remote_uri)  # type: ignore[arg-type]
                LogBuffer.error().write(
                    "存在重复的远程目标路径，已转入失败处理：\n    🍁 " + "\n    🍁 ".join(map(str, done_list))
                )
                return file_info, None, None

            same_file_target = remote_file_new == remote_video_path
            if not same_file_target and await client.exists(remote_file_new):
                LogBuffer.error().write(f"远程成功文件夹已存在同名文件: {remote_file_new}")
                return file_info, None, None

            other = OtherInfo.empty()

            # 8. 视频整理模式（Mode 2）
            if manager.config.main_mode == 2:
                if not same_file_target:
                    await client.move(remote_video_path, remote_file_new)
                    self._invalidate_dir_cache(profile_id, remote_old_dir)
                    self._invalidate_dir_cache(profile_id, remote_folder_new)
                file_info.file_path = remote_file_new_uri  # type: ignore[assignment]
                file_info.folder_path = remote_folder_new_uri  # type: ignore[assignment]
                LogBuffer.log().write(f"\n 🍀 Remote Movie moved! \n 🌐 [Movie] {remote_file_new_uri}")
                await save_success_list(remote_uri, remote_file_new_uri)  # type: ignore[arg-type]
                return file_info, res, other

            # 9. 在本地临时目录生成封面/剧照/水印/预告片/NFO，再上传至 NAS
            stage_out_dir = tmp_root / "out"
            stage_out_dir.mkdir(parents=True, exist_ok=True)
            stage_nfo = stage_out_dir / remote_nfo_new.name
            stage_poster = stage_out_dir / remote_poster_final.name
            stage_thumb = stage_out_dir / remote_thumb_final.name
            stage_fanart = stage_out_dir / remote_fanart_final.name

            remote_new_entries = await self._list_remote_dir_cached(profile_id, remote_folder_new)
            remote_new_names = {e.name for e in remote_new_entries}
            keep_files = manager.config.keep_files
            kept_remote_names: set[str] = set()

            if KeepableFile.NFO in keep_files and remote_nfo_new.name in remote_new_names:
                kept_remote_names.add(remote_nfo_new.name)
                update_nfo = False
            if KeepableFile.THUMB in keep_files and remote_thumb_final.name in remote_new_names:
                kept_remote_names.add(remote_thumb_final.name)
                try:
                    await client.download_file(remote_thumb_final, stage_thumb)
                except Exception:
                    pass
            if KeepableFile.POSTER in keep_files and remote_poster_final.name in remote_new_names:
                kept_remote_names.add(remote_poster_final.name)
                try:
                    await client.download_file(remote_poster_final, stage_poster)
                except Exception:
                    pass
            if KeepableFile.FANART in keep_files and remote_fanart_final.name in remote_new_names:
                kept_remote_names.add(remote_fanart_final.name)
                try:
                    await client.download_file(remote_fanart_final, stage_fanart)
                except Exception:
                    pass

            Flags.file_done_dic[res.number] = FileDoneDict(
                poster=None,
                thumb=None,
                fanart=None,
                trailer=None,
                local_poster=stage_poster if stage_poster.is_file() else None,
                local_thumb=stage_thumb if stage_thumb.is_file() else None,
                local_fanart=stage_fanart if stage_fanart.is_file() else None,
                local_trailer=None,
            )

            try:
                if file_can_download:
                    if not await thumb_download(res, other, file_info.cd_part, stage_out_dir, stage_thumb):
                        return file_info, None, None
                    await fanart_download(res.number, other, file_info.cd_part, stage_fanart)
                    if not await poster_download(res, other, file_info.cd_part, stage_out_dir, stage_poster):
                        return file_info, None, None
                    await pic_some_deal(res.number, stage_thumb, stage_fanart)
                    await add_mark(other, file_info, res.mosaic)
                    await extrafanart_download(res.extrafanart, res.extrafanart_from, stage_out_dir)
                    await extrafanart_copy2(stage_out_dir)
                    await extrafanart_extras_copy(stage_out_dir)
                    await trailer_download(res, stage_out_dir, stage_old_dir, naming_rule)
                    await copy_trailer_to_theme_videos(stage_out_dir, naming_rule)

                await write_nfo(file_info, res, stage_nfo, stage_out_dir, update_nfo)

                # 10. 确保远程目录存在，并发 PUT 上传新生成的 NFO/图片/剧照/预告片
                await client.makedirs(remote_folder_new)
                files_to_upload: list[tuple[Path, PurePosixPath]] = []
                for local_f in stage_out_dir.rglob("*"):
                    if not local_f.is_file():
                        continue
                    rel_posix = local_f.relative_to(stage_out_dir).as_posix()
                    if rel_posix in kept_remote_names:
                        continue
                    files_to_upload.append((local_f, join_remote_path(remote_folder_new, rel_posix)))

                upload_sem = asyncio.Semaphore(4)

                async def _do_upload(lf: Path, rp: PurePosixPath) -> None:
                    async with upload_sem:
                        await client.upload_file(lf, rp, ensure_parent=True)

                if files_to_upload:
                    await asyncio.gather(*[_do_upload(lf, rp) for lf, rp in files_to_upload])
                    LogBuffer.log().write(f"\n ☁️ Uploaded {len(files_to_upload)} metadata/artwork files to WebDAV!")
            finally:
                Flags.file_done_dic.pop(res.number, None)

            # 11. 服务端原位 MOVE 移动关联字幕 / 种子 / BIF / 旧 NFO 清理
            do_move = force_move or manager.config.success_file_move or manager.config.success_file_rename
            need_move_sidecars = remote_folder_new != remote_old_dir or naming_rule != file_name
            if need_move_sidecars and do_move:
                if file_info.has_sub:
                    for sub in sub_list:
                        sub_old = remote_old_dir / (file_name + sub)
                        new_sub_name = (
                            (naming_rule + ".chs" + sub)
                            if (manager.config.subtitle_add_chs and ".chs" not in sub)
                            else (naming_rule + sub)
                        )
                        sub_new = remote_folder_new / new_sub_name
                        if sub_old != sub_new and (file_name + sub) in old_file_map:
                            try:
                                await client.move(sub_old, sub_new)
                                LogBuffer.log().write(f"\n 🍀 Remote Sub moved: {new_sub_name}")
                            except Exception as e:
                                LogBuffer.log().write(f"\n 🔴 Remote Sub move failed: {e}")

                for old_extra, new_extra in (
                    (file_name + ".torrent", naming_rule + ".torrent"),
                    (movie_number + ".torrent", movie_number + ".torrent"),
                    (file_name + "-320-10.bif", naming_rule + "-320-10.bif"),
                ):
                    src_p = remote_old_dir / old_extra
                    dst_p = remote_folder_new / new_extra
                    if src_p != dst_p and old_extra in old_file_map:
                        try:
                            await client.move(src_p, dst_p)
                        except Exception:
                            pass

                # 若旧源目录存在同名旧 .nfo 且新目录已写入新 .nfo，删除旧 .nfo 避免误当杂文件移到失败目录
                if old_nfo_name in old_file_map and remote_old_dir != remote_folder_new:
                    try:
                        await client.delete(old_file_map[old_nfo_name].path)
                    except Exception:
                        pass

            # 12. 服务端原位 MOVE 移动/重命名主视频文件（零视频上下行流量！）
            if not same_file_target and do_move:
                try:
                    await client.move(remote_video_path, remote_file_new)
                    LogBuffer.log().write(f"\n 🍀 Remote Movie moved! \n 🌐 [Movie] {remote_file_new_uri}")
                except Exception as e:
                    LogBuffer.log().write(f"\n 🔴 WebDAV 服务端移动视频失败: {e}")
                    LogBuffer.error().write(f"WebDAV 移动视频失败: {e}")
                    return file_info, None, None
            else:
                remote_file_new_uri = remote_uri
                LogBuffer.log().write(f"\n 🍀 Remote Movie done (in-place)! \n 🌐 [Movie] {remote_uri}")

            self._invalidate_dir_cache(profile_id, remote_old_dir)
            self._invalidate_dir_cache(profile_id, remote_folder_new)

            file_info.file_path = remote_file_new_uri  # type: ignore[assignment]
            file_info.folder_path = remote_folder_new_uri  # type: ignore[assignment]

            other.poster_path = (
                format_webdav_uri(profile_id, remote_poster_final)  # type: ignore[assignment]
                if (stage_poster.is_file() or remote_poster_final.name in kept_remote_names)
                else None
            )
            has_thumb = stage_thumb.is_file() or remote_thumb_final.name in kept_remote_names
            has_fanart = stage_fanart.is_file() or remote_fanart_final.name in kept_remote_names
            other.fanart_path = format_webdav_uri(profile_id, remote_fanart_final) if has_fanart else None  # type: ignore[assignment]
            other.thumb_path = (
                format_webdav_uri(profile_id, remote_thumb_final)  # type: ignore[assignment]
                if has_thumb
                else (format_webdav_uri(profile_id, remote_fanart_final) if has_fanart else None)
            )

            await save_success_list(remote_uri, remote_file_new_uri)  # type: ignore[arg-type]
            return file_info, res, other
