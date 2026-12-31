from __future__ import annotations

import asyncio
import json
import os
import re
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Literal

import httpx
import zhconv
from lxml import etree

from mdcx.config.manager import manager
from mdcx.consts import DATA_ROOT
from mdcx.llm import LLMClient
from mdcx.number import get_file_number
from mdcx.server.signals import signal as server_signal
from mdcx.storage import is_webdav_uri

_MAX_AI_NFO_SCAN = 6000
_MAX_SNAPSHOT_BATCHES = 20
_AI_LIBRARY_CACHE_TTL_SEC = 60.0
_ai_library_cache: dict[str, Any] = {
    "key": None,
    "ts": 0.0,
    "records": [],
}


def invalidate_ai_library_cache() -> None:
    _ai_library_cache["key"] = None
    _ai_library_cache["ts"] = 0.0
    _ai_library_cache["records"] = []


def get_cached_ai_library_count() -> int | None:
    """若内存中已有近期片库扫描缓存，毫秒级返回片库数；否则返回 None（不触发磁盘扫描）。"""
    if _ai_library_cache["key"] is not None:
        return len(_ai_library_cache["records"])
    return None


def mask_secret_key(raw: str) -> str:
    s = (raw or "").strip()
    if not s:
        return ""
    if len(s) <= 8:
        return "****"
    return f"{s[:4]}...{s[-4:]}"

_KANA_RE = re.compile(r"[\u3040-\u309f\u30a0-\u30ff]")
_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_LATIN_RE = re.compile(r"[A-Za-z]")
_URL_JUNK_RE = re.compile(
    r"(?:https?://|www\.|\.(?:com|net|org|tv|cc|me|xyz|top|vip|club)\b|22-sht|hhd800|sehuatang|javdb|javbus|@[\w.-]+)",
    re.IGNORECASE,
)
_BRACKET_RES_JUNK_RE = re.compile(
    r"[\[\(【（]\s*(?:4k|8k|fhd|hd|uhd|1080p|720p|60fps|hevc|x265|h265|中字|高清|无码|破解|流出)\s*[\]\)】）]",
    re.IGNORECASE,
)

CORE_PRESERVED_TAGS: tuple[str, ...] = (
    "中文字幕",
    "无码破解",
    "无码流出",
    "无码",
    "国产",
)

NOISE_TAGS_LOWER: frozenset[str] = frozenset(
    {
        "hd高画质",
        "hd高畫質",
        "高画质",
        "高畫質",
        "高清",
        "4k",
        "8k",
        "1080p",
        "720p",
        "fhd",
        "uhd",
        "单作品",
        "單作品",
        "单体作品",
        "單體作品",
        "単体作品",
        "独占配信",
        "獨占配信",
        "配信限定",
        "ハイビジョン",
        "数字马赛克",
        "數位馬賽克",
        "デジタルモザイク",
        "薄马赛克",
        "有码",
        "有碼",
        "有码片",
        "有碼片",
        "样本视频",
        "樣本視頻",
        "dmm独家",
        "dmm獨家",
        "hd",
        "high definition",
        "digital mosaic",
        "featured actress",
        "solowork",
    }
)

STANDARD_TAG_TAXONOMY: tuple[str, ...] = (
    "剧情",
    "纯爱",
    "NTR",
    "出轨",
    "人妻",
    "熟女",
    "少女",
    "清纯",
    "辣妹",
    "御姐",
    "职场",
    "OL",
    "校园",
    "学生",
    "老师",
    "护士",
    "空姐",
    "女仆",
    "制服",
    "丝袜",
    "黑丝",
    "泳装",
    "和服",
    "Cosplay",
    "眼镜",
    "短发",
    "巨乳",
    "美腿",
    "美尻",
    "苗条",
    "温泉",
    "旅行",
    "酒店",
    "家庭",
    "合宿",
    "出道作",
    "引退作",
    "单体精选",
    "第一视角",
    "4K高帧",
    "多人",
    "百合",
    "调教",
    "凌辱",
    "催眠",
    "时间停止",
    "治愈",
    "喜剧",
    "悬疑",
)


@dataclass
class LibraryNfoRecord:
    nfo_path: str
    folder_path: str
    source: Literal["vault", "legacy"]
    number: str
    canonical_number: str
    title: str = ""
    originaltitle: str = ""
    actor_list: list[str] = field(default_factory=list)
    year: str = ""
    release: str = ""
    runtime: str = ""
    studio: str = ""
    series: str = ""
    tags: list[str] = field(default_factory=list)
    outline: str = ""
    originalplot: str = ""
    tagline: str = ""
    has_sub: bool = False
    poster_path: str = ""
    thumb_path: str = ""


def _norm_num_key(raw: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", (raw or "").strip().upper())


def _canonical_num(raw: str) -> str:
    s = (raw or "").strip().upper()
    s = re.sub(r"[-_.\s](?:C|UC|U|LEAK|CH|CHS|CHT|4K|8K|HD|FHD|CD\d+|PART\d+|DISC\d+)$", "", s, flags=re.IGNORECASE)
    return _norm_num_key(s)


def _find_image_paths(folder: Path) -> tuple[str, str]:
    poster = ""
    thumb = ""
    try:
        for entry in folder.iterdir():
            if not entry.is_file():
                continue
            low = entry.name.lower()
            if not low.endswith((".jpg", ".jpeg", ".png", ".webp")):
                continue
            if not poster and (low.startswith("poster.") or low.endswith("-poster.jpg") or low.endswith("-poster.png")):
                poster = entry.as_posix()
            if not thumb and (
                low.startswith("thumb.")
                or low.startswith("fanart.")
                or low.endswith("-thumb.jpg")
                or low.endswith("-fanart.jpg")
            ):
                thumb = entry.as_posix()
            if poster and thumb:
                break
    except OSError:
        pass
    return poster, thumb


def parse_nfo_record(nfo_path: Path, source: Literal["vault", "legacy"]) -> LibraryNfoRecord | None:
    try:
        raw = nfo_path.read_bytes()
        parser = etree.XMLParser(recover=True, remove_blank_text=True)
        root = etree.fromstring(raw, parser=parser)
        if root is None:
            return None
    except Exception:
        return None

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

    actor_set = set(actors)
    series_val = get_text("series")
    if not series_val:
        for s_el in root.findall("set"):
            sn = (s_el.findtext("name") or s_el.text or "").strip()
            if sn and sn not in actor_set:
                series_val = sn
                break

    num = get_text("num") or get_text("id") or get_file_number(nfo_path.stem, manager.computed.escape_string_list) or nfo_path.stem
    release = get_text("release") or get_text("releasedate") or get_text("premiered")
    year = get_text("year") or (release[:4] if len(release) >= 4 and release[:4].isdigit() else "")
    folder = nfo_path.parent
    poster, thumb = _find_image_paths(folder)

    has_sub = any("中文字幕" in t or t == "中字" for t in tags) or bool(
        re.search(r"[-_]C(?:[-_.]|$)", nfo_path.stem, re.IGNORECASE)
    )
    if not has_sub:
        try:
            has_sub = any(
                f.is_file() and f.suffix.lower() in {".srt", ".ass", ".ssa", ".vtt", ".sub"} for f in folder.iterdir()
            )
        except OSError:
            pass

    return LibraryNfoRecord(
        nfo_path=nfo_path.as_posix(),
        folder_path=folder.as_posix(),
        source=source,
        number=num,
        canonical_number=_canonical_num(num),
        title=get_text("title"),
        originaltitle=get_text("originaltitle"),
        actor_list=actors,
        year=year,
        release=release,
        runtime=get_text("runtime"),
        studio=get_text("studio") or get_text("maker"),
        series=series_val,
        tags=tags,
        outline=get_text("outline") or get_text("plot"),
        originalplot=get_text("originalplot"),
        tagline=get_text("tagline"),
        has_sub=has_sub,
        poster_path=poster,
        thumb_path=thumb,
    )


def _walk_nfos(root_dir: Path, source: Literal["vault", "legacy"], limit: int) -> list[LibraryNfoRecord]:
    if not root_dir.is_dir():
        return []
    out: list[LibraryNfoRecord] = []
    for dirpath, dirnames, filenames in os.walk(root_dir):
        dirnames[:] = [
            d
            for d in dirnames
            if not d.startswith(".") and d not in ("extrafanart", "extrafanart_copy", "extras", "backdrops", ".actors")
        ]
        nfo_files = sorted(fn for fn in filenames if fn.lower().endswith(".nfo"))
        if not nfo_files:
            continue
        rec = parse_nfo_record(Path(dirpath) / nfo_files[0], source)
        if rec is not None:
            out.append(rec)
            if len(out) >= limit:
                return out
    return out


def scan_library_nfo_records(
    *,
    vault_dir: Path | None = None,
    legacy_dirs: list[Path] | None = None,
    limit: int = _MAX_AI_NFO_SCAN,
) -> list[LibraryNfoRecord]:
    """统一扫描目录 C（独立元数据仓，优先）与目录 B（传统整理库）全部 NFO，按规范番号去重。"""
    records: list[LibraryNfoRecord] = []
    seen_canon: set[str] = set()
    seen_paths: set[str] = set()

    if vault_dir is not None and vault_dir.is_dir():
        for rec in _walk_nfos(vault_dir, "vault", limit):
            if rec.nfo_path in seen_paths:
                continue
            seen_paths.add(rec.nfo_path)
            if rec.canonical_number:
                seen_canon.add(rec.canonical_number)
            records.append(rec)

    for leg_dir in legacy_dirs or []:
        if len(records) >= limit:
            break
        if not leg_dir.is_dir():
            continue
        if vault_dir is not None and leg_dir.resolve(strict=False) == vault_dir.resolve(strict=False):
            continue
        for rec in _walk_nfos(leg_dir, "legacy", limit - len(records)):
            if rec.nfo_path in seen_paths:
                continue
            if rec.canonical_number and rec.canonical_number in seen_canon:
                continue
            seen_paths.add(rec.nfo_path)
            if rec.canonical_number:
                seen_canon.add(rec.canonical_number)
            records.append(rec)

    records.sort(key=lambda r: (r.release or "", r.number), reverse=True)
    return records


async def async_scan_library_nfo_records(
    *,
    refresh: bool = False,
    limit: int = _MAX_AI_NFO_SCAN,
) -> list[LibraryNfoRecord]:
    """在后台线程扫描目录 C + 目录 B 全部 NFO（带 60s 内存缓存，严禁阻塞 FastAPI 主事件循环）。"""
    v_dir, leg_dirs = resolve_local_library_dirs()
    cache_key = (
        v_dir.as_posix() if v_dir is not None else "",
        tuple(d.as_posix() for d in leg_dirs),
        limit,
    )
    now = time.monotonic()
    if (
        not refresh
        and _ai_library_cache["key"] == cache_key
        and (now - float(_ai_library_cache["ts"])) < _AI_LIBRARY_CACHE_TTL_SEC
    ):
        return list(_ai_library_cache["records"])

    records = await asyncio.to_thread(
        scan_library_nfo_records,
        vault_dir=v_dir,
        legacy_dirs=leg_dirs,
        limit=limit,
    )
    _ai_library_cache["key"] = cache_key
    _ai_library_cache["ts"] = time.monotonic()
    _ai_library_cache["records"] = records
    return list(records)


def is_llm_configured() -> bool:
    tc = manager.config.translate_config
    key = (tc.llm_key or "").strip()
    url = str(tc.llm_url or "").strip().lower()
    model = (tc.llm_model or "").strip()
    if not model or not url or url.startswith("https://api.llm.com"):
        return False
    if key:
        return True
    # 允许本地 Ollama / LMStudio（localhost / 127.0.0.1 / host.docker.internal / 局域网）无 key 直连
    return any(h in url for h in ("localhost", "127.0.0.1", "host.docker.internal", "192.168.", "10.", "172."))


def extract_json_from_llm(raw: str | None) -> Any | None:
    if not raw:
        return None
    text = re.sub(r"<think>.*?</think>", "", raw, flags=re.DOTALL).strip()
    # 去掉 markdown 代码块包裹
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, re.IGNORECASE)
    if fence:
        text = fence.group(1).strip()
    try:
        return json.loads(text)
    except Exception:
        pass
    # 容错截取最外层 JSON 对象或数组
    for left, right in (("{", "}"), ("[", "]")):
        i = text.find(left)
        j = text.rfind(right)
        if i != -1 and j > i:
            try:
                return json.loads(text[i : j + 1])
            except Exception:
                continue
    return None


