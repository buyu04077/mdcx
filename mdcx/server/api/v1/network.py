import asyncio
import re
import time
from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field

from mdcx.config.manager import manager
from mdcx.config.models import Website
from mdcx.signals import signal
from mdcx.vpn import get_effective_proxy, vpn_manager
from mdcx.web_async import AsyncWebClient

router = APIRouter(prefix="/network", tags=["网络检测"])

TargetCategory = Literal["core", "general", "uncensored", "studio"]


class NetworkTarget(BaseModel):
    name: str
    url: str
    category: TargetCategory
    custom: bool = False
    note: str = ""


class NetworkCheckRequest(BaseModel):
    sites: list[str] | None = Field(default=None, description="指定检测的站点名称列表，为空则检测全部")
    custom_url: str | None = Field(default=None, description="额外测试单个自定义 URL")


class NetworkCheckResult(BaseModel):
    name: str
    url: str
    category: TargetCategory
    ok: bool
    status: Literal["ok", "blocked", "region_limit", "error"]
    latency_ms: int | None = None
    message: str
    custom: bool = False


class NetworkCheckResponse(BaseModel):
    results: list[NetworkCheckResult]
    total: int
    passed: int
    failed: int
    elapsed_ms: int


# 保留原桌面端完整测试网址清单，并按用途分组
DEFAULT_TARGETS: list[tuple[str, str, TargetCategory, str]] = [
    # 常用核心
    ("github", "https://raw.githubusercontent.com", "core", "更新与资源"),
    ("javdb", "https://javdb.com", "core", "建议非日本节点"),
    ("javbus", "https://www.javbus.com", "core", "任意代理"),
    ("dmm", "https://www.dmm.co.jp", "core", "需日本节点"),
    ("mgstage", "https://www.mgstage.com", "core", "需日本节点"),
    ("jav321", "https://www.jav321.com", "core", "任意代理"),
    ("javlibrary", "https://www.javlibrary.com", "core", "任意代理"),
    ("theporndb", "https://api.theporndb.net", "core", "欧美/API"),
    ("airav_cc", "https://airav.io", "core", "建议非日本节点"),
    ("avsex", "https://paycalling.com", "core", "建议非日本节点"),
    # 综合站点
    ("iqqtv", "https://iqq5.xyz", "general", ""),
    ("freejavbt", "https://freejavbt.com", "general", "任意代理"),
    ("getchu", "http://www.getchu.com", "general", "里番"),
    ("avsox", "https://avsox.click", "general", ""),
    ("xcity", "https://xcity.jp", "general", ""),
    ("7mmtv", "https://7mmtv.sx", "general", "任意代理"),
    ("mdtv", "https://www.mdpjzip.xyz", "general", "国产"),
    ("madouqu", "https://madouqu.com", "general", "国产"),
    ("cnmdb", "https://cnmdb.net", "general", "国产"),
    ("hscangku", "https://hscangku.net", "general", ""),
    ("cableav", "https://cableav.tv", "general", ""),
    ("lulubar", "https://lulubar.co", "general", ""),
    ("love6", "https://love6.tv", "general", ""),
    ("yesjav", "http://www.yesjav101.com", "general", ""),
    ("airav", "https://www.airav.wiki", "general", ""),
    ("av-wiki", "https://av-wiki.net", "general", ""),
    ("seesaawiki", "https://seesaawiki.jp", "general", ""),
    # 无码与 FC2
    ("fc2", "https://adult.contents.fc2.com", "uncensored", "FC2"),
    ("fc2club", "https://fc2club.top", "uncensored", "FC2"),
    ("fc2hub", "https://javten.com", "uncensored", "FC2"),
    ("mywife", "https://mywife.cc", "uncensored", "任意代理"),
    ("giga", "https://www.giga-web.jp", "uncensored", "任意代理"),
    ("kin8", "https://www.kin8tengoku.com", "uncensored", "任意代理"),
    ("fantastica", "http://fantastica-vr.com", "uncensored", "VR"),
    # 片商官网
    ("faleno", "https://faleno.jp", "studio", ""),
    ("dahlia", "https://dahlia-av.jp", "studio", ""),
    ("prestige", "https://www.prestige-av.com", "studio", ""),
    ("s1s1s1", "https://s1s1s1.com", "studio", ""),
    ("moodyz", "https://moodyz.com", "studio", ""),
    ("madonna", "https://www.madonna-av.com", "studio", ""),
    ("wanz-factory", "https://www.wanz-factory.com", "studio", ""),
    ("ideapocket", "https://ideapocket.com", "studio", ""),
    ("kirakira", "https://kirakira-av.com", "studio", ""),
    ("ebody", "https://www.av-e-body.com", "studio", ""),
    ("bi-av", "https://bi-av.com", "studio", ""),
    ("premium", "https://premium-beauty.com", "studio", ""),
    ("miman", "https://miman.jp", "studio", ""),
    ("tameikegoro", "https://tameikegoro.jp", "studio", ""),
    ("fitch", "https://fitch-av.com", "studio", ""),
    ("kawaiikawaii", "https://kawaiikawaii.jp", "studio", ""),
    ("befreebe", "https://befreebe.com", "studio", ""),
    ("muku", "https://muku.tv", "studio", ""),
    ("attackers", "https://attackers.net", "studio", ""),
    ("mko-labo", "https://mko-labo.net", "studio", ""),
    ("dasdas", "https://dasdas.jp", "studio", ""),
    ("mvg", "https://mvg.jp", "studio", ""),
    ("opera", "https://av-opera.jp", "studio", ""),
    ("oppai", "https://oppai-av.com", "studio", ""),
    ("v-av", "https://v-av.com", "studio", ""),
    ("to-satsu", "https://to-satsu.com", "studio", ""),
    ("bibian", "https://bibian-av.com", "studio", ""),
    ("honnaka", "https://honnaka.jp", "studio", ""),
    ("rookie", "https://rookie-av.jp", "studio", ""),
    ("nanpa", "https://nanpa-japan.jp", "studio", ""),
    ("hajimekikaku", "https://hajimekikaku.com", "studio", ""),
    ("hhh-av", "https://hhh-av.com", "studio", ""),
]

