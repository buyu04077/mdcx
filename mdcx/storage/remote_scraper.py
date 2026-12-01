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
from ..config.enums import DownloadableFile, EmbyAction, KeepableFile, NoEscape, ReadMode, Switch
from ..config.extend import need_clean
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
from ..tools.emby_actor_image import update_emby_actor_photo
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


def _resolve_remote_subpath(raw: str, profile_id: str, base_movie_path: PurePosixPath, end_folder_name: str) -> PurePosixPath:
    replaced = (raw or "").replace("end_folder_name", end_folder_name).strip()
    if not replaced:
        return base_movie_path
    if is_webdav_uri(replaced):
        pid, rpath = parse_webdav_uri(replaced)
        if pid == profile_id:
            return rpath
        # 不同存储源时回退至默认子目录
        return join_remote_path(base_movie_path, rpath.name or "output")
    posix_raw = replaced.replace("\\", "/")
    if posix_raw.startswith("/"):
        return normalize_posix_path(posix_raw)
    return join_remote_path(base_movie_path, posix_raw)


def resolve_remote_movie_paths(
    media_uri: str | Path,
    file_uri: WebDavUri | None = None,
) -> RemoteMoviePathSetting:
    """将配置中的媒体目录、成功目录、失败目录、排除目录解析为同一 WebDAV 源下的 PurePosixPath。"""
    if is_webdav_uri(media_uri):
        profile_id, movie_path = parse_webdav_uri(media_uri)
    elif file_uri is not None:
        profile_id, file_rpath = parse_webdav_uri(file_uri)
        movie_path = file_rpath.parent
    else:
        raise ValueError("未指定有效的 WebDAV 路径")

    end_folder_name = movie_path.name or "root"
    success_folder = _resolve_remote_subpath(
        manager.config.success_output_folder, profile_id, movie_path, end_folder_name
    )
    failed_folder = _resolve_remote_subpath(
        manager.config.failed_output_folder, profile_id, movie_path, end_folder_name
    )
    ignore_dirs: list[PurePosixPath] = []
    for folder in manager.config.folders:
        if folder:
            ignore_dirs.append(_resolve_remote_subpath(folder, profile_id, movie_path, end_folder_name))

    if file_uri is not None:
        _, file_rpath = parse_webdav_uri(file_uri)
        if "first_folder_name" in success_folder.as_posix() or "first_folder_name" in failed_folder.as_posix():
            try:
                rel_parts = file_rpath.relative_to(movie_path).parts
                first_folder_name = rel_parts[0] if len(rel_parts) > 1 else ""
            except ValueError:
                first_folder_name = ""
            success_folder = normalize_posix_path(
                success_folder.as_posix().replace("first_folder_name", first_folder_name)
            )
            failed_folder = normalize_posix_path(
                failed_folder.as_posix().replace("first_folder_name", first_folder_name)
            )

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
) -> None:
    start_time = time.time()
    if not manager.config.del_empty_folder or file_mode == FileMode.Again:
        return
    signal.set_label_file_path.emit("🗑 正在清理 WebDAV 远程空文件夹，请等待...")
    signal.show_log_text(" ⏳ Cleaning remote WebDAV empty folders...")

    ignored = set() if NoEscape.FOLDER in manager.config.no_escape else set(ignore_dirs)
    all_dirs: list[PurePosixPath] = []
    skip_dirs: set[PurePosixPath] = set()

    try:
        async for current, dirs, files in client.walk(root_path, ignore_dirs=ignored):
            file_names = {f.name for f in files}
            if "skip" in file_names or ".skip" in file_names or ".ignore" in file_names:
                skip_dirs.add(current)
                continue
            if current != root_path:
                all_dirs.append(current)
    except Exception as e:
        signal.show_log_text(f" 🔴 遍历远程空目录失败: {e}")
        return

    # 按深度从深到浅逐级清理
    all_dirs.sort(key=lambda p: len(p.parts), reverse=True)
    for folder in all_dirs:
        if any(folder == sd or str(folder).startswith(str(sd) + "/") for sd in skip_dirs):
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