async def call_llm_json(
    system_prompt: str,
    user_payload: Any,
    *,
    temperature: float = 0.2,
    max_try: int = 2,
) -> tuple[Any | None, str]:
    """统一调用已配置的 OpenAI 兼容 LLM 并解析严格 JSON 输出。"""
    if not is_llm_configured():
        return None, "尚未配置 LLM 模型（请在「设置 → 命名模板、翻译与刮削风格」填写 LLM API Host、模型 ID 与 API Key）"
    prompt_text = (
        user_payload if isinstance(user_payload, str) else json.dumps(user_payload, ensure_ascii=False)
    )
    captured_logs: list[str] = []

    def _capture_log(msg: str) -> None:
        captured_logs.append(msg)
        server_signal.show_log_text(msg)

    try:
        raw = await manager.computed.llm_client.ask(
            model=manager.config.translate_config.llm_model,
            system_prompt=system_prompt,
            user_prompt=prompt_text,
            temperature=temperature,
            max_try=max_try,
            log_fn=_capture_log,
        )
    except Exception as exc:
        return None, f"LLM 调用异常：{exc}"
    if not raw:
        err_line = next((m for m in reversed(captured_logs) if "失败:" in m), "")
        return None, (err_line.strip() if err_line else "LLM 返回空内容或请求超时，请检查模型地址、Key 或代理节点")
    parsed = extract_json_from_llm(raw)
    if parsed is None:
        return None, f"LLM 未返回合法 JSON（前 120 字：{raw[:120]}）"
    return parsed, ""


async def test_llm_connectivity(
    *,
    llm_url: str | None = None,
    llm_model: str | None = None,
    llm_key: str | None = None,
) -> tuple[bool, int, str]:
    """一键测试 LLM 连通性与响应延迟（不修改已保存配置，支持传临时参数预览测试）。"""
    tc = manager.config.translate_config
    base_url = (llm_url or str(tc.llm_url or "")).strip()
    model = (llm_model or tc.llm_model or "").strip()
    api_key = (llm_key if llm_key is not None else tc.llm_key or "").strip()
    if not base_url or not model or base_url.lower().startswith("https://api.llm.com"):
        return False, 0, "请先填写有效的 LLM API Host 与模型 ID（如 DeepSeek / Gemini / OpenAI / 本地 Ollama）"

    from openai import APIConnectionError

    from mdcx.vpn import resolve_llm_proxy

    proxy = resolve_llm_proxy(base_url, manager.config)
    net_tag = f"代理 {proxy}" if proxy else "直连"
    timeout_cfg = httpx.Timeout(15.0, read=max(30.0, float(tc.llm_read_timeout or 60)))

    def _fmt_exc(exc: Exception) -> str:
        cause = getattr(exc, "__cause__", None) or getattr(exc, "__context__", None)
        base = str(exc).strip()
        if cause is not None and str(cause).strip() and str(cause).strip() not in base:
            base = f"{base}（{type(cause).__name__}: {cause}）"
        return (base[:260] + "...") if len(base) > 260 else base

    async def _probe_once(use_proxy: str | None) -> tuple[bool, str]:
        cli = LLMClient(
            api_key=api_key or "ollama",
            base_url=base_url,
            proxy=use_proxy,
            timeout=timeout_cfg,
            rate=(5, 1),
        )
        req_kwargs: dict[str, Any] = {
            "model": model,
            "messages": [
                {"role": "system", "content": "You are a helpful assistant."},
                {"role": "user", "content": "请只回复 OK"},
            ],
            "temperature": tc.llm_temperature,
        }
        try:
            try:
                chat = await cli.client.chat.completions.create(**req_kwargs)
            except Exception as first_exc:
                if "temperature" in str(first_exc).lower():
                    req_kwargs.pop("temperature", None)
                    chat = await cli.client.chat.completions.create(**req_kwargs)
                else:
                    raise
            msg_obj = chat.choices[0].message if chat.choices else None
            content = (getattr(msg_obj, "content", None) or "").strip() if msg_obj else ""
            reasoning = (getattr(msg_obj, "reasoning_content", None) or "").strip() if msg_obj else ""
            if content or reasoning:
                return True, ""
            return False, "服务端返回空内容"
        finally:
            try:
                await cli.client.close()
            except Exception:
                pass

    t0 = time.perf_counter()
    try:
        ok, empty_reason = await _probe_once(proxy)
        elapsed_ms = int((time.perf_counter() - t0) * 1000)
        if ok:
            return True, elapsed_ms, f"模型 {model} 连接成功（{net_tag} · 耗时 {elapsed_ms} ms）"
        return False, elapsed_ms, f"连接异常（{model} @ {base_url} · {net_tag}）：{empty_reason}"
    except APIConnectionError as exc:
        # 若原本走了代理且连接失败（例如自定义国内中转站被节点拦截），自动尝试直连一次
        if proxy:
            try:
                ok_direct, _ = await _probe_once(None)
                elapsed_ms = int((time.perf_counter() - t0) * 1000)
                if ok_direct:
                    return True, elapsed_ms, f"模型 {model} 连接成功（代理异常，已自动直连 · 耗时 {elapsed_ms} ms）"
            except Exception:
                pass
        elapsed_ms = int((time.perf_counter() - t0) * 1000)
        return False, elapsed_ms, f"连接失败（{model} @ {base_url} · {net_tag}）：{_fmt_exc(exc)}"
    except Exception as exc:
        elapsed_ms = int((time.perf_counter() - t0) * 1000)
        return False, elapsed_ms, f"连接失败（{model} @ {base_url} · {net_tag}）：{_fmt_exc(exc)}"


# ==================== 模块 1：0 Token 片库质检 + AI 五合一精修 + 回滚快照 ====================

AuditIssueCode = Literal[
    "english_pollution",
    "japanese_residual",
    "junk_or_missing",
    "suspected_mismatch",
    "tag_bloat",
]


@dataclass
class NfoAuditResult:
    record: LibraryNfoRecord
    issues: list[AuditIssueCode]
    reasons: list[str]
    severity: Literal["high", "medium", "low"]
    health_score: int


def _strip_number_from_text(text: str, number: str) -> str:
    if not text or not number:
        return text
    cleaned = re.sub(re.escape(number), "", text, flags=re.IGNORECASE)
    return cleaned.strip()


