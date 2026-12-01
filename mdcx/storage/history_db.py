from __future__ import annotations

import json
import sqlite3
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any

from ..config.manager import manager
from .uri import is_webdav_uri


class HistoryDB:
    """基于标准库 sqlite3（WAL 模式）的轻量刮削任务批次与单条明细持久化库。"""

    def __init__(self, db_path: Path | None = None):
        self._override_path = db_path
        self._lock = threading.RLock()
        self._initialized_path: Path | None = None
        self._active_run_id: int | None = None
        self._active_start_ts: float = 0.0

    @property
    def db_path(self) -> Path:
        if self._override_path is not None:
            return self._override_path
        return Path(manager.data_folder) / "mdcx_history.db"

    def _connect(self) -> sqlite3.Connection:
        p = self.db_path
        p.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(p), timeout=15.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        if self._initialized_path != p:
            conn.execute("PRAGMA journal_mode = WAL")
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS scrape_runs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    trigger_mode TEXT NOT NULL DEFAULT 'manual',
                    storage_type TEXT NOT NULL DEFAULT 'local',
                    source_paths TEXT NOT NULL DEFAULT '[]',
                    success_folder TEXT NOT NULL DEFAULT '',
                    failed_folder TEXT NOT NULL DEFAULT '',
                    started_at TEXT NOT NULL,
                    finished_at TEXT,
                    duration_sec REAL NOT NULL DEFAULT 0,
                    status TEXT NOT NULL DEFAULT 'running',
                    total_count INTEGER NOT NULL DEFAULT 0,
                    success_count INTEGER NOT NULL DEFAULT 0,
                    failed_count INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS scrape_items (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    run_id INTEGER NOT NULL,
                    number TEXT NOT NULL DEFAULT '',
                    title TEXT NOT NULL DEFAULT '',
                    original_title TEXT NOT NULL DEFAULT '',
                    actor TEXT NOT NULL DEFAULT '',
                    release_date TEXT NOT NULL DEFAULT '',
                    runtime TEXT NOT NULL DEFAULT '',
                    studio TEXT NOT NULL DEFAULT '',
                    series TEXT NOT NULL DEFAULT '',
                    definition TEXT NOT NULL DEFAULT '',
                    website TEXT NOT NULL DEFAULT '',
                    tags TEXT NOT NULL DEFAULT '',
                    file_path TEXT NOT NULL DEFAULT '',
                    output_path TEXT NOT NULL DEFAULT '',
                    poster_path TEXT NOT NULL DEFAULT '',
                    thumb_path TEXT NOT NULL DEFAULT '',
                    poster_url TEXT NOT NULL DEFAULT '',
                    thumb_url TEXT NOT NULL DEFAULT '',
                    outline TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'succ',
                    error_reason TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY(run_id) REFERENCES scrape_runs(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_scrape_items_run_id ON scrape_items(run_id);
                CREATE INDEX IF NOT EXISTS idx_scrape_items_number ON scrape_items(number);
                CREATE INDEX IF NOT EXISTS idx_scrape_items_status ON scrape_items(status);
                """
            )
            conn.commit()
            self._initialized_path = p
        return conn

    def start_run(
        self,
        trigger_mode: str = "manual",
        source_paths: list[str] | None = None,
        success_folder: str | None = None,
        failed_folder: str | None = None,
    ) -> int:
        with self._lock:
            paths = source_paths if source_paths is not None else manager.config.get_media_paths()
            succ = success_folder if success_folder is not None else manager.config.success_output_folder
            fail = failed_folder if failed_folder is not None else manager.config.failed_output_folder
            storage_type = "webdav" if any(is_webdav_uri(p) for p in paths) else "local"
            now_iso = datetime.now().isoformat(timespec="seconds")

            with self._connect() as conn:
                cur = conn.execute(
                    """
                    INSERT INTO scrape_runs
                    (trigger_mode, storage_type, source_paths, success_folder, failed_folder, started_at, status)
                    VALUES (?, ?, ?, ?, ?, ?, 'running')
                    """,
                    (trigger_mode, storage_type, json.dumps(paths, ensure_ascii=False), succ, fail, now_iso),
                )
                run_id = int(cur.lastrowid or 0)
            self._active_run_id = run_id
            self._active_start_ts = time.perf_counter()
            return run_id

    def record_item(
        self,
        status: str,
        show_data: dict[str, Any] | None,
        real_number: str = "",
        error_reason: str = "",
        *,
        run_id: int | None = None,
    ) -> int:
        with self._lock:
            eff_run_id = run_id or self._active_run_id
            if eff_run_id is None:
                eff_run_id = self.start_run(trigger_mode="manual")

            fi = (show_data or {}).get("file_info") or {}
            d = (show_data or {}).get("data") or {}
            o = (show_data or {}).get("other") or {}

            number = str(real_number or d.get("number") or fi.get("number") or (show_data or {}).get("show_name") or "").strip()
            title = str(d.get("title") or (show_data or {}).get("show_name") or fi.get("file_name") or number)
            original_title = str(d.get("originaltitle") or "")
            actor = str(d.get("actor") or "")
            release_date = str(d.get("release") or "")
            runtime = str(d.get("runtime") or "")
            studio = str(d.get("studio") or "")
            series = str(d.get("series") or "")
            definition = str(fi.get("definition") or "")
            website = str(d.get("website") or fi.get("website_name") or "")
            tags = str(d.get("tag") or "")
            file_path = str(fi.get("file_path") or fi.get("file_show_path") or "")
            output_path = str(fi.get("folder_path") or "")
            poster_path = str(o.get("poster_path") or "")
            thumb_path = str(o.get("thumb_path") or "")
            poster_url = str(d.get("poster") or "")
            thumb_url = str(d.get("thumb") or "")
            outline = str(d.get("outline") or "")
            norm_status = "succ" if status == "succ" else "fail"
            now_iso = datetime.now().isoformat(timespec="seconds")

            with self._connect() as conn:
                cur = conn.execute(
                    """
                    INSERT INTO scrape_items (
                        run_id, number, title, original_title, actor, release_date, runtime,
                        studio, series, definition, website, tags, file_path, output_path,
                        poster_path, thumb_path, poster_url, thumb_url, outline,
                        status, error_reason, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        eff_run_id,
                        number,
                        title,
                        original_title,
                        actor,
                        release_date,
                        runtime,
                        studio,
                        series,
                        definition,
                        website,
                        tags,
                        file_path,
                        output_path,
                        poster_path,
                        thumb_path,
                        poster_url,
                        thumb_url,
                        outline,
                        norm_status,
                        error_reason,
                        now_iso,
                    ),
                )
                item_id = int(cur.lastrowid or 0)
                if norm_status == "succ":
                    conn.execute(
                        "UPDATE scrape_runs SET total_count = total_count + 1, success_count = success_count + 1 WHERE id = ?",
                        (eff_run_id,),
                    )
                else:
                    conn.execute(
                        "UPDATE scrape_runs SET total_count = total_count + 1, failed_count = failed_count + 1 WHERE id = ?",
                        (eff_run_id,),
                    )
            return item_id

    def finish_run(self, stopped: bool = False, *, run_id: int | None = None) -> None:
        with self._lock:
            eff_run_id = run_id or self._active_run_id
            if eff_run_id is None:
                return
            duration = round(max(0.0, time.perf_counter() - self._active_start_ts), 2) if self._active_start_ts else 0.0
            final_status = "stopped" if stopped else "completed"
            now_iso = datetime.now().isoformat(timespec="seconds")
            with self._connect() as conn:
                conn.execute(
                    "UPDATE scrape_runs SET finished_at = ?, duration_sec = ?, status = ? WHERE id = ?",
                    (now_iso, duration, final_status, eff_run_id),
                )
            if eff_run_id == self._active_run_id:
                self._active_run_id = None
                self._active_start_ts = 0.0

    def list_runs(self, *, limit: int = 30, offset: int = 0) -> list[dict[str, Any]]:
        with self._lock:
            with self._connect() as conn:
                rows = conn.execute(
                    "SELECT * FROM scrape_runs ORDER BY id DESC LIMIT ? OFFSET ?",
                    (limit, offset),
                ).fetchall()
            out: list[dict[str, Any]] = []
            for r in rows:
                d = dict(r)
                try:
                    d["source_paths"] = json.loads(d.get("source_paths") or "[]")
                except Exception:
                    d["source_paths"] = []
                out.append(d)
            return out

    def list_items(
        self,
        *,
        run_id: int | None = None,
        status: str | None = None,
        q: str | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> tuple[list[dict[str, Any]], int]:
        with self._lock:
            clauses: list[str] = []
            params: list[Any] = []
            if run_id is not None:
                clauses.append("run_id = ?")
                params.append(run_id)
            if status in ("succ", "fail"):
                clauses.append("status = ?")
                params.append(status)
            if q and q.strip():
                like = f"%{q.strip()}%"
                clauses.append("(number LIKE ? OR title LIKE ? OR actor LIKE ? OR file_path LIKE ?)")
                params.extend([like, like, like, like])

            where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
            with self._connect() as conn:
                total = int(conn.execute(f"SELECT COUNT(*) FROM scrape_items {where_sql}", params).fetchone()[0])
                rows = conn.execute(
                    f"SELECT * FROM scrape_items {where_sql} ORDER BY id DESC LIMIT ? OFFSET ?",
                    [*params, limit, offset],
                ).fetchall()
            return [dict(r) for r in rows], total

    def get_summary(self) -> dict[str, int]:
        with self._lock:
            with self._connect() as conn:
                runs = int(conn.execute("SELECT COUNT(*) FROM scrape_runs").fetchone()[0])
                total = int(conn.execute("SELECT COUNT(*) FROM scrape_items").fetchone()[0])
                succ = int(conn.execute("SELECT COUNT(*) FROM scrape_items WHERE status = 'succ'").fetchone()[0])
                fail = int(conn.execute("SELECT COUNT(*) FROM scrape_items WHERE status = 'fail'").fetchone()[0])
            return {"total_runs": runs, "total_items": total, "success_items": succ, "failed_items": fail}

    def delete_run(self, run_id: int) -> bool:
        with self._lock:
            with self._connect() as conn:
                cur = conn.execute("DELETE FROM scrape_runs WHERE id = ?", (run_id,))
                return cur.rowcount > 0

    def clear_all(self) -> None:
        with self._lock:
            with self._connect() as conn:
                conn.execute("DELETE FROM scrape_items")
                conn.execute("DELETE FROM scrape_runs")
            self._active_run_id = None


history_db = HistoryDB()
