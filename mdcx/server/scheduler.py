from __future__ import annotations

import asyncio
from datetime import datetime, timedelta
from typing import Any

from mdcx.config.manager import manager
from mdcx.core.scraper import start_new_scrape
from mdcx.models.enums import FileMode
from mdcx.models.flags import Flags
from mdcx.server.signals import signal as server_signal


class ScrapeScheduler:
    """轻量纯 asyncio 定时自动巡检刮削调度器（适配 NAS WebDAV / 本地目录无人值守整理）。"""

    def __init__(self) -> None:
        self._task: asyncio.Task[None] | None = None
        self._wakeup = asyncio.Event()
        self._stopping = False
        self.last_run_at: str | None = None
        self.next_run_at: str | None = None
        self.last_status: str = "未运行"
        self.run_count: int = 0

    def start(self) -> None:
        if self._task is not None and not self._task.done():
            return
        self._stopping = False
        self._wakeup = asyncio.Event()
        self._task = asyncio.create_task(self._loop(), name="mdcx-scrape-scheduler")

    async def stop(self) -> None:
        self._stopping = True
        self._wakeup.set()
        if self._task is not None and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        self._task = None
        self.next_run_at = None

    def notify_config_changed(self) -> None:
        self._wakeup.set()

    def get_status(self) -> dict[str, Any]:
        enabled = bool(manager.config.timed_scrape_enabled)
        interval_min = max(1, int(manager.config.timed_scrape_interval_minutes or 30))
        return {
            "enabled": enabled,
            "interval_minutes": interval_min,
            "is_scraping": bool(server_signal.is_scraping),
            "last_run_at": self.last_run_at,
            "next_run_at": self.next_run_at if enabled else None,
            "last_status": self.last_status,
            "run_count": self.run_count,
        }

    def trigger_scrape(self, *, source: str = "scheduled") -> tuple[bool, str]:
        if server_signal.is_scraping:
            self.last_status = "跳过（已有任务运行中）"
            server_signal.show_log_text(" ⏭ [定时巡检] 当前已有刮削任务在运行，跳过本次触发。")
            return False, "当前已有刮削任务正在运行"

        errors = manager.load()
        if errors:
            self.last_status = f"配置加载失败: {', '.join(errors)}"
            return False, self.last_status

        Flags.stop_other = False
        server_signal.current_trigger_mode = source
        self.last_run_at = datetime.now().isoformat(timespec="seconds")
        self.run_count += 1
        self.last_status = "已触发刮削"
        server_signal.show_log_text(f" ⏰ [定时巡检] 第 {self.run_count} 次自动巡检已启动...")
        start_new_scrape(FileMode.Default)
        return True, "已触发定时巡检刮削"

    async def _loop(self) -> None:
        while not self._stopping:
            self._wakeup.clear()
            enabled = bool(manager.config.timed_scrape_enabled)
            interval_min = max(1, int(manager.config.timed_scrape_interval_minutes or 30))

            if not enabled:
                self.next_run_at = None
                await self._wakeup.wait()
                continue

            wait_seconds = interval_min * 60
            self.next_run_at = (datetime.now() + timedelta(seconds=wait_seconds)).isoformat(timespec="seconds")
            try:
                await asyncio.wait_for(self._wakeup.wait(), timeout=wait_seconds)
                # 被配置变更唤醒，重新计算下一轮
                continue
            except TimeoutError:
                if self._stopping:
                    break
                if manager.config.timed_scrape_enabled:
                    self.trigger_scrape(source="scheduled")


scrape_scheduler = ScrapeScheduler()
