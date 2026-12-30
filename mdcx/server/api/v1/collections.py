from __future__ import annotations

import asyncio
import json
import os
import re
import unicodedata
import urllib.parse
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

import httpx
import zhconv
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from mdcx.config.manager import manager
from mdcx.number import get_file_number
from mdcx.server.signals import signal as server_signal
from mdcx.storage import is_webdav_uri
from mdcx.tools.emby_actor_image import _build_emby_base_prefix, refresh_emby_library

from .files import get_allowed_media_dirs
from .legacy import _parse_nfo_xml_bytes, _update_nfo_xml_bytes
from .studio import _canonical_javdb_number, _collect_local_library_roots, normalize_number_key
from .utils import check_path_access

router = APIRouter(prefix="/studio/collections", tags=["Emby 智能合集引擎"])

_MAX_COLLECTION_NFO_SCAN = 6000
_MAX_EMBY_BOXSETS = 250
_EMBY_BATCH_SIZE = 30

# 仅包含业界公认“番号前缀即代表独立系列/企划”的前缀，避免把 S1/IPX 等大厂编号误归为单一合集
_KNOWN_SERIES_PREFIXES: dict[str, str] = {
    "LUXU": "ラグジュTV (LUXU)",
    "SIRO": "シロウトTV (SIRO)",
    "GANA": "ナンパTV (GANA)",
    "MIUM": "Prestige Premium (MIUM)",
    "MAAN": "Prestige Premium (MAAN)",
    "ARA": "ARA 素人系列",
    "NTK": "ネットカフェ (NTK)",
    "ORE": "俺の素人 (ORE)",
    "SIMM": "しろうとまんまん (SIMM)",
    "JAC": "JAC 素人系列",
    "SABA": "SABA 素人系列",
    "DCV": "ドキュメントTV (DCV)",
    "DOCP": "DOC 素人系列 (DOCP)",
    "SCUTE": "S-Cute 系列",
    "GAREA": "G-AREA 系列",
    "HOI": "ホイホイ素人 (HOI)",
    "INSTV": "INSTV 系列",
    "HRV": "HRV 素人系列",
    "BGN": "Prestige 新人系列 (BGN)",
    "KBI": "KBI 熟女系列",
    "HUNTA": "Hunter 剧情系列",
    "HUNTB": "Hunter 剧情系列",
    "HUNTC": "Hunter 剧情系列",
}

_TRAILING_PART_RE = re.compile(
    r"(?:[\s\-_·・~～]*)(?:(?:vol|part|pt|no)\.?\s*\d+|#\s*\d+|第\s*\d+\s*[弾弹部集卷话期篇]?)\s*$",
    re.IGNORECASE,
)
_TRAILING_PUNCT_RE = re.compile(r"[\s!！?？~～\-_·・。.,，:：/]+$")
_LEADING_PUNCT_RE = re.compile(r"^[\s!！?？~～\-_·・。.,，:：/]+")
_BRACKET_RE = re.compile(r"[【\[「『]([^】\]」』]{3,24})[】\]」』]")
_PREFIX_ALPHA_RE = re.compile(r"^(?:\d{2,4})?([A-Za-z]{2,8})-\d+")
_TITLE_NOISE_BRACKETS = {
    "4k",
    "8k",
    "hd",
    "fhd",
    "uhd",
    "vr",
    "hq",
    "ai",
    "中字",
    "中文字幕",
    "简体中文",
    "繁体中文",
    "无码",
    "無碼",
    "有码",
    "有碼",
    "无码破解",
    "无码流出",
    "破解",
    "破解版",
    "流出",
    "流出版",
    "独占",
    "独享",
    "独家",
    "限定",
    "限定版",
    "特典",
    "特典版",
    "高画质",
    "高畫質",
    "高清",
    "新作",
    "完全版",
    "未删减",
    "未刪減",
    "复刻",
    "復刻",
    "单体",
    "单体作品",
    "精选",
    "精選",
    "合集",
    "蓝光",
    "藍光",
    "重制",
    "重製",
    "高清中字",
    "中字无码",
    "独家配信",
    "配信限定",
    "数量限定",
    "期間限定",
    "期間限",
    "完全撮り下ろし",
    "初撮り",
    "新人",
    "debut",
}


class CollectionScanRequest(BaseModel):
    min_items: int = Field(default=2, ge=1, le=20, description="最小成集影片数（默认 ≥2 部才建议成集）")
    include_nfo_series: bool = Field(default=True, description="启用已有 <series> 清洗与异名归并")
    include_number_prefix: bool = Field(default=True, description="启用隐性系列挖掘：知名素人/企划番号前缀")
    include_title_cluster: bool = Field(default=True, description="启用隐性系列挖掘：标题括号主题与公共前缀聚类")
    use_ai_cluster: bool = Field(default=False, description="可选：调用已配置的 LLM 合并跨语言系列名并挖掘隐性系列")
    target_dir: str = Field(default="", description="可选：仅扫描指定本地目录，留空扫描全部媒体库目录")


