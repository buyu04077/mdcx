from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from mdcx.storage.history_db import history_db

router = APIRouter(prefix="/history", tags=["任务历史（SQLite）"])


class HistorySummaryResponse(BaseModel):
    total_runs: int
    total_items: int
    success_items: int
    failed_items: int


class HistoryRunItem(BaseModel):
    id: int
    trigger_mode: str
    storage_type: str
    source_paths: list[str]
    success_folder: str
    failed_folder: str
    started_at: str
    finished_at: str | None = None
    duration_sec: float = 0.0
    status: str
    total_count: int
    success_count: int
    failed_count: int


class HistoryRunsResponse(BaseModel):
    runs: list[HistoryRunItem]
    total: int


class HistoryRecordItem(BaseModel):
    id: int
    run_id: int
    number: str
    title: str
    original_title: str
    actor: str
    release_date: str
    runtime: str
    studio: str
    series: str
    definition: str
    website: str
    tags: str
    file_path: str
    output_path: str
    poster_path: str
    thumb_path: str
    poster_url: str
    thumb_url: str
    outline: str
    status: Literal["succ", "fail"]
    error_reason: str
    created_at: str


class HistoryItemsResponse(BaseModel):
    items: list[HistoryRecordItem]
    total: int


@router.get("/summary", summary="获取 SQLite 刮削历史统计摘要", operation_id="getHistorySummary")
async def get_history_summary() -> HistorySummaryResponse:
    return HistorySummaryResponse(**history_db.get_summary())


@router.get("/runs", summary="分页列出历史刮削批次", operation_id="listHistoryRuns")
async def list_history_runs(
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> HistoryRunsResponse:
    runs = history_db.list_runs(limit=limit, offset=offset)
    summary = history_db.get_summary()
    return HistoryRunsResponse(runs=[HistoryRunItem(**r) for r in runs], total=summary["total_runs"])


@router.get("/items", summary="按批次/状态/关键词检索刮削明细", operation_id="listHistoryItems")
async def list_history_items(
    run_id: Annotated[int | None, Query(description="筛选指定批次 ID")] = None,
    status: Annotated[Literal["succ", "fail"] | None, Query(description="筛选成功或失败")] = None,
    q: Annotated[str | None, Query(description="按番号、标题、演员或路径模糊检索")] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> HistoryItemsResponse:
    items, total = history_db.list_items(run_id=run_id, status=status, q=q, limit=limit, offset=offset)
    return HistoryItemsResponse(items=[HistoryRecordItem(**i) for i in items], total=total)


@router.delete("/runs/{run_id}", summary="删除指定历史批次及明细", operation_id="deleteHistoryRun")
async def delete_history_run(run_id: int):
    deleted = history_db.delete_run(run_id)
    if not deleted:
        raise HTTPException(status_code=404, detail=f"未找到历史批次 #{run_id}")
    return {"message": f"已删除历史批次 #{run_id}"}


@router.delete("/clear", summary="清空所有 SQLite 刮削历史", operation_id="clearHistory")
async def clear_history():
    history_db.clear_all()
    return {"message": "已清空所有历史刮削记录"}
