from __future__ import annotations

import re
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, HttpUrl, TypeAdapter, ValidationError

from mdcx.config.manager import manager
from mdcx.core.ai_helpers import (
    AuditIssueCode,
    async_scan_library_nfo_records,
    audit_nfo_record,
    build_taste_radar,
    create_nfo_rollback_snapshot,
    fetch_emby_user_watch_data,
    find_similar_library_works,
    get_cached_ai_library_count,
    is_llm_configured,
    list_nfo_rollback_snapshots,
    mask_secret_key,
    parse_nfo_record,
    polish_nfo_records_with_ai,
    propose_ai_theme_collections,
    restore_nfo_rollback_snapshot,
    scan_actor_alias_groups,
    semantic_search_library,
    test_llm_connectivity,
    update_nfo_xml_fields,
)
from mdcx.server.signals import signal as server_signal
from mdcx.tools.emby_actor_image import refresh_emby_library

from .files import get_allowed_media_dirs
from .utils import check_path_access
from .vault import get_cached_library_preview_count, invalidate_library_preview_cache

router = APIRouter(prefix="/studio/ai", tags=["AI 私人片库大脑"])
_HTTP_URL_ADAPTER = TypeAdapter(HttpUrl)


# ==================== Status & Connectivity ====================


class AiStatusResponse(BaseModel):
    llm_configured: bool
    llm_model: str
    llm_url: str
    llm_key_set: bool = False
    llm_key_masked: str = ""
    emby_configured: bool
    total_library_nfos: int
    snapshots_count: int


class UpdateAiLlmConfigRequest(BaseModel):
    llm_url: str = Field(..., min_length=1, description="OpenAI 兼容接口地址，如 https://api.deepseek.com/v1")
    llm_model: str = Field(..., min_length=1, description="模型 ID，如 deepseek-chat / gpt-4o-mini")
    llm_key: str | None = Field(default=None, description="API Key；留空则保留当前已保存密钥")
    clear_key: bool = Field(default=False, description="True 时显式清空已保存的 API Key（用于本机免密 Ollama）")


class TestLlmRequest(BaseModel):
    llm_url: str | None = None
    llm_model: str | None = None
    llm_key: str | None = None


class TestLlmResponse(BaseModel):
    ok: bool
    elapsed_ms: int
    message: str


def _build_ai_status_snapshot() -> AiStatusResponse:
    """毫秒级构建 AI 状态响应（绝不触发磁盘遍历，片库数优先复用内存缓存）。"""
    tc = manager.config.translate_config
    snaps = list_nfo_rollback_snapshots()
    cached_count = get_cached_ai_library_count()
    if cached_count is None:
        cached_count = get_cached_library_preview_count()
    raw_key = (tc.llm_key or "").strip()
    return AiStatusResponse(
        llm_configured=is_llm_configured(),
        llm_model=(tc.llm_model or "").strip(),
        llm_url=str(tc.llm_url or "").strip(),
        llm_key_set=bool(raw_key),
        llm_key_masked=mask_secret_key(raw_key),
        emby_configured=bool(str(manager.config.emby_url or "").strip() and (manager.config.api_key or "").strip()),
        total_library_nfos=cached_count if cached_count is not None else -1,
        snapshots_count=len(snaps),
    )


@router.get("/status", summary="获取 AI 模型配置、片库规模与回滚快照状态（毫秒级无扫盘）", operation_id="getAiBrainStatus")
async def get_ai_status() -> AiStatusResponse:
    return _build_ai_status_snapshot()