class CollectionMovieItem(BaseModel):
    key: str
    number: str
    title: str
    originaltitle: str = ""
    raw_series: str = ""
    studio: str = ""
    actor: str = ""
    release: str = ""
    nfo_path: str = ""
    emby_id: str = ""
    in_emby_collection: bool = False


class CollectionCandidateGroup(BaseModel):
    id: str
    name: str
    normalized_key: str
    source: Literal["nfo_series", "number_prefix", "title_cluster", "ai_cluster"]
    source_label: str
    merged_variants: list[str] = Field(default_factory=list)
    existing_emby_id: str = ""
    existing_emby_name: str = ""
    status: Literal["need_create", "need_update", "synced", "local_only"]
    total_count: int
    emby_matched_count: int
    already_in_emby_count: int
    missing_in_emby_count: int
    local_nfo_count: int
    items: list[CollectionMovieItem] = Field(default_factory=list)


class CollectionScanResponse(BaseModel):
    emby_connected: bool
    emby_message: str
    llm_configured: bool
    ai_used: bool
    ai_message: str = ""
    scanned_local_nfos: int
    scanned_emby_movies: int
    existing_emby_collections: int
    unassigned_movies_count: int
    candidate_groups: list[CollectionCandidateGroup]


class CollectionApplyMovie(BaseModel):
    number: str = ""
    emby_id: str = ""
    nfo_path: str = ""


class CollectionApplyGroup(BaseModel):
    name: str = Field(..., min_length=1, description="最终合集名称")
    existing_emby_id: str = Field(default="", description="已有 Emby 合集 ID（可选）")
    items: list[CollectionApplyMovie] = Field(..., min_length=1)


class CollectionApplyRequest(BaseModel):
    collections: list[CollectionApplyGroup] = Field(..., min_length=1)
    sync_emby: bool = Field(default=True, description="直接调用 Emby/Jellyfin Collections API 建集/补片")
    write_nfo: bool = Field(default=True, description="同步回写标准 <series> 与 <set> 到本地 .nfo")
    refresh_emby: bool = Field(default=False, description="完成后触发 Emby 媒体库刷新")


class CollectionApplyResponse(BaseModel):
    created_collections: int
    updated_collections: int
    added_emby_items: int
    updated_nfos: int
    emby_refreshed: bool
    errors: list[str]
    message: str


@dataclass
class _UnifiedMovie:
    key: str
    number: str
    title: str
    originaltitle: str = ""
    series: str = ""
    studio: str = ""
    actor: str = ""
    release: str = ""
    nfo_path: str = ""
    emby_id: str = ""
    stem: str = ""


@dataclass
class _EmbyBoxSetInfo:
    id: str
    name: str
    norm_key: str
    member_ids: set[str] = field(default_factory=set)


def normalize_series_key(raw: str) -> str:
    """将系列名统一为简中+半角+去尾部卷号/标点的归一化归并键。"""
    text = unicodedata.normalize("NFKC", (raw or "").strip())
    if not text:
        return ""
    try:
        text = zhconv.convert(text, "zh-cn")
    except Exception:
        pass
    text = _LEADING_PUNCT_RE.sub("", text)
    text = _TRAILING_PUNCT_RE.sub("", text)
    # 剥离尾部的 Vol.2 / Part 3 / 第4弾 / #2
    prev = ""
    while text and text != prev:
        prev = text
        text = _TRAILING_PART_RE.sub("", text).strip()
        text = _TRAILING_PUNCT_RE.sub("", text)
    text = re.sub(r"[\s\-_·・!！?？~～:：/.,，。'\"`]+", "", text).lower()
    return text


def clean_series_display_name(raw: str) -> str:
    """生成适合 Emby 展示的整洁合集名（简中化 + 去尾部杂标点与卷号）。"""
    text = unicodedata.normalize("NFKC", (raw or "").strip())
    if not text:
        return ""
    try:
        text = zhconv.convert(text, "zh-cn")
    except Exception:
        pass
    text = _LEADING_PUNCT_RE.sub("", text)
    text = _TRAILING_PUNCT_RE.sub("", text)
    text = _TRAILING_PART_RE.sub("", text).strip()
    text = _TRAILING_PUNCT_RE.sub("", text)
    text = re.sub(r"\s{2,}", " ", text).strip()
    return text or raw.strip()


def _choose_best_display_name(raw_variants: list[str]) -> str:
    cleaned = [clean_series_display_name(v) for v in raw_variants if v and v.strip()]
    if not cleaned:
        return ""
    counts = Counter(cleaned)
    # 频次最高优先；同频优先更简洁（较短但非空）的写法
    return sorted(counts.items(), key=lambda kv: (-kv[1], len(kv[0]), kv[0]))[0][0]


def _extract_number_prefix(number: str) -> str:
    m = _PREFIX_ALPHA_RE.match((number or "").strip())
    return m.group(1).upper() if m else ""


