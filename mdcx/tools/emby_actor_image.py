import asyncio
import base64
import json
import os
import re
import time
import traceback
import urllib.parse
from datetime import datetime
from pathlib import Path
from typing import Any, Literal

import aiofiles
import aiofiles.os
import httpx
from parsel import Selector

from ..base.web import download_file_with_filepath
from ..config.enums import EmbyAction
from ..config.manager import manager
from ..config.resources import resources
from ..image import cut_pic, fix_pic_async
from ..signals import signal
from ..utils import get_used_time
from ..utils.file import copy_file_async

_CJK_RE = re.compile(r"[\u3040-\u30ff\u3400-\u9fff]")
_PAREN_SUFFIX_RE = re.compile(r"[（(][^）)]*[）)]\s*$")
_GITHUB_REPO_RE = re.compile(r"https?://(?:www\.)?github\.com/([^/]+)/([^/#?]+)")


def _has_cjk(text: str) -> bool:
    return bool(_CJK_RE.search(text or ""))


def _normalize_graphis_name(name: str) -> str:
    cleaned = _PAREN_SUFFIX_RE.sub("", (name or "").strip())
    return re.sub(r"\s+", "", cleaned)


def _parse_github_repo(url: str) -> tuple[str, str] | None:
    m = _GITHUB_REPO_RE.match(url.strip().rstrip("/"))
    if not m:
        return None
    owner = m.group(1)
    repo = m.group(2)
    if repo.endswith(".git"):
        repo = repo[:-4]
    return owner, repo


def _build_emby_base_prefix(server_type: str, emby_url: str) -> tuple[str, str, str]:
    base = str(emby_url).strip().rstrip("/")
    if server_type == "emby":
        return base, "/emby", "Emby"
    return base, "", "Jellyfin"


def _extract_emby_actor_list_url(
    server_type: str,
    emby_url: str,
    api_key: str,
    user_id: str = "",
) -> tuple[str, str]:
    base, prefix, server_name = _build_emby_base_prefix(server_type, emby_url)
    # 仅拉取 Actor（演员），过滤导演/编剧等非演职人员，避免大量无头像误报刷屏
    url = f"{base}{prefix}/Persons?api_key={urllib.parse.quote(api_key, safe='')}&PersonTypes=Actor"
    if user_id:
        url += f"&userid={urllib.parse.quote(user_id, safe='')}"
    return url, server_name


async def test_emby_connection(
    server_type: str | None = None,
    emby_url: str | None = None,
    api_key: str | None = None,
    user_id: str | None = None,
) -> dict[str, Any]:
    """测试 Emby / Jellyfin 连通性并返回服务版本、演员总数与缺失头像统计（直连不走代理）。"""
    eff_type = (server_type or manager.config.server_type or "emby").lower()
    eff_url = str(emby_url if emby_url is not None else manager.config.emby_url).strip().rstrip("/")
    eff_key = (api_key if api_key is not None else manager.config.api_key).strip()
    eff_uid = (user_id if user_id is not None else manager.config.user_id).strip()
    _, prefix, server_label = _build_emby_base_prefix(eff_type, eff_url)

    if not eff_url:
        return {"ok": False, "message": f"请先填写 {server_label} 服务器地址"}
    if not eff_key:
        return {"ok": False, "message": f"请先填写 {server_label} API Key"}

    info_url = f"{eff_url}{prefix}/System/Info?api_key={urllib.parse.quote(eff_key, safe='')}"
    persons_url, _ = _extract_emby_actor_list_url(eff_type, eff_url, eff_key, eff_uid)
    server_name = server_label
    version = ""

    async with httpx.AsyncClient(verify=False, trust_env=False, timeout=10.0) as client:
        info_err = ""
        try:
            info_resp = await client.get(info_url)
            if info_resp.status_code < 400:
                info_json = info_resp.json()
                server_name = info_json.get("ServerName") or server_label
                version = info_json.get("Version") or ""
            else:
                info_err = f"HTTP {info_resp.status_code}"
        except Exception as e:
            info_err = str(e)

        try:
            persons_resp = await client.get(persons_url)
        except Exception as e:
            return {
                "ok": False,
                "server_name": server_name,
                "version": version,
                "total_actors": 0,
                "missing_photo_actors": 0,
                "message": f"{server_label} 连接失败：{e}",
            }

        if persons_resp.status_code >= 400:
            err_detail = f"HTTP {persons_resp.status_code}"
            if persons_resp.status_code in (401, 403):
                err_detail += "（API Key 无效或权限不足）"
            elif info_err:
                err_detail += f" / {info_err}"
            return {
                "ok": False,
                "server_name": server_name,
                "version": version,
                "total_actors": 0,
                "missing_photo_actors": 0,
                "message": f"{server_label} 连接失败：{err_detail}",
            }

        try:
            data = persons_resp.json()
            items = data.get("Items", []) if isinstance(data, dict) else []
        except Exception as e:
            return {
                "ok": False,
                "server_name": server_name,
                "version": version,
                "total_actors": 0,
                "missing_photo_actors": 0,
                "message": f"{server_label} 响应解析失败：{e}",
            }

    total_actors = len(items)
    missing_photo_actors = sum(1 for item in items if not item.get("ImageTags"))
    ver_str = f" v{version}" if version else ""
    return {
        "ok": True,
        "server_name": server_name,
        "version": version,
        "total_actors": total_actors,
        "missing_photo_actors": missing_photo_actors,
        "message": (
            f"连接成功：{server_name}{ver_str} · 共 {total_actors} 位演员，"
            f"其中 {missing_photo_actors} 位缺失头像"
        ),
    }


