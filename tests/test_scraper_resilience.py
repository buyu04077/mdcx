import asyncio
from datetime import timedelta
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from patchright.async_api import Error as PatchrightError

from mdcx.config.enums import Switch, Website
from mdcx.config.manager import manager
from mdcx.config.models import Config, FieldConfig, Language, SiteConfig
from mdcx.core.file_crawler import FileScraper
from mdcx.core.scraper import Scraper, StopScrape
from mdcx.crawler import CrawlerProvider
from mdcx.crawlers.base.base import GenericBaseCrawler
from mdcx.crawlers.base.types import Context, CralwerException
from mdcx.gen.field_enums import CrawlerResultFields
from mdcx.models.enums import FileMode
from mdcx.models.flags import Flags
from mdcx.models.log_buffer import LogBuffer
from mdcx.models.types import CrawlerDebugInfo, CrawlerInput, CrawlerResponse, CrawlTask
from mdcx.signals import signal


@pytest.mark.asyncio
async def test_flags_same_number_failure_never_deadlocks():
    """前置同番号抓取失败时，release_number 立即唤醒后续同番号任务，不再永久死循环。"""
    Flags.reset()
    assert Flags.claim_number("DVMM-353") is True
    assert Flags.claim_number("DVMM-353") is False

    woke = False

    async def waiter():
        nonlocal woke
        await Flags.wait_number("DVMM-353", timeout=5.0)
        woke = True

    task = asyncio.create_task(waiter())
    await asyncio.sleep(0.05)
    assert woke is False

    # 模拟前置任务失败后 finally 释放（未写入 Flags.json_data_dic）
    Flags.release_number("DVMM-353")
    await asyncio.wait_for(task, timeout=1.0)
    assert woke is True
    assert Flags.json_data_dic.get("DVMM-353") is None


@pytest.mark.asyncio
async def test_flags_wait_number_honors_stop_signal():
    """等待同番号期间若用户触发停止刮削，wait_number 应迅速响应并退出。"""
    Flags.reset()
    assert Flags.claim_number("DVMM-999") is True
    stopped = False

    def check_stop():
        if stopped:
            raise StopScrape("stopped")

    async def trigger_stop():
        nonlocal stopped
        await asyncio.sleep(0.1)
        stopped = True

    stopper = asyncio.create_task(trigger_stop())
    with pytest.raises(StopScrape):
        await asyncio.wait_for(Flags.wait_number("DVMM-999", check_stop=check_stop, timeout=10.0), timeout=2.0)
    await stopper
    Flags.release_number("DVMM-999")


@pytest.mark.asyncio
async def test_scraper_duplicate_number_failed_batch_completes_without_hang(tmp_path: Path):
    """并发批量刮削遇到两个同番号且首个失败 + rest_time=0 时，整批流畅跑完不卡死。"""
    src_dir = tmp_path / "src"
    succ_dir = tmp_path / "succ"
    src_dir.mkdir()
    succ_dir.mkdir()
    f1 = src_dir / "DVMM-353-CD1.mp4"
    f2 = src_dir / "DVMM-353-CD2.mp4"
    f1.write_bytes(b"x" * 2048)
    f2.write_bytes(b"y" * 2048)

    orig_cfg = manager.config.model_copy(deep=True)
    orig_stop = signal.stop
    try:
        manager.config.media_path = str(src_dir)
        manager.config.media_paths = [str(src_dir)]
        manager.config.success_output_folder = str(succ_dir)
        manager.config.file_size = 0.0
        manager.config.rest_count = 1
        manager.config.rest_time = timedelta(seconds=0)
        manager.config.thread_number = 4
        manager.config.thread_time = 0
        manager.config.drain_source_dir = False
        manager.config.emby_on = []
        manager.config.switch_on = [s for s in manager.config.switch_on if s != Switch.AUTO_EXIT]
        if Switch.REST_SCRAPE not in manager.config.switch_on:
            manager.config.switch_on.append(Switch.REST_SCRAPE)
        signal.stop = False

        class FailingProvider:
            async def get(self, site: Website):
                class _Crawler:
                    async def run(self, inp: CrawlerInput) -> CrawlerResponse:
                        await asyncio.sleep(0.05)
                        dbg = CrawlerDebugInfo(
                            execution_time=0.05,
                            error=CralwerException("未找到详情页"),
                            logs=["详情页请求失败: HTTP 404"],
                        )
                        return CrawlerResponse(data=None, debug_info=dbg)

                return _Crawler()

            async def close(self):
                return None

        scraper = Scraper(FailingProvider())  # type: ignore[arg-type]
        await asyncio.wait_for(scraper._run(FileMode.Default, [f1, f2]), timeout=5.0)
        assert Flags.scrape_done == 2
        assert Flags.fail_count == 2
        assert Flags.succ_count == 0
    finally:
        manager.config = orig_cfg
        signal.stop = orig_stop