def _scan_local_nfo_movies(target_dir: str = "") -> list[_UnifiedMovie]:
    roots: list[Path] = []
    if target_dir.strip():
        if is_webdav_uri(target_dir.strip()):
            return []
        p = Path(target_dir.strip())
        if not p.is_absolute():
            p = Path(manager.data_folder) / p
        check_path_access(p, *get_allowed_media_dirs())
        if p.is_dir():
            roots = [p.resolve(strict=False)]
    else:
        roots = _collect_local_library_roots()

    movies: list[_UnifiedMovie] = []
    seen_nfos: set[Path] = set()

    for root in roots:
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [
                d for d in dirnames if not d.startswith(".") and d.lower() not in ("extrafanart", "extras", "theme-videos")
            ]
            for fname in filenames:
                if not fname.lower().endswith(".nfo"):
                    continue
                nfo_path = Path(dirpath) / fname
                if nfo_path in seen_nfos:
                    continue
                seen_nfos.add(nfo_path)
                try:
                    nfo = _parse_nfo_xml_bytes(nfo_path.read_bytes(), nfo_path.as_posix())
                except Exception:
                    continue
                raw_num = (nfo.number or "").strip()
                if not raw_num:
                    raw_num = (get_file_number(nfo_path.stem, manager.config.string) or nfo_path.stem).strip()
                canon = _canonical_javdb_number(raw_num)
                key = canon or f"stem:{nfo_path.stem.lower()}"
                movies.append(
                    _UnifiedMovie(
                        key=key,
                        number=raw_num.upper() if raw_num else nfo_path.stem,
                        title=(nfo.title or nfo_path.stem).strip(),
                        originaltitle=(nfo.originaltitle or "").strip(),
                        series=(nfo.series or "").strip(),
                        studio=(nfo.studio or "").strip(),
                        actor=(nfo.actor or "").strip(),
                        release=(nfo.release or "").strip(),
                        nfo_path=nfo_path.as_posix(),
                        stem=nfo_path.stem.lower(),
                    )
                )
                if len(movies) >= _MAX_COLLECTION_NFO_SCAN:
                    return movies
    return movies


async def _fetch_emby_movies_and_boxsets() -> tuple[bool, str, list[dict], list[_EmbyBoxSetInfo]]:
    eff_type = (manager.config.server_type or "emby").lower()
    eff_url = str(manager.config.emby_url or "").strip().rstrip("/")
    eff_key = (manager.config.api_key or "").strip()
    eff_uid = (manager.config.user_id or "").strip()
    if not eff_url or not eff_key:
        return False, "未配置 Emby/Jellyfin，当前仅预览本地 NFO 系列聚合", [], []

    base, prefix, server_label = _build_emby_base_prefix(eff_type, eff_url)
    q_key = urllib.parse.quote(eff_key, safe="")
    movies_url = (
        f"{base}{prefix}/Items?api_key={q_key}&Recursive=true&IncludeItemTypes=Movie"
        f"&Fields=Path,OriginalTitle,Studios,ProductionYear&Limit=5000"
    )
    boxsets_url = (
        f"{base}{prefix}/Items?api_key={q_key}&Recursive=true&IncludeItemTypes=BoxSet&Fields=ChildCount&Limit={_MAX_EMBY_BOXSETS}"
    )

    try:
        async with httpx.AsyncClient(verify=False, trust_env=False, timeout=15.0) as hc:
            m_resp = await hc.get(movies_url)
            if m_resp.status_code >= 400 and eff_uid:
                alt_url = (
                    f"{base}{prefix}/Users/{urllib.parse.quote(eff_uid, safe='')}/Items?api_key={q_key}"
                    f"&Recursive=true&IncludeItemTypes=Movie&Fields=Path,OriginalTitle,Studios,ProductionYear&Limit=5000"
                )
                m_resp = await hc.get(alt_url)
            if m_resp.status_code >= 400:
                return False, f"{server_label} 拉取影片失败 (HTTP {m_resp.status_code})，已回退本地模式", [], []
            m_data = m_resp.json()
            emby_movies = m_data.get("Items", []) if isinstance(m_data, dict) else []

            b_resp = await hc.get(boxsets_url)
            raw_boxsets = []
            if b_resp.status_code < 400:
                b_data = b_resp.json()
                raw_boxsets = b_data.get("Items", []) if isinstance(b_data, dict) else []

            sem = asyncio.Semaphore(6)

            async def _fetch_boxset_members(bs: dict) -> _EmbyBoxSetInfo:
                bs_id = str(bs.get("Id") or "")
                bs_name = str(bs.get("Name") or "").strip()
                info = _EmbyBoxSetInfo(id=bs_id, name=bs_name, norm_key=normalize_series_key(bs_name))
                if not bs_id:
                    return info
                async with sem:
                    try:
                        c_url = f"{base}{prefix}/Items?api_key={q_key}&ParentId={urllib.parse.quote(bs_id, safe='')}&Limit=2000"
                        c_resp = await hc.get(c_url)
                        if c_resp.status_code < 400:
                            c_json = c_resp.json()
                            for child in c_json.get("Items", []) if isinstance(c_json, dict) else []:
                                cid = str(child.get("Id") or "")
                                if cid:
                                    info.member_ids.add(cid)
                    except Exception:
                        pass
                return info

            boxsets = list(await asyncio.gather(*(_fetch_boxset_members(bs) for bs in raw_boxsets[:_MAX_EMBY_BOXSETS])))
            return (
                True,
                f"已联动 {server_label}：{len(emby_movies)} 部影片 · {len(boxsets)} 个现有合集",
                emby_movies,
                boxsets,
            )
    except Exception as exc:
        return False, f"{server_label} 连接失败（{exc}），已回退本地模式", [], []


