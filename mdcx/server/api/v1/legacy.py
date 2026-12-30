import asyncio
import os
import re
import shutil
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query
from lxml import etree
from pydantic import BaseModel, Field, HttpUrl

from mdcx.base.file import check_and_clean_files, get_success_list, newtdisk_creat_symlink, save_success_list
from mdcx.base.image import add_del_extrafanart_copy
from mdcx.base.video import add_del_extras, add_del_theme_videos
from mdcx.config.extend import deal_url, get_movie_path_setting
from mdcx.config.manager import manager
from mdcx.config.models import SiteConfig, Website
from mdcx.config.resources import resources
from mdcx.core.scraper import again_search, load_remain_list, start_new_scrape
from mdcx.models.enums import FileMode
from mdcx.models.flags import Flags
from mdcx.server.signals import signal as server_signal
from mdcx.storage import (
    WebDavError,
    format_webdav_uri,
    is_webdav_uri,
    normalize_webdav_uri,
    parse_webdav_uri,
    webdav_registry,
)
from mdcx.tools.emby_actor_image import refresh_emby_library, test_emby_connection, update_emby_actor_photo
from mdcx.tools.emby_actor_info import creat_kodi_actors, show_emby_actor_list, update_emby_actor_info
from mdcx.tools.missing import check_missing_number
from mdcx.tools.subtitle import add_sub_for_all_video
from mdcx.utils import executor
from mdcx.web_async import AsyncWebClient

from .files import get_allowed_media_dirs
from .utils import check_path_access

router = APIRouter(prefix="/legacy", tags=["Legacy"])


# ==================== Batch 1: 刮削控制（启动 / 停止 / 状态 / 单文件 / 重刮） ====================


class StartScrapeBody(BaseModel):
    use_remain: bool = Field(default=False, description="是否续刮上次未完成的剩余任务")


@router.post("/scrape", summary="开始刮削", operation_id="startScrape")
async def start_scrape(body: StartScrapeBody | None = None):
    """使用当前配置运行刮削流程，支持选择续刮上次剩余任务"""
    try:
        errors = manager.load()
        if errors:
            raise HTTPException(status_code=500, detail=f"Configuration errors: {', '.join(errors)}")
        Flags.stop_other = False
        if body and body.use_remain:
            remains = load_remain_list()
            if not remains:
                raise HTTPException(status_code=400, detail="没有可续刮的剩余任务列表。")
            server_signal.show_log_text(f"🍯 继续刮削未完成任务，共 {len(remains)} 个文件")
            start_new_scrape(FileMode.Default, remains)
            return {"message": f"Resumed scraping {len(remains)} remaining files."}
        start_new_scrape(FileMode.Default)
        return {"message": "Scraping started."}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/scrape/stop", summary="停止刮削", operation_id="stopScrape")