@router.put("/llm-config", summary="快捷更新并保存 LLM 模型配置（与翻译 LLM 共用，立即生效）", operation_id="updateAiLlmConfig")
async def api_update_llm_config(body: UpdateAiLlmConfigRequest) -> AiStatusResponse:
    from mdcx.vpn.manager import refresh_runtime_clients

    raw_url = body.llm_url.strip()
    raw_model = body.llm_model.strip()
    if not raw_url or not raw_model:
        raise HTTPException(status_code=400, detail="请填写完整的 LLM API Host 与模型 ID")
    try:
        validated_url = _HTTP_URL_ADAPTER.validate_python(raw_url)
    except ValidationError as exc:
        raise HTTPException(status_code=400, detail=f"LLM API Host 地址格式无效（需以 http:// 或 https:// 开头）：{raw_url}") from exc

    tc = manager.config.translate_config
    tc.llm_url = validated_url
    tc.llm_model = raw_model
    if body.clear_key:
        tc.llm_key = ""
    elif body.llm_key is not None and body.llm_key.strip():
        tc.llm_key = body.llm_key.strip()

    refresh_runtime_clients()
    manager.save()
    server_signal.show_log_text(f"🤖 已更新 AI 模型配置：{raw_model} @ {validated_url}")
    return _build_ai_status_snapshot()


@router.post("/test-llm", summary="测试 LLM 接口连通性与延迟", operation_id="testAiLlmConnection")
async def api_test_llm(body: TestLlmRequest | None = None) -> TestLlmResponse:
    b = body or TestLlmRequest()
    # 前端测试框若留空 key，回退使用当前已保存的 key
    eff_key = b.llm_key if (b.llm_key is not None and b.llm_key.strip()) else None
    ok, elapsed_ms, msg = await test_llm_connectivity(
        llm_url=b.llm_url,
        llm_model=b.llm_model,
        llm_key=eff_key,
    )
    return TestLlmResponse(ok=ok, elapsed_ms=elapsed_ms, message=msg)


# ==================== 模块 1：AI 片库质检与精修工作台 ====================


class AuditItemDto(BaseModel):
    nfo_path: str
    source: Literal["vault", "legacy"]
    number: str
    title: str
    actor: str
    release: str
    series: str
    tag_count: int
    outline_len: int
    issues: list[AuditIssueCode]
    reasons: list[str]
    severity: Literal["high", "medium", "low"]
    health_score: int


class AiQualityAuditResponse(BaseModel):
    total_scanned: int
    problem_count: int
    healthy_count: int
    counts_by_issue: dict[str, int]
    items: list[AuditItemDto]


@router.post("/audit", summary="0 Token 全库 NFO 质量体检（英文/日文残留/垃圾/串台/标签爆炸）", operation_id="auditAiNfoQuality")
async def api_ai_quality_audit() -> AiQualityAuditResponse:
    records = await async_scan_library_nfo_records(refresh=True)

    counts_by_issue: dict[str, int] = {
        "english_pollution": 0,
        "japanese_residual": 0,
        "junk_or_missing": 0,
        "suspected_mismatch": 0,
        "tag_bloat": 0,
    }
    audited = []
    for rec in records:
        res = audit_nfo_record(rec)
        if res is None:
            continue
        for code in res.issues:
            counts_by_issue[code] = counts_by_issue.get(code, 0) + 1
        audited.append(res)

    # 最严重、分最低的排前面
    audited.sort(key=lambda x: (x.health_score, x.record.number))

    items = [
        AuditItemDto(
            nfo_path=a.record.nfo_path,
            source=a.record.source,
            number=a.record.number,
            title=a.record.title or a.record.number,
            actor=",".join(a.record.actor_list),
            release=a.record.release,
            series=a.record.series,
            tag_count=len(a.record.tags),
            outline_len=len(a.record.outline),
            issues=a.issues,
            reasons=a.reasons,
            severity=a.severity,
            health_score=a.health_score,
        )
        for a in audited[:400]
    ]

    return AiQualityAuditResponse(
        total_scanned=len(records),
        problem_count=len(audited),
        healthy_count=max(0, len(records) - len(audited)),
        counts_by_issue=counts_by_issue,
        items=items,
    )


class PolishPreviewRequest(BaseModel):
    nfo_paths: list[str] = Field(..., min_length=1, max_length=20, description="待精修的 NFO 路径列表（单次最多 20 部）")
    title_style: Literal["concise", "faithful"] = Field(default="concise")
    tag_mode: Literal["standardize", "dedup_only"] = Field(default="standardize")