async def refresh_emby_library(
    server_type: str | None = None,
    emby_url: str | None = None,
    api_key: str | None = None,
) -> tuple[bool, str]:
    """通知 Emby / Jellyfin 立即扫描刷新媒体库（直连不走代理）。"""
    eff_type = (server_type or manager.config.server_type or "emby").lower()
    eff_url = str(emby_url if emby_url is not None else manager.config.emby_url).strip().rstrip("/")
    eff_key = (api_key if api_key is not None else manager.config.api_key).strip()
    _, prefix, server_label = _build_emby_base_prefix(eff_type, eff_url)

    if not eff_url or not eff_key:
        return False, f"{server_label} 地址或 API Key 未填写"

    refresh_url = f"{eff_url}{prefix}/Library/Refresh?api_key={urllib.parse.quote(eff_key, safe='')}"
    try:
        async with httpx.AsyncClient(verify=False, trust_env=False, timeout=10.0) as client:
            resp = await client.post(refresh_url)
        if resp.status_code >= 400:
            return False, f"通知 {server_label} 刷新媒体库失败：HTTP {resp.status_code}"
    except Exception as e:
        return False, f"通知 {server_label} 刷新媒体库失败：{e}"
    return True, f"已通知 {server_label} 开始后台扫描刷新媒体库"


async def update_emby_actor_photo(*, emit_button_status: bool = True) -> None:
    if emit_button_status:
        signal.change_buttons_status.emit()
    try:
        server_type = manager.config.server_type
        if "emby" == server_type:
            signal.show_log_text("👩🏻 开始补全 Emby 演员头像...")
        else:
            signal.show_log_text("👩🏻 开始补全 Jellyfin 演员头像...")
        actor_list = await _get_emby_actor_list()
        if not actor_list:
            return
        gfriends_actor_data = await _get_gfriends_actor_data()
        if gfriends_actor_data is not False and gfriends_actor_data is not None:
            await _update_emby_actor_photo_execute(actor_list, gfriends_actor_data)
    finally:
        if emit_button_status:
            signal.reset_buttons_status.emit()