async def stop_scrape():
    """取消正在运行的异步刮削任务并持久化已成功列表"""
    try:
        Flags.stop_other = True
        Flags.rest_time_convert_ = Flags.rest_time_convert
        Flags.rest_time_convert = 0
        server_signal.show_scrape_info("⛔️ 正在停止刮削任务...")
        server_signal.show_log_text("⛔️ 用户手动请求停止刮削任务...")
        executor.submit(save_success_list())
        executor.cancel_async()
        server_signal.reset_buttons_status.emit()
        return {"message": "已发送停止信号并保存成功列表。"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


class ScrapeStatusResponse(BaseModel):
    running: bool
    remain_count: int
    success_count: int
    failed_count: int


@router.get("/scrape/status", summary="获取刮削运行状态", operation_id="getScrapeStatus")
async def get_scrape_status() -> ScrapeStatusResponse:
    get_success_list()
    remains = load_remain_list()
    return ScrapeStatusResponse(
        running=server_signal.is_scraping,
        remain_count=len(remains),
        success_count=len(Flags.success_list),
        failed_count=len(Flags.failed_list),
    )


@router.get("/scrape/snapshot", summary="获取实时工作台与日志回放快照", operation_id="getScrapeSnapshot")
async def get_scrape_snapshot():
    """供前端刷新或新设备接入时立即回放当前运行态、队列与近期日志。"""
    return server_signal.get_snapshot()


class ScrapeFileBody(BaseModel):
    path: str
    url: str = ""
    number: str = ""


@router.post("/scrape/single", summary="单文件刮削 / 单条重刮（支持本地与 WebDAV）", operation_id="scrapeSingleFile")
async def scrape_single(body: ScrapeFileBody):
    raw_path = body.path.strip()
    target_path: Path
    if is_webdav_uri(raw_path):
        uri = normalize_webdav_uri(raw_path)
        try:
            async with webdav_registry.create_client(uri.profile_id) as client:
                st = await client.stat(uri.remote_path)
                if st is None or st.is_dir:
                    raise HTTPException(status_code=404, detail=f"WebDAV 远程文件不存在: {uri}")
        except HTTPException:
            raise
        except (KeyError, ValueError, WebDavError) as e:
            raise HTTPException(status_code=400, detail=str(e))
        target_path = uri  # type: ignore[assignment]
    else:
        p = Path(raw_path)
        check_path_access(p, *get_allowed_media_dirs())
        if not p.is_file():
            raise HTTPException(status_code=404, detail=f"文件不存在: {body.path}")
        target_path = p

    url_str = body.url.strip()
    number_str = body.number.strip()

    try:
        Flags.stop_other = False
        if url_str:
            website, _ = deal_url(url_str)
            if not website:
                raise HTTPException(status_code=400, detail="不支持的目标网站 URL。")
            if number_str:
                Flags.again_dic[target_path] = (number_str, url_str, website)
                again_search()
            else:
                Flags.single_file_path = target_path
                Flags.appoint_url = url_str
                Flags.website_name = website
                start_new_scrape(FileMode.Single)
        elif number_str:
            Flags.again_dic[target_path] = (number_str, "", "")
            again_search()
        else:
            # 未手动指定番号和 URL 时，按文件名自动提取番号进行单文件刮削
            Flags.single_file_path = target_path
            Flags.appoint_url = ""
            Flags.website_name = ""
            start_new_scrape(FileMode.Single)
        return {"message": "Single file scraping started."}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ==================== Batch 1: 成功列表 & 失败列表管理 ====================


class SuccessListResponse(BaseModel):
    items: list[str]
    total: int


class UpdateSuccessListBody(BaseModel):
    items: list[str]


@router.get("/lists/success", summary="获取成功刮削历史列表", operation_id="getSuccessList")
async def api_get_success_list() -> SuccessListResponse:
    get_success_list()
    items = sorted(str(p) for p in Flags.success_list)
    return SuccessListResponse(items=items, total=len(items))


@router.put("/lists/success", summary="保存成功刮削历史列表", operation_id="updateSuccessList")
async def api_update_success_list(body: UpdateSuccessListBody) -> SuccessListResponse:
    cleaned = [line.strip() for line in body.items if line.strip()]
    success_file = resources.u("success.txt")
    success_file.parent.mkdir(parents=True, exist_ok=True)
    success_file.write_text("\n".join(cleaned), encoding="utf-8", errors="ignore")
    get_success_list()
    items = sorted(str(p) for p in Flags.success_list)
    return SuccessListResponse(items=items, total=len(items))


@router.delete("/lists/success", summary="清空成功刮削历史列表", operation_id="clearSuccessList")
async def api_clear_success_list():
    Flags.success_list.clear()
    await save_success_list()
    return {"message": "已清空成功刮削历史列表。"}


class FailedListItem(BaseModel):
    path: str
    reason: str


class FailedListResponse(BaseModel):
    items: list[FailedListItem]
    total: int


@router.get("/lists/failed", summary="获取失败文件列表", operation_id="getFailedList")
async def api_get_failed_list() -> FailedListResponse:
    items = [FailedListItem(path=str(path), reason=str(reason)) for path, reason in Flags.failed_list]
    return FailedListResponse(items=items, total=len(items))


@router.post("/lists/failed/retry", summary="一键重新刮削失败列表", operation_id="retryFailedList")
async def api_retry_failed_list():
    if not Flags.failed_list:
        raise HTTPException(status_code=400, detail="当前没有失败文件可重刮。")
    movie_list = [item[0] for item in Flags.failed_list]
    Flags.stop_other = False
    start_new_scrape(FileMode.Default, movie_list=movie_list)
    return {"message": f"已启动失败列表重刮，共 {len(movie_list)} 个文件。"}


# ==================== Batch 1: NFO 在线读取与编辑 ====================


class NfoData(BaseModel):
    nfo_path: str
    number: str = ""
    title: str = ""
    originaltitle: str = ""
    actor: str = ""
    year: str = ""
    release: str = ""
    runtime: str = ""
    studio: str = ""
    series: str = ""
    tag: str = ""
    outline: str = ""
    originalplot: str = ""


def _resolve_nfo_path(raw_path: str) -> Path:
    p = Path(raw_path)
    if p.suffix.lower() != ".nfo":
        candidate = p.with_suffix(".nfo")
        if candidate.is_file():
            p = candidate
        elif p.is_dir():
            nfos = sorted(p.glob("*.nfo"))
            if nfos:
                p = nfos[0]
        else:
            p = candidate
    check_path_access(p, *get_allowed_media_dirs())
    return p


def _parse_nfo_xml_bytes(xml_bytes: bytes, nfo_path_str: str) -> NfoData:
    parser = etree.XMLParser(recover=True, remove_blank_text=True)
    root = etree.fromstring(xml_bytes, parser=parser)
    if root is None:
        raise ValueError("NFO 文件内容为空")

    def get_text(tag: str) -> str:
        el = root.find(tag)
        return (el.text or "").strip() if el is not None else ""

    actors = [
        (a.findtext("name") or "").strip()
        for a in root.findall("actor")
        if (a.findtext("name") or "").strip()
    ]
    tags = [(t.text or "").strip() for t in root.findall("tag") if (t.text or "").strip()]
    if not tags:
        tags = [(g.text or "").strip() for g in root.findall("genre") if (g.text or "").strip()]

    actor_set_names = set(actors)
    series_val = get_text("series")
    if not series_val:
        for set_el in root.findall("set"):
            sname = (set_el.findtext("name") or set_el.text or "").strip()
            if sname and sname not in actor_set_names:
                series_val = sname
                break

    return NfoData(
        nfo_path=nfo_path_str,
        number=get_text("num") or get_text("id"),
        title=get_text("title"),
        originaltitle=get_text("originaltitle"),
        actor=",".join(actors),
        year=get_text("year"),
        release=get_text("release") or get_text("releasedate") or get_text("premiered"),
        runtime=get_text("runtime"),
        studio=get_text("studio") or get_text("maker"),
        series=series_val,
        tag=",".join(tags),
        outline=get_text("outline") or get_text("plot"),
        originalplot=get_text("originalplot"),
    )


def _update_nfo_xml_bytes(existing_xml: bytes, body: NfoData) -> bytes:
    parser = etree.XMLParser(recover=True, remove_blank_text=True)
    root = etree.fromstring(existing_xml, parser=parser) if existing_xml.strip() else None
    if root is None:
        root = etree.Element("movie")
    tree = etree.ElementTree(root)

    def set_text(tag: str, value: str):
        el = root.find(tag)
        if el is None:
            el = etree.SubElement(root, tag)
        el.text = value

    set_text("title", body.title)
    set_text("originaltitle", body.originaltitle)
    set_text("num", body.number)
    set_text("year", body.year)
    set_text("release", body.release)
    set_text("releasedate", body.release)
    set_text("premiered", body.release)
    set_text("runtime", body.runtime)
    set_text("studio", body.studio)
    set_text("outline", body.outline)
    set_text("plot", body.outline)
    if body.originalplot:
        set_text("originalplot", body.originalplot)
    if body.series:
        set_text("series", body.series)
        actor_names_set = {a.strip() for a in re.split(r"[,，/]", body.actor) if a.strip()}
        old_sets = list(root.findall("set"))
        kept_actor_sets: list[str] = []
        for s_el in old_sets:
            sname = (s_el.findtext("name") or s_el.text or "").strip()
            if sname and sname in actor_names_set and sname != body.series:
                kept_actor_sets.append(sname)
            root.remove(s_el)
        # 系列 <set> 置于首位，确保 Emby 优先识别为系列合集
        series_set_el = etree.SubElement(root, "set")
        series_name_el = etree.SubElement(series_set_el, "name")
        series_name_el.text = body.series
        for aname in kept_actor_sets:
            a_set_el = etree.SubElement(root, "set")
            a_name_el = etree.SubElement(a_set_el, "name")
            a_name_el.text = aname

    for old_actor in list(root.findall("actor")):
        root.remove(old_actor)
    for name in [a.strip() for a in re.split(r"[,，/]", body.actor) if a.strip()]:
        actor_el = etree.SubElement(root, "actor")
        name_el = etree.SubElement(actor_el, "name")
        name_el.text = name

    for old_tag in list(root.findall("tag")):
        root.remove(old_tag)
    for old_genre in list(root.findall("genre")):
        root.remove(old_genre)
    for t in [x.strip() for x in re.split(r"[,，]", body.tag) if x.strip()]:
        tag_el = etree.SubElement(root, "tag")
        tag_el.text = t
        genre_el = etree.SubElement(root, "genre")
        genre_el.text = t

    return etree.tostring(tree, pretty_print=True, xml_declaration=True, encoding="utf-8")


@router.get("/nfo", summary="读取 NFO 元数据（支持本地与 WebDAV）", operation_id="readNfo")
async def read_nfo(path: Annotated[str, Query(description="视频文件路径或 .nfo 文件路径（本地或 webdav://）")]) -> NfoData:
    if is_webdav_uri(path):
        try:
            uri = normalize_webdav_uri(path)
            profile_id, rpath = parse_webdav_uri(uri)
            async with webdav_registry.create_client(profile_id) as client:
                nfo_rpath = rpath if rpath.suffix.lower() == ".nfo" else rpath.with_suffix(".nfo")
                st = await client.stat(nfo_rpath)
                if st is None or st.is_dir:
                    # 若传入的是目录，查找其中首个 .nfo
                    dir_st = await client.stat(rpath)
                    if dir_st is not None and dir_st.is_dir:
                        entries = await client.list_dir(rpath)
                        nfos = [e for e in entries if not e.is_dir and e.name.lower().endswith(".nfo")]
                        if nfos:
                            nfo_rpath = nfos[0].path
                        else:
                            raise HTTPException(status_code=404, detail=f"远程目录中未找到 NFO 文件: {rpath}")
                    else:
                        raise HTTPException(status_code=404, detail=f"未找到对应的远程 NFO 文件: {nfo_rpath.name}")
                xml_bytes = await client.read_bytes(nfo_rpath)
            return _parse_nfo_xml_bytes(xml_bytes, str(format_webdav_uri(profile_id, nfo_rpath)))
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"读取远程 NFO 失败: {e}")

    nfo_path = _resolve_nfo_path(path)
    if not nfo_path.is_file():
        raise HTTPException(status_code=404, detail=f"未找到对应的 NFO 文件: {nfo_path.name}")
    try:
        return _parse_nfo_xml_bytes(nfo_path.read_bytes(), nfo_path.as_posix())
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"解析 NFO 失败: {e}")