def audit_nfo_record(rec: LibraryNfoRecord) -> NfoAuditResult | None:
    """纯本地规则体检单条 NFO（0 Token），返回问题列表与健康度评分；无问题返回 None。"""
    issues: list[AuditIssueCode] = []
    reasons: list[str] = []
    penalty = 0

    title_body = _strip_number_from_text(rec.title, rec.number)
    outline_body = rec.outline.strip()

    # 1) 英文污染：标题或简介中拉丁字母占比过高（常见于 ThePornDB / 英文源串入）
    t_latin = len(_LATIN_RE.findall(title_body))
    t_cjk = len(_CJK_RE.findall(title_body))
    t_kana = len(_KANA_RE.findall(title_body))
    t_letters = t_latin + t_cjk + t_kana
    o_latin = len(_LATIN_RE.findall(outline_body))
    o_cjk = len(_CJK_RE.findall(outline_body))
    o_kana = len(_KANA_RE.findall(outline_body))
    o_letters = o_latin + o_cjk + o_kana

    if (t_latin >= 8 and t_letters > 0 and (t_latin / t_letters) >= 0.55) or (
        o_latin >= 24 and o_letters > 0 and (o_latin / o_letters) >= 0.55
    ):
        issues.append("english_pollution")
        reasons.append("标题或简介混入大量英文，疑似命中英文数据源")
        penalty += 35

    # 2) 日文假名残留：标题或简介尚未翻成中文
    if t_kana >= 4 or o_kana >= 10:
        issues.append("japanese_residual")
        reasons.append("标题或简介残留大量日文假名，尚未翻译或半截机翻")
        penalty += 30

    # 3) 广告垃圾 / 冗余前缀 / 简介空白
    junk_notes: list[str] = []
    if not title_body:
        junk_notes.append("标题为空")
    if _URL_JUNK_RE.search(rec.title) or _URL_JUNK_RE.search(outline_body):
        junk_notes.append("含网址或论坛推广词")
    if _BRACKET_RES_JUNK_RE.search(rec.title):
        junk_notes.append("标题夹杂画质/广告方括号")
    if rec.number and rec.title.upper().count(rec.number.upper()) >= 2:
        junk_notes.append("标题重复拼接番号")
    if len(outline_body) < 10:
        junk_notes.append("剧情简介缺失或过短")
    if junk_notes:
        issues.append("junk_or_missing")
        reasons.append("内容缺陷：" + "、".join(junk_notes))
        penalty += 25

    # 4) 疑似刮错片 / 串台：番号与目录/NFO 文件名冲突，或演员缺失/未知
    mismatch_notes: list[str] = []
    file_stem = Path(rec.nfo_path).stem
    file_num = _canonical_num(get_file_number(file_stem, manager.computed.escape_string_list) or "")
    if file_num and rec.canonical_number and file_num != rec.canonical_number:
        # 避免短数字/后缀误报：仅在字母前缀都不同时判串台
        f_alpha = re.sub(r"\d+", "", file_num)
        n_alpha = re.sub(r"\d+", "", rec.canonical_number)
        if f_alpha and n_alpha and f_alpha != n_alpha:
            mismatch_notes.append(f"NFO 番号 ({rec.number}) 与文件名 ({file_stem}) 不一致")
    if not rec.actor_list or all(a in ("未知演员", "未知", "佚名", "Unknown") for a in rec.actor_list):
        mismatch_notes.append("演员信息缺失或为未知")
    if mismatch_notes:
        issues.append("suspected_mismatch")
        reasons.append("疑似串台/缺核心字段：" + "、".join(mismatch_notes))
        penalty += 35

    # 5) 标签爆炸 / 杂乱标签 / 简繁重复
    tag_notes: list[str] = []
    noisy_hits = [t for t in rec.tags if t.strip().lower() in NOISE_TAGS_LOWER]
    sc_tags = [zhconv.convert(t.strip(), "zh-cn").lower() for t in rec.tags if t.strip()]
    has_dup_variants = len(sc_tags) != len(set(sc_tags))
    if len(rec.tags) > 12:
        tag_notes.append(f"标签过多（{len(rec.tags)} 个）")
    if noisy_hits:
        tag_notes.append(f"含杂标（{'/'.join(noisy_hits[:3])}）")
    if has_dup_variants:
        tag_notes.append("含简繁或重复标签")
    if tag_notes:
        issues.append("tag_bloat")
        reasons.append("标签待清洗：" + "、".join(tag_notes))
        penalty += 15

    if not issues:
        return None

    score = max(10, 100 - penalty)
    severity: Literal["high", "medium", "low"] = (
        "high" if penalty >= 45 or "suspected_mismatch" in issues or "english_pollution" in issues else "medium" if penalty >= 25 else "low"
    )
    return NfoAuditResult(
        record=rec,
        issues=issues,
        reasons=reasons,
        severity=severity,
        health_score=score,
    )


def clean_polished_tags(
    raw_new_tags: list[str] | str,
    original_tags: list[str],
    *,
    tag_mode: Literal["standardize", "dedup_only"] = "standardize",
) -> str:
    """确定性后处理标签：转简体、去噪音杂标、强制保留核心属性标（中文字幕/无码等）、收敛数量。"""
    if isinstance(raw_new_tags, str):
        parsed = [x.strip() for x in re.split(r"[,，、/|]", raw_new_tags) if x.strip()]
    else:
        parsed = [str(x).strip() for x in raw_new_tags if str(x).strip()]

    # 提取原标签里的核心属性标，防止 AI 误删
    orig_sc = {zhconv.convert(t.strip(), "zh-cn") for t in original_tags if t.strip()}
    must_keep = [core for core in CORE_PRESERVED_TAGS if core in orig_sc]

    result: list[str] = []
    seen_low: set[str] = set()

    for t in parsed:
        sc = zhconv.convert(t, "zh-cn").strip()
        low = sc.lower()
        if not sc or low in NOISE_TAGS_LOWER or low in seen_low:
            continue
        if len(sc) > 16:
            continue
        seen_low.add(low)
        result.append(sc)

    if tag_mode == "standardize":
        # 内容标签控制在 8 个以内，再补充核心属性标
        content_tags = [t for t in result if t not in CORE_PRESERVED_TAGS][:8]
        final = list(content_tags)
        seen_final = {x.lower() for x in final}
        for core in must_keep:
            if core.lower() not in seen_final:
                final.append(core)
                seen_final.add(core.lower())
        return ",".join(final)

    for core in must_keep:
        if core.lower() not in seen_low:
            result.append(core)
            seen_low.add(core.lower())
    return ",".join(result[:14])


def build_polish_system_prompt(
    *,
    title_style: Literal["concise", "faithful"] = "concise",
    tag_mode: Literal["standardize", "dedup_only"] = "standardize",
) -> str:
    title_rule = (
        "将标题重写为自然、精炼、通顺的简体中文标题（去掉网址、广告词、[4K]/[FHD]、多余符号与重复番号前缀，不编造事实）。"
        if title_style == "concise"
        else "忠实还原日文原标题本意为自然简体中文，仅清理英文误刮内容、网址广告和冗余番号前缀。"
    )
    tag_rule = (
        f"将原始杂乱标签清洗并收敛为 5~8 个高纯度简体中文标准内容标签（优先从以下标准词库选取，可补充准确中文词，严禁输出高清/4K/单作品/独占配信等杂标）：{'、'.join(STANDARD_TAG_TAXONOMY)}。"
        if tag_mode == "standardize"
        else "将原始标签统一为简体中文、去重并剔除网址/分辨率杂标，保留其余有效内容标签。"
    )
    return (
        "你是专业且克制的影视媒体库元数据精修编辑。你只输出严格的 JSON 对象，不要输出任何解释或 Markdown 之外的文字。\n"
        "针对输入数组 items 中的每部作品，输出对应的 items 数组（按原样返回 number 字段用于精确匹配），每个对象包含：\n"
        "- number: 原番号字符串\n"
        f"- title: {title_rule}\n"
        "- outline: 润色为自然通顺、客观可读的简体中文剧情简介（40~160字；若原简介为空，可基于标题/演员/标签写出简短客观介绍，严禁虚构无关情节，去掉推广废话）。\n"
        "- tagline: 一句话看点短评（12~26字简体中文，用于 Emby 详情页顶部展示）。\n"
        "- series: 规范化后的简体中文系列名（若原 series 为空且无明确系列，返回空字符串 \"\"）。\n"
        f"- tags: 字符串数组。{tag_rule}\n"
        '严格返回格式：{"items": [{"number": "...", "title": "...", "outline": "...", "tagline": "...", "series": "...", "tags": ["..."]}]}'
    )


async def polish_nfo_records_with_ai(
    records: list[LibraryNfoRecord],
    *,
    title_style: Literal["concise", "faithful"] = "concise",
    tag_mode: Literal["standardize", "dedup_only"] = "standardize",
) -> tuple[list[dict[str, Any]], str]:
    """分批并发调用 LLM 精修指定 NFO 列表，返回每条改前/改后 Diff（纯预览，绝不写磁盘）。"""
    if not records:
        return [], ""
    if not is_llm_configured():
        return [], "尚未配置 LLM 模型（请在「设置 → 命名模板、翻译与刮削风格」填写 LLM API Host、模型 ID 与 API Key）"

    sys_prompt = build_polish_system_prompt(title_style=title_style, tag_mode=tag_mode)
    batch_size = 5
    batches = [records[i : i + batch_size] for i in range(0, len(records), batch_size)]
    sem = asyncio.Semaphore(2)
    results_map: dict[str, dict[str, Any]] = {}
    errors: list[str] = []

    async def _run_batch(batch: list[LibraryNfoRecord]) -> None:
        async with sem:
            payload = {
                "items": [
                    {
                        "number": r.number,
                        "title": r.title[:160],
                        "originaltitle": r.originaltitle[:160],
                        "actors": r.actor_list[:6],
                        "series": r.series[:80],
                        "studio": r.studio[:60],
                        "tags": r.tags[:25],
                        "outline": r.outline[:400],
                        "originalplot": r.originalplot[:400],
                    }
                    for r in batch
                ]
            }
            parsed, err = await call_llm_json(sys_prompt, payload, temperature=0.25, max_try=2)
            if err or not isinstance(parsed, dict) or not isinstance(parsed.get("items"), list):
                errors.append(err or "AI 返回格式异常")
                for r in batch:
                    results_map[r.nfo_path] = {"ok": False, "error": err or "AI 返回格式异常"}
                return

            by_num: dict[str, dict[str, Any]] = {}
            for row in parsed["items"]:
                if isinstance(row, dict) and row.get("number"):
                    by_num[_norm_num_key(str(row["number"]))] = row

            for idx, r in enumerate(batch):
                ai_row = by_num.get(_norm_num_key(r.number))
                if ai_row is None and idx < len(parsed["items"]) and isinstance(parsed["items"][idx], dict):
                    ai_row = parsed["items"][idx]
                if not ai_row:
                    results_map[r.nfo_path] = {"ok": False, "error": "AI 未返回该条目结果"}
                    continue

                new_title = zhconv.convert(str(ai_row.get("title") or r.title).strip(), "zh-cn")
                new_outline = zhconv.convert(str(ai_row.get("outline") or r.outline).strip(), "zh-cn")
                new_tagline = zhconv.convert(str(ai_row.get("tagline") or r.tagline).strip(), "zh-cn")
                new_series = zhconv.convert(str(ai_row.get("series") if ai_row.get("series") is not None else r.series).strip(), "zh-cn")
                new_tags_str = clean_polished_tags(
                    ai_row.get("tags") if ai_row.get("tags") is not None else r.tags,
                    r.tags,
                    tag_mode=tag_mode,
                )

                before = {
                    "title": r.title,
                    "outline": r.outline,
                    "tag": ",".join(r.tags),
                    "series": r.series,
                    "tagline": r.tagline,
                }
                after = {
                    "title": new_title or r.title,
                    "outline": new_outline or r.outline,
                    "tag": new_tags_str,
                    "series": new_series,
                    "tagline": new_tagline,
                }
                changed = [k for k in ("title", "outline", "tag", "series", "tagline") if before[k] != after[k]]
                results_map[r.nfo_path] = {
                    "ok": True,
                    "error": "",
                    "before": before,
                    "after": after,
                    "changed_fields": changed,
                }

    await asyncio.gather(*[_run_batch(b) for b in batches])

    out: list[dict[str, Any]] = []
    for r in records:
        res = results_map.get(r.nfo_path) or {"ok": False, "error": "未处理"}
        out.append(
            {
                "nfo_path": r.nfo_path,
                "number": r.number,
                "actor": ",".join(r.actor_list),
                "release": r.release,
                "ok": bool(res.get("ok")),
                "error": str(res.get("error") or ""),
                "before": res.get("before")
                or {
                    "title": r.title,
                    "outline": r.outline,
                    "tag": ",".join(r.tags),
                    "series": r.series,
                    "tagline": r.tagline,
                },
                "after": res.get("after")
                or {
                    "title": r.title,
                    "outline": r.outline,
                    "tag": ",".join(r.tags),
                    "series": r.series,
                    "tagline": r.tagline,
                },
                "changed_fields": res.get("changed_fields") or [],
            }
        )
    return out, ("; ".join(dict.fromkeys(errors)) if errors else "")