@pytest.mark.asyncio
async def test_crawler_provider_falls_back_to_http_when_chrome_missing():
    """容器内无 Chrome 浏览器时，CrawlerProvider 自动降级为 browser=None 且仅告警一次；_fetch 自动回退 HTTP。"""
    cfg = Config(site_configs={Website.DMM: SiteConfig(use_browser=True)})
    fake_client = AsyncMock()
    fake_client.get_text = AsyncMock(return_value=("<html>ok</html>", ""))

    provider = CrawlerProvider(cfg, fake_client)  # type: ignore[arg-type]
    get_browser_mock = AsyncMock(side_effect=PatchrightError("BrowserType.launch: Executable doesn't exist"))
    provider.browser_provider.get_browser = get_browser_mock  # type: ignore[method-assign]

    crawler = await provider.get(Website.DMM)
    assert provider.browser is None
    assert provider._browser_unavailable is True
    assert get_browser_mock.await_count == 1
    assert getattr(crawler, "browser", None) is None

    # 第二次获取其他需要浏览器的站点不再重复尝试启动 Chrome
    cfg.site_configs[Website.JAVDB] = SiteConfig(use_browser=True)
    await provider.get(Website.JAVDB)
    assert get_browser_mock.await_count == 1

    # 验证 GenericBaseCrawler._fetch 在 browser=None 时即便 use_browser=True 也平滑回退 HTTP
    class _DummyCrawler(GenericBaseCrawler[Context]):
        @classmethod
        def site(cls) -> Website:
            return Website.DMM

        @classmethod
        def base_url_(cls) -> str:
            return "https://example.com"

        def new_context(self, input: CrawlerInput) -> Context:
            return Context(input=input)

        async def _generate_search_url(self, ctx: Context):
            return []

        async def _parse_search_page(self, ctx: Context, html, search_url: str):
            return None

        async def _parse_detail_page(self, ctx: Context, html, detail_url: str):
            return None

    dummy = _DummyCrawler(client=fake_client, base_url="", browser=None)  # type: ignore[arg-type]
    html, err = await dummy._fetch(Context(input=CrawlerInput.empty()), "https://example.com", use_browser=True)
    assert html == "<html>ok</html>"
    assert err == ""
    fake_client.get_text.assert_awaited_once()


@pytest.mark.asyncio
async def test_file_crawler_surfaces_real_site_errors_instead_of_official_noise():
    """多站点全部失败时，LogBuffer.error 展示真实站点失败原因而非被 official 的「不在官网番号前缀列表中」误导。"""
    LogBuffer.clear_thread()
    cfg = Config(
        website_youma={Website.OFFICIAL, Website.DMM, Website.JAVDB},
        field_configs={
            CrawlerResultFields.TITLE: FieldConfig(
                site_prority=[Website.OFFICIAL, Website.DMM, Website.JAVDB],
                language=Language.JP,
            )
        },
    )

    class _MockProvider:
        async def get(self, site: Website):
            class _SiteCrawler:
                async def run(self, inp: CrawlerInput) -> CrawlerResponse:
                    if site == Website.OFFICIAL:
                        LogBuffer.error().write("不在官网番号前缀列表中")
                        return CrawlerResponse(
                            data=None,
                            debug_info=CrawlerDebugInfo(
                                execution_time=0.01,
                                error=CralwerException("v1 crawler failed: Website.OFFICIAL"),
                                logs=["不在官网番号前缀列表中"],
                            ),
                        )
                    if site == Website.DMM:
                        return CrawlerResponse(
                            data=None,
                            debug_info=CrawlerDebugInfo(
                                execution_time=0.5,
                                error=CralwerException("获取详情页数据失败"),
                                logs=["详情页请求失败: error='HTTP 403'"],
                            ),
                        )
                    return CrawlerResponse(
                        data=None,
                        debug_info=CrawlerDebugInfo(
                            execution_time=0.4,
                            error=CralwerException("未找到详情页"),
                            logs=[],
                        ),
                    )

            return _SiteCrawler()

        async def close(self):
            return None

    scraper = FileScraper(cfg, _MockProvider())  # type: ignore[arg-type]
    task = CrawlTask.empty()
    task.number = "HAWA-368"
    task.file_path = Path("/media/HAWA-368-C.mp4")
    res = await scraper.run(task, FileMode.Default)

    assert res is None
    err_summary = LogBuffer.error().get()
    assert "dmm:" in err_summary
    assert "HTTP 403" in err_summary
    assert "javdb:" in err_summary
    assert "不在官网番号前缀列表中" not in err_summary

    detail_log = LogBuffer.log().get()
    assert "[各站点失败详情]" in detail_log
    assert "official: 不在官网番号前缀列表中" in detail_log
    assert "dmm:" in detail_log
    assert "javdb:" in detail_log
    LogBuffer.clear_thread()