def _extract_emby_movie_number_and_stem(item: dict) -> tuple[str, str]:
    raw_path = str(item.get("Path") or "").strip()
    stem = Path(raw_path).stem.lower() if raw_path else ""
    for candidate in (Path(raw_path).name if raw_path else "", str(item.get("Name") or ""), str(item.get("OriginalTitle") or "")):
        if not candidate:
            continue
        num = (get_file_number(candidate, manager.config.string) or "").strip()
        if num:
            return num.upper(), stem
    return "", stem


def _merge_local_and_emby_movies(local_movies: list[_UnifiedMovie], emby_movies: list[dict]) -> list[_UnifiedMovie]:
    by_canon: dict[str, _UnifiedMovie] = {}
    by_stem: dict[str, _UnifiedMovie] = {}
    merged: list[_UnifiedMovie] = []

    for lm in local_movies:
        canon = _canonical_javdb_number(lm.number)
        if canon and canon in by_canon:
            # 同一番号多个本地 NFO 副本时优先保留带 series 的条目
            existing = by_canon[canon]
            if not existing.series and lm.series:
                existing.series = lm.series
            continue
        merged.append(lm)
        if canon:
            by_canon[canon] = lm
        if lm.stem and lm.stem not in by_stem:
            by_stem[lm.stem] = lm

    for em in emby_movies:
        em_id = str(em.get("Id") or "").strip()
        if not em_id:
            continue
        em_num, em_stem = _extract_emby_movie_number_and_stem(em)
        em_canon = _canonical_javdb_number(em_num) if em_num else ""
        matched: _UnifiedMovie | None = None
        if em_canon and em_canon in by_canon:
            matched = by_canon[em_canon]
        elif em_stem and em_stem in by_stem:
            matched = by_stem[em_stem]

        if matched is not None:
            if not matched.emby_id:
                matched.emby_id = em_id
            continue

        # Emby 中独有的影片也纳入库存，支持按番号前缀/标题特征直接归集
        studios = em.get("Studios") or []
        studio_name = str(studios[0].get("Name") or "") if (isinstance(studios, list) and studios and isinstance(studios[0], dict)) else ""
        display_num = em_num or (em_stem.upper() if em_stem else f"EMBY-{em_id}")
        um = _UnifiedMovie(
            key=em_canon or f"emby:{em_id}",
            number=display_num,
            title=str(em.get("Name") or display_num).strip(),
            originaltitle=str(em.get("OriginalTitle") or "").strip(),
            studio=studio_name,
            release=str(em.get("ProductionYear") or ""),
            emby_id=em_id,
            stem=em_stem,
        )
        merged.append(um)
        if em_canon:
            by_canon[em_canon] = um
        if em_stem:
            by_stem[em_stem] = um

    return merged


def _extract_title_series_hint(movie: _UnifiedMovie) -> str:
    """从无 <series> 影片的标题/原标题中提取高置信度括号主题或连载前缀。"""
    actor_tokens = {a.strip().lower() for a in re.split(r"[,，/]", movie.actor or "") if a.strip()}
    num_low = normalize_number_key(movie.number).lower()

    for raw_title in (movie.title, movie.originaltitle):
        if not raw_title:
            continue
        # 1) 优先匹配【主题】/「主题」/『主题』
        for m in _BRACKET_RE.finditer(raw_title):
            cand = clean_series_display_name(m.group(1))
            low = cand.lower()
            if len(cand) < 3 or len(cand) > 22:
                continue
            if low in _TITLE_NOISE_BRACKETS or low in actor_tokens or low == num_low:
                continue
            if re.fullmatch(r"[\d\W_]+", cand):
                continue
            return cand

        # 2) 次选：检测显式连载后缀（如 "时间停止学院 Vol.2" / "XXX 第3弾"）
        stripped = re.sub(r"^[A-Za-z0-9\-_]+\s+", "", raw_title).strip()
        part_m = re.match(
            r"^([^\s!！?？。，,]{4,18}?)\s*(?:vol\.?\s*\d+|part\.?\s*\d+|#\s*\d+|第\s*\d+\s*[弾弹部集卷话期篇])",
            stripped,
            re.IGNORECASE,
        )
        if part_m:
            cand = clean_series_display_name(part_m.group(1))
            if len(cand) >= 4 and cand.lower() not in _TITLE_NOISE_BRACKETS and cand.lower() not in actor_tokens:
                return cand
    return ""