@router.put("/nfo", summary="保存 NFO 元数据（支持本地与 WebDAV）", operation_id="saveNfo")
async def save_nfo(body: NfoData) -> NfoData:
    if is_webdav_uri(body.nfo_path):
        try:
            uri = normalize_webdav_uri(body.nfo_path)
            profile_id, rpath = parse_webdav_uri(uri)
            nfo_rpath = rpath if rpath.suffix.lower() == ".nfo" else rpath.with_suffix(".nfo")
            async with webdav_registry.create_client(profile_id) as client:
                try:
                    existing = await client.read_bytes(nfo_rpath)
                except WebDavError:
                    existing = b"<movie/>"
                xml_bytes = _update_nfo_xml_bytes(existing, body)
                await client.write_bytes(nfo_rpath, xml_bytes, ensure_parent=True)
            server_signal.show_log_text(f"💾 已保存远程 WebDAV NFO 修改: {nfo_rpath.name}")
            return body
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"保存远程 NFO 失败: {e}")

    nfo_path = _resolve_nfo_path(body.nfo_path)
    if not nfo_path.is_file():
        raise HTTPException(status_code=404, detail=f"NFO 文件不存在: {body.nfo_path}")
    try:
        xml_bytes = _update_nfo_xml_bytes(nfo_path.read_bytes(), body)
        nfo_path.write_bytes(xml_bytes)
        server_signal.show_log_text(f"💾 已保存 NFO 修改: {nfo_path.name}")
        return body
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"保存 NFO 失败: {e}")