async def _get_emby_actor_list() -> list[dict]:
    server_type = manager.config.server_type
    emby_url = str(manager.config.emby_url).rstrip("/")
    api_key = manager.config.api_key.strip()
    user_id = manager.config.user_id.strip()
    url, server_name = _extract_emby_actor_list_url(server_type, emby_url, api_key, user_id)

    signal.show_log_text(f"⏳ 连接 {server_name} 服务器...")

    if not api_key:
        signal.show_log_text(f"🔴 {server_name} API 密钥未填写！已跳过头像补全。")
        signal.show_log_text("================================================================================")
        return []

    response, error = await manager.computed.async_client.get_json(url, use_proxy=False)
    if response is None:
        signal.show_log_text(f"🔴 {server_name} 连接失败！请检查 {server_name} 地址 和 API 密钥是否正确填写！ {error}")
        return []

    actor_list = response.get("Items", []) if isinstance(response, dict) else []
    signal.show_log_text(f"✅ {server_name} 连接成功！共有 {len(actor_list)} 个演员！")
    if not actor_list:
        signal.show_log_text("================================================================================")
    return actor_list


async def _upload_actor_photo(url: str, pic_path: Path) -> tuple[bool, str]:
    try:
        if not await aiofiles.os.path.isfile(pic_path):
            return False, f"头像文件不存在: {pic_path}"
        async with aiofiles.open(pic_path, "rb") as f:
            content = await f.read()
        if not content:
            return False, f"头像文件为空: {pic_path}"
        b6_pic = base64.b64encode(content)  # 读取文件内容, 转换为base64编码
        suffix = pic_path.suffix.lower()
        header = {"Content-Type": "image/jpeg" if suffix in (".jpg", ".jpeg") else "image/png"}
        # Emby / Jellyfin 多部署于内网或直连地址，上传头像必须强制直连，避免被外网代理拦截
        r, err = await manager.computed.async_client.post_content(
            url=url, data=b6_pic, headers=header, use_proxy=False
        )
        return r is not None, err
    except Exception as e:
        signal.show_log_text(traceback.format_exc())
        return False, f"上传头像失败: {url} {pic_path} {str(e)}"


def _generate_server_url(actor_js: dict) -> tuple[str, str, str, str, str, str]:
    server_type = manager.config.server_type
    emby_url = str(manager.config.emby_url).rstrip("/")
    api_key = urllib.parse.quote(manager.config.api_key.strip(), safe="")
    actor_name = urllib.parse.quote(actor_js["Name"], safe="")
    actor_id = actor_js["Id"]
    server_id = actor_js.get("ServerId", "")

    if "emby" == server_type:
        actor_homepage = f"{emby_url}/web/index.html#!/item?id={actor_id}&serverId={server_id}"
        actor_person = f"{emby_url}/emby/Persons/{actor_name}?api_key={api_key}"
        pic_url = f"{emby_url}/emby/Items/{actor_id}/Images/Primary?api_key={api_key}"
        backdrop_url = f"{emby_url}/emby/Items/{actor_id}/Images/Backdrop?api_key={api_key}"
        backdrop_url_0 = f"{emby_url}/emby/Items/{actor_id}/Images/Backdrop/0?api_key={api_key}"
        update_url = f"{emby_url}/emby/Items/{actor_id}?api_key={api_key}"
    else:
        actor_homepage = f"{emby_url}/web/index.html#!/details?id={actor_id}&serverId={server_id}"
        actor_person = f"{emby_url}/Persons/{actor_name}?api_key={api_key}"
        pic_url = f"{emby_url}/Items/{actor_id}/Images/Primary?api_key={api_key}"
        backdrop_url = f"{emby_url}/Items/{actor_id}/Images/Backdrop?api_key={api_key}"
        backdrop_url_0 = f"{emby_url}/Items/{actor_id}/Images/Backdrop/0?api_key={api_key}"
        update_url = f"{emby_url}/Items/{actor_id}?api_key={api_key}"
    return actor_homepage, actor_person, pic_url, backdrop_url, backdrop_url_0, update_url