def _parse_json_object_from_llm(raw_text: str) -> dict | None:
    text = (raw_text or "").strip()
    if not text:
        return None
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, re.DOTALL | re.IGNORECASE)
    if fenced:
        text = fenced.group(1)
    else:
        start = text.find("{")
        end = text.rfind("}")
        if start != -1 and end > start:
            text = text[start : end + 1]
    try:
        parsed = json.loads(text)
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None


async def _run_ai_series_assist(
    existing_series_names: list[str],
    unassigned_movies: list[_UnifiedMovie],
    min_items: int,
) -> tuple[bool, str, list[dict], list[dict]]:
    """可选调用已配置的 OpenAI 兼容 LLM：一次性合并跨语言同义系列名，并从标题挖掘漏标系列。"""
    llm_key = (manager.config.translate_config.llm_key or "").strip()
    if not llm_key:
        return False, "未配置 LLM API Key（可在「设置 → 翻译」填写），已跳过 AI 辅助聚类", [], []

    series_sample = existing_series_names[:150]
    unassigned_sample = [
        {"number": m.number, "title": m.title[:70], "studio": m.studio[:24]}
        for m in unassigned_movies[:120]
    ]
    if not series_sample and len(unassigned_sample) < min_items:
        return False, "无须 AI 处理的待合并或漏标条目", [], []

    system_prompt = (
        "你是专业的影视媒体库元数据整理专家。你只输出严格的 JSON 对象，不要任何额外解释文字。"
        "任务：1) 合并属于同一系列的不同语言或异名写法（如日文与中文对应名）；"
        f"2) 从未标注系列的影片标题中识别明确属于同一连载系列的分组（每组至少 {min_items} 部，不确定则不要硬凑）。"
    )
    user_payload = {
        "existing_series": series_sample,
        "unassigned_movies": unassigned_sample,
        "output_schema": {
            "merges": [{"canonical": "规范中文系列名", "variants": ["原名1", "原名2"]}],
            "discovered": [{"series": "发现的系列名", "numbers": ["NUM-001", "NUM-002"]}],
        },
    }
    try:
        raw_reply = await manager.computed.llm_client.ask(
            model=manager.config.translate_config.llm_model,
            system_prompt=system_prompt,
            user_prompt=json.dumps(user_payload, ensure_ascii=False),
            temperature=0.1,
            max_try=2,
            log_fn=server_signal.show_log_text,
        )
    except Exception as exc:
        return False, f"AI 聚类调用异常：{exc}", [], []

    parsed = _parse_json_object_from_llm(raw_reply or "")
    if not parsed:
        return False, "AI 返回内容非合法 JSON，已安全忽略", [], []

    merges = parsed.get("merges") if isinstance(parsed.get("merges"), list) else []
    discovered = parsed.get("discovered") if isinstance(parsed.get("discovered"), list) else []
    return True, f"AI 辅助分析完成：建议合并 {len(merges)} 组同义系列，挖掘 {len(discovered)} 组隐性系列", merges, discovered