# ==================== NFO 安全写入与快照一键回滚 ====================


def _snapshot_dir() -> Path:
    return DATA_ROOT / "ai_nfo_snapshots"


def create_nfo_rollback_snapshot(
    *,
    kind: Literal["ai_polish", "actor_merge"],
    label: str,
    nfo_paths: list[Path],
) -> str:
    """在批量改写 NFO 前落盘原始 XML 快照，支持随时 1 秒无损回滚。"""
    snap_dir = _snapshot_dir()
    snap_dir.mkdir(parents=True, exist_ok=True)
    batch_id = f"{datetime.now().strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:6]}"
    entries: list[dict[str, str]] = []
    for p in nfo_paths:
        if p.is_file():
            try:
                entries.append({"nfo_path": p.as_posix(), "xml": p.read_text(encoding="utf-8", errors="replace")})
            except OSError:
                continue

    payload = {
        "batch_id": batch_id,
        "kind": kind,
        "label": label,
        "created_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "count": len(entries),
        "entries": entries,
    }
    target = snap_dir / f"{batch_id}.json"
    tmp = target.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    tmp.replace(target)

    # 仅保留最近 20 个快照批次，防止占空间
    all_snaps = sorted(snap_dir.glob("*.json"), key=lambda x: x.stat().st_mtime, reverse=True)
    for old in all_snaps[_MAX_SNAPSHOT_BATCHES:]:
        try:
            old.unlink()
        except OSError:
            pass
    return batch_id


def list_nfo_rollback_snapshots() -> list[dict[str, Any]]:
    snap_dir = _snapshot_dir()
    if not snap_dir.is_dir():
        return []
    out: list[dict[str, Any]] = []
    for fp in sorted(snap_dir.glob("*.json"), key=lambda x: x.stat().st_mtime, reverse=True)[:_MAX_SNAPSHOT_BATCHES]:
        try:
            raw = json.loads(fp.read_text(encoding="utf-8"))
            out.append(
                {
                    "batch_id": str(raw.get("batch_id") or fp.stem),
                    "kind": str(raw.get("kind") or "ai_polish"),
                    "label": str(raw.get("label") or ""),
                    "created_at": str(raw.get("created_at") or ""),
                    "count": int(raw.get("count") or len(raw.get("entries") or [])),
                }
            )
        except Exception:
            continue
    return out


def restore_nfo_rollback_snapshot(batch_id: str, allowed_dirs: list[Path]) -> tuple[int, list[str]]:
    """按 batch_id 字节级恢复该批次改写前的全部 NFO。"""
    from mdcx.server.api.v1.utils import check_path_access

    clean_id = re.sub(r"[^A-Za-z0-9_-]", "", (batch_id or "").strip())
    snap_file = _snapshot_dir() / f"{clean_id}.json"
    if not clean_id or not snap_file.is_file():
        raise FileNotFoundError(f"回滚快照不存在：{batch_id}")

    raw = json.loads(snap_file.read_text(encoding="utf-8"))
    entries = raw.get("entries") or []
    restored = 0
    errors: list[str] = []
    for ent in entries:
        p_str = str(ent.get("nfo_path") or "").strip()
        xml_text = ent.get("xml")
        if not p_str or not isinstance(xml_text, str):
            continue
        try:
            p = Path(p_str)
            check_path_access(p, *allowed_dirs)
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(xml_text, encoding="utf-8")
            restored += 1
        except Exception as exc:
            errors.append(f"{p_str}: {exc}")
    return restored, errors


def update_nfo_xml_fields(
    existing_xml: bytes,
    *,
    title: str | None = None,
    outline: str | None = None,
    tagline: str | None = None,
    series: str | None = None,
    tags: list[str] | None = None,
    actors: list[str] | None = None,
) -> bytes:
    """无损局部更新 NFO XML 字段（保留封面、评分、发行日等原有节点，同时保持 Emby <set> 系列优先顺序）。"""
    parser = etree.XMLParser(recover=True, remove_blank_text=True)
    root = etree.fromstring(existing_xml, parser=parser) if existing_xml.strip() else None
    if root is None:
        root = etree.Element("movie")
    tree = etree.ElementTree(root)

    def set_text(tag_name: str, val: str):
        el = root.find(tag_name)
        if el is None:
            el = etree.SubElement(root, tag_name)
        el.text = val

    if title is not None:
        set_text("title", title)
    if outline is not None:
        set_text("outline", outline)
        set_text("plot", outline)
    if tagline is not None:
        set_text("tagline", tagline)

    if actors is not None:
        clean_actors = [a.strip() for a in actors if a.strip()]
        # 保存旧演员的 thumb/role 等附加子节点
        old_meta: dict[str, list[etree._Element]] = {}
        for old_el in list(root.findall("actor")):
            aname = (old_el.findtext("name") or "").strip()
            extras = [child for child in old_el if child.tag != "name"]
            if aname and extras and aname not in old_meta:
                old_meta[aname] = extras
            root.remove(old_el)
        for name in clean_actors:
            a_el = etree.SubElement(root, "actor")
            n_el = etree.SubElement(a_el, "name")
            n_el.text = name
            for extra_child in old_meta.get(name, []):
                a_el.append(extra_child)

    if series is not None:
        clean_series = series.strip()
        set_text("series", clean_series)
        if clean_series:
            actor_names = {
                (a.findtext("name") or "").strip()
                for a in root.findall("actor")
                if (a.findtext("name") or "").strip()
            }
            kept_actor_sets: list[str] = []
            for s_el in list(root.findall("set")):
                sn = (s_el.findtext("name") or s_el.text or "").strip()
                if sn and sn in actor_names and sn != clean_series:
                    kept_actor_sets.append(sn)
                root.remove(s_el)
            s_top = etree.SubElement(root, "set")
            s_top_n = etree.SubElement(s_top, "name")
            s_top_n.text = clean_series
            for an in kept_actor_sets:
                s_a = etree.SubElement(root, "set")
                s_a_n = etree.SubElement(s_a, "name")
                s_a_n.text = an

    if tags is not None:
        clean_tags = [t.strip() for t in tags if t.strip()]
        for old_t in list(root.findall("tag")):
            root.remove(old_t)
        for old_g in list(root.findall("genre")):
            root.remove(old_g)
        for t in clean_tags:
            t_el = etree.SubElement(root, "tag")
            t_el.text = t
            g_el = etree.SubElement(root, "genre")
            g_el.text = t

    return etree.tostring(tree, pretty_print=True, xml_declaration=True, encoding="utf-8")


def resolve_local_library_dirs() -> tuple[Path | None, list[Path]]:
    """返回 (vault_dir, legacy_dirs) 供 AI 扫描全库 NFO。"""
    from mdcx.config.extend import get_movie_path_setting
    from mdcx.server.api.v1.studio import resolve_vault_dir

    v_dir: Path | None = None
    try:
        cand = resolve_vault_dir()
        if cand.is_dir():
            v_dir = cand
    except Exception:
        v_dir = None

    legacy_dirs: list[Path] = []
    seen: set[Path] = set()
    raw_succ = (manager.config.success_output_folder or "").strip()
    if raw_succ and not is_webdav_uri(raw_succ):
        p = Path(raw_succ)
        if not p.is_absolute():
            p = get_movie_path_setting().success_folder
        res = p.resolve(strict=False)
        if res.is_dir() and res not in seen:
            seen.add(res)
            legacy_dirs.append(res)

    for raw_lib in manager.config.local_library or []:
        s = str(raw_lib or "").strip()
        if s and not is_webdav_uri(s):
            res = Path(s).resolve(strict=False)
            if res.is_dir() and res not in seen:
                seen.add(res)
                legacy_dirs.append(res)

    return v_dir, legacy_dirs


# ==================== 模块 2：演员别名归一与合并中心 ====================

_JP_SHINJITAI_TO_SC = str.maketrans(
    {
        "亜": "亚",
        "恵": "惠",
        "絵": "绘",
        "実": "实",
        "愛": "爱",
        "桜": "樱",
        "櫻": "樱",
        "沢": "泽",
        "澤": "泽",
        "瀬": "濑",
        "優": "优",
        "華": "华",
        "紗": "纱",
        "楓": "枫",
        "凜": "凛",
        "瑠": "琉",
        "眞": "真",
        "廣": "广",
        "濱": "滨",
        "邊": "边",
        "齊": "齐",
        "國": "国",
        "學": "学",
        "遙": "遥",
        "黒": "黑",
        "島": "岛",
        "嶋": "岛",
        "橋": "桥",
        "蒼": "苍",
        "穂": "穗",
        "咲": "咲",
        "澪": "澪",
        "涼": "凉",
        "鈴": "铃",
        "蓮": "莲",
        "葉": "叶",
        "綾": "绫",
        "織": "织",
        "純": "纯",
        "結": "结",
        "麗": "丽",
        "夢": "梦",
        "聖": "圣",
        "篠": "篠",
        "斉": "齐",
        "斎": "斋",
        "齋": "斋",
    }
)
_ACTOR_STRIP_RE = re.compile(r"[\s·・•\-_.,，、\(\)（）\[\]【】'\"`]+")


def _normalize_actor_text(name: str) -> str:
    s = (name or "").strip().translate(_JP_SHINJITAI_TO_SC)
    s = zhconv.convert(s, "zh-cn")
    return _ACTOR_STRIP_RE.sub("", s).lower()


def _lookup_builtin_actor_zh_cn(name: str) -> str:
    try:
        from mdcx.config.resources import resources

        info = resources.get_actor_data(name)
        zh = str(info.get("zh_cn") or "").strip()
        if zh and info.get("has_name"):
            return zhconv.convert(zh.translate(_JP_SHINJITAI_TO_SC), "zh-cn")
    except Exception:
        pass
    return ""