PROBE_SUFFIXES: dict[str, str] = {
    "javdb": "/v/D16Q5?locale=zh",
    "seesaawiki": "/av_neme/d/%C9%F1%A5%EF%A5%A4%A5%D5",
    "airav_cc": "/playon.aspx?hid=44733",
    "javlibrary": "/cn/?v=javme2j2tu",
    "kin8": "/moviepages/3681/index.html",
}

CLOUDFLARE_CHECK_SITES = {"javlibrary", "avsex", "freejavbt", "airav_cc", "airav", "madouqu", "7mmtv"}


def _build_targets() -> list[NetworkTarget]:
    custom_map: dict[str, str] = {}
    for website in Website:
        if custom_url := manager.config.get_site_url(website):
            custom_map[website.value] = custom_url.rstrip("/")

    targets: list[NetworkTarget] = []
    for name, default_url, category, note in DEFAULT_TARGETS:
        is_custom = name in custom_map
        base = custom_map[name] if is_custom else default_url.rstrip("/")
        url = base + PROBE_SUFFIXES.get(name, "")
        targets.append(NetworkTarget(name=name, url=url, category=category, custom=is_custom, note=note))
    return targets


async def _probe_one(
    target: NetworkTarget,
    sem: asyncio.Semaphore,
    web_client: AsyncWebClient,
) -> NetworkCheckResult:
    async with sem:
        t0 = time.perf_counter()
        use_proxy = True
        if target.name == "javlibrary" and target.custom:
            use_proxy = False
        try:
            html, error = await web_client.get_text(target.url, use_proxy=use_proxy)
            latency = int((time.perf_counter() - t0) * 1000)

            if html is None:
                res = NetworkCheckResult(
                    name=target.name,
                    url=target.url,
                    category=target.category,
                    ok=False,
                    status="error",
                    latency_ms=latency,
                    message=f"连接失败：{error or '请求无响应'}",
                    custom=target.custom,
                )
            elif target.name in CLOUDFLARE_CHECK_SITES and "Cloudflare" in html:
                res = NetworkCheckResult(
                    name=target.name,
                    url=target.url,
                    category=target.category,
                    ok=False,
                    status="blocked",
                    latency_ms=latency,
                    message="被 Cloudflare 5 秒盾拦截",
                    custom=target.custom,
                )
            elif target.name == "dmm" and re.search("このページはお住まいの地域からご利用になれません", html):
                res = NetworkCheckResult(
                    name=target.name,
                    url=target.url,
                    category=target.category,
                    ok=False,
                    status="region_limit",
                    latency_ms=latency,
                    message="地域限制，请使用日本节点访问",
                    custom=target.custom,
                )
            elif target.name == "mgstage" and not html.strip():
                res = NetworkCheckResult(
                    name=target.name,
                    url=target.url,
                    category=target.category,
                    ok=False,
                    status="region_limit",
                    latency_ms=latency,
                    message="地域限制，请使用日本节点访问",
                    custom=target.custom,
                )
            else:
                res = NetworkCheckResult(
                    name=target.name,
                    url=target.url,
                    category=target.category,
                    ok=True,
                    status="ok",
                    latency_ms=latency,
                    message="连接正常",
                    custom=target.custom,
                )
        except Exception as e:
            latency = int((time.perf_counter() - t0) * 1000)
            res = NetworkCheckResult(
                name=target.name,
                url=target.url,
                category=target.category,
                ok=False,
                status="error",
                latency_ms=latency,
                message=f"检测异常：{e}",
                custom=target.custom,
            )

        icon = "✅" if res.ok else "❌"
        ms_str = f"{res.latency_ms}ms" if res.latency_ms is not None else "--"
        signal.show_net_info(f"{icon} {res.name.ljust(14)} {ms_str.rjust(7)}  {res.message}  ({res.url})")
        return res