class PolishFieldsSnapshot(BaseModel):
    title: str = ""
    outline: str = ""
    tag: str = ""
    series: str = ""
    tagline: str = ""


class PolishDiffItemDto(BaseModel):
    nfo_path: str
    number: str
    actor: str = ""
    release: str = ""
    ok: bool
    error: str = ""
    before: PolishFieldsSnapshot
    after: PolishFieldsSnapshot
    changed_fields: list[str] = Field(default_factory=list)


class PolishPreviewResponse(BaseModel):
    total: int
    succeeded: int
    failed: int
    warning: str = ""
    items: list[PolishDiffItemDto]


@router.post("/polish-preview", summary="批量/单片 AI 精修预演（返回改前/改后 Diff，不修改文件）", operation_id="previewAiPolish")
async def api_ai_polish_preview(body: PolishPreviewRequest) -> PolishPreviewResponse:
    allowed_dirs = get_allowed_media_dirs()
    records = []
    for raw in body.nfo_paths:
        p = Path(raw.strip())
        check_path_access(p, *allowed_dirs)
        if not p.is_file():
            continue
        rec = parse_nfo_record(p, "vault")
        if rec is not None:
            records.append(rec)

    if not records:
        raise HTTPException(status_code=404, detail="未找到可读取的目标 NFO 文件")

    diffs, warn = await polish_nfo_records_with_ai(
        records,
        title_style=body.title_style,
        tag_mode=body.tag_mode,
    )
    if not diffs and warn:
        raise HTTPException(status_code=400, detail=warn)

    items = [PolishDiffItemDto(**d) for d in diffs]
    succ = sum(1 for it in items if it.ok)
    return PolishPreviewResponse(
        total=len(items),
        succeeded=succ,
        failed=len(items) - succ,
        warning=warn,
        items=items,
    )


class PolishApplyItem(BaseModel):
    nfo_path: str = Field(..., min_length=1)
    title: str | None = None
    outline: str | None = None
    tag: str | None = None
    series: str | None = None
    tagline: str | None = None


class PolishApplyRequest(BaseModel):
    items: list[PolishApplyItem] = Field(..., min_length=1, max_length=100)
    refresh_emby: bool = Field(default=True, description="写入完成后通知 Emby 刷新媒体库")


class PolishApplyResponse(BaseModel):
    updated: int
    snapshot_batch_id: str
    emby_refreshed: bool
    emby_message: str = ""
    errors: list[str] = Field(default_factory=list)
    message: str


@router.post("/polish-apply", summary="确认落盘 AI 精修结果（自动建回滚快照 + 可选刷新 Emby）", operation_id="applyAiPolish")
async def api_ai_polish_apply(body: PolishApplyRequest) -> PolishApplyResponse:
    allowed_dirs = get_allowed_media_dirs()
    validated: list[tuple[Path, PolishApplyItem]] = []
    for item in body.items:
        p = Path(item.nfo_path.strip())
        check_path_access(p, *allowed_dirs)
        if p.is_file():
            validated.append((p, item))

    if not validated:
        raise HTTPException(status_code=404, detail="没有可写入的有效 NFO 文件")

    # 写入前强制保存原始 XML 回滚快照
    snap_id = create_nfo_rollback_snapshot(
        kind="ai_polish",
        label=f"AI 精修 {len(validated)} 部作品",
        nfo_paths=[p for p, _ in validated],
    )

    updated = 0
    errors: list[str] = []
    for p, item in validated:
        try:
            tag_list = (
                [x.strip() for x in re.split(r"[,，]", item.tag) if x.strip()]
                if item.tag is not None
                else None
            )
            new_xml = update_nfo_xml_fields(
                p.read_bytes(),
                title=item.title,
                outline=item.outline,
                tagline=item.tagline,
                series=item.series,
                tags=tag_list,
            )
            p.write_bytes(new_xml)
            updated += 1
        except Exception as exc:
            errors.append(f"{p.name}: {exc}")

    invalidate_library_preview_cache()

    emby_refreshed = False
    emby_msg = ""
    if body.refresh_emby and updated > 0 and (manager.config.api_key or "").strip():
        emby_refreshed, emby_msg = await refresh_emby_library()

    server_signal.show_log_text(f"✨ AI 精修已落盘 {updated} 部 NFO（回滚快照：{snap_id}）")
    return PolishApplyResponse(
        updated=updated,
        snapshot_batch_id=snap_id,
        emby_refreshed=emby_refreshed,
        emby_message=emby_msg,
        errors=errors,
        message=f"已更新 {updated} 部作品元数据（已保存回滚快照 {snap_id}）",
    )