async def scan_actor_alias_groups(
    records: list[LibraryNfoRecord],
    *,
    use_ai: bool = False,
) -> tuple[list[dict[str, Any]], int, bool, str]:
    """扫描全库 NFO 演员名分裂组（0 Token 本地简繁/日汉字/内置映射表 + 可选 AI 跨语言与旧艺名识别）。"""
    actor_nfos: dict[str, set[str]] = {}
    for rec in records:
        for raw_actor in rec.actor_list:
            clean = raw_actor.strip()
            if not clean or clean in ("未知演员", "未知", "佚名", "Unknown"):
                continue
            actor_nfos.setdefault(clean, set()).add(rec.nfo_path)

    total_unique = len(actor_nfos)
    if total_unique == 0:
        return [], 0, False, ""

    # 1) 本地 0-Token 归一聚类（内置 mapping_actor.xml + 日汉字转简 + 简繁去空白归一）
    buckets: dict[str, list[str]] = {}
    mapped_preferred: dict[str, str] = {}
    for raw_name in actor_nfos:
        builtin_zh = _lookup_builtin_actor_zh_cn(raw_name)
        norm_key = _normalize_actor_text(builtin_zh or raw_name)
        if not norm_key:
            continue
        buckets.setdefault(norm_key, []).append(raw_name)
        if builtin_zh and norm_key not in mapped_preferred:
            mapped_preferred[norm_key] = builtin_zh

    def _pick_target(variants: list[str], preferred: str = "") -> str:
        if preferred:
            return preferred
        # 优先选择已经是规范简体中文且作品数最多的写法
        def _rank(v: str) -> tuple[int, int, int, int]:
            sc = zhconv.convert(v.translate(_JP_SHINJITAI_TO_SC), "zh-cn")
            is_sc = 1 if sc == v and bool(_CJK_RE.search(v)) and not _KANA_RE.search(v) else 0
            has_cjk = 1 if _CJK_RE.search(v) else 0
            return (is_sc, has_cjk, len(actor_nfos.get(v, set())), -len(v))

        best = max(variants, key=_rank)
        return zhconv.convert(best.translate(_JP_SHINJITAI_TO_SC), "zh-cn")

    groups: list[dict[str, Any]] = []
    merged_names: set[str] = set()

    for nk, variants in buckets.items():
        if len(variants) < 2:
            continue
        target = _pick_target(variants, mapped_preferred.get(nk, ""))
        all_nfos: set[str] = set()
        variant_rows = []
        for v in sorted(variants, key=lambda x: len(actor_nfos[x]), reverse=True):
            nfos = actor_nfos[v]
            all_nfos.update(nfos)
            variant_rows.append({"name": v, "count": len(nfos)})
            merged_names.add(v)
        groups.append(
            {
                "group_id": f"local-{nk}",
                "target_name": target,
                "variants": variant_rows,
                "affected_movies": len(all_nfos),
                "source": "local",
                "reason": "简繁 / 日文异体字 / 内置演员映射表自动识别为同一人",
            }
        )

    # 2) 可选 AI 辅助：挖掘英文艺名、片假名与改名前旧艺名
    ai_used = False
    ai_msg = ""
    if use_ai:
        if not is_llm_configured():
            ai_msg = "尚未配置 LLM，已仅使用本地规则扫描"
        else:
            unmerged = [n for n in actor_nfos if n not in merged_names]
            # 优先送入带英文字母/假名以及高频演员名（最多 180 个以控制 Token）
            unmerged.sort(
                key=lambda n: (
                    1 if (_LATIN_RE.search(n) or _KANA_RE.search(n)) else 0,
                    len(actor_nfos[n]),
                ),
                reverse=True,
            )
            candidates = unmerged[:180]
            if len(candidates) >= 2:
                sys_prompt = (
                    "你是精通日本与华语影视演员资料的档案专家。你只输出严格的 JSON 对象，不要解释。\n"
                    "从给定演员名称数组中，找出**高度确定属于同一位演员**的别名分组（如英文罗马音与中文名、旧艺名与现用名、不同汉字译名）。\n"
                    "严禁把不同演员错误合并；拿不准的宁可忽略。\n"
                    '输出格式：{"groups": [{"target": "最常用简体中文艺名", "aliases": ["原列表里的写法1", "原列表里的写法2"], "reason": "简短合并理由"}]}'
                )
                parsed, err = await call_llm_json(sys_prompt, {"actors": candidates}, temperature=0.1, max_try=2)
                if err:
                    ai_msg = err
                elif isinstance(parsed, dict) and isinstance(parsed.get("groups"), list):
                    ai_used = True
                    valid_set = set(candidates)
                    ai_claimed: set[str] = set()
                    added_ai = 0
                    for idx, g in enumerate(parsed["groups"]):
                        if not isinstance(g, dict):
                            continue
                        raw_aliases = [
                            str(a).strip()
                            for a in (g.get("aliases") or [])
                            if str(a).strip() in valid_set and str(a).strip() not in ai_claimed
                        ]
                        raw_aliases = list(dict.fromkeys(raw_aliases))
                        if len(raw_aliases) < 2:
                            continue
                        target = zhconv.convert(str(g.get("target") or raw_aliases[0]).strip(), "zh-cn")
                        all_nfos = set()
                        v_rows = []
                        for a in sorted(raw_aliases, key=lambda x: len(actor_nfos[x]), reverse=True):
                            ai_claimed.add(a)
                            all_nfos.update(actor_nfos[a])
                            v_rows.append({"name": a, "count": len(actor_nfos[a])})
                        groups.append(
                            {
                                "group_id": f"ai-{idx}-{_normalize_actor_text(target)[:16]}",
                                "target_name": target,
                                "variants": v_rows,
                                "affected_movies": len(all_nfos),
                                "source": "ai",
                                "reason": str(g.get("reason") or "AI 识别为同一演员的不同艺名/语种写法"),
                            }
                        )
                        added_ai += 1
                    ai_msg = f"AI 额外识别出 {added_ai} 组跨语种/旧艺名分裂演员"

    groups.sort(key=lambda g: g["affected_movies"], reverse=True)
    return groups, total_unique, ai_used, ai_msg


# ==================== 模块 3：AI 大白话语义搜片 & 相似作品推荐 ====================

_YEAR_AFTER_RE = re.compile(r"(20\d{2})\s*年?(?:以后|之后|后|起|\+)")
_YEAR_BEFORE_RE = re.compile(r"(20\d{2})\s*年?(?:以前|之前|前)")
_YEAR_RANGE_RE = re.compile(r"(20\d{2})\s*[-~～到至]\s*(20\d{2})")
_YEAR_EXACT_RE = re.compile(r"(20\d{2})\s*年?")
_NUM_REF_RE = re.compile(r"\b([A-Za-z]{2,7}-\d{2,5})\b")


def _extract_cjk_terms(text: str) -> set[str]:
    clean = zhconv.convert((text or "").strip(), "zh-cn").lower()
    words: set[str] = set()
    # 英文/数字词元
    for m in re.findall(r"[a-z0-9]{2,}", clean):
        words.add(m)
    # 中文连续段提取 2-gram 与短词
    for seg in re.findall(r"[\u4e00-\u9fff]{2,}", clean):
        if len(seg) <= 4:
            words.add(seg)
        for i in range(len(seg) - 1):
            words.add(seg[i : i + 2])
    return words


def _parse_local_search_intent(query: str) -> dict[str, Any]:
    q_sc = zhconv.convert((query or "").strip(), "zh-cn")
    min_year: int | None = None
    max_year: int | None = None

    m_range = _YEAR_RANGE_RE.search(q_sc)
    if m_range:
        min_year = int(m_range.group(1))
        max_year = int(m_range.group(2))
    else:
        m_after = _YEAR_AFTER_RE.search(q_sc)
        if m_after:
            min_year = int(m_after.group(1))
        m_before = _YEAR_BEFORE_RE.search(q_sc)
        if m_before:
            max_year = int(m_before.group(1))
        if min_year is None and max_year is None:
            m_exact = _YEAR_EXACT_RE.search(q_sc)
            if m_exact:
                min_year = int(m_exact.group(1))
                max_year = min_year

    require_sub = any(k in q_sc for k in ("中字", "中文字幕", "带字幕", "有字幕"))
    anchor_nums = [m.upper() for m in _NUM_REF_RE.findall(q_sc)]

    # 切分自然语言关键词，去掉常见口语停用词
    stripped = _YEAR_RANGE_RE.sub(" ", q_sc)
    stripped = _YEAR_AFTER_RE.sub(" ", stripped)
    stripped = _YEAR_BEFORE_RE.sub(" ", stripped)
    stripped = _YEAR_EXACT_RE.sub(" ", stripped)
    stop_words = {
        "找",
        "帮我",
        "给我",
        "推荐",
        "片子",
        "影片",
        "电影",
        "作品",
        "风格",
        "类似",
        "像",
        "的",
        "有",
        "带",
        "中字",
        "中文字幕",
        "带字幕",
        "有字幕",
        "一些",
        "几部",
        "那部",
        "关于",
        "偏向",
        "向",
    }
    raw_tokens = [tok.strip() for tok in re.split(r"[\s,，、/|+]+", stripped) if tok.strip()]
    keywords: list[str] = []
    for tok in raw_tokens:
        cleaned = tok
        for sw in stop_words:
            if cleaned == sw:
                cleaned = ""
                break
        if cleaned and len(cleaned) >= 1 and cleaned not in keywords:
            keywords.append(cleaned)

    return {
        "min_year": min_year,
        "max_year": max_year,
        "require_sub": require_sub,
        "anchor_numbers": anchor_nums,
        "keywords": keywords,
        "exclude_keywords": [],
    }


def _record_to_preview_dict(rec: LibraryNfoRecord) -> dict[str, Any]:
    return {
        "nfo_path": rec.nfo_path,
        "folder_path": rec.folder_path,
        "source": rec.source,
        "number": rec.number,
        "title": rec.title or rec.number,
        "originaltitle": rec.originaltitle,
        "actor": ",".join(rec.actor_list),
        "release": rec.release,
        "year": rec.year,
        "studio": rec.studio,
        "series": rec.series,
        "tag": ",".join(rec.tags),
        "outline": rec.outline,
        "tagline": rec.tagline,
        "has_sub": rec.has_sub,
        "poster_path": rec.poster_path,
        "thumb_path": rec.thumb_path,
    }


