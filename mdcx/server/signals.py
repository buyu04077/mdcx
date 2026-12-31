import asyncio
import re
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import asdict
from datetime import datetime
from pathlib import Path
from typing import Any, Literal

from ..models.types import ShowData
from .ws.manager import websocket_manager
from .ws.types import MessageType, WebSocketMessage

_NOISE_LINE_RE = re.compile(r"^[\s=\-_*👇👆]+$")


def _is_noise_log(val: Any) -> bool:
    if not isinstance(val, str):
        return False
    cleaned = val.strip()
    return not cleaned or bool(_NOISE_LINE_RE.match(cleaned))


def _jsonify(val: Any) -> Any:
    if isinstance(val, Path):
        return val.as_posix()
    if isinstance(val, dict):
        return {str(k): _jsonify(v) for k, v in val.items()}
    if isinstance(val, list | tuple | set):
        return [_jsonify(v) for v in val]
    return val


class Signal[*T = *tuple[()]]:
    def __init__(self, fn: Callable[[*T], None] | None = None):
        self.fn = fn

    def emit(self, *args: *T):
        if self.fn:
            self.fn(*args)


class ServerSignals:
    """Server 端信号系统：将核心引擎事件线程安全地广播至 WebSocket 客户端，并维护实时回放快照。"""

    def __init__(self):
        self.log_lock = threading.Lock()
        self.state_lock = threading.Lock()
        self.detail_log_list: list[str] = []
        self.stop = False
        self.is_scraping = False
        self.current_progress = 0
        self.current_status_text = "就绪"
        self.current_file_path = ""
        self.current_result_text = ""
        self.current_trigger_mode: str = "manual"
        self.recent_logs: deque[dict[str, Any]] = deque(maxlen=1000)
        self.recent_queue: deque[dict[str, Any]] = deque(maxlen=250)
        self.recent_failed_lines: list[str] = []
        self._main_loop: asyncio.AbstractEventLoop | None = None

        # 可插拔生命周期回调（供 SQLite HistoryDB 等组件订阅）
        self._on_run_start: list[Callable[[str], None]] = []
        self._on_item_done: list[Callable[[str, dict[str, Any] | None, str], None]] = []
        self._on_run_end: list[Callable[[bool], None]] = []

        self.log_text = Signal(self._emit_log_text)
        self.scrape_info = Signal(self._emit_scrape_info)
        self.net_info = Signal(self._emit_net_info)
        self.exec_set_main_info = Signal(self._emit_set_main_info)
        self.change_buttons_status = Signal(self._emit_scrape_started)
        self.reset_buttons_status = Signal(self._emit_scrape_stopped)
        self.set_label_file_path = Signal(self._emit_file_path)
        self.label_result = Signal(self._emit_label_result)
        self.logs_failed_settext = Signal(self._emit_logs_failed_settext)
        self.view_success_file_settext = Signal(self._emit_view_success_file_settext)
        self.exec_set_processbar = Signal(self._emit_set_processbar)
        self.exec_exit_app = Signal()
        self.view_failed_list_settext = Signal(self._emit_view_failed_list_settext)
        self.exec_show_list_name = Signal(self._emit_show_list_name)
        self.logs_failed_show = Signal(self._emit_logs_failed_show)

    def register_history_hooks(
        self,
        *,
        on_start: Callable[[str], None],
        on_item: Callable[[str, dict[str, Any] | None, str], None],
        on_end: Callable[[bool], None],
    ) -> None:
        self._on_run_start.append(on_start)
        self._on_item_done.append(on_item)
        self._on_run_end.append(on_end)

    def set_event_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._main_loop = loop

    def get_snapshot(self) -> dict[str, Any]:
        """返回当前任务运行态、近期队列与近期日志快照，供前端刷新后即时回放。"""
        with self.state_lock:
            return {
                "running": self.is_scraping,
                "progress": self.current_progress,
                "status_text": self.current_status_text,
                "current_file_path": self.current_file_path,
                "result_text": self.current_result_text,
                "queue": list(self.recent_queue),
                "logs": list(self.recent_logs),
                "failed_lines": list(self.recent_failed_lines),
            }

    def _schedule_broadcast(self, message: WebSocketMessage) -> None:
        try:
            if self._main_loop is not None and self._main_loop.is_running():
                try:
                    running = asyncio.get_running_loop()
                except RuntimeError:
                    running = None
                if running is self._main_loop:
                    self._main_loop.create_task(websocket_manager.broadcast(message))
                else:
                    asyncio.run_coroutine_threadsafe(websocket_manager.broadcast(message), self._main_loop)
                return

            loop = asyncio.get_running_loop()
            loop.create_task(websocket_manager.broadcast(message))
        except RuntimeError:
            pass
        except Exception as e:
            print(f"Failed to broadcast message: {e}")

    def _record_log_event(self, signal_name: str, data: Any) -> None:
        # 仅保留真正面向阅读的日志通道，过滤纯状态栏更新与无意义分割线，避免顶爆缓冲
        if signal_name not in ("log_text", "detail_log", "net_info"):
            return
        if _is_noise_log(data):
            return
        with self.state_lock:
            self.recent_logs.append(
                {
                    "type": MessageType.QT_SINGAL.value,
                    "data": {"name": signal_name, "data": _jsonify(data)},
                    "timestamp": datetime.now().isoformat(),
                }
            )

    def _broadcast_message(self, signal_name: str, data: Any):
        self._record_log_event(signal_name, data)
        message = WebSocketMessage(type=MessageType.QT_SINGAL, data={"name": signal_name, "data": data})
        self._schedule_broadcast(message)

    def _emit_scrape_started(self):
        with self.state_lock:
            self.is_scraping = True
            self.current_progress = 0
            self.current_status_text = "正在扫描待刮削目录..."
            self.current_file_path = ""
            self.current_result_text = ""
            self.recent_queue.clear()
            self.recent_failed_lines.clear()
            trigger = self.current_trigger_mode
        for hook in self._on_run_start:
            try:
                hook(trigger)
            except Exception:
                pass
        self._broadcast_message("scrape_state", {"running": True})

    def _emit_scrape_stopped(self):
        with self.state_lock:
            was_running = self.is_scraping
            self.is_scraping = False
            stopped_flag = bool(self.stop)
            self.current_trigger_mode = "manual"
        if was_running:
            for hook in self._on_run_end:
                try:
                    hook(stopped_flag)
                except Exception:
                    pass
        self._broadcast_message("scrape_state", {"running": False})

    def _emit_file_path(self, text: str):
        with self.state_lock:
            self.current_file_path = (text or "").strip()
        self._broadcast_message("file_path", text)

    def _emit_label_result(self, text: str):
        with self.state_lock:
            self.current_result_text = (text or "").strip()
        self._broadcast_message("label_result", text)

    def _emit_log_text(self, text: str):
        if _is_noise_log(text):
            return
        self._broadcast_message("log_text", text)

    def _emit_scrape_info(self, before_info: str):
        with self.state_lock:
            if before_info and before_info.strip():
                self.current_status_text = before_info.strip()
        self._broadcast_message("scrape_info", before_info)

    def _emit_net_info(self, text: str):
        self._broadcast_message("net_info", text)

    def _emit_set_main_info(self, show_data: ShowData):
        try:
            data_dict = _jsonify(asdict(show_data))
            self._broadcast_message("set_main_info", {"show_data": data_dict})
        except Exception as e:
            print(f"Failed to serialize ShowData: {e}")
            self._broadcast_message("set_main_info", {"show_data": None})

    def _emit_logs_failed_settext(self, text: str):
        with self.state_lock:
            self.recent_failed_lines = [line.strip() for line in text.split("\n") if line.strip()]
        self._broadcast_message("logs_failed_settext", text)

    def _emit_view_success_file_settext(self, text: str):
        self._broadcast_message("view_success_file_settext", text)

    def _emit_set_processbar(self, value: int):
        with self.state_lock:
            self.current_progress = max(0, min(100, int(value)))
            desc = self.current_status_text
        message = WebSocketMessage(
            type=MessageType.PROGRESS,
            data={"progress": value, "total": 100, "percentage": value, "description": desc},
        )
        self._schedule_broadcast(message)

    def _emit_view_failed_list_settext(self, text: str):
        self._broadcast_message("view_failed_list_settext", text)

    def _emit_show_list_name(self, status: str, show_data: ShowData, real_number: str):
        try:
            data_dict = _jsonify(asdict(show_data))
            entry = {
                "status": status,
                "show_data": data_dict,
                "real_number": real_number,
                "timestamp": datetime.now().strftime("%H:%M:%S"),
            }
            with self.state_lock:
                self.recent_queue.appendleft(entry)
            for hook in self._on_item_done:
                try:
                    hook(status, data_dict, real_number)
                except Exception:
                    pass
            self._broadcast_message(
                "show_list_name", {"status": status, "show_data": data_dict, "real_number": real_number}
            )
        except Exception as e:
            print(f"Failed to serialize ShowData in show_list_name: {e}")
            self._broadcast_message(
                "show_list_name", {"status": status, "show_data": None, "real_number": real_number}
            )

    def _emit_logs_failed_show(self, text: str):
        with self.state_lock:
            if text and text.strip():
                self.recent_failed_lines.append(text.strip())
        self._broadcast_message("logs_failed_show", text)

    def add_log(self, *text):
        if self.stop:
            return
        try:
            with self.log_lock:
                log_text = f" ⏰ {time.strftime('%H:%M:%S', time.localtime())} {' '.join(map(str, text))}"
                self.detail_log_list.append(log_text)
                self._broadcast_message("detail_log", log_text)
        except Exception:
            pass

    def get_log(self):
        with self.log_lock:
            text = "\n".join(self.detail_log_list)
            self.detail_log_list = []
        return text

    def show_traceback_log(self, text):
        print(text)
        self.add_log(text)

    def show_log_text(self, text):
        self.log_text.emit(text)

    def show_scrape_info(self, before_info=""):
        self.scrape_info.emit(before_info)

    def show_net_info(self, text):
        self.net_info.emit(text)

    def set_main_info(self, show_data=None):
        if show_data is None:
            show_data = ShowData.empty()
        self.exec_set_main_info.emit(show_data)

    def show_list_name(self, status: Literal["succ", "fail"], show_data: ShowData, real_number=""):
        self.exec_show_list_name.emit(status, show_data, real_number)


signal = ServerSignals()