async def _fetch_gfriends_remote_timestamp(gfriends_github: str) -> float:
    """优先走 GitHub REST API 查询 Filetree.json 最新提交时间，失败时回退 HTML 正则，绝不因检测失败中断主流程。"""
    repo_info = _parse_github_repo(gfriends_github)
    if repo_info:
        owner, repo = repo_info
        api_url = f"https://api.github.com/repos/{owner}/{repo}/commits?path=Filetree.json&per_page=1"
        api_json, _ = await manager.computed.async_client.get_json(
            api_url,
            headers={"Accept": "application/vnd.github+json", "User-Agent": "MDCx"},
        )
        if isinstance(api_json, list) and api_json:
            try:
                iso_str = api_json[0]["commit"]["committer"]["date"]
                return datetime.fromisoformat(iso_str.replace("Z", "+00:00")).timestamp()
            except Exception:
                pass

    net_url = f"{gfriends_github}/commits/master/Filetree.json"
    response, _ = await manager.computed.async_client.get_text(net_url)
    if response:
        date_time = re.findall(r'committedDate":"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})', response)
        if date_time:
            try:
                lastest_time = time.strptime(date_time[0], "%Y-%m-%dT%H:%M:%S")
                return time.mktime(lastest_time) - time.timezone
            except Exception:
                pass
    return 0.0


async def _get_gfriends_actor_data() -> dict[str, str] | Literal[False] | None:
    emby_on = manager.config.emby_on
    gfriends_github = str(manager.config.gfriends_github).strip().rstrip("/")
    raw_url = gfriends_github.replace("github.com/", "raw.githubusercontent.com/").replace("://www.", "://").rstrip("/")

    if EmbyAction.ACTOR_PHOTO_NET in emby_on:
        update_data = False
        signal.show_log_text("⏳ 连接 Gfriends 网络头像库...")
        net_float = await _fetch_gfriends_remote_timestamp(gfriends_github)
        if net_float > 0:
            net_time = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(net_float))
            signal.show_log_text(f"✅ Gfriends 连接成功！最新数据更新时间: {net_time}")
        else:
            signal.show_log_text("⚠️ Gfriends 更新时间检测失败，将尝试直接拉取数据表或使用本地缓存...")

        # 读取本地缓存，并判断是否需要刷新
        gfriends_json_path = resources.u("gfriends.json")
        cached_data: dict[str, str] | None = None
        if (
            not await aiofiles.os.path.exists(gfriends_json_path)
            or await aiofiles.os.path.getmtime(gfriends_json_path) < 1657285200
        ):
            update_data = True
        else:
            try:
                async with aiofiles.open(gfriends_json_path, encoding="utf-8") as f:
                    content = await f.read()
                    loaded = json.loads(content)
                    if isinstance(loaded, dict) and loaded:
                        cached_data = loaded
            except Exception:
                signal.show_log_text("🔴 本地缓存数据读取失败！需重新缓存！")
                update_data = True
            else:
                if cached_data is None:
                    update_data = True
                else:
                    local_float = await aiofiles.os.path.getmtime(gfriends_json_path)
                    local_time = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(local_float))
                    if net_float > local_float:
                        signal.show_log_text(f"🍉 本地缓存数据需要更新！本地数据更新时间: {local_time}")
                        update_data = True
                    elif net_float == 0 and (time.time() - local_float) > 86400 * 7:
                        signal.show_log_text(f"🍉 本地缓存已超过 7 天，尝试刷新！本地数据更新时间: {local_time}")
                        update_data = True
                    else:
                        signal.show_log_text(f"✅ 本地缓存数据无需更新！本地数据更新时间: {local_time}")
                        return cached_data

        # 更新数据
        if update_data:
            signal.show_log_text("⏳ 开始缓存 Gfriends 最新数据表...")
            filetree_url = f"{raw_url}/master/Filetree.json"
            response, error = await manager.computed.async_client.get_content(filetree_url)
            if response is None:
                if cached_data:
                    signal.show_log_text(f"⚠️ Gfriends 数据表拉取失败({error})，已自动回退使用本地缓存！")
                    return cached_data
                signal.show_log_text(f"🔴 Gfriends 数据表获取失败！{error} 补全已停止！")
                return False
            try:
                raw_tree = json.loads(response.decode("utf-8"))
                content = raw_tree.get("Content")
                if not isinstance(content, dict):
                    raise ValueError("Filetree.json 缺少有效的 Content 字段")
            except Exception as e:
                if cached_data:
                    signal.show_log_text(f"⚠️ Gfriends 数据表解析失败({e})，已自动回退使用本地缓存！")
                    return cached_data
                signal.show_log_text(f"🔴 Gfriends 数据表解析失败: {e} 补全已停止！")
                return False

            new_gfriends_actor_data: dict[str, str] = {}
            for each_key in sorted(content.keys()):
                group = content.get(each_key)
                if not isinstance(group, dict):
                    continue
                for key, value in group.items():
                    if key not in new_gfriends_actor_data:
                        # https://raw.githubusercontent.com/gfriends/gfriends/master/Content/z-Derekhsu/%E5%A4%A2%E4%B9%83%E3%81%82%E3%81%84%E3%81%8B.jpg
                        new_gfriends_actor_data[key] = f"{raw_url}/master/Content/{each_key}/{value}"

            async with aiofiles.open(gfriends_json_path, "w", encoding="utf-8") as f:
                json_content = json.dumps(
                    new_gfriends_actor_data,
                    ensure_ascii=False,
                    sort_keys=True,
                    indent=4,
                    separators=(",", ": "),
                )
                await f.write(json_content)
            signal.show_log_text(f"✅ Gfriends 数据表已缓存！（共索引 {len(new_gfriends_actor_data)} 条头像记录）")
            return new_gfriends_actor_data
        return cached_data or {}
    else:
        return await asyncio.to_thread(_get_local_actor_photo)