def find_similar_library_works(
    records: list[LibraryNfoRecord],
    *,
    nfo_path: str = "",
    number: str = "",
    limit: int = 10,
) -> tuple[LibraryNfoRecord | None, list[dict[str, Any]]]:
    """基于 IDF 加权标签、同系列、同演员、同厂牌与剧情词元重叠，秒级召回库内最相似作品（0 Token）。"""
    import math

    anchor: LibraryNfoRecord | None = None
    target_canon = _canonical_num(number) if number else ""
    clean_path = (nfo_path or "").strip()
    for r in records:
        if clean_path and r.nfo_path == clean_path:
            anchor = r
            break
        if target_canon and r.canonical_number == target_canon:
            anchor = r
            break
    if anchor is None:
        return None, []

    total_docs = max(1, len(records))
    tag_df: dict[str, int] = {}
    for r in records:
        for t in {zhconv.convert(x.strip(), "zh-cn").lower() for x in r.tags if x.strip()}:
            tag_df[t] = tag_df.get(t, 0) + 1

    anchor_tags = {
        zhconv.convert(x.strip(), "zh-cn").lower(): zhconv.convert(x.strip(), "zh-cn")
        for x in anchor.tags
        if x.strip() and x.strip().lower() not in NOISE_TAGS_LOWER
    }
    anchor_actors = {_normalize_actor_text(a): a for a in anchor.actor_list if a.strip()}
    anchor_series = zhconv.convert(anchor.series.strip(), "zh-cn").lower() if anchor.series else ""
    anchor_studio = zhconv.convert(anchor.studio.strip(), "zh-cn").lower() if anchor.studio else ""
    anchor_terms = _extract_cjk_terms(f"{anchor.title} {anchor.outline}")
    anchor_year = int(anchor.year) if anchor.year.isdigit() else None

    scored: list[tuple[float, LibraryNfoRecord, list[str]]] = []
    for r in records:
        if r.nfo_path == anchor.nfo_path or (anchor.canonical_number and r.canonical_number == anchor.canonical_number):
            continue
        score = 0.0
        reasons: list[str] = []

        # 1) 同系列
        r_series = zhconv.convert(r.series.strip(), "zh-cn").lower() if r.series else ""
        if anchor_series and r_series and anchor_series == r_series:
            score += 32.0
            reasons.append(f"同系列：{r.series}")

        # 2) 同演员
        r_actors = {_normalize_actor_text(a): a for a in r.actor_list if a.strip()}
        shared_actors = [anchor_actors[k] for k in anchor_actors if k in r_actors]
        if shared_actors:
            score += 24.0
            reasons.append(f"同演员：{'、'.join(shared_actors[:2])}")

        # 3) IDF 加权共同标签
        r_tags = {zhconv.convert(x.strip(), "zh-cn").lower() for x in r.tags if x.strip()}
        shared_tag_names: list[tuple[float, str]] = []
        for tk, disp in anchor_tags.items():
            if tk in r_tags:
                idf = math.log((total_docs + 1) / (tag_df.get(tk, 1) + 1)) + 1.0
                shared_tag_names.append((idf, disp))
        if shared_tag_names:
            shared_tag_names.sort(reverse=True)
            tag_pts = min(42.0, sum(w * 7.5 for w, _ in shared_tag_names[:6]))
            score += tag_pts
            reasons.append("共同标签：" + "、".join(name for _, name in shared_tag_names[:4]))

        # 4) 同厂牌
        r_studio = zhconv.convert(r.studio.strip(), "zh-cn").lower() if r.studio else ""
        if anchor_studio and r_studio and anchor_studio == r_studio:
            score += 10.0
            reasons.append(f"同厂牌：{r.studio}")

        # 5) 标题/简介语义词元重叠
        if anchor_terms:
            r_terms = _extract_cjk_terms(f"{r.title} {r.outline}")
            overlap = anchor_terms & r_terms
            if overlap:
                score += min(16.0, len(overlap) * 2.5)

        # 6) 相近年代微加分
        if anchor_year and r.year.isdigit() and abs(int(r.year) - anchor_year) <= 2:
            score += 4.0

        if score >= 8.0:
            scored.append((score, r, reasons))

    scored.sort(key=lambda x: (x[0], x[1].release), reverse=True)
    top = scored[: max(1, min(limit, 30))]
    max_s = top[0][0] if top else 1.0
    results = []
    for s, r, rs in top:
        pct = min(99, max(45, int((s / max(max_s, 45.0)) * 96)))
        results.append(
            {
                **_record_to_preview_dict(r),
                "match_score": pct,
                "match_reason": " · ".join(rs[:3]) if rs else "题材与风格相近",
            }
        )
    return anchor, results


async def semantic_search_library(
    records: list[LibraryNfoRecord],
    *,
    query: str,
    limit: int = 20,
    use_ai: bool = True,
) -> tuple[list[dict[str, Any]], bool, str, list[str]]:
    """AI 大白话语义搜片：本地快速意图标注 + 可选 LLM 同义扩词与候选重排并给出匹配理由。"""
    q = (query or "").strip()
    if not q or not records:
        return [], False, "", []

    intent = _parse_local_search_intent(q)
    ai_used = False
    ai_note = ""
    expanded_terms: list[str] = list(intent["keywords"])
    exclude_terms: list[str] = list(intent["exclude_keywords"])

    # Step 1：可选 LLM 意图解析与同义词扩展
    if use_ai and is_llm_configured():
        exp_sys = (
            "你是私人影视片库的搜索意图解析助手。只输出严格 JSON，不要解释。\n"
            "把用户的中文大白话搜片需求拆解为结构化检索条件与扩展同义词（简中）：\n"
            '- min_year: 整数或 null（如"2023年后"填2023）\n'
            "- max_year: 整数或 null\n"
            "- require_sub: 布尔（用户明确要求中字时为 true）\n"
            "- keywords: 5~12 个高相关中文搜索词与近义标签词（如“职场”可扩展出“OL/办公室/女上司/秘书”）\n"
            "- exclude: 明确排除的词数组\n"
            '格式：{"min_year": null, "max_year": null, "require_sub": false, "keywords": ["..."], "exclude": []}'
        )
        parsed, err = await call_llm_json(exp_sys, {"query": q}, temperature=0.15, max_try=1)
        if not err and isinstance(parsed, dict):
            ai_used = True
            if isinstance(parsed.get("min_year"), int) and intent["min_year"] is None:
                intent["min_year"] = parsed["min_year"]
            if isinstance(parsed.get("max_year"), int) and intent["max_year"] is None:
                intent["max_year"] = parsed["max_year"]
            if parsed.get("require_sub") is True:
                intent["require_sub"] = True
            for kw in parsed.get("keywords") or []:
                s = zhconv.convert(str(kw).strip(), "zh-cn")
                if s and s not in expanded_terms:
                    expanded_terms.append(s)
            for ex in parsed.get("exclude") or []:
                s = zhconv.convert(str(ex).strip(), "zh-cn")
                if s and s not in exclude_terms:
                    exclude_terms.append(s)
        elif err:
            ai_note = f"AI 扩词降级为本地搜索：{err}"

    # 若查询里提到了参考番号（如“类似 SSIS-001”），顺便纳入相似作品加分
    anchor_bonus: dict[str, float] = {}
    for ref_num in intent["anchor_numbers"]:
        _, sim_rows = find_similar_library_works(records, number=ref_num, limit=30)
        for sr in sim_rows:
            anchor_bonus[sr["nfo_path"]] = max(anchor_bonus.get(sr["nfo_path"], 0.0), float(sr["match_score"]) * 0.5)

    min_y = intent["min_year"]
    max_y = intent["max_year"]
    req_sub = bool(intent["require_sub"])
    kw_low = [zhconv.convert(k, "zh-cn").lower() for k in expanded_terms if k.strip()]
    ex_low = [zhconv.convert(k, "zh-cn").lower() for k in exclude_terms if k.strip()]

    # Step 2：毫秒级本地加权召回
    scored: list[tuple[float, LibraryNfoRecord, list[str]]] = []
    for rec in records:
        rec_year = int(rec.year) if rec.year.isdigit() else None
        if min_y is not None and (rec_year is None or rec_year < min_y):
            continue
        if max_y is not None and (rec_year is None or rec_year > max_y):
            continue

        sc_title = zhconv.convert(rec.title, "zh-cn").lower()
        sc_outline = zhconv.convert(f"{rec.outline} {rec.tagline}", "zh-cn").lower()
        sc_actors = [zhconv.convert(a, "zh-cn").lower() for a in rec.actor_list]
        sc_tags = [zhconv.convert(t, "zh-cn").lower() for t in rec.tags]
        sc_series = zhconv.convert(rec.series, "zh-cn").lower()
        sc_studio = zhconv.convert(rec.studio, "zh-cn").lower()
        sc_all = f"{rec.number.lower()} {sc_title} {sc_outline} {' '.join(sc_actors)} {' '.join(sc_tags)} {sc_series} {sc_studio}"

        if any(ex in sc_all for ex in ex_low):
            continue

        pts = anchor_bonus.get(rec.nfo_path, 0.0)
        hits: list[str] = []
        if pts > 0:
            hits.append("与参考番号风格相近")

        if req_sub:
            if rec.has_sub:
                pts += 22.0
                hits.append("含中文字幕")
            else:
                pts -= 18.0

        for k in kw_low:
            if not k:
                continue
            if k in rec.number.lower():
                pts += 55.0
                hits.append(f"番号匹配 {rec.number}")
            elif any(k in a for a in sc_actors):
                pts += 40.0
                hits.append(f"演员匹配 {k}")
            elif any(k in t for t in sc_tags):
                pts += 24.0
                hits.append(f"标签命中「{k}」")
            elif k in sc_series or k in sc_studio:
                pts += 20.0
                hits.append(f"系列/厂牌命中「{k}」")
            elif k in sc_title:
                pts += 18.0
                hits.append(f"标题命中「{k}」")
            elif k in sc_outline:
                pts += 12.0
                hits.append(f"简介命中「{k}」")

        # 仅当用户仅限定年份/字幕（无文本词）时，满足过滤即可入选
        if not kw_low and not anchor_bonus:
            if (min_y is not None or max_y is not None or req_sub) and (not req_sub or rec.has_sub):
                pts += 30.0
                if rec_year:
                    hits.append(f"{rec_year}年")

        if pts > 0:
            scored.append((pts, rec, list(dict.fromkeys(hits))))

    scored.sort(key=lambda x: (x[0], x[1].release), reverse=True)
    recall_top = scored[: max(limit, 20)]

    if not recall_top:
        return [], ai_used, ai_note or "未找到匹配的库内作品，可尝试放宽年份或关键词", expanded_terms

    # Step 3：可选 AI 精排并生成人性化中文推荐理由
    rerank_map: dict[str, tuple[int, str]] = {}
    if use_ai and is_llm_configured() and len(recall_top) >= 1:
        rerank_sys = (
            "你是私人片库检索专家。根据用户搜片描述，从候选片单中选出最匹配的作品并给出 1 句简短精准的中文匹配理由（10~28字）。\n"
            '严格输出 JSON：{"matches": [{"number": "番号", "score": 92, "reason": "匹配理由"}]}'
        )
        cand_payload = {
            "query": q,
            "candidates": [
                {
                    "number": r.number,
                    "title": r.title[:80],
                    "actor": ",".join(r.actor_list[:3]),
                    "year": r.year,
                    "series": r.series[:40],
                    "has_sub": r.has_sub,
                    "tags": r.tags[:10],
                    "outline": r.outline[:120],
                }
                for _, r, _ in recall_top[:18]
            ],
        }
        parsed_rr, err_rr = await call_llm_json(rerank_sys, cand_payload, temperature=0.15, max_try=1)
        if not err_rr and isinstance(parsed_rr, dict) and isinstance(parsed_rr.get("matches"), list):
            ai_used = True
            for m in parsed_rr["matches"]:
                if isinstance(m, dict) and m.get("number"):
                    nk = _norm_num_key(str(m["number"]))
                    sc = int(m.get("score") or 80)
                    rs = str(m.get("reason") or "").strip()
                    rerank_map[nk] = (max(1, min(99, sc)), rs)

    max_local = recall_top[0][0] or 1.0
    final_items: list[dict[str, Any]] = []
    for pts, rec, hits in recall_top:
        nk = _norm_num_key(rec.number)
        if nk in rerank_map:
            score_val, reason_str = rerank_map[nk]
        else:
            score_val = min(96, max(45, int((pts / max(max_local, 40.0)) * 92)))
            reason_str = " · ".join(hits[:3]) if hits else "综合匹配"
        final_items.append(
            {
                **_record_to_preview_dict(rec),
                "match_score": score_val,
                "match_reason": reason_str or "综合匹配",
            }
        )

    final_items.sort(key=lambda x: (x["match_score"], x["release"]), reverse=True)
    return final_items[:limit], ai_used, ai_note, expanded_terms


