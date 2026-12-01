import threading
import time
from collections.abc import Callable
from typing import TYPE_CHECKING, Literal

from .models.types import ShowData
from .utils import singleton

if TYPE_CHECKING:
    from .server.signals import ServerSignals


class Signal[*T = *tuple[()]]:
    """纯 Python 轻量信号，替代原有 PyQt5 pyqtSignal"""

    def __init__(self, fn: Callable[[*T], None] | None = None):
        self._listeners: list[Callable[[*T], None]] = []
        if fn is not None:
            self._listeners.append(fn)

    def connect(self, fn: Callable[[*T], None]) -> None:
        if fn not in self._listeners:
            self._listeners.append(fn)

    def disconnect(self, fn: Callable[[*T], None]) -> None:
        if fn in self._listeners:
            self._listeners.remove(fn)

    def emit(self, *args: *T) -> None:
        for fn in list(self._listeners):
            fn(*args)


@singleton
class Signals:
    def __init__(self):
        self.log_lock = threading.Lock()
        self.detail_log_list: list[str] = []
        self.stop = False

        self.log_text = Signal[str]()
        self.scrape_info = Signal[str]()
        self.net_info = Signal[str]()
        self.exec_set_main_info = Signal[ShowData]()
        self.change_buttons_status = Signal()
        self.reset_buttons_status = Signal()
        self.set_label_file_path = Signal[str]()
        self.label_result = Signal[str]()
        self.logs_failed_settext = Signal[str]()
        self.view_success_file_settext = Signal[str]()
        self.exec_set_processbar = Signal[int]()
        self.exec_exit_app = Signal()
        self.view_failed_list_settext = Signal[str]()
        self.exec_show_list_name = Signal[str, ShowData, str]()
        self.logs_failed_show = Signal[str]()

    def add_log(self, *text):
        """记录详细运行日志"""
        if self.stop:
            return
        try:
            with self.log_lock:
                self.detail_log_list.append(
                    f" ⏰ {time.strftime('%H:%M:%S', time.localtime())} {' '.join(map(str, text))}"
                )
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


signal_default = Signals()
signal: "Signals | ServerSignals" = signal_default


def set_signal(signal_instance: "Signals | ServerSignals"):
    global signal
    signal = signal_instance