@router.get("/targets", operation_id="getNetworkTargets", summary="获取网络连通性测试网址列表")
async def get_network_targets() -> list[NetworkTarget]:
    """返回所有待测站点及其当前生效的测试网址（包含自定义镜像覆盖）"""
    return _build_targets()


@router.post("/check", operation_id="checkNetwork", summary="执行网络连通性检测")
async def check_network(body: NetworkCheckRequest | None = None) -> NetworkCheckResponse:
    """并发检测指定站点或自定义网址的连通性与延迟，同时通过 WebSocket 实时广播探测日志"""
    t_start = time.perf_counter()
    all_targets = _build_targets()

    targets_to_run: list[NetworkTarget] = []
    if body and body.custom_url:
        raw_url = body.custom_url.strip()
        if not raw_url.startswith(("http://", "https://")):
            raw_url = "https://" + raw_url
        targets_to_run.append(NetworkTarget(name="custom", url=raw_url, category="core", custom=True))
    elif body and body.sites:
        wanted = set(body.sites)
        targets_to_run = [t for t in all_targets if t.name in wanted]
    else:
        targets_to_run = all_targets

    proxy = get_effective_proxy()
    if vpn_manager.get_effective_proxy_url():
        cur_node = vpn_manager.get_state().selected_node or "默认节点"
        proxy_desc = f"内置代理 ({cur_node})"
    elif proxy:
        proxy_desc = f"外部代理 {proxy}"
    else:
        proxy_desc = "直连模式（未启用代理）"
    signal.show_net_info(
        f"开始网络连通性检测：共 {len(targets_to_run)} 个目标 · {proxy_desc} · 超时 {manager.config.timeout}s"
    )

    sem = asyncio.Semaphore(8)
    web_client = AsyncWebClient(
        proxy=proxy,
        retry=1,
        timeout=min(manager.config.timeout, 10),
        loop=asyncio.get_running_loop(),
    )
    try:
        results = await asyncio.gather(*(_probe_one(t, sem, web_client) for t in targets_to_run))
    finally:
        await web_client.curl_session.close()

    elapsed_ms = int((time.perf_counter() - t_start) * 1000)
    passed = sum(1 for r in results if r.ok)
    failed = len(results) - passed
    signal.show_net_info(f"网络检测完成：正常 {passed} / 异常 {failed}，总耗时 {elapsed_ms / 1000:.2f}s")

    return NetworkCheckResponse(
        results=list(results),
        total=len(results),
        passed=passed,
        failed=failed,
        elapsed_ms=elapsed_ms,
    )