# ==================== 回滚快照管理 ====================


class RollbackSnapshotDto(BaseModel):
    batch_id: str
    kind: str
    label: str
    created_at: str
    count: int


class RollbackRequest(BaseModel):
    batch_id: str = Field(..., min_length=1)
    refresh_emby: bool = Field(default=True)


class RollbackResponse(BaseModel):
    restored: int
    emby_refreshed: bool
    errors: list[str] = Field(default_factory=list)
    message: str


@router.get("/snapshots", summary="列出最近 NFO 改写回滚快照", operation_id="listAiRollbackSnapshots")
async def api_list_snapshots() -> list[RollbackSnapshotDto]:
    return [RollbackSnapshotDto(**s) for s in list_nfo_rollback_snapshots()]


@router.post("/rollback", summary="一键回滚指定批次的 NFO 改动", operation_id="rollbackAiSnapshot")
async def api_rollback_snapshot(body: RollbackRequest) -> RollbackResponse:
    allowed_dirs = get_allowed_media_dirs()
    try:
        restored, errors = restore_nfo_rollback_snapshot(body.batch_id, allowed_dirs)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    invalidate_library_preview_cache()
    emby_refreshed = False
    if body.refresh_emby and restored > 0 and (manager.config.api_key or "").strip():
        emby_refreshed, _ = await refresh_emby_library()

    server_signal.show_log_text(f"⏪ 已回滚 NFO 快照 {body.batch_id}：恢复 {restored} 个文件")
    return RollbackResponse(
        restored=restored,
        emby_refreshed=emby_refreshed,
        errors=errors,
        message=f"已一键恢复 {restored} 个 NFO 文件至改前原状",
    )


# ==================== 模块 2：演员别名归一与合并中心 ====================


class ActorAliasScanRequest(BaseModel):
    use_ai: bool = Field(default=False, description="是否调用 LLM 额外识别英文艺名与改名前旧艺名")


class ActorVariantCount(BaseModel):
    name: str
    count: int


class ActorAliasGroupDto(BaseModel):
    group_id: str
    target_name: str
    variants: list[ActorVariantCount]
    affected_movies: int
    source: Literal["local", "ai"]
    reason: str


class ActorAliasScanResponse(BaseModel):
    total_movies: int
    total_unique_actors: int
    split_groups_count: int
    ai_used: bool
    ai_message: str = ""
    groups: list[ActorAliasGroupDto]


@router.post("/actors/scan", summary="扫描片库演员分裂组（0 Token 本地归一 + 可选 AI 识别）", operation_id="scanActorAliases")
async def api_scan_actor_aliases(body: ActorAliasScanRequest | None = None) -> ActorAliasScanResponse:
    b = body or ActorAliasScanRequest()
    records = await async_scan_library_nfo_records()
    groups, total_unique, ai_used, ai_msg = await scan_actor_alias_groups(records, use_ai=b.use_ai)
    return ActorAliasScanResponse(
        total_movies=len(records),
        total_unique_actors=total_unique,
        split_groups_count=len(groups),
        ai_used=ai_used,
        ai_message=ai_msg,
        groups=[ActorAliasGroupDto(**g) for g in groups],
    )