@pytest.mark.asyncio
async def test_progress_bar_tracks_completed_count_and_check_url_is_quiet(tmp_path: Path, monkeypatch):
    """进度条按真实已完成数（scrape_done）推进而非已启动数，且 check_url 探测不再向实时日志刷屏。"""
    from mdcx.base.web import check_url

    # 1. 验证 check_url 探测 405 / 通过不会触发顶层 signal.add_log 刷屏
    emitted_detail: list[str] = []
    monkeypatch.setattr(signal, "add_log", lambda text: emitted_detail.append(text))
    monkeypatch.setattr(
        manager.computed.async_client,
        "request",
        AsyncMock(return_value=(None, "HEAD https://awsimgsrc.dmm.co.jp/test.jpg 失败: HTTP 405")),
    )
    assert await check_url("https://awsimgsrc.dmm.co.jp/test.jpg") is None
    assert emitted_detail == []

    # 2. 验证并发 2 部影片时，进度条只在每部完成时按 50% -> 100% 递增，启动瞬间不提前跳到 100%
    src_dir = tmp_path / "src_prog"
    succ_dir = tmp_path / "succ_prog"
    src_dir.mkdir()
    succ_dir.mkdir()
    f1 = src_dir / "AAA-001.mp4"
    f2 = src_dir / "BBB-002.mp4"
    f1.write_bytes(b"a" * 2048)
    f2.write_bytes(b"b" * 2048)

    progress_events: list[int] = []
    monkeypatch.setattr(signal.exec_set_processbar, "emit", lambda v: progress_events.append(v))

    orig_cfg = manager.config.model_copy(deep=True)
    orig_stop = signal.stop
    try:
        manager.config.media_path = str(src_dir)
        manager.config.media_paths = [str(src_dir)]
        manager.config.success_output_folder = str(succ_dir)
        manager.config.file_size = 0.0
        manager.config.rest_time = timedelta(seconds=0)
        manager.config.thread_number = 2
        manager.config.thread_time = 0
        manager.config.drain_source_dir = False
        manager.config.emby_on = []
        manager.config.switch_on = [s for s in manager.config.switch_on if s != Switch.AUTO_EXIT]
        signal.stop = False

        class _SlowFailProvider:
            async def get(self, site: Website):
                class _Crawler:
                    async def run(self, inp: CrawlerInput) -> CrawlerResponse:
                        await asyncio.sleep(0.05 if "AAA" in inp.number else 0.12)
                        return CrawlerResponse(
                            data=None,
                            debug_info=CrawlerDebugInfo(execution_time=0.05, error=CralwerException("not found")),
                        )

                return _Crawler()

            async def close(self):
                return None

        scraper = Scraper(_SlowFailProvider())  # type: ignore[arg-type]
        await asyncio.wait_for(scraper._run(FileMode.Default, [f1, f2]), timeout=5.0)
        # 完成第 1 部 -> 50%，完成第 2 部 -> 100%（不会在刚启动第 2 部时提前上报 100%）
        assert progress_events[0] == 50
        assert progress_events[-1] == 100
    finally:
        manager.config = orig_cfg
        signal.stop = orig_stop