# ==================== Batch 1: Cookie & Token 真实有效性检测 ====================


class CookieCheckItem(BaseModel):
    service: Literal["javdb", "javbus", "theporndb"]
    configured: bool
    ok: bool
    message: str


class CookieCheckResponse(BaseModel):
    results: list[CookieCheckItem]


def _parse_cookie_str(raw: str) -> dict[str, str]:
    cookies: dict[str, str] = {}
    for pair in raw.split(";"):
        if "=" in pair:
            k, v = pair.split("=", 1)
            if k.strip():
                cookies[k.strip()] = v.strip()
    return cookies


@router.post("/cookies", summary="Cookie / Token 有效性真实检测", operation_id="checkCookies")
async def check_cookies() -> CookieCheckResponse:
    """并发检测 JavDB Cookie、JavBus Cookie 与 ThePornDB API Token 的真实有效性"""
    from mdcx.vpn import get_effective_proxy

    proxy = get_effective_proxy()
    web_client = AsyncWebClient(
        proxy=proxy,
        retry=1,
        timeout=min(manager.config.timeout, 12),
        loop=asyncio.get_running_loop(),
    )

    async def check_javdb() -> CookieCheckItem:
        raw = (manager.config.javdb or "").strip()
        if not raw:
            return CookieCheckItem(service="javdb", configured=False, ok=False, message="未配置 JavDB Cookie")
        base = (manager.config.get_site_url(Website.JAVDB) or "https://javdb.com").rstrip("/")
        url = f"{base}/users/profile"
        html, err = await web_client.get_text(url, cookies=_parse_cookie_str(raw))
        if html is None:
            return CookieCheckItem(service="javdb", configured=True, ok=False, message=f"连接失败：{err}")
        if "sign_in" in html or "登入" in html and "帳號設置" not in html and "账号设置" not in html:
            return CookieCheckItem(service="javdb", configured=True, ok=False, message="Cookie 已失效或未登录")
        return CookieCheckItem(service="javdb", configured=True, ok=True, message="Cookie 有效，连接正常")

    async def check_javbus() -> CookieCheckItem:
        raw = (manager.config.javbus or "").strip()
        if not raw:
            return CookieCheckItem(service="javbus", configured=False, ok=False, message="未配置 JavBus Cookie")
        base = (manager.config.get_site_url(Website.JAVBUS) or "https://www.javbus.com").rstrip("/")
        html, err = await web_client.get_text(base, cookies=_parse_cookie_str(raw))
        if html is None:
            return CookieCheckItem(service="javbus", configured=True, ok=False, message=f"连接失败：{err}")
        if "age_verified" in html or "您是否已經年滿18歲" in html:
            return CookieCheckItem(service="javbus", configured=True, ok=False, message="未通过年龄验证或 Cookie 失效")
        return CookieCheckItem(service="javbus", configured=True, ok=True, message="Cookie 有效，连接正常")

    async def check_theporndb() -> CookieCheckItem:
        token = (manager.config.theporndb_api_token or "").strip()
        if not token:
            return CookieCheckItem(
                service="theporndb", configured=False, ok=False, message="未填写 API Token（欧美刮削需要）"
            )
        headers = {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        resp, err = await web_client.request(
            "GET", "https://api.theporndb.net/scenes/hash/8679fcbdd29fa735", headers=headers
        )
        if resp is None:
            return CookieCheckItem(service="theporndb", configured=True, ok=False, message=f"连接失败：{err}")
        if resp.status_code == 401:
            return CookieCheckItem(service="theporndb", configured=True, ok=False, message="API Token 无效 (401)")
        if resp.status_code == 200:
            return CookieCheckItem(service="theporndb", configured=True, ok=True, message="API Token 有效，连接正常")
        return CookieCheckItem(
            service="theporndb", configured=True, ok=False, message=f"HTTP {resp.status_code} 异常"
        )

    try:
        results = await asyncio.gather(check_javdb(), check_javbus(), check_theporndb())
        for item in results:
            icon = "✅" if item.ok else "❌"
            server_signal.show_log_text(f"{icon} [{item.service.upper()}] {item.message}")
        return CookieCheckResponse(results=list(results))
    finally:
        await web_client.curl_session.close()


# ==================== Batch 2: 工具箱与媒体库批量维护 ====================


class CreateSoftlinksBody(BaseModel):
    source_dir: str = Field(description="待软链接的源目录")
    dest_dir: str = Field(description="创建软链接的目标目录")
    copy_files: bool = Field(default=False, description="是否复制 nfo, 图片, 字幕等文件")


@router.post("/symlink", summary="创建软链接", operation_id="createSymlink")
async def create_symlink(body: CreateSoftlinksBody):
    check_path_access(body.source_dir, *get_allowed_media_dirs())
    check_path_access(body.dest_dir, *get_allowed_media_dirs())
    try:
        executor.submit(newtdisk_creat_symlink(body.copy_files, Path(body.source_dir), Path(body.dest_dir)))
        return {"message": "软链接创建任务已启动，请查看实时日志。"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/subtitles", summary="检查并添加字幕", operation_id="addSubtitles")
async def add_subtitles():
    """检查媒体库字幕情况并自动添加 (依据本地字幕包)"""
    try:
        executor.submit(add_sub_for_all_video())
        return {"message": "字幕检查与添加任务已启动，请查看实时日志。"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


class MissingNumberBody(BaseModel):
    actors_name: str | None = Field(default=None, description="可选：覆写待查演员名单（逗号分隔）")
    local_library: list[str] | None = Field(default=None, description="可选：覆写本地媒体库目录列表")


@router.post("/missing", summary="查询演员缺失番号", operation_id="findMissingNumbers")
async def find_missing_numbers(body: MissingNumberBody | None = None):
    """扫描本地库并对比指定演员全部作品，在实时日志输出缺失番号清单"""
    try:
        changed = False
        if body and body.actors_name is not None:
            manager.config.actors_name = body.actors_name.strip()
            changed = True
        if body and body.local_library is not None:
            manager.config.local_library = body.local_library
            changed = True
        if changed:
            manager.save()
        executor.submit(check_missing_number(True))
        return {"message": "缺失番号查询任务已启动，请前往实时日志查看进度与结果。"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/clean", summary="目录垃圾文件检查与清理", operation_id="cleanFiles")
async def clean_files():
    """按当前清理规则检查并清理待刮削目录中的冗余/垃圾文件"""
    try:
        executor.submit(check_and_clean_files())
        return {"message": "目录检查与清理任务已启动，请查看实时日志。"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


class MoveVideosBody(BaseModel):
    source_dir: str | None = Field(default=None, description="待提取视频目录，为空则使用配置的待刮削目录")
    target_dir: str | None = Field(default=None, description="输出目录，为空则创建于源目录下 movies_moved")


async def _move_videos_task(source_dir: Path, target_dir: Path):
    media_exts = {e.lower() for e in manager.config.media_type}
    sub_exts = {e.lower() for e in manager.config.sub_type}
    allowed_exts = media_exts | sub_exts
    target_dir.mkdir(parents=True, exist_ok=True)
    moved = 0
    server_signal.show_log_text(f"📦 开始提取移动视频与字幕：{source_dir} -> {target_dir}")
    for root, _, files in os.walk(source_dir):
        root_path = Path(root)
        if root_path.resolve() == target_dir.resolve() or target_dir.resolve() in root_path.resolve().parents:
            continue
        for fname in files:
            src = root_path / fname
            if src.suffix.lower() not in allowed_exts:
                continue
            dst = target_dir / fname
            if dst.exists():
                stem, suf = src.stem, src.suffix
                idx = 1
                while (target_dir / f"{stem}_{idx}{suf}").exists():
                    idx += 1
                dst = target_dir / f"{stem}_{idx}{suf}"
            try:
                shutil.move(str(src), str(dst))
                moved += 1
                server_signal.show_log_text(f"  ➜ 已移动: {src.name}")
            except Exception as e:
                server_signal.show_log_text(f"  ❌ 移动失败 {src}: {e}")
    server_signal.show_log_text(f"✅ 视频与字幕移动完成，共移动 {moved} 个文件。")


@router.post("/move-videos", summary="提取移动子目录视频与字幕", operation_id="moveVideos")
async def move_videos(body: MoveVideosBody | None = None):
    src = Path(body.source_dir) if (body and body.source_dir) else get_movie_path_setting().movie_path
    dst = Path(body.target_dir) if (body and body.target_dir) else (src / "movies_moved")
    check_path_access(src, *get_allowed_media_dirs())
    check_path_access(dst, *get_allowed_media_dirs())
    if not src.is_dir():
        raise HTTPException(status_code=404, detail=f"源目录不存在: {src}")
    executor.submit(_move_videos_task(src, dst))
    return {"message": f"视频与字幕移动任务已启动 ({src.as_posix()} -> {dst.as_posix()})。"}


class MediaAssetsBody(BaseModel):
    kind: Literal["extras", "extrafanart_copy", "theme_videos"]
    action: Literal["add", "del"]


@router.post("/media-assets", summary="剧照/剧照副本/主题视频批量维护", operation_id="maintainMediaAssets")
async def maintain_media_assets(body: MediaAssetsBody):
    try:
        if body.kind == "extras":
            executor.submit(add_del_extras(body.action))
        elif body.kind == "extrafanart_copy":
            executor.submit(add_del_extrafanart_copy(body.action))
        elif body.kind == "theme_videos":
            executor.submit(add_del_theme_videos(body.action))
        verb = "创建" if body.action == "add" else "删除"
        return {"message": f"已启动批量{verb} {body.kind} 任务，请查看实时日志。"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ==================== Batch 2: Emby / Jellyfin / Kodi 演员工具全集 ====================


class EmbyConnectionBody(BaseModel):
    server_type: Literal["emby", "jellyfin"] | None = Field(default=None, description="服务器类型（留空读当前配置）")
    emby_url: str | None = Field(default=None, description="服务器地址（留空读当前配置）")
    api_key: str | None = Field(default=None, description="API Key（留空读当前配置）")
    user_id: str | None = Field(default=None, description="User ID（选填）")


@router.post("/emby/test", summary="测试 Emby / Jellyfin 连通性", operation_id="testEmbyConnection")
async def api_test_emby_connection(body: EmbyConnectionBody | None = None):
    """直连测试 Emby / Jellyfin 地址与 API Key，并返回服务器版本及缺失头像统计"""
    payload = body or EmbyConnectionBody()
    return await test_emby_connection(
        server_type=payload.server_type,
        emby_url=payload.emby_url,
        api_key=payload.api_key,
        user_id=payload.user_id,
    )


@router.post("/emby/refresh", summary="通知 Emby / Jellyfin 刷新媒体库", operation_id="refreshEmbyLibrary")
async def api_refresh_emby_library(body: EmbyConnectionBody | None = None):
    """直连通知 Emby / Jellyfin 后台扫描新入库影片，便于随后补全新增演员头像"""
    payload = body or EmbyConnectionBody()
    ok, message = await refresh_emby_library(
        server_type=payload.server_type,
        emby_url=payload.emby_url,
        api_key=payload.api_key,
    )
    if not ok:
        raise HTTPException(status_code=400, detail=message)
    server_signal.show_log_text(f"🔄 {message}")
    return {"ok": True, "message": message}


@router.get("/actors", summary="查看媒体服务器演员名单", operation_id="getActors")
async def get_actors(mode: Annotated[int, Query(ge=0, le=2, description="0=全部 1=缺资料 2=缺头像")] = 0):
    """查看 emby/jellyfin 中符合条件的演员名单（结果输出至实时日志）"""
    # show_emby_actor_list 内部 mode+1: 1=全部, 7=没有信息, 9=没有头像
    mode_map = {0: 0, 1: 6, 2: 8}
    try:
        executor.submit(show_emby_actor_list(mode_map.get(mode, 0)))
        return {"message": "查询演员名单任务已启动，请前往实时日志查看结果。"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/actors/complete", summary="一键补全演员信息与头像", operation_id="completeActors")
async def complete_actors():
    """按顺序补全 emby/jellyfin 演员资料与头像（避免重复执行）"""
    async def _run_both():
        await update_emby_actor_info(auto_photo=False)
        await update_emby_actor_photo()

    try:
        executor.submit(_run_both())
        return {"message": "演员资料与头像补全任务已启动，请查看实时日志。"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/actors/info", summary="仅补全演员资料信息", operation_id="completeActorInfo")
async def complete_actor_info():
    try:
        executor.submit(update_emby_actor_info(auto_photo=False))
        return {"message": "补全演员资料任务已启动，请查看实时日志。"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/actors/photo", summary="仅补全演员头像", operation_id="completeActorPhoto")
async def complete_actor_photo():
    try:
        executor.submit(update_emby_actor_photo())
        return {"message": "补全演员头像任务已启动，请查看实时日志。"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


class KodiActorsBody(BaseModel):
    add: bool = Field(default=True, description="True=创建 Kodi .actors 头像文件夹, False=清理删除")


@router.post("/actors/kodi", summary="创建或清理 Kodi 演员头像", operation_id="kodiActors")
async def kodi_actors(body: KodiActorsBody):
    try:
        executor.submit(creat_kodi_actors(body.add))
        verb = "生成" if body.add else "清理"
        return {"message": f"已启动 Kodi 演员头像{verb}任务，请查看实时日志。"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ==================== 站点自定义网址 ====================


class SetSiteUrlBody(BaseModel):
    site: Website
    url: HttpUrl | Literal[""]


@router.post("/sites", summary="设置网站自定义网址", operation_id="setSiteUrl")
async def set_site_url(body: SetSiteUrlBody):
    """指定网站自定义网址设置（传空字符串可清除）"""
    try:
        cfg = manager.config.site_configs.setdefault(body.site, SiteConfig())
        cfg.custom_url = body.url if body.url else None
        manager.save()
        return {"message": "Site URL updated."}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/sites", summary="获取网站自定义网址", operation_id="getSiteUrls")
async def get_site_urls() -> dict[Website, HttpUrl]:
    """获取网站自定义网址设置."""
    try:
        return {s: c.custom_url for s, c in manager.config.site_configs.items() if c.custom_url is not None}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