# ==================== 模块 4：AI 主题策展合集 & Emby 口味雷达 ====================

_LOCAL_THEME_BLUEPRINTS: tuple[tuple[str, str, str, tuple[str, ...]], ...] = (
    ("剧情向精选馆", "注重故事铺陈、情感张力与完整叙事的高口碑长篇作品", "剧情", ("剧情", "故事", "纯爱", "悬疑", "治愈", "喜剧")),
    ("职场与制服主题墙", "汇聚办公室、OL、空姐、护士与各类制服设定作品", "职场", ("职场", "ol", "制服", "空姐", "护士", "女仆", "老师", "黑丝", "丝袜")),
    ("温泉与旅行物语", "以温泉旅馆、度假旅行与独处时光为背景的氛围感合集", "氛围", ("温泉", "旅行", "酒店", "度假", "合宿", "和服")),
    ("经典出道与纪念馆", "记录人气演员初次亮相、里程碑与引退纪念的珍藏作品", "纪念", ("出道作", "新人", "出道", "引退作", "纪念", "精选")),
    ("校园与青春回忆", "校园日常、清纯少女与青春系题材合集", "青春", ("校园", "学生", "少女", "清纯", "短发")),
    ("家庭与人妻剧情集", "围绕家庭关系、情感纠葛与成熟魅力展开的主题合集", "情感", ("人妻", "熟女", "家庭", "出轨", "ntr")),
)


async def propose_ai_theme_collections(
    records: list[LibraryNfoRecord],
    *,
    emby_id_by_canon: dict[str, str] | None = None,
    min_items: int = 2,
    use_ai: bool = True,
) -> tuple[list[dict[str, Any]], bool, str]:
    """跨系列提案主题策展合集（优先 LLM 通读片库策展，未配 LLM 时自动提供高纯度本地主题策展）。"""
    if not records:
        return [], False, "当前片库暂无可策展的 NFO 作品"

    emby_map = emby_id_by_canon or {}
    rec_by_norm: dict[str, LibraryNfoRecord] = {}
    for r in records:
        nk = _norm_num_key(r.number)
        if nk and nk not in rec_by_norm:
            rec_by_norm[nk] = r
        if r.canonical_number and r.canonical_number not in rec_by_norm:
            rec_by_norm[r.canonical_number] = r

    def _build_theme_entry(
        theme_id: str,
        name: str,
        desc: str,
        badge: str,
        matched_recs: list[LibraryNfoRecord],
        source: Literal["ai", "local"],
    ) -> dict[str, Any]:
        items_out = []
        emby_matched = 0
        for r in matched_recs:
            eid = emby_map.get(r.canonical_number, "")
            if eid:
                emby_matched += 1
            items_out.append(
                {
                    "number": r.number,
                    "title": r.title or r.number,
                    "actor": ",".join(r.actor_list),
                    "release": r.release,
                    "nfo_path": r.nfo_path,
                    "emby_id": eid,
                }
            )
        return {
            "theme_id": theme_id,
            "name": name,
            "description": desc,
            "badge": badge,
            "source": source,
            "total_count": len(items_out),
            "emby_matched_count": emby_matched,
            "items": items_out,
        }

    themes: list[dict[str, Any]] = []
    ai_used = False
    ai_msg = ""

    if use_ai and is_llm_configured() and len(records) >= min_items:
        sample = records[:220]
        catalog = [
            {
                "n": r.number,
                "t": (r.title or "")[:55],
                "a": ",".join(r.actor_list[:2]),
                "y": r.year,
                "s": (r.series or "")[:24],
                "g": [t for t in r.tags if t.strip().lower() not in NOISE_TAGS_LOWER][:6],
            }
            for r in sample
        ]
        sys_prompt = (
            "你是品位出众的私人影展策展人。你只输出严格的 JSON 对象，不要任何解释。\n"
            "根据用户的片库目录，策划 4~7 个**跨系列、跨厂牌、富有主题美感的虚拟合集**（例如按氛围、题材、职业设定、年代或出道纪念归类；不要机械照抄原始系列名）。\n"
            f"每个合集至少包含 {min_items} 部真实存在于输入中的番号（严格使用输入里的 n 字段，绝不编造番号）。\n"
            '输出格式：{"themes": [{"name": "简短优雅的中文合集名(4~14字)", "badge": "2~4字主题标签", "description": "一句话策展引言(15~45字)", "numbers": ["SSIS-001", "..."]}]}'
        )
        parsed, err = await call_llm_json(sys_prompt, {"catalog": catalog}, temperature=0.45, max_try=2)
        if err:
            ai_msg = f"AI 策展降级为本地主题提案：{err}"
        elif isinstance(parsed, dict) and isinstance(parsed.get("themes"), list):
            ai_used = True
            for idx, th in enumerate(parsed["themes"]):
                if not isinstance(th, dict):
                    continue
                name = zhconv.convert(str(th.get("name") or "").strip(), "zh-cn")
                if not name:
                    continue
                seen_nfo: set[str] = set()
                matched: list[LibraryNfoRecord] = []
                for raw_num in th.get("numbers") or []:
                    nk = _norm_num_key(str(raw_num))
                    rec = rec_by_norm.get(nk) or rec_by_norm.get(_canonical_num(str(raw_num)))
                    if rec and rec.nfo_path not in seen_nfo:
                        seen_nfo.add(rec.nfo_path)
                        matched.append(rec)
                if len(matched) < min_items:
                    continue
                themes.append(
                    _build_theme_entry(
                        f"ai-theme-{idx}",
                        name,
                        zhconv.convert(str(th.get("description") or "").strip(), "zh-cn") or "AI 跨系列主题精选合集",
                        zhconv.convert(str(th.get("badge") or "精选").strip(), "zh-cn")[:6],
                        matched,
                        "ai",
                    )
                )
            ai_msg = f"AI 已为你的片库策划 {len(themes)} 个跨系列主题合集"

    # 本地兜底（未配 LLM 或 AI 返回空时）：按高纯度主题词典自动聚合
    if not themes:
        for idx, (t_name, t_desc, t_badge, kw_tuple) in enumerate(_LOCAL_THEME_BLUEPRINTS):
            matched_recs: list[LibraryNfoRecord] = []
            for r in records:
                blob = zhconv.convert(f"{r.title} {' '.join(r.tags)} {r.outline}", "zh-cn").lower()
                if any(kw in blob for kw in kw_tuple):
                    matched_recs.append(r)
            if len(matched_recs) >= min_items:
                themes.append(_build_theme_entry(f"local-theme-{idx}", t_name, t_desc, t_badge, matched_recs[:80], "local"))

    themes.sort(key=lambda x: x["total_count"], reverse=True)
    return themes, ai_used, ai_msg


async def fetch_emby_user_watch_data() -> tuple[bool, str, list[dict[str, Any]]]:
    """直连读取 Emby/Jellyfin 用户的播放次数、已看状态与红心收藏数据（自动解析默认 UserId）。"""
    import urllib.parse

    from mdcx.tools.emby_actor_image import _build_emby_base_prefix

    eff_type = (manager.config.server_type or "emby").lower()
    eff_url = str(manager.config.emby_url or "").strip().rstrip("/")
    eff_key = (manager.config.api_key or "").strip()
    eff_uid = (manager.config.user_id or "").strip()
    if not eff_url or not eff_key:
        return False, "未配置 Emby/Jellyfin，当前基于本地片库元数据生成收藏画像", []

    base, prefix, server_label = _build_emby_base_prefix(eff_type, eff_url)
    q_key = urllib.parse.quote(eff_key, safe="")

    try:
        async with httpx.AsyncClient(verify=False, trust_env=False, timeout=15.0) as hc:
            if not eff_uid:
                u_resp = await hc.get(f"{base}{prefix}/Users?api_key={q_key}")
                if u_resp.status_code < 400:
                    users = u_resp.json()
                    if isinstance(users, list) and users:
                        # 优先管理员或第一个有效用户
                        admin = next((u for u in users if isinstance(u, dict) and (u.get("Policy") or {}).get("IsAdministrator")), None)
                        chosen = admin or users[0]
                        eff_uid = str(chosen.get("Id") or "").strip()

            if not eff_uid:
                return False, f"无法自动获取 {server_label} User ID，请在「设置 → Emby」填写 User ID", []

            url = (
                f"{base}{prefix}/Users/{urllib.parse.quote(eff_uid, safe='')}/Items"
                f"?api_key={q_key}&Recursive=true&IncludeItemTypes=Movie"
                f"&Fields=Path,OriginalTitle,Studios,ProductionYear,UserData&Limit=5000"
            )
            resp = await hc.get(url)
            if resp.status_code >= 400:
                return False, f"{server_label} 读取观看与收藏记录失败 (HTTP {resp.status_code})", []
            data = resp.json()
            items = data.get("Items", []) if isinstance(data, dict) else []
            return True, f"已同步 {server_label} 观影行为与红心收藏（{len(items)} 部影片）", items
    except Exception as exc:
        return False, f"{server_label} 连接失败（{exc}），已回退本地片库画像", []