@router.post("/scan", summary="扫描本地 NFO 与 Emby 媒体库，生成智能合集候选方案", operation_id="scanEmbyCollections")
async def scan_emby_collections(body: CollectionScanRequest) -> CollectionScanResponse:
    """纯只读扫描与聚类：不修改任何 NFO 或 Emby 合集，先给出预览比对方案供人工审核。"""
    (emby_ok, emby_msg, emby_movies, boxsets), local_movies = await asyncio.gather(
        _fetch_emby_movies_and_boxsets(),
        asyncio.to_thread(_scan_local_nfo_movies, body.target_dir),
    )

    unified = _merge_local_and_emby_movies(local_movies, emby_movies)
    boxset_by_norm: dict[str, _EmbyBoxSetInfo] = {bs.norm_key: bs for bs in boxsets if bs.norm_key}

    # 桶结构: norm_key -> { source, raw_variants: set[str], display_override: str, movies: dict[key, _UnifiedMovie] }
    buckets: dict[str, dict] = {}
    assigned_keys: set[str] = set()

    def _add_to_bucket(
        norm_key: str,
        display_name: str,
        source: Literal["nfo_series", "number_prefix", "title_cluster", "ai_cluster"],
        movie: _UnifiedMovie,
        raw_variant: str = "",
    ):
        if not norm_key:
            return
        b = buckets.get(norm_key)
        if b is None:
            b = {
                "source": source,
                "raw_variants": [],
                "display_override": display_name if source != "nfo_series" else "",
                "movies": {},
            }
            buckets[norm_key] = b
        if raw_variant:
            b["raw_variants"].append(raw_variant)
        b["movies"][movie.key] = movie
        assigned_keys.add(movie.key)

    # 1) 已有 <series> 清洗与异名归并
    if body.include_nfo_series:
        for m in unified:
            if not m.series:
                continue
            nk = normalize_series_key(m.series)
            if nk:
                _add_to_bucket(nk, "", "nfo_series", m, raw_variant=m.series)

    # 2) 隐性系列挖掘 A：知名素人/企划番号前缀（仅处理尚未归属系列的影片）
    if body.include_number_prefix:
        for m in unified:
            if m.key in assigned_keys:
                continue
            prefix = _extract_number_prefix(m.number)
            series_label = _KNOWN_SERIES_PREFIXES.get(prefix)
            if series_label:
                nk = normalize_series_key(series_label)
                _add_to_bucket(nk, series_label, "number_prefix", m, raw_variant=f"前缀 {prefix}")

    # 3) 隐性系列挖掘 B：标题括号主题与连载前缀聚类
    if body.include_title_cluster:
        temp_title_groups: dict[str, list[tuple[str, _UnifiedMovie]]] = defaultdict(list)
        for m in unified:
            if m.key in assigned_keys:
                continue
            hint = _extract_title_series_hint(m)
            if hint:
                nk = normalize_series_key(hint)
                if nk:
                    temp_title_groups[nk].append((hint, m))
        for nk, pairs in temp_title_groups.items():
            # 若命中已有系列桶，直接把漏标的影片归并入原系列！
            if nk in buckets:
                for raw_hint, m in pairs:
                    _add_to_bucket(nk, "", buckets[nk]["source"], m, raw_variant=f"标题命中:{raw_hint}")
            elif len(pairs) >= body.min_items:
                best = _choose_best_display_name([p[0] for p in pairs])
                for raw_hint, m in pairs:
                    _add_to_bucket(nk, best, "title_cluster", m, raw_variant=raw_hint)

    # 4) 可选 AI 辅助：跨语言系列名归一 + 隐性系列挖掘
    llm_configured = bool((manager.config.translate_config.llm_key or "").strip())
    ai_used = False
    ai_msg = ""
    if body.use_ai_cluster:
        existing_display_by_norm = {
            nk: (b["display_override"] or _choose_best_display_name(b["raw_variants"]))
            for nk, b in buckets.items()
        }
        still_unassigned = [m for m in unified if m.key not in assigned_keys]
        ai_used, ai_msg, ai_merges, ai_discovered = await _run_ai_series_assist(
            list(existing_display_by_norm.values()),
            still_unassigned,
            body.min_items,
        )
        if ai_used:
            # 应用 AI 同义系列合并
            for merge_rule in ai_merges:
                if not isinstance(merge_rule, dict):
                    continue
                canonical = clean_series_display_name(str(merge_rule.get("canonical") or ""))
                variants = merge_rule.get("variants") if isinstance(merge_rule.get("variants"), list) else []
                if not canonical or len(variants) < 2:
                    continue
                target_nk = normalize_series_key(canonical)
                matched_nks = [normalize_series_key(str(v)) for v in variants if normalize_series_key(str(v)) in buckets]
                matched_nks = list(dict.fromkeys(matched_nks))
                if len(matched_nks) < 2:
                    continue
                merged_bucket = {
                    "source": "ai_cluster",
                    "raw_variants": [],
                    "display_override": canonical,
                    "movies": {},
                }
                for old_nk in matched_nks:
                    old_b = buckets.pop(old_nk)
                    merged_bucket["raw_variants"].extend(old_b["raw_variants"])
                    merged_bucket["movies"].update(old_b["movies"])
                buckets[target_nk] = merged_bucket

            # 应用 AI 挖掘的漏标系列
            unassigned_by_num = {normalize_number_key(m.number): m for m in still_unassigned if m.number}
            for disc in ai_discovered:
                if not isinstance(disc, dict):
                    continue
                series_name = clean_series_display_name(str(disc.get("series") or ""))
                nums = disc.get("numbers") if isinstance(disc.get("numbers"), list) else []
                matched_movies = [
                    unassigned_by_num[normalize_number_key(str(n))]
                    for n in nums
                    if normalize_number_key(str(n)) in unassigned_by_num
                ]
                if series_name and len(matched_movies) >= body.min_items:
                    nk = normalize_series_key(series_name)
                    for m in matched_movies:
                        _add_to_bucket(nk, series_name, "ai_cluster", m, raw_variant=series_name)

    # 5) 按最小成集门槛过滤，并与现有 Emby 合集做精准差量比对
    source_label_map = {
        "nfo_series": "已有系列",
        "number_prefix": "番号前缀挖掘",
        "title_cluster": "标题特征挖掘",
        "ai_cluster": "AI 语义聚类",
    }
    candidates: list[CollectionCandidateGroup] = []
    for nk, b in buckets.items():
        movie_list: list[_UnifiedMovie] = list(b["movies"].values())
        if len(movie_list) < body.min_items:
            continue
        display_name = b["display_override"] or _choose_best_display_name(b["raw_variants"]) or nk
        unique_variants = sorted({v.strip() for v in b["raw_variants"] if v and v.strip()})
        existing_bs = boxset_by_norm.get(nk)
        existing_member_ids = existing_bs.member_ids if existing_bs else set()

        movie_list.sort(key=lambda x: (x.release, x.number), reverse=True)
        items_out: list[CollectionMovieItem] = []
        emby_matched = 0
        already_in = 0
        local_nfo_cnt = 0

        for m in movie_list:
            in_col = bool(m.emby_id and m.emby_id in existing_member_ids)
            if m.emby_id:
                emby_matched += 1
            if in_col:
                already_in += 1
            if m.nfo_path:
                local_nfo_cnt += 1
            items_out.append(
                CollectionMovieItem(
                    key=m.key,
                    number=m.number,
                    title=m.title,
                    originaltitle=m.originaltitle,
                    raw_series=m.series,
                    studio=m.studio,
                    actor=m.actor,
                    release=m.release,
                    nfo_path=m.nfo_path,
                    emby_id=m.emby_id,
                    in_emby_collection=in_col,
                )
            )

        missing_in_emby = max(0, emby_matched - already_in)
        if not emby_ok or emby_matched == 0:
            status: Literal["need_create", "need_update", "synced", "local_only"] = "local_only"
        elif existing_bs is None:
            status = "need_create"
        elif missing_in_emby > 0:
            status = "need_update"
        else:
            status = "synced"

        candidates.append(
            CollectionCandidateGroup(
                id=f"col-{nk}",
                name=existing_bs.name if existing_bs else display_name,
                normalized_key=nk,
                source=b["source"],
                source_label=source_label_map[b["source"]],
                merged_variants=unique_variants if len(unique_variants) > 1 else [],
                existing_emby_id=existing_bs.id if existing_bs else "",
                existing_emby_name=existing_bs.name if existing_bs else "",
                status=status,
                total_count=len(items_out),
                emby_matched_count=emby_matched,
                already_in_emby_count=already_in,
                missing_in_emby_count=missing_in_emby,
                local_nfo_count=local_nfo_cnt,
                items=items_out,
            )
        )

    status_priority = {"need_update": 0, "need_create": 1, "local_only": 2, "synced": 3}
    candidates.sort(key=lambda c: (status_priority[c.status], -c.missing_in_emby_count, -c.total_count, c.name))

    final_assigned = {item.key for g in candidates for item in g.items}
    unassigned_count = sum(1 for m in unified if m.key not in final_assigned)

    return CollectionScanResponse(
        emby_connected=emby_ok,
        emby_message=emby_msg,
        llm_configured=llm_configured,
        ai_used=ai_used,
        ai_message=ai_msg,
        scanned_local_nfos=len(local_movies),
        scanned_emby_movies=len(emby_movies),
        existing_emby_collections=len(boxsets),
        unassigned_movies_count=unassigned_count,
        candidate_groups=candidates[:300],
    )


