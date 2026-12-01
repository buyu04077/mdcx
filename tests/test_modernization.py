from __future__ import annotations

import os
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from mdcx.config.manager import manager
from mdcx.models.types import ShowData
from mdcx.server.signals import ServerSignals
from mdcx.storage.history_db import HistoryDB


def test_server_signals_snapshot_replay():
    """验证 P0-A：ServerSignals 缓冲近期运行态、队列与日志快照，供前端刷新回放。"""
    sig = ServerSignals()
    sig.change_buttons_status.emit()
    sig.show_scrape_info("🌐 正在执行 WebDAV 远程刮削...")
    sig.exec_set_processbar.emit(45)
    sig.set_label_file_path.emit("正在远程刮削：1/2\n webdav://nas/ABC-123.mp4")
    sig.label_result.emit("刮削中：1 成功：0 失败：0")
    sig.show_log_text("=" * 80)  # 纯分割线噪音应被自动过滤
    sig.show_log_text("hello replay log 1")

    sd = ShowData.empty()
    sd.show_name = "1-1.ABC-123"
    sd.data.number = "ABC-123"
    sd.data.title = "回放测试影片"
    sig.show_list_name("succ", sd, "ABC-123")

    snap = sig.get_snapshot()
    assert snap["running"] is True
    assert snap["progress"] == 45
    assert "正在执行" in snap["status_text"]
    assert "ABC-123.mp4" in snap["current_file_path"]
    assert "成功：0" in snap["result_text"]
    assert len(snap["queue"]) == 1
    assert snap["queue"][0]["real_number"] == "ABC-123"
    # 状态栏信号和纯分割线不应污染 recent_logs
    log_names = [entry["data"]["name"] for entry in snap["logs"]]
    assert "file_path" not in log_names
    assert "label_result" not in log_names
    assert not any("=" * 40 in str(entry["data"]["data"]) for entry in snap["logs"])
    assert any("hello replay log 1" in str(entry["data"]["data"]) for entry in snap["logs"])

    sig.reset_buttons_status.emit()
    assert sig.get_snapshot()["running"] is False


def test_history_db_lifecycle_and_search(tmp_path: Path):
    """验证 P2-A：SQLite WAL 历史库的批次写入、明细记录、筛选检索与级联删除。"""
    db = HistoryDB(db_path=tmp_path / "test_history.db")
    run_id = db.start_run(
        trigger_mode="scheduled",
        source_paths=["webdav://nas1/InboxA", "webdav://nas1/InboxB"],
        success_folder="webdav://nas1/Success",
        failed_folder="webdav://nas1/Failed",
    )
    assert run_id > 0

    db.record_item(
        "succ",
        {
            "file_info": {"number": "SSIS-001", "file_path": "webdav://nas1/Success/SSIS-001.mp4", "definition": "4K"},
            "data": {"number": "SSIS-001", "title": "测试成功片", "actor": "三上悠亚", "tag": "4K,中文字幕"},
            "other": {"poster_path": "webdav://nas1/Success/poster.jpg"},
        },
        "SSIS-001",
    )
    db.record_item(
        "fail",
        {
            "file_info": {"number": "BAD-999", "file_path": "webdav://nas1/Failed/BAD-999.mp4"},
            "data": {"number": "BAD-999", "title": "未命中"},
            "other": {},
        },
        "BAD-999",
        error_reason="未找到元数据",
    )
    db.finish_run(stopped=False)

    summary = db.get_summary()
    assert summary == {"total_runs": 1, "total_items": 2, "success_items": 1, "failed_items": 1}

    runs = db.list_runs()
    assert len(runs) == 1
    assert runs[0]["trigger_mode"] == "scheduled"
    assert runs[0]["storage_type"] == "webdav"
    assert runs[0]["status"] == "completed"
    assert runs[0]["success_count"] == 1
    assert runs[0]["failed_count"] == 1

    succ_items, total_succ = db.list_items(run_id=run_id, status="succ", q="三上")
    assert total_succ == 1
    assert succ_items[0]["number"] == "SSIS-001"

    assert db.delete_run(run_id) is True
    assert db.get_summary()["total_items"] == 0


def test_scheduler_history_and_snapshot_api_endpoints(tmp_path: Path):
    """验证 P0/P1/P2 新增后端接口：/legacy/scrape/snapshot、/scheduler/* 与 /history/*。"""
    os.environ["MDCX_DEV"] = "true"
    import server
    from mdcx.server.api.v1 import history as history_api

    headers = {"X-API-KEY": "test"}
    test_db = HistoryDB(db_path=tmp_path / "api_hist.db")
    run_id = test_db.start_run(trigger_mode="manual", source_paths=["./media"])
    test_db.record_item("succ", {"data": {"number": "API-001", "title": "接口测试"}}, "API-001")
    test_db.finish_run(stopped=False)

    backup = manager.config.model_copy(deep=True)
    with patch.object(history_api, "history_db", test_db):
        client = TestClient(server.app)
        try:
            # 1. 快照回放接口
            r_snap = client.get("/api/v1/legacy/scrape/snapshot", headers=headers)
            assert r_snap.status_code == 200
            assert {"running", "progress", "status_text", "queue", "logs", "failed_lines"} <= set(r_snap.json().keys())

            # 2. 定时巡检配置与状态
            r_st = client.get("/api/v1/scheduler/status", headers=headers)
            assert r_st.status_code == 200
            r_put = client.put(
                "/api/v1/scheduler/config",
                headers=headers,
                json={"enabled": True, "interval_minutes": 45},
            )
            assert r_put.status_code == 200
            assert r_put.json()["enabled"] is True
            assert r_put.json()["interval_minutes"] == 45

            # 3. SQLite 历史接口
            r_sum = client.get("/api/v1/history/summary", headers=headers)
            assert r_sum.status_code == 200
            assert r_sum.json()["total_runs"] == 1

            r_runs = client.get("/api/v1/history/runs", headers=headers)
            assert r_runs.status_code == 200
            assert r_runs.json()["runs"][0]["id"] == run_id

            r_items = client.get("/api/v1/history/items", headers=headers, params={"q": "API-001"})
            assert r_items.status_code == 200
            assert r_items.json()["total"] == 1

            assert client.delete(f"/api/v1/history/runs/{run_id}", headers=headers).status_code == 200
            assert client.get("/api/v1/history/summary", headers=headers).json()["total_runs"] == 0
        finally:
            manager.config = backup
            manager.save()