def _extract_graphis_match(html: Selector, actor_name: str) -> str | None:
    """按卡片精确匹配 Graphis 模型，先精确匹配日文名，再容错匹配带 (DVD) 括号后缀或空格的条目。"""
    target_norm = _normalize_graphis_name(actor_name)
    fallback_src: str | None = None

    boxes = html.xpath("//div[@class='gp-model-box']")
    for box in boxes:
        img_src = (box.xpath(".//img/@src").get() or "").strip()
        if not img_src:
            continue
        names = [n.strip() for n in box.xpath(".//li[@class='name-jp']/span/text()").getall() if n.strip()]
        if actor_name in names:
            return _normalize_graphis_url(img_src)
        if fallback_src is None and any(_normalize_graphis_name(n) == target_norm for n in names):
            fallback_src = _normalize_graphis_url(img_src)

    if fallback_src:
        return fallback_src

    # 兼容旧页面结构回退
    srcs = html.xpath("//div[@class='gp-model-box']/ul/li/a/img/@src").getall()
    jp_names = [n.strip() for n in html.xpath("//li[@class='name-jp']/span/text()").getall()]
    if actor_name in jp_names:
        idx = jp_names.index(actor_name)
        if idx < len(srcs):
            return _normalize_graphis_url(srcs[idx])
    return None


def _normalize_graphis_url(src: str) -> str:
    src = src.strip()
    if src.startswith("//"):
        return "https:" + src
    if src.startswith("/"):
        return "https://graphis.ne.jp" + src
    return src


