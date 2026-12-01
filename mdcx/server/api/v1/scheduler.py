from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from mdcx.config.manager import manager
from mdcx.server.scheduler import scrape_scheduler

router = APIRouter(prefix="/scheduler", tags=["定时自动巡检"])


class SchedulerStatusResponse(BaseModel):
    enabled: bool
    interval_minutes: int
    is_scraping: bool
    last_run_at: str | None = None
    next_run_at: str | None = None
    last_status: str = "未运行"
    run_count: int = 0


class SchedulerConfigBody(BaseModel):
    enabled: bool = Field(..., description="是否启用定时自动巡检")
    interval_minutes: int = Field(default=30, ge=1, le=1440, description="巡检间隔（分钟，1-1440）")


@router.get("/status", summary="获取定时巡检状态", operation_id="getSchedulerStatus")
async def get_scheduler_status() -> SchedulerStatusResponse:
    return SchedulerStatusResponse(**scrape_scheduler.get_status())


@router.put("/config", summary="更新定时巡检配置并立即生效", operation_id="updateSchedulerConfig")
async def update_scheduler_config(body: SchedulerConfigBody) -> SchedulerStatusResponse:
    manager.config.timed_scrape_enabled = body.enabled
    manager.config.timed_scrape_interval_minutes = body.interval_minutes
    manager.save()
    scrape_scheduler.notify_config_changed()
    return SchedulerStatusResponse(**scrape_scheduler.get_status())


@router.post("/run-now", summary="立即执行一次巡检刮削", operation_id="runSchedulerNow")
async def run_scheduler_now():
    ok, msg = scrape_scheduler.trigger_scrape(source="scheduled")
    if not ok:
        raise HTTPException(status_code=409, detail=msg)
    return {"message": msg, "status": scrape_scheduler.get_status()}