class ActorAliasMergeItem(BaseModel):
    target_name: str = Field(..., min_length=1)
    aliases: list[str] = Field(..., min_length=1)


class ActorAliasApplyRequest(BaseModel):
    groups: list[ActorAliasMergeItem] = Field(..., min_length=1)
    refresh_emby: bool = Field(default=True)


class ActorAliasApplyResponse(BaseModel):
    updated_nfos: int
    snapshot_batch_id: str
    emby_refreshed: bool
    emby_message: str = ""
    errors: list[str] = Field(default_factory=list)
    message: str


@router.post("/actors/apply", summary="批量合并 NFO 演员别名（自动建回滚快照 + 可选刷新 Emby）", operation_id="applyActorAliases")
async def api_apply_actor_aliases(body: ActorAliasApplyRequest) -> ActorAliasApplyResponse:
    allowed_dirs = get_allowed_media_dirs()
    alias_to_target: dict[str, str] = {}
    for g in body.groups:
        tgt = g.target_name.strip()
        if not tgt:
            continue
        for a in g.aliases:
            clean_a = a.strip()
            if clean_a and clean_a != tgt:
                alias_to_target[clean_a] = tgt

    if not alias_to_target:
        raise HTTPException(status_code=400, detail="没有需要替换的演员别名映射")

    records = await async_scan_library_nfo_records()

    pending: list[tuple[Path, list[str]]] = []
    for rec in records:
        changed = False
        next_actors: list[str] = []
        seen: set[str] = set()
        for a in rec.actor_list:
            mapped = alias_to_target.get(a.strip(), a.strip())
            if mapped != a.strip():
                changed = True
            if mapped and mapped not in seen:
                seen.add(mapped)
                next_actors.append(mapped)
            elif mapped in seen and mapped == alias_to_target.get(a.strip(), ""):
                changed = True
        if changed:
            p = Path(rec.nfo_path)
            check_path_access(p, *allowed_dirs)
            if p.is_file():
                pending.append((p, next_actors))

    if not pending:
        return ActorAliasApplyResponse(
            updated_nfos=0,
            snapshot_batch_id="",
            emby_refreshed=False,
            message="所有相关 NFO 均已是目标演员名，无需修改",
        )

    snap_id = create_nfo_rollback_snapshot(
        kind="actor_merge",
        label=f"演员归一合并 {len(body.groups)} 组（{len(pending)} 部 NFO）",
        nfo_paths=[p for p, _ in pending],
    )

    updated = 0
    errors: list[str] = []
    for p, next_actors in pending:
        try:
            new_xml = update_nfo_xml_fields(p.read_bytes(), actors=next_actors)
            p.write_bytes(new_xml)
            updated += 1
        except Exception as exc:
            errors.append(f"{p.name}: {exc}")

    invalidate_library_preview_cache()

    emby_refreshed = False
    emby_msg = ""
    if body.refresh_emby and updated > 0 and (manager.config.api_key or "").strip():
        emby_refreshed, emby_msg = await refresh_emby_library()

    server_signal.show_log_text(f"🎭 演员别名归一完成：更新 {updated} 部 NFO（回滚快照：{snap_id}）")
    return ActorAliasApplyResponse(
        updated_nfos=updated,
        snapshot_batch_id=snap_id,
        emby_refreshed=emby_refreshed,
        emby_message=emby_msg,
        errors=errors,
        message=f"已统一 {updated} 部 NFO 的演员名（已建回滚快照 {snap_id}）",
    )


# ==================== 模块 3：AI 大白话语义搜片 & 相似作品推荐 ====================


class AiSearchItemDto(BaseModel):
    nfo_path: str
    folder_path: str
    source: Literal["vault", "legacy"]
    number: str
    title: str
    originaltitle: str = ""
    actor: str = ""
    release: str = ""
    year: str = ""
    studio: str = ""
    series: str = ""
    tag: str = ""
    outline: str = ""
    tagline: str = ""
    has_sub: bool = False
    poster_path: str = ""
    thumb_path: str = ""
    match_score: int = 80
    match_reason: str = ""


class AiSemanticSearchRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=200, description="大白话搜片描述，如：2023年后 温泉 剧情 中字")
    limit: int = Field(default=20, ge=1, le=50)
    use_ai: bool = Field(default=True, description="是否调用 LLM 扩展同义词并智能重排（未配 LLM 自动降级本地搜索）")


class AiSemanticSearchResponse(BaseModel):
    query: str
    ai_used: bool
    note: str = ""
    expanded_keywords: list[str] = Field(default_factory=list)
    total_library: int
    items: list[AiSearchItemDto]


@router.post("/search", summary="AI 大白话语义搜片（支持自然语言意图解析、同义扩词与重排）", operation_id="aiSemanticSearch")
async def api_ai_semantic_search(body: AiSemanticSearchRequest) -> AiSemanticSearchResponse:
    records = await async_scan_library_nfo_records()
    items, ai_used, note, expanded = await semantic_search_library(
        records,
        query=body.query,
        limit=body.limit,
        use_ai=body.use_ai,
    )
    return AiSemanticSearchResponse(
        query=body.query,
        ai_used=ai_used,
        note=note,
        expanded_keywords=expanded,
        total_library=len(records),
        items=[AiSearchItemDto(**it) for it in items],
    )


class AiSimilarRequest(BaseModel):
    nfo_path: str = Field(default="")
    number: str = Field(default="")
    limit: int = Field(default=10, ge=1, le=25)


class AiSimilarResponse(BaseModel):
    anchor_number: str
    anchor_title: str
    items: list[AiSearchItemDto]


@router.post("/similar", summary="基于 IDF 标签/系列/演员/剧情查找库内最相似作品", operation_id="aiFindSimilarWorks")
async def api_ai_similar_works(body: AiSimilarRequest) -> AiSimilarResponse:
    if not body.nfo_path.strip() and not body.number.strip():
        raise HTTPException(status_code=400, detail="请提供目标作品的 nfo_path 或 number")
    records = await async_scan_library_nfo_records()
    anchor, sims = find_similar_library_works(
        records,
        nfo_path=body.nfo_path,
        number=body.number,
        limit=body.limit,
    )
    if anchor is None:
        raise HTTPException(status_code=404, detail="未在当前片库中找到该作品")
    return AiSimilarResponse(
        anchor_number=anchor.number,
        anchor_title=anchor.title or anchor.number,
        items=[AiSearchItemDto(**it) for it in sims],
    )


# ==================== 模块 4：AI 主题策展合集 & Emby 口味雷达 ====================


class ThemeCollectionMovieDto(BaseModel):
    number: str
    title: str
    actor: str = ""
    release: str = ""
    nfo_path: str
    emby_id: str = ""


class ThemeCollectionProposalDto(BaseModel):
    theme_id: str
    name: str
    description: str
    badge: str
    source: Literal["ai", "local"]
    total_count: int
    emby_matched_count: int
    items: list[ThemeCollectionMovieDto]


class ThemeCollectionsRequest(BaseModel):
    min_items: int = Field(default=2, ge=2, le=10)
    use_ai: bool = Field(default=True)


class ThemeCollectionsResponse(BaseModel):
    emby_connected: bool
    emby_message: str
    ai_used: bool
    ai_message: str = ""
    total_library: int
    themes: list[ThemeCollectionProposalDto]