def _write_series_to_local_nfo(nfo_path_str: str, series_name: str, allowed_dirs: list[Path]) -> bool:
    p = Path(nfo_path_str)
    check_path_access(p, *allowed_dirs)
    if not p.is_file():
        return False
    existing_xml = p.read_bytes()
    nfo_data = _parse_nfo_xml_bytes(existing_xml, p.as_posix())
    nfo_data.series = series_name
    updated_xml = _update_nfo_xml_bytes(existing_xml, nfo_data)
    p.write_bytes(updated_xml)
    return True


@router.post("/apply", summary="应用选定合集：直调 Emby Collections API 并同步回写 .nfo", operation_id="applyEmbyCollections")
async def apply_emby_collections(body: CollectionApplyRequest) -> CollectionApplyResponse:
    """将用户确认后的合集方案同步写入 Emby/Jellyfin 合集与本地 .nfo（双保险）。"""
    if not body.sync_emby and not body.write_nfo:
        raise HTTPException(status_code=400, detail="请至少勾选「同步至 Emby 合集」或「回写本地 .nfo」其中一项")

    created_collections = 0
    updated_collections = 0
    added_emby_items = 0
    updated_nfos = 0
    errors: list[str] = []

    # 1) 直调 Emby / Jellyfin Collections API 立即生效
    if body.sync_emby:
        eff_type = (manager.config.server_type or "emby").lower()
        eff_url = str(manager.config.emby_url or "").strip().rstrip("/")
        eff_key = (manager.config.api_key or "").strip()
        if not eff_url or not eff_key:
            errors.append("未配置 Emby/Jellyfin 地址或 API Key，已跳过 Emby 合集 API 写入")
        else:
            base, prefix, server_label = _build_emby_base_prefix(eff_type, eff_url)
            q_key = urllib.parse.quote(eff_key, safe="")
            emby_ok, emby_msg, _movies, existing_boxsets = await _fetch_emby_movies_and_boxsets()
            if not emby_ok:
                errors.append(f"Emby 同步跳过：{emby_msg}")
            else:
                bs_by_id = {bs.id: bs for bs in existing_boxsets if bs.id}
                bs_by_norm = {bs.norm_key: bs for bs in existing_boxsets if bs.norm_key}
                async with httpx.AsyncClient(verify=False, trust_env=False, timeout=20.0) as hc:
                    for group in body.collections:
                        col_name = group.name.strip()
                        emby_ids = list(dict.fromkeys(it.emby_id.strip() for it in group.items if it.emby_id.strip()))
                        if not col_name or not emby_ids:
                            continue

                        target_bs = bs_by_id.get(group.existing_emby_id.strip()) if group.existing_emby_id.strip() else None
                        if target_bs is None:
                            target_bs = bs_by_norm.get(normalize_series_key(col_name))

                        try:
                            if target_bs is not None:
                                missing_ids = [eid for eid in emby_ids if eid not in target_bs.member_ids]
                                if not missing_ids:
                                    continue
                                for idx in range(0, len(missing_ids), _EMBY_BATCH_SIZE):
                                    chunk = missing_ids[idx : idx + _EMBY_BATCH_SIZE]
                                    add_url = (
                                        f"{base}{prefix}/Collections/{urllib.parse.quote(target_bs.id, safe='')}/Items"
                                        f"?api_key={q_key}&Ids={urllib.parse.quote(','.join(chunk), safe=',')}"
                                    )
                                    resp = await hc.post(add_url)
                                    if resp.status_code >= 400:
                                        raise RuntimeError(f"HTTP {resp.status_code}")
                                    target_bs.member_ids.update(chunk)
                                    added_emby_items += len(chunk)
                                updated_collections += 1
                            else:
                                first_chunk = emby_ids[:_EMBY_BATCH_SIZE]
                                create_url = (
                                    f"{base}{prefix}/Collections?api_key={q_key}"
                                    f"&Name={urllib.parse.quote(col_name, safe='')}"
                                    f"&Ids={urllib.parse.quote(','.join(first_chunk), safe=',')}"
                                    f"&IsLocked=true"
                                )
                                resp = await hc.post(create_url)
                                if resp.status_code >= 400:
                                    raise RuntimeError(f"HTTP {resp.status_code}")
                                created_id = ""
                                try:
                                    created_id = str((resp.json() or {}).get("Id") or "")
                                except Exception:
                                    created_id = ""
                                created_collections += 1
                                added_emby_items += len(first_chunk)
                                new_bs = _EmbyBoxSetInfo(
                                    id=created_id,
                                    name=col_name,
                                    norm_key=normalize_series_key(col_name),
                                    member_ids=set(first_chunk),
                                )
                                if created_id:
                                    bs_by_id[created_id] = new_bs
                                bs_by_norm[new_bs.norm_key] = new_bs

                                # 超过单批上限的影片分批追加
                                if created_id and len(emby_ids) > _EMBY_BATCH_SIZE:
                                    for idx in range(_EMBY_BATCH_SIZE, len(emby_ids), _EMBY_BATCH_SIZE):
                                        chunk = emby_ids[idx : idx + _EMBY_BATCH_SIZE]
                                        add_url = (
                                            f"{base}{prefix}/Collections/{urllib.parse.quote(created_id, safe='')}/Items"
                                            f"?api_key={q_key}&Ids={urllib.parse.quote(','.join(chunk), safe=',')}"
                                        )
                                        r2 = await hc.post(add_url)
                                        if r2.status_code >= 400:
                                            raise RuntimeError(f"追加分批失败 HTTP {r2.status_code}")
                                        new_bs.member_ids.update(chunk)
                                        added_emby_items += len(chunk)
                        except Exception as exc:
                            errors.append(f"{server_label} 合集 [{col_name}] 写入失败：{exc}")

    # 2) 同步回写标准 <series> 与 <set> 到本地 .nfo（双保险）
    if body.write_nfo:
        allowed_dirs = get_allowed_media_dirs()
        seen_paths: set[str] = set()
        for group in body.collections:
            col_name = group.name.strip()
            if not col_name:
                continue
            for it in group.items:
                raw_nfo = it.nfo_path.strip()
                if not raw_nfo or raw_nfo in seen_paths or is_webdav_uri(raw_nfo):
                    continue
                seen_paths.add(raw_nfo)
                try:
                    if _write_series_to_local_nfo(raw_nfo, col_name, allowed_dirs):
                        updated_nfos += 1
                except Exception as exc:
                    errors.append(f"NFO 回写失败 ({Path(raw_nfo).name}): {exc}")

    emby_refreshed = False
    if body.refresh_emby and str(manager.config.emby_url or "").strip() and (manager.config.api_key or "").strip():
        emby_refreshed, _ = await refresh_emby_library()

    summary_parts: list[str] = []
    if created_collections:
        summary_parts.append(f"新建 {created_collections} 个 Emby 合集")
    if updated_collections:
        summary_parts.append(f"补充 {updated_collections} 个已有合集")
    if added_emby_items:
        summary_parts.append(f"共归入 {added_emby_items} 部影片")
    if updated_nfos:
        summary_parts.append(f"同步回写 {updated_nfos} 份 .nfo")
    if emby_refreshed:
        summary_parts.append("已触发 Emby 刷新")
    msg = "，".join(summary_parts) if summary_parts else "无新增变更（所选合集均已同步）"
    server_signal.show_log_text(f"🎬 Emby 智能合集同步完成：{msg}")

    return CollectionApplyResponse(
        created_collections=created_collections,
        updated_collections=updated_collections,
        added_emby_items=added_emby_items,
        updated_nfos=updated_nfos,
        emby_refreshed=emby_refreshed,
        errors=errors,
        message=msg,
    )