async def _get_graphis_pic(actor_name: str) -> tuple[Path | None, Path | None, str]:
    emby_on = manager.config.emby_on
    want_face = EmbyAction.GRAPHIS_FACE in emby_on
    want_backdrop = EmbyAction.GRAPHIS_BACKDROP in emby_on
    if not want_face and not want_backdrop:
        return None, None, ""

    # 生成图片路径和请求地址
    actor_folder = resources.u("actor/graphis")
    await aiofiles.os.makedirs(actor_folder, exist_ok=True)
    safe_name = re.sub(r'[\\/:*?"<>|]', "_", actor_name)
    pic_old = actor_folder / f"{safe_name}-org-old.jpg"
    fix_old = actor_folder / f"{safe_name}-fix-old.jpg"
    big_old = actor_folder / f"{safe_name}-big-old.jpg"
    pic_new = actor_folder / f"{safe_name}-org-new.jpg"
    fix_new = actor_folder / f"{safe_name}-fix-new.jpg"
    big_new = actor_folder / f"{safe_name}-big-new.jpg"

    encoded_name = urllib.parse.quote(actor_name)
    if EmbyAction.GRAPHIS_NEW in emby_on:
        target_pic = pic_new if want_face else None
        target_backdrop = big_new if want_backdrop else (fix_new if want_face else None)
        url = f"https://graphis.ne.jp/monthly/?K={encoded_name}"
    else:
        target_pic = pic_old if want_face else None
        target_backdrop = big_old if want_backdrop else (fix_old if want_face else None)
        url = f"https://graphis.ne.jp/monthly/?S=1&K={encoded_name}"

    # 查看本地缓存是否已经齐备
    logs = ""
    has_pic = bool(target_pic and await aiofiles.os.path.isfile(target_pic))
    has_backdrop = bool(target_backdrop and await aiofiles.os.path.isfile(target_backdrop))

    if want_face and want_backdrop and has_pic and has_backdrop:
        return target_pic, target_backdrop, "✅ 使用 graphis.ne.jp 缓存高清头像与背景！"
    if want_face and not want_backdrop and has_pic:
        if target_backdrop and not has_backdrop and target_pic:
            await fix_pic_async(target_pic, target_backdrop)
            has_backdrop = await aiofiles.os.path.isfile(target_backdrop)
        return target_pic, (target_backdrop if has_backdrop else None), "✅ 使用 graphis.ne.jp 缓存头像！"
    if not want_face and want_backdrop and has_backdrop:
        return None, target_backdrop, "✅ 使用 graphis.ne.jp 缓存高清背景！"

    # 请求 Graphis 页面
    res, error = await manager.computed.async_client.get_text(url)
    if res is None:
        logs += f"🔴 graphis.ne.jp 请求失败: {error} "
        return (target_pic if has_pic else None), (target_backdrop if has_backdrop else None), logs

    html = Selector(res)
    small_pic = _extract_graphis_match(html, actor_name)
    if not small_pic:
        return None, None, logs
    big_pic = small_pic.replace("/prof.jpg", "/model.jpg")

    result_pic: Path | None = target_pic if has_pic else None
    result_backdrop: Path | None = target_backdrop if has_backdrop else None

    # 下载头像（prof.jpg）
    if want_face and target_pic and not has_pic:
        if await download_file_with_filepath(small_pic, target_pic, actor_folder):
            if await aiofiles.os.path.isfile(target_pic):
                result_pic = target_pic
                logs += "🍊 使用 graphis.ne.jp 高清头像！"
                if not want_backdrop and target_backdrop and not has_backdrop:
                    await fix_pic_async(target_pic, target_backdrop)
                    if await aiofiles.os.path.isfile(target_backdrop):
                        result_backdrop = target_backdrop
        else:
            logs += "🔴 graphis.ne.jp 头像获取失败！ "

    # 下载高清背景图（model.jpg）
    if want_backdrop and target_backdrop and not has_backdrop:
        if await download_file_with_filepath(big_pic, target_backdrop, actor_folder):
            if await aiofiles.os.path.isfile(target_backdrop):
                await fix_pic_async(target_backdrop, target_backdrop)
                result_backdrop = target_backdrop
                logs += "🍊 使用 graphis.ne.jp 高清背景！"
        else:
            logs += "🔴 graphis.ne.jp 背景获取失败！ "

    return result_pic, result_backdrop, logs


def _lookup_actor_pic(
    actor_data_map: dict[str, str],
    actor_name: str,
    jp_name: str,
    keywords: list[str],
) -> str | None:
    """按日文原名 -> Emby原名 -> 去空格名 -> 映射表别名顺序查找头像（兼容 .jpg/.png/.jpeg）。"""
    candidates: list[str] = []
    seen: set[str] = set()
    for raw in [jp_name, actor_name, actor_name.replace(" ", ""), *keywords]:
        cleaned = (raw or "").strip()
        if cleaned and cleaned not in seen:
            seen.add(cleaned)
            candidates.append(cleaned)

    for candidate in candidates:
        for ext in (".jpg", ".png", ".jpeg", ".JPG", ".PNG", ".JPEG"):
            hit = actor_data_map.get(f"{candidate}{ext}")
            if hit:
                return hit
    return None