async def build_taste_radar(
    records: list[LibraryNfoRecord],
    *,
    emby_items: list[dict[str, Any]] | None = None,
    emby_connected: bool = False,
    emby_message: str = "",
    use_ai: bool = True,
) -> dict[str, Any]:
    """结合 Emby 红心收藏/播放记录与本地目录 C 片库，生成个人观影口味画像 + 硬盘未看遗珠 Top 12。"""
    from collections import Counter

    rec_by_canon: dict[str, LibraryNfoRecord] = {}
    for r in records:
        if r.canonical_number and r.canonical_number not in rec_by_canon:
            rec_by_canon[r.canonical_number] = r

    # 映射 Emby 用户行为到规范番号
    fav_canons: set[str] = set()
    played_canons: dict[str, int] = {}
    emby_id_map: dict[str, str] = {}

    for em in emby_items or []:
        if not isinstance(em, dict):
            continue
        raw_path = str(em.get("Path") or "").strip()
        num = ""
        for cand in (Path(raw_path).name if raw_path else "", str(em.get("Name") or ""), str(em.get("OriginalTitle") or "")):
            if cand:
                n = (get_file_number(cand, manager.config.string) or "").strip()
                if n:
                    num = n
                    break
        canon = _canonical_num(num)
        if not canon:
            continue
        eid = str(em.get("Id") or "").strip()
        if eid:
            emby_id_map[canon] = eid
        ud = em.get("UserData") if isinstance(em.get("UserData"), dict) else {}
        is_fav = bool(ud.get("IsFavorite"))
        play_cnt = int(ud.get("PlayCount") or 0)
        played = bool(ud.get("Played")) or play_cnt > 0
        if is_fav:
            fav_canons.add(canon)
        if played:
            played_canons[canon] = max(1, play_cnt)

    # 判断信号源：优先使用真实 Emby 红心/播放权重；若暂无播放/收藏记录，则退化为全库收藏偏好统计
    has_watch_signals = bool(fav_canons or played_canons)
    actor_weights: Counter[str] = Counter()
    tag_weights: Counter[str] = Counter()
    studio_weights: Counter[str] = Counter()
    year_weights: Counter[str] = Counter()
    sub_weighted = 0.0
    total_weight = 0.0

    for r in records:
        c = r.canonical_number
        if has_watch_signals:
            w = 0.0
            if c in fav_canons:
                w += 3.5
            if c in played_canons:
                w += 1.0 + min(3.0, played_canons[c] * 0.6)
            if w <= 0:
                continue
        else:
            w = 1.0

        total_weight += w
        if r.has_sub:
            sub_weighted += w
        for a in r.actor_list:
            clean_a = a.strip()
            if clean_a and clean_a not in ("未知演员", "未知", "佚名"):
                actor_weights[clean_a] += w
        for t in r.tags:
            sc_t = zhconv.convert(t.strip(), "zh-cn")
            if sc_t and sc_t.lower() not in NOISE_TAGS_LOWER and sc_t not in CORE_PRESERVED_TAGS:
                tag_weights[sc_t] += w
        if r.studio:
            studio_weights[r.studio.strip()] += w
        if r.year and r.year.isdigit():
            year_weights[r.year] += w

    top_actors = [{"name": k, "weight": round(v, 1)} for k, v in actor_weights.most_common(8)]
    top_tags = [{"name": k, "weight": round(v, 1)} for k, v in tag_weights.most_common(12)]
    top_studios = [{"name": k, "weight": round(v, 1)} for k, v in studio_weights.most_common(6)]
    top_years = [{"name": k, "weight": round(v, 1)} for k, v in year_weights.most_common(5)]
    sub_ratio = round((sub_weighted / total_weight) * 100, 1) if total_weight > 0 else 0.0

    # 为库内「未观看/未红心」影片打分，挑出 Top 12 硬盘遗珠
    max_actor_w = top_actors[0]["weight"] if top_actors else 1.0
    max_tag_w = top_tags[0]["weight"] if top_tags else 1.0
    max_studio_w = top_studios[0]["weight"] if top_studios else 1.0

    unwatched_pool = [
        r for r in records if not (r.canonical_number in fav_canons or r.canonical_number in played_canons)
    ]
    scored_gems: list[tuple[float, LibraryNfoRecord, list[str]]] = []
    for r in unwatched_pool:
        pts = 0.0
        reasons: list[str] = []

        matched_actors = [a for a in r.actor_list if actor_weights.get(a, 0) > 0]
        if matched_actors:
            best_a = max(matched_actors, key=lambda x: actor_weights[x])
            pts += 34.0 * (actor_weights[best_a] / max(1.0, max_actor_w))
            reasons.append(f"偏爱演员：{best_a}")

        matched_tags = []
        for t in r.tags:
            sc_t = zhconv.convert(t.strip(), "zh-cn")
            if tag_weights.get(sc_t, 0) > 0:
                matched_tags.append((tag_weights[sc_t], sc_t))
        if matched_tags:
            matched_tags.sort(reverse=True)
            tag_score = sum(min(12.0, (w / max(1.0, max_tag_w)) * 12.0) for w, _ in matched_tags[:4])
            pts += tag_score
            reasons.append("契合题材：" + "、".join(name for _, name in matched_tags[:3]))

        if r.studio and studio_weights.get(r.studio.strip(), 0) > 0:
            pts += 12.0 * (studio_weights[r.studio.strip()] / max(1.0, max_studio_w))
            reasons.append(f"常看厂牌：{r.studio.strip()}")

        if r.has_sub and sub_ratio >= 45.0:
            pts += 8.0
            reasons.append("含中文字幕")

        if pts > 0:
            scored_gems.append((pts, r, reasons))

    scored_gems.sort(key=lambda x: (x[0], x[1].release), reverse=True)
    top_gems_raw = scored_gems[:12]

    # 可选 AI 生成品味称号、画像评语与逐条推荐语
    ai_used = False
    persona_title = "私人片库收藏家"
    persona_summary = (
        f"基于你的 {'Emby 红心收藏与播放记录' if has_watch_signals else '本地片库收藏分布'}，"
        f"最常关注 {', '.join(x['name'] for x in top_actors[:3]) or '多元演员'}，"
        f"核心偏好标签集中在 {', '.join(x['name'] for x in top_tags[:4]) or '综合题材'}。"
    )
    ai_pitches: dict[str, str] = {}

    if use_ai and is_llm_configured() and (top_actors or top_tags):
        sys_prompt = (
            "你是幽默克制、品位在线的私人影视策展顾问。只输出严格的 JSON，不要额外解释。\n"
            "根据用户的观影偏好统计和未看遗珠候选，输出：\n"
            "- persona_title: 4~12 字有趣的中文品味称号（如「剧情至上的细腻派策展人」）\n"
            "- persona_summary: 2 句精炼中文画像点评（50~110字）\n"
            "- pitches: 数组，为每部遗珠写一句 14~32 字的个性化推荐语：[{\"number\": \"...\", \"pitch\": \"...\"}]\n"
            '格式：{"persona_title": "...", "persona_summary": "...", "pitches": [{"number": "...", "pitch": "..."}]}'
        )
        payload = {
            "source_mode": "emby_watch_history" if has_watch_signals else "local_library_collection",
            "top_actors": top_actors[:6],
            "top_tags": top_tags[:10],
            "top_studios": top_studios[:5],
            "sub_ratio_pct": sub_ratio,
            "unwatched_candidates": [
                {
                    "number": r.number,
                    "title": r.title[:60],
                    "actor": ",".join(r.actor_list[:2]),
                    "tags": r.tags[:6],
                    "reasons": rs[:2],
                }
                for _, r, rs in top_gems_raw[:10]
            ],
        }
        parsed, err = await call_llm_json(sys_prompt, payload, temperature=0.5, max_try=1)
        if not err and isinstance(parsed, dict):
            ai_used = True
            if parsed.get("persona_title"):
                persona_title = zhconv.convert(str(parsed["persona_title"]).strip(), "zh-cn")
            if parsed.get("persona_summary"):
                persona_summary = zhconv.convert(str(parsed["persona_summary"]).strip(), "zh-cn")
            for p_row in parsed.get("pitches") or []:
                if isinstance(p_row, dict) and p_row.get("number") and p_row.get("pitch"):
                    ai_pitches[_norm_num_key(str(p_row["number"]))] = zhconv.convert(
                        str(p_row["pitch"]).strip(), "zh-cn"
                    )

    max_gem_pts = top_gems_raw[0][0] if top_gems_raw else 1.0
    gems_out = []
    for pts, r, rs in top_gems_raw:
        nk = _norm_num_key(r.number)
        pct = min(99, max(55, int((pts / max(max_gem_pts, 40.0)) * 96)))
        gems_out.append(
            {
                **_record_to_preview_dict(r),
                "match_score": pct,
                "match_reason": ai_pitches.get(nk) or (" · ".join(rs[:3]) if rs else "高度契合你的片库口味"),
            }
        )

    return {
        "emby_connected": emby_connected,
        "emby_message": emby_message,
        "signal_mode": "emby_behavior" if has_watch_signals else "library_collection",
        "ai_used": ai_used,
        "total_library": len(records),
        "favorite_count": len(fav_canons),
        "played_count": len(played_canons),
        "unwatched_count": len(unwatched_pool),
        "sub_preference_pct": sub_ratio,
        "persona_title": persona_title,
        "persona_summary": persona_summary,
        "top_actors": top_actors,
        "top_tags": top_tags,
        "top_studios": top_studios,
        "top_years": top_years,
        "unwatched_gems": gems_out,
    }