@router.post("/theme-collections", summary="AI 跨系列主题策展提案（支持一键同步为 Emby 虚拟合集）", operation_id="proposeAiThemeCollections")
async def api_propose_theme_collections(body: ThemeCollectionsRequest | None = None) -> ThemeCollectionsResponse:
    from .collections import _extract_emby_movie_number_and_stem, _fetch_emby_movies_and_boxsets
    from .studio import _canonical_javdb_number

    b = body or ThemeCollectionsRequest()
    records = await async_scan_library_nfo_records()

    emby_ok, emby_msg, emby_movies, _boxsets = await _fetch_emby_movies_and_boxsets()
    emby_id_by_canon: dict[str, str] = {}
    for m in emby_movies:
        num, _stem = _extract_emby_movie_number_and_stem(m)
        canon = _canonical_javdb_number(num) if num else ""
        eid = str(m.get("Id") or "").strip()
        if canon and eid and canon not in emby_id_by_canon:
            emby_id_by_canon[canon] = eid

    themes, ai_used, ai_msg = await propose_ai_theme_collections(
        records,
        emby_id_by_canon=emby_id_by_canon,
        min_items=b.min_items,
        use_ai=b.use_ai,
    )
    return ThemeCollectionsResponse(
        emby_connected=emby_ok,
        emby_message=emby_msg,
        ai_used=ai_used,
        ai_message=ai_msg,
        total_library=len(records),
        themes=[ThemeCollectionProposalDto(**t) for t in themes],
    )


class ThemeCollectionApplyGroup(BaseModel):
    name: str = Field(..., min_length=1)
    items: list[ThemeCollectionMovieDto] = Field(..., min_length=1)


class ThemeCollectionsApplyRequest(BaseModel):
    themes: list[ThemeCollectionApplyGroup] = Field(..., min_length=1)
    refresh_emby: bool = Field(default=True)


@router.post("/theme-collections/apply", summary="将勾选的主题策展合集同步至 Emby BoxSet（不覆写原系列 NFO）", operation_id="applyAiThemeCollections")
async def api_apply_theme_collections(body: ThemeCollectionsApplyRequest):
    from .collections import CollectionApplyGroup, CollectionApplyMovie, CollectionApplyRequest, apply_emby_collections

    col_groups = [
        CollectionApplyGroup(
            name=t.name.strip(),
            existing_emby_id="",
            items=[
                CollectionApplyMovie(
                    number=it.number,
                    emby_id=it.emby_id,
                    nfo_path=it.nfo_path,
                )
                for it in t.items
                if it.emby_id.strip()
            ],
        )
        for t in body.themes
    ]
    non_empty = [g for g in col_groups if g.items]
    if not non_empty:
        raise HTTPException(
            status_code=400,
            detail="所选主题合集中没有在 Emby 里匹配到影片 ID，请先确认 Emby 已连接且已扫描最新片库。",
        )
    return await apply_emby_collections(
        CollectionApplyRequest(
            collections=non_empty,
            sync_emby=True,
            write_nfo=False,  # 虚拟主题合集不覆盖原作品客观系列名
            refresh_emby=body.refresh_emby,
        )
    )


class TasteMetricItem(BaseModel):
    name: str
    weight: float


class TasteRadarRequest(BaseModel):
    use_ai: bool = Field(default=True)


class TasteRadarResponse(BaseModel):
    emby_connected: bool
    emby_message: str
    signal_mode: Literal["emby_behavior", "library_collection"]
    ai_used: bool
    total_library: int
    favorite_count: int
    played_count: int
    unwatched_count: int
    sub_preference_pct: float
    persona_title: str
    persona_summary: str
    top_actors: list[TasteMetricItem]
    top_tags: list[TasteMetricItem]
    top_studios: list[TasteMetricItem]
    top_years: list[TasteMetricItem]
    unwatched_gems: list[AiSearchItemDto]


@router.post("/taste-radar", summary="结合 Emby 收藏/播放记录生成个人品味雷达与未看遗珠推荐", operation_id="buildAiTasteRadar")
async def api_taste_radar(body: TasteRadarRequest | None = None) -> TasteRadarResponse:
    b = body or TasteRadarRequest()
    records = await async_scan_library_nfo_records()
    emby_ok, emby_msg, emby_items = await fetch_emby_user_watch_data()
    data = await build_taste_radar(
        records,
        emby_items=emby_items,
        emby_connected=emby_ok,
        emby_message=emby_msg,
        use_ai=b.use_ai,
    )
    return TasteRadarResponse(**data)



