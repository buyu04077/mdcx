import asyncio
import threading
import time
from collections.abc import Callable
from dataclasses import asdict
from typing import Any, Literal

from ..models.types import ShowData
from .ws.manager import websocket_manager
from .ws.types import MessageType, WebSocketMessage


class Signal[*T = *tuple[()]]:
    def __init__(self, fn: Callable[[*T], None] | None = None):
        self.fn = fn

    def emit(self, *args: *T):
        if self.fn:
            self.fn(*args)


class ServerSignals:
    """Server 端信号系统：将核心引擎事件线程安全地广播至 WebSocket 客户端"""

    def __init__(self):
        self.log_lock = threading.Lock()
        self.detail_log_list: list[str] = []
        self.stop = False
        self.is_scraping = False
        self._main_loop: asyncio.AbstractEventLoop | None = None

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

    def set_event_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._main_loop = loop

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

    def _broadcast_message(self, signal_name: str, data: Any):
        message = WebSocketMessage(type=MessageType.QT_SINGAL, data={"name": signal_name, "data": data})
        self._schedule_broadcast(message)

    def _emit_scrape_started(self):
        self.is_scraping = True
        self._broadcast_message("scrape_state", {"running": True})

    def _emit_scrape_stopped(self):
        self.is_scraping = False
        self._broadcast_message("scrape_state", {"running": False})

    def _emit_file_path(self, text: str):
        self._broadcast_message("file_path", text)

    def _emit_label_result(self, text: str):
        self._broadcast_message("label_result", text)

    def _emit_log_text(self, text: str):
        self._broadcast_message("log_text", text)

    def _emit_scrape_info(self, before_info: str):
        self._broadcast_message("scrape_info", before_info)

    def _emit_net_info(self, text: str):
        self._broadcast_message("net_info", text)

    def _emit_set_main_info(self, show_data: ShowData):
        try:
            data_dict = asdict(show_data)
            self._broadcast_message("set_main_info", {"show_data": data_dict})
        except Exception as e:
            print(f"Failed to serialize ShowData: {e}")
            self._broadcast_message("set_main_info", {"show_data": None})

    def _emit_logs_failed_settext(self, text: str):
        self._broadcast_message("logs_failed_settext", text)

    def _emit_view_success_file_settext(self, text: str):
        self._broadcast_message("view_success_file_settext", text)

    def _emit_set_processbar(self, value: int):
        message = WebSocketMessage(
            type=MessageType.PROGRESS,
            data={"progress": value, "total": 100, "percentage": value, "description": "Processing..."},
        )
        self._schedule_broadcast(message)

    def _emit_view_failed_list_settext(self, text: str):
        self._broadcast_message("view_failed_list_settext", text)

    def _emit_show_list_name(self, status: str, show_data: ShowData, real_number: str):
        try:
            data_dict = asdict(show_data)
            self._broadcast_message(
                "show_list_name", {"status": status, "show_data": data_dict, "real_number": real_number}
            )
        except Exception as e:
            print(f"Failed to serialize ShowData in show_list_name: {e}")
            self._broadcast_message("show_list_name", {"status": status, "show_data": None, "real_number": real_number})

    def _emit_logs_failed_show(self, text: str):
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