async def _update_emby_actor_photo_execute(actor_list: list[dict], gfriends_actor_data: dict[str, str]) -> None:
    start_time = time.time()
    emby_on = manager.config.emby_on
    actor_folder = resources.u("actor")
    await aiofiles.os.makedirs(actor_folder, exist_ok=True)

    i = 0
    succ = 0
    fail = 0
    skip = 0
    count_all = len(actor_list)
    want_graphis = EmbyAction.ACTOR_PHOTO_NET in emby_on and (
        EmbyAction.GRAPHIS_BACKDROP in emby_on or EmbyAction.GRAPHIS_FACE in emby_on
    )

    for actor_js in actor_list:
        i += 1
        deal_percent = f"{i / count_all:.2%}"
        actor_name = actor_js.get("Name", "")
        actor_imagetages = actor_js.get("ImageTags") or {}
        actor_backdrop_imagetages = actor_js.get("BackdropImageTags") or []
        if not actor_name:
            skip += 1
            continue

        actor_homepage, actor_person, pic_url, backdrop_url, backdrop_url_0, update_url = _generate_server_url(actor_js)
        if actor_imagetages and EmbyAction.ACTOR_PHOTO_MISS in emby_on and EmbyAction.ACTOR_PHOTO_ALL not in emby_on:
            skip += 1
            continue

        # 获取演员日文名字与别名列表
        actor_name_data = resources.get_actor_data(actor_name)
        has_name = actor_name_data["has_name"]
        jp_name = actor_name_data["jp"] if has_name else actor_name
        keywords = actor_name_data.get("keyword") or []

        # 1. Graphis 高清写真源（有映射或本身为中日文演员名时尝试，避免对纯英文演员发无效请求）
        pic_path: Path | None = None
        backdrop_path: Path | None = None
        logs = ""
        if want_graphis and (has_name or _has_cjk(jp_name)):
            pic_path, backdrop_path, logs = await _get_graphis_pic(jp_name)

        # 2. Graphis 未命中主头像时，回退至 Gfriends 网络头像库 / 本地离线头像库
        pic_source: str | Path | None = pic_path
        used_gfriends_or_local = False
        if not pic_source:
            pic_source = _lookup_actor_pic(gfriends_actor_data, actor_name, jp_name, keywords)
            used_gfriends_or_local = bool(pic_source)

        if not pic_source:
            if actor_imagetages:
                signal.show_log_text(
                    f"⏭ [{i}/{count_all} · {deal_percent}] {actor_name} 未找到新头像，保留原头像\n{actor_homepage}"
                )
                succ += 1
                continue
            signal.show_log_text(
                f"⚠️ [{i}/{count_all} · {deal_percent}] {actor_name} 未找到头像资源（已跳过）\n{actor_homepage}"
            )
            fail += 1
            continue

        # 3. 准备本地图片文件（远程下载缓存，或本地离线图复制副本避免直接改写用户原图）
        if isinstance(pic_source, str) and pic_source.startswith(("http://", "https://")):
            raw_fname = urllib.parse.unquote(pic_source.split("/")[-1])
            m_name = re.search(r"^[^?]+", raw_fname)
            file_name = re.sub(r'[\\/:*?"<>|]', "_", m_name.group(0)) if m_name else f"{actor_name}.jpg"
            file_path = actor_folder / file_name
            if not await aiofiles.os.path.isfile(file_path):
                if not await download_file_with_filepath(pic_source, file_path, actor_folder):
                    signal.show_log_text(
                        f"\n{deal_percent} 🔴 {i}/{count_all} 头像下载失败！ 👩🏻 {actor_name}  {logs}\n{actor_homepage}"
                    )
                    fail += 1
                    continue
            pic_path = file_path
        elif isinstance(pic_source, str):
            local_src = Path(pic_source)
            if not await aiofiles.os.path.isfile(local_src):
                signal.show_log_text(
                    f"\n{deal_percent} 🔴 {i}/{count_all} 本地头像文件不存在！ 👩🏻 {actor_name} ({local_src})"
                )
                fail += 1
                continue
            # 复制到缓存工作目录后再裁切，避免覆盖修改用户的离线原图
            cached_local = actor_folder / f"local_{re.sub(r'[\\\\/:*?\"<>|]', '_', local_src.name)}"
            await copy_file_async(local_src, cached_local)
            pic_path = cached_local
        else:
            pic_path = pic_source

        # 4. 若无 Graphis 专属高清背景，则从主头像自动合成高斯模糊背景图
        if not backdrop_path or not await aiofiles.os.path.isfile(backdrop_path):
            backdrop_path = pic_path.with_name(pic_path.stem + "-big.jpg")
            if not await aiofiles.os.path.isfile(backdrop_path):
                await fix_pic_async(pic_path, backdrop_path)

        # 5. 检查主头像尺寸并裁剪为 2:3 肖像比例
        await asyncio.to_thread(cut_pic, pic_path)

        # 6. 先上传主头像到 Emby/Jellyfin（直连不走代理）
        r_pic, err_pic = await _upload_actor_photo(pic_url, pic_path)
        if not r_pic:
            signal.show_log_text(
                f"\n{deal_percent} 🔴 {i}/{count_all} 头像上传失败！ 👩🏻 {actor_name}  {logs}\n{actor_homepage} {err_pic}"
            )
            fail += 1
            continue

        # 7. 主头像上传成功后，再清理旧背景图并上传新背景图（同样强制直连不走代理）
        bg_note = ""
        if backdrop_path and await aiofiles.os.path.isfile(backdrop_path):
            if actor_backdrop_imagetages:
                for _ in range(len(actor_backdrop_imagetages)):
                    await manager.computed.async_client.request("DELETE", backdrop_url_0, use_proxy=False)
            r_bg, err_bg = await _upload_actor_photo(backdrop_url, backdrop_path)
            if not r_bg:
                bg_note = f" ⚠️ 背景图上传失败: {err_bg}"

        if used_gfriends_or_local:
            source_tag = "Gfriends 头像" if EmbyAction.ACTOR_PHOTO_NET in emby_on else "本地头像库"
            if logs:
                logs = f"{logs} + {source_tag}"
            else:
                logs = f"✅ 使用 {source_tag}和背景！"
        elif not logs:
            logs = "✅ 使用 Graphis 高清头像和背景！"

        signal.show_log_text(
            f"✅ [{i}/{count_all} · {deal_percent}] {actor_name} 头像更新成功 — {logs.strip()}{bg_note}\n{actor_homepage}"
        )
        succ += 1

    signal.show_log_text(
        f"🎉 Emby/Jellyfin 演员头像补全完成：成功 {succ} · 未匹配 {fail} · 已有跳过 {skip} · 用时 {get_used_time(start_time)}s"
    )


def _get_local_actor_photo() -> dict[str, str] | Literal[False]:
    """This function is intended to be sync."""
    actor_photo_folder = manager.config.actor_photo_folder
    if actor_photo_folder == "" or not os.path.isdir(actor_photo_folder):
        signal.show_log_text("🔴 本地头像库文件夹不存在！补全已停止！")
        signal.show_log_text("================================================================================")
        return False
    else:
        local_actor_photo_dic = {}
        all_files = os.walk(actor_photo_folder)
        for root, dirs, files in all_files:
            for file in files:
                if file.lower().endswith((".jpg", ".jpeg", ".png")) and file not in local_actor_photo_dic:
                    pic_path = os.path.join(root, file)
                    local_actor_photo_dic[file] = pic_path

        if not local_actor_photo_dic:
            signal.show_log_text("🔴 本地头像库文件夹未发现头像图片！请把图片放到文件夹中！")
            signal.show_log_text("================================================================================")
            return False
        return local_actor_photo_dic


if __name__ == "__main__":
    asyncio.run(_get_gfriends_actor_data())