async def check_and_clean_remote_files(media_uri: str) -> None:
    """工具箱：清理 WebDAV 远程目录垃圾文件与空文件夹。"""
    signal.change_buttons_status.emit()
    start_time = time.time()
    path_setting = resolve_remote_movie_paths(media_uri)
    signal.show_log_text("🍯 🍯 🍯 NOTE: START CHECKING AND CLEAN REMOTE WEBDAV FILES!!!")
    signal.show_log_text(f"\n ⏰ Start time: {time.strftime('%Y-%m-%d %H:%M:%S', time.localtime())}")
    signal.show_log_text(f" 🌐 Remote WebDAV path: {media_uri}")
    total = succ = fail = 0
    try:
        async with webdav_registry.create_client(path_setting.profile_id) as client:
            async for _, _, files in client.walk(path_setting.movie_path):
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
            await clean_remote_empty_folders(client, path_setting.movie_path, path_setting.ignore_dirs, FileMode.Default)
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
    # 临时将 file_info.file_path 设为基于 POSIX 结构的路径用于模板渲染，不改变外部对象
    orig_fp = file_info.file_path
    orig_soft_link = manager.config.soft_link
    try:
        # WebDAV 协议不支持软/硬链接，按普通整理模式计算目标路径
        if orig_soft_link != 0:
            manager.config.soft_link = 0

        # 构造不含盘符前缀的相对虚拟路径供 _get_folder_path 计算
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
    """MDCx 原生 WebDAV 完整远程刮削引擎。

    架构原则：
    1. 扫描/清理：通过 WebDAV PROPFIND / DELETE 直接操作远端目录；
    2. 视频分辨率检测：通过 HTTP Range 直接读取文件头（不下载大视频）；
    3. 封面/剧照/水印/NFO/预告片：在每任务独立的本地临时沙盒内复用 MDCx 全部核心能力生成，再并发 PUT 上传至 NAS；
    4. 视频文件与同目录字幕/种子/BIF 整理：全部使用原生 WebDAV 服务端 MOVE，零客户端视频流量！
    """

    def __init__(self, crawler_provider: CrawlerProviderProtocol):
        self.crawler_provider = crawler_provider
        self._clients: dict[str, WebDavClient] = {}
        self._entry_sizes: dict[WebDavUri, int | None] = {}
        self._dir_entries_cache: dict[tuple[str, PurePosixPath], list[RemoteEntry]] = {}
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

    async def _discover_remote_movies(
        self,
        path_setting: RemoteMoviePathSetting,
        file_mode: FileMode,
    ) -> list[WebDavUri]:
        profile_id = path_setting.profile_id
        client = self._get_client(profile_id)

        if file_mode == FileMode.Single:
            single_uri = normalize_webdav_uri(Flags.single_file_path)
            entry = await client.stat(single_uri.remote_path)
            if entry is None or entry.is_dir:
                signal.show_log_text(f" 🔴 Remote WebDAV movie file does not exist: {single_uri}")
                return []
            self._entry_sizes[single_uri] = entry.size
            signal.show_log_text(f" 🌐 Remote WebDAV file: {single_uri}")
            if Flags.appoint_url:
                signal.show_log_text(" 🌐 File url: " + Flags.appoint_url)
            return [single_uri]

        start_time = time.time()
        movie_path = path_setting.movie_path
        root_entry = await client.stat(movie_path)
        if root_entry is None or not root_entry.is_dir:
            signal.show_log_text(f"\n 🔴 Remote WebDAV folder does not exist: webdav://{profile_id}{movie_path}")
            return []

        signal.show_log_text(f" 🌐 Remote WebDAV path: webdav://{profile_id}{movie_path}")
        signal.show_log_text(" 🔎 Searching remote videos via WebDAV PROPFIND, please wait...")
        signal.set_label_file_path.emit(f"正在扫描 WebDAV 远程目录...\n webdav://{profile_id}{movie_path}")

        ignore_dirs = (
            set()
            if (NoEscape.FOLDER in manager.config.no_escape or manager.config.main_mode in (3, 4))
            else set(path_setting.ignore_dirs)
        )
        skip_markers = {"skip", ".skip", ".ignore"}
        media_exts = {ext.lower() for ext in manager.config.media_type}
        not_skip_success = NoEscape.SKIP_SUCCESS_FILE not in manager.config.no_escape
        success_str_set = {str(p) for p in Flags.success_list}

        total: list[WebDavUri] = []
        skipped_success = 0
        skip_subtrees: list[PurePosixPath] = []

        async for current, dirs, files in client.walk(movie_path, ignore_dirs=ignore_dirs):
            if any(current == st or str(current).startswith(str(st) + "/") for st in skip_subtrees):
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
                        signal.show_log_text(f" 🗑 Clean remote: {entry.path}")
                    except Exception as e:
                        signal.show_log_text(f" 🗑 Clean remote error ({entry.path}): {e}")
                    continue

                if ext.lower() in media_exts:
                    uri = format_webdav_uri(profile_id, entry.path)
                    self._entry_sizes[uri] = entry.size
                    if not_skip_success or str(uri) not in success_str_set:
                        total.append(uri)
                    else:
                        skipped_success += 1

        total.sort()
        signal.show_log_text(
            f" 🎉 WebDAV scan done! Found ({len(total)}), skipped scraped ({skipped_success}) ({get_used_time(start_time)}s)"
        )
        signal.show_log_text(f" 📺 Find {len(total)} remote movies")
        return total

    async def run(self, file_mode: FileMode, movie_list: list[Path | str] | None = None) -> None:
        try:
            await self._run(file_mode, movie_list)
        finally:
            await self._close_clients()
            await self.crawler_provider.close()

    async def _run(self, file_mode: FileMode, movie_list: list[Path | str] | None = None) -> None:
        Flags.reset()
        Flags.scrape_start_time = time.time()
        Flags.file_mode = file_mode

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

        if file_mode == FileMode.Single:
            signal.show_log_text("🍯 🍯 🍯 NOTE: 当前是 WebDAV 远程单文件刮削模式！")
        elif file_mode == FileMode.Again:
            signal.show_log_text(f"🍯 🍯 🍯 NOTE: 开始 WebDAV 远程重新刮削！文件数量（{len(movie_list or [])}）")

        remote_list: list[WebDavUri] = []
        if movie_list:
            remote_list = [normalize_webdav_uri(p) for p in movie_list if is_webdav_uri(p)]
            signal.show_log_text("\n ⏰ Start time: " + time.strftime("%Y-%m-%d %H:%M:%S", time.localtime()))
            first_uri = remote_list[0] if remote_list else None
            path_setting = resolve_remote_movie_paths(manager.config.media_path, first_uri)
        else:
            single_uri = normalize_webdav_uri(Flags.single_file_path) if file_mode == FileMode.Single else None
            path_setting = resolve_remote_movie_paths(manager.config.media_path, single_uri)
            signal.show_log_text("\n ⏰ Start time: " + time.strftime("%Y-%m-%d %H:%M:%S", time.localtime()))
            remote_list = await self._discover_remote_movies(path_setting, file_mode)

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
                signal.show_log_text(f" 🕷 开启 WebDAV 异步并发刮削，并发数（{thread_number}），线程延时（{thread_time}）秒...")

            Flags.next_start_time = time.time()
            semaphore = asyncio.Semaphore(max(1, thread_number))

            async def limited_task(task: tuple[WebDavUri, int, int]) -> None:
                async with semaphore:
                    await self._process_one_task(task)

            await asyncio.gather(*[limited_task(t) for t in task_list])
            signal.label_result.emit(f" 刮削中：0 成功：{Flags.succ_count} 失败：{Flags.fail_count}")
            await save_success_list()
            if signal.stop:
                return

        signal.show_log_text("=" * 80)
        if file_mode == FileMode.Default:
            client = self._get_client(path_setting.profile_id)
            await clean_remote_empty_folders(client, path_setting.movie_path, path_setting.ignore_dirs, file_mode)

        end_time = time.time()
        used_time = str(round(end_time - Flags.start_time, 2))
        average_time = str(round((end_time - Flags.start_time) / task_count, 2)) if task_count else used_time
        signal.exec_set_processbar.emit(0)
        signal.set_label_file_path.emit(f"🎉 WebDAV 远程刮削全部完成！共 {task_count} 个文件，用时 {used_time} 秒")
        signal.show_traceback_log(
            f"🎉 WebDAV All finished!!! Total {task_count}, Success {Flags.succ_count}, Failed {Flags.fail_count}"
        )
        signal.show_log_text(
            f" 🎉🎉🎉 WebDAV All finished!!! Total {task_count}, Success {Flags.succ_count}, Failed {Flags.fail_count}"
        )
        signal.show_log_text("=" * 80)
        if Flags.failed_list:
            signal.show_log_text("    *** Failed results ***")
            for idx, (fail_path, fail_reason) in enumerate(Flags.failed_list, 1):
                signal.show_log_text(f" 🔴 {idx} {fail_path}\n    {fail_reason}")
                signal.show_log_text("=" * 80)
        signal.show_log_text(" ⏱ Used time".ljust(15) + f": {used_time}S")
        signal.show_log_text(" 📺 Movies num".ljust(15) + f": {task_count}")
        signal.show_log_text(" 🍕 Per time".ljust(15) + f": {average_time}S")
        signal.show_log_text("=" * 80)
        signal.show_scrape_info(f"🎉 远程刮削完成 {task_count}/{task_count}")

        if EmbyAction.ACTOR_PHOTO_AUTO in manager.config.emby_on:
            await update_emby_actor_photo()
        if manager.config.actor_photo_kodi_auto:
            await creat_kodi_actors(True)

        signal.reset_buttons_status.emit()

    def _check_stop(self, show_name: str) -> None:
        if signal.stop:
            Flags.now_kill += 1
            signal.show_log_text(f" 🕷 {get_current_time()} 已停止 WebDAV 刮削：{Flags.now_kill}/{Flags.total_kills} {show_name}")
            raise StopRemoteScrape("手动停止刮削")

    async def _move_remote_to_failed(
        self,
        client: WebDavClient,
        profile_id: str,
        remote_failed_folder: PurePosixPath,
        remote_video_path: PurePosixPath,
        remote_old_dir: PurePosixPath,
    ) -> WebDavUri:
        main_mode = manager.config.main_mode
        if main_mode in (3, 4) or not manager.config.failed_file_move:
            return format_webdav_uri(profile_id, remote_video_path)

        try:
            await client.makedirs(remote_failed_folder)
            dst = remote_failed_folder / remote_video_path.name
            while dst != remote_video_path and await client.exists(dst):
                dst = dst.with_name(dst.stem + "@" + dst.suffix)
            await client.move(remote_video_path, dst)
            self._invalidate_dir_cache(profile_id, remote_old_dir)
            self._invalidate_dir_cache(profile_id, remote_failed_folder)
            LogBuffer.log().write(f"\n 🔴 Move remote file to failed folder: {dst}")

            # 同步移动同名字幕
            sub_types = [".chs" + i for i in manager.config.sub_type if ".chs" not in i] + list(manager.config.sub_type)
            for sub in sub_types:
                sub_old = remote_old_dir / (remote_video_path.stem + sub)
                sub_new = remote_failed_folder / (dst.stem + sub)
                if sub_old != sub_new and await client.exists(sub_old) and not await client.exists(sub_new):
                    await client.move(sub_old, sub_new)
            return format_webdav_uri(profile_id, dst)
        except Exception as e:
            LogBuffer.log().write(f"\n 🔴 Failed to move remote file to failed folder: {e}")
            return format_webdav_uri(profile_id, remote_video_path)

    async def _process_one_task(self, task: tuple[WebDavUri, int, int]) -> None:
        remote_uri, _, count_all = task
        Flags.counting_order += 1
        count = Flags.counting_order
        show_name = remote_uri.name[:40] + ("..." if len(remote_uri.name) > 40 else "")

        while (
            manager.config.main_mode != 4
            and Switch.REST_SCRAPE in manager.config.switch_on
            and count - Flags.rest_now_begin_count > manager.config.rest_count
        ):
            self._check_stop(show_name)
            await asyncio.sleep(1)

        Flags.scrape_starting += 1
        count = Flags.scrape_starting
        thread_time = manager.config.thread_time
        if count == 1 or thread_time == 0 or manager.config.main_mode == 4:
            Flags.next_start_time = time.time()
            signal.show_log_text(f" 🌐 {get_current_time()} 开始远程刮削：{Flags.scrape_starting}/{count_all} {show_name}")
            thread_time = 0
        else:
            Flags.next_start_time += thread_time

        remain_time = int(Flags.next_start_time - time.time())
        if remain_time > 0:
            signal.show_log_text(f" ⏱ {get_current_time()}（{remain_time}）秒后开始远程刮削：{count}/{count_all} {show_name}")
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
        path_setting = resolve_remote_movie_paths(manager.config.media_path, remote_uri)

        progress_value = Flags.scrape_started / count_all * 100
        signal.exec_set_processbar.emit(int(progress_value))
        signal.set_label_file_path.emit(f"正在远程刮削：{Flags.scrape_started}/{count_all} {progress_value:.2f}%\n {remote_uri}")
        signal.label_result.emit(
            f" 刮削中：{Flags.scrape_started - Flags.succ_count - Flags.fail_count} 成功：{Flags.succ_count} 失败：{Flags.fail_count}"
        )

        file_info: FileInfo | None = None
        json_data: CrawlersResult | None = None
        other: OtherInfo | None = None
        try:
            file_info, json_data, other = await self._process_one_remote_file(
                client, remote_uri, path_setting, file_mode, start_time
            )
            if file_info and json_data and other:
                number = json_data.number if manager.config.main_mode == 4 else file_info.number
                Flags.json_data_dic.update({number: ScrapeResult(file_info, json_data, other)})
        except StopRemoteScrape:
            return
        except Exception as e:
            self._check_stop(show_name)
            signal.show_traceback_log(traceback.format_exc())
            signal.show_log_text(traceback.format_exc())
            LogBuffer.error().write("remote scrape error: " + str(e))
            LogBuffer.log().write("\n" + traceback.format_exc())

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
                show_data.show_name = (
                    f"{Flags.count_claw}-{Flags.succ_count}.{file_info.file_show_name}"
                    + (f"-{file_info.definition}" if file_info.definition else "")
                )
                signal.show_list_name("succ", show_data, json_data.number or file_info.number)
            else:
                Flags.fail_count += 1
                base_name = file_info.file_show_name if file_info else remote_uri.stem
                show_data.show_name = f"{Flags.count_claw}-{Flags.fail_count}.{base_name}"
                signal.show_list_name("fail", show_data, file_info.number if file_info else remote_uri.stem)
                if err := LogBuffer.error().get():
                    LogBuffer.log().write(f"\n 🔴 [Failed] Reason: {err}")
                fail_uri = await self._move_remote_to_failed(
                    client, profile_id, path_setting.failed_folder, remote_video_path, remote_old_dir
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
            pct = f"{done_n / count_all * 100:.2f}%"
            used = get_used_time(start_time)
            header = f"\n\n\n{'👇' * 50}\n{done_n}/{count_all} ({pct}) round({Flags.count_claw}) {remote_uri.name}    WebDAV 远程刮削"
            footer = f"\n 🌐 {get_current_time()} {done_n}/{count_all} {remote_uri.name} 远程刮削完成！用时 {used} 秒！"
            signal.show_log_text(header + LogBuffer.log().get() + footer)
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

        # 间歇刮削
        try:
            if manager.config.main_mode != 4 and Switch.REST_SCRAPE in manager.config.switch_on:
                done_n = Flags.scrape_done
                if done_n - Flags.rest_now_begin_count >= manager.config.rest_count:
                    if Flags.scrape_starting > done_n:
                        await Flags.sleep_end.wait()
                    elif Flags.sleep_end.is_set() and done_n < count_all:
                        Flags.sleep_end.clear()
                        Flags.rest_next_begin_time = time.time()
                        signal.show_log_text(
                            f"\n ⏸ 休息 {Flags.rest_time_convert} 秒，将在 {get_real_time(Flags.rest_next_begin_time + Flags.rest_time_convert)} 继续..."
                        )
                        while (
                            Switch.REST_SCRAPE in manager.config.switch_on
                            and time.time() - Flags.rest_next_begin_time < Flags.rest_time_convert
                        ):
                            if Flags.scrape_starting > done_n:
                                break
                            await asyncio.sleep(1)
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
            # 保留相对父目录名以支持基于目录名的无码/国产/中字检测
            rel_parts = [p for p in remote_old_dir.parts[1:] if p and p not in (".", "..")]
            safe_rel_parts = [re.sub(r'[<>:"|?*]', "_", seg) for seg in rel_parts[-4:]]
            stage_old_dir = tmp_root / "src"
            for seg in safe_rel_parts:
                stage_old_dir = stage_old_dir / seg
            stage_old_dir.mkdir(parents=True, exist_ok=True)
            stage_video_path = stage_old_dir / remote_video_path.name
            stage_video_path.touch()

            # 获取同目录文件清单，创建字幕占位并按需下载旧 NFO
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

            # 复用 get_file_info_v2 提取番号/分集/字幕/马赛克特征
            file_info = await get_file_info_v2(stage_video_path, copy_sub=False)
            # 补齐单条重刮（Again）指定番号/URL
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
                    if "has_nfo_update" not in read_mode:
                        show_result(res, start_time)
                        show_movie_info(file_info, nfo_data)
                        LogBuffer.log().write(f"\n 🙉 [Movie] {remote_uri}")
                        await save_success_list(remote_uri, remote_uri)  # type: ignore[arg-type]
                        return file_info, nfo_data, nfo_info
                    if "read_download_again" not in read_mode:
                        file_can_download = False
                elif "no_nfo_scrape" not in read_mode:
                    return file_info, None, None

            # 决定是否写入 NFO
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

            # 4. 复用同批次番号缓存或调用全部线上爬虫
            if "." in movie_number or file_info.mosaic in ["国产"]:
                pass
            elif movie_number not in Flags.json_get_set:
                Flags.json_get_set.add(movie_number)
            elif not Flags.json_data_dic.get(movie_number):
                while not Flags.json_data_dic.get(movie_number):
                    await asyncio.sleep(1)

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

            # 5. 字段清洗与翻译（完全复用核心逻辑）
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
            ) = _compute_remote_output_paths(file_info, res, remote_old_dir, path_setting.success_folder, file_ex)

            remote_file_new_uri = format_webdav_uri(profile_id, remote_file_new)
            remote_folder_new_uri = format_webdav_uri(profile_id, remote_folder_new)

            # 查重检测
            done_list = Flags.file_new_path_dic.get(remote_file_new_uri)  # type: ignore[arg-type]
            if not done_list:
                Flags.file_new_path_dic[remote_file_new_uri] = [remote_uri]  # type: ignore[index,list-item]
            else:
                done_list.append(remote_uri)  # type: ignore[arg-type]
                LogBuffer.error().write("存在重复的远程目标路径，已跳过：\n    🍁 " + "\n    🍁 ".join(map(str, done_list)))
                return file_info, None, None

            # 检查目标路径冲突（非原位覆盖）
            same_file_target = remote_file_new == remote_video_path
            if not same_file_target and await client.exists(remote_file_new):
                LogBuffer.error().write(f"远程成功文件夹已存在同名文件: {remote_file_new}")
                return file_info, None, None

            other = OtherInfo.empty()

            # 8. 视频整理模式（Mode 2）：仅服务端 MOVE 移动/重命名视频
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

            # 探测远端目标目录已有文件（支持 keep_files 保留不覆盖）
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

            # 为当前临时沙盒初始化独立的 file_done_dic，避免跨临时目录引用失效文件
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
                # 清理指向临时目录的缓存指针
                Flags.file_done_dic.pop(res.number, None)

            # 11. 服务端原位 MOVE 移动关联字幕 / 种子 / BIF / 其他关联文件
            need_move_sidecars = remote_folder_new != remote_old_dir or naming_rule != file_name
            if need_move_sidecars and (manager.config.success_file_move or manager.config.success_file_rename):
                # 字幕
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

                # .torrent 与 .bif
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

            # 12. 服务端原位 MOVE 移动/重命名主视频文件（零视频上下行流量！）
            if not same_file_target and (manager.config.success_file_move or manager.config.success_file_rename):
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

            # 填充规范 WebDAV 图片 URI 供前端 InspectorDrawer 按需预览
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
                else (format_webdav_uri(profile_id, remote_fanart_final) if has_fanart else None)  # type: ignore[assignment]
            )

            await save_success_list(remote_uri, remote_file_new_uri)  # type: ignore[arg-type]
            return file_info, res, other
