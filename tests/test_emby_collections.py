from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from lxml import etree

from mdcx.config.manager import manager
from mdcx.config.models import Config
from mdcx.server.api.v1 import collections as col_mod
from mdcx.server.config import API_KEY, API_KEY_HEADER
from server import create_app


def _write_nfo(path: Path, *, num: str, title: str, actor: str = "三上悠亚", series: str = "", extra_set: str = ""):
    path.parent.mkdir(parents=True, exist_ok=True)
    set_xml = f"<set><name>{extra_set}</name></set>" if extra_set else ""
    series_xml = f"<series>{series}</series>" if series else ""
    path.write_text(
        f'<?xml version="1.0" encoding="utf-8"?><movie>'
        f"<num>{num}</num><title>{title}</title><studio>TestStudio</studio>"
        f"<actor><name>{actor}</name></actor>"
        f"<set><name>{actor}</name></set>"
        f"{set_xml}{series_xml}</movie>",
        encoding="utf-8",
    )


@pytest.fixture()
def collections_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("MDCX_DEV", "true")
    lib_dir = tmp_path / "JAV_output"
    lib_dir.mkdir(parents=True)

    # 1) 已有系列（含繁简、标点、卷号差异 + 演员 <set> 干扰）
    _write_nfo(lib_dir / "A" / "SSIS-001.nfo", num="SSIS-001", title="作品A", series="時間停止！")
    _write_nfo(lib_dir / "B" / "SSIS-002.nfo", num="SSIS-002", title="作品B", series="时间停止 Vol.2")

    # 2) 无 <series>，但属于知名素人番号前缀 LUXU
    _write_nfo(lib_dir / "C" / "259LUXU-1001.nfo", num="259LUXU-1001", title="ラグジュ 1001")
    _write_nfo(lib_dir / "D" / "259LUXU-1002.nfo", num="259LUXU-1002", title="ラグジュ 1002")

    # 3) 无 <series>，通过标题括号主题聚类（并夹带【4K】噪音测试）
    _write_nfo(lib_dir / "E" / "IPX-101.nfo", num="IPX-101", title="【4K】【深夜秘密诊所】第一夜")
    _write_nfo(lib_dir / "F" / "IPX-102.nfo", num="IPX-102", title="【深夜秘密诊所】温泉篇")

    # 4) 仅 1 部的孤儿系列（min_items=2 时应被过滤）
    _write_nfo(lib_dir / "G" / "SONE-001.nfo", num="SONE-001", title="孤儿作品", series="只有一部的系列")

    # 5) 纯噪音括号且无系列（不应误聚为【4K】合集）
    _write_nfo(lib_dir / "H" / "MIDV-001.nfo", num="MIDV-001", title="【4K】普通片1")
    _write_nfo(lib_dir / "I" / "MIDV-002.nfo", num="MIDV-002", title="【4K】普通片2")

    orig_cfg = manager.config.model_copy(deep=True)
    monkeypatch.setattr(manager, "_path", tmp_path / "config.json")
    monkeypatch.setattr(manager, "data_folder", tmp_path)
    monkeypatch.setattr(manager, "write_mark_file", lambda _p: None)
    monkeypatch.setattr(col_mod, "get_allowed_media_dirs", lambda: [tmp_path])
    manager.config = Config(
        media_path=str(lib_dir),
        media_paths=[str(lib_dir)],
        success_output_folder=str(lib_dir),
        local_library=[str(lib_dir)],
        api_key="test-emby-key",
    )

    app = create_app()
    client = TestClient(app, headers={API_KEY_HEADER: API_KEY})
    try:
        yield client, lib_dir
    finally:
        manager.config = orig_cfg


def test_collection_scan_normalizes_series_and_discovers_hidden_groups(collections_env, monkeypatch: pytest.MonkeyPatch):
    client, _ = collections_env

    fake_emby_movies = [
        {"Id": "em-1", "Name": "SSIS-001 作品A", "Path": "/movies/SSIS-001.mp4"},
        {"Id": "em-2", "Name": "SSIS-002 作品B", "Path": "/movies/SSIS-002.mp4"},
        {"Id": "em-3", "Name": "259LUXU-1001", "Path": "/movies/259LUXU-1001.mp4"},
        {"Id": "em-4", "Name": "259LUXU-1002", "Path": "/movies/259LUXU-1002.mp4"},
        {"Id": "em-5", "Name": "IPX-101", "Path": "/movies/IPX-101.mp4"},
        {"Id": "em-6", "Name": "IPX-102", "Path": "/movies/IPX-102.mp4"},
    ]
    # 假设 Emby 已经建了“时间停止”合集但只含 SSIS-001，漏了 SSIS-002
    fake_boxsets = [
        col_mod._EmbyBoxSetInfo(
            id="bs-100",
            name="时间停止",
            norm_key=col_mod.normalize_series_key("时间停止"),
            member_ids={"em-1"},
        )
    ]

    async def _fake_fetch():
        return True, "已联动 Emby", fake_emby_movies, fake_boxsets

    monkeypatch.setattr(col_mod, "_fetch_emby_movies_and_boxsets", _fake_fetch)

    resp = client.post(
        "/api/v1/studio/collections/scan",
        json={
            "min_items": 2,
            "include_nfo_series": True,
            "include_number_prefix": True,
            "include_title_cluster": True,
            "use_ai_cluster": False,
        },
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["emby_connected"] is True
    assert data["scanned_local_nfos"] == 9

    groups_by_name = {g["name"]: g for g in data["candidate_groups"]}

    # 1) 繁简+卷号+标点归并 & 检测到 Emby 现有合集漏了 1 部
    assert "时间停止" in groups_by_name
    g_time = groups_by_name["时间停止"]
    assert g_time["source"] == "nfo_series"
    assert g_time["status"] == "need_update"
    assert g_time["total_count"] == 2
    assert g_time["already_in_emby_count"] == 1
    assert g_time["missing_in_emby_count"] == 1
    assert len(g_time["merged_variants"]) == 2

    # 2) 知名素人番号前缀 LUXU 自动挖掘
    assert "ラグジュTV (LUXU)" in groups_by_name
    g_luxu = groups_by_name["ラグジュTV (LUXU)"]
    assert g_luxu["source"] == "number_prefix"
    assert g_luxu["status"] == "need_create"
    assert g_luxu["emby_matched_count"] == 2

    # 3) 标题括号主题挖掘，且过滤掉【4K】噪音与单部孤儿系列
    assert "深夜秘密诊所" in groups_by_name
    assert groups_by_name["深夜秘密诊所"]["source"] == "title_cluster"
    assert "4K" not in groups_by_name
    assert "只有一部的系列" not in groups_by_name
    assert "三上悠亚" not in groups_by_name  # 演员 <set> 绝不能污染系列合集


def test_collection_scan_ai_cluster_merges_cross_language_and_discovers(collections_env, monkeypatch: pytest.MonkeyPatch):
    client, lib_dir = collections_env
    # 额外放一部日文写法的同义系列
    _write_nfo(lib_dir / "Z" / "SSIS-003.nfo", num="SSIS-003", title="作品C", series="Time Stopper")
    manager.config.translate_config.llm_key = "sk-test"

    async def _fake_fetch():
        return False, "本地模式", [], []

    async def _fake_ask(**kwargs):
        return json.dumps(
            {
                "merges": [{"canonical": "时间停止", "variants": ["时间停止", "Time Stopper"]}],
                "discovered": [{"series": "普通系列合集", "numbers": ["MIDV-001", "MIDV-002"]}],
            },
            ensure_ascii=False,
        )

    monkeypatch.setattr(col_mod, "_fetch_emby_movies_and_boxsets", _fake_fetch)
    monkeypatch.setattr(manager.computed, "llm_client", SimpleNamespace(ask=_fake_ask))

    resp = client.post(
        "/api/v1/studio/collections/scan",
        json={"min_items": 2, "use_ai_cluster": True},
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["ai_used"] is True
    by_name = {g["name"]: g for g in data["candidate_groups"]}
    # AI 合并了跨语言系列：2 + 1 = 3 部
    assert by_name["时间停止"]["total_count"] == 3
    # AI 从原本未标注的 MIDV 挖掘出新系列
    assert by_name["普通系列合集"]["source"] == "ai_cluster"
    assert by_name["普通系列合集"]["total_count"] == 2


def test_collection_apply_syncs_emby_and_writes_nfo_with_series_set_first(
    collections_env, monkeypatch: pytest.MonkeyPatch
):
    client, lib_dir = collections_env

    fake_boxsets = [
        col_mod._EmbyBoxSetInfo(
            id="bs-100",
            name="时间停止",
            norm_key=col_mod.normalize_series_key("时间停止"),
            member_ids={"em-1"},
        )
    ]

    async def _fake_fetch():
        return True, "已联动 Emby", [], fake_boxsets

    posted_urls: list[str] = []

    class _FakeResp:
        def __init__(self, status_code=200, payload=None):
            self.status_code = status_code
            self._payload = payload or {"Id": "bs-new-200"}

        def json(self):
            return self._payload

    class _FakeAsyncClient:
        def __init__(self, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

        async def post(self, url: str):
            posted_urls.append(url)
            return _FakeResp()

    monkeypatch.setattr(col_mod, "_fetch_emby_movies_and_boxsets", _fake_fetch)
    monkeypatch.setattr(col_mod.httpx, "AsyncClient", _FakeAsyncClient)

    nfo_b = lib_dir / "B" / "SSIS-002.nfo"
    nfo_e = lib_dir / "E" / "IPX-101.nfo"
    nfo_f = lib_dir / "F" / "IPX-102.nfo"

    resp = client.post(
        "/api/v1/studio/collections/apply",
        json={
            "collections": [
                {
                    "name": "时间停止",
                    "existing_emby_id": "bs-100",
                    "items": [
                        {"number": "SSIS-001", "emby_id": "em-1", "nfo_path": str(lib_dir / "A" / "SSIS-001.nfo")},
                        {"number": "SSIS-002", "emby_id": "em-2", "nfo_path": str(nfo_b)},
                    ],
                },
                {
                    "name": "深夜秘密诊所",
                    "existing_emby_id": "",
                    "items": [
                        {"number": "IPX-101", "emby_id": "em-5", "nfo_path": str(nfo_e)},
                        {"number": "IPX-102", "emby_id": "em-6", "nfo_path": str(nfo_f)},
                    ],
                },
            ],
            "sync_emby": True,
            "write_nfo": True,
            "refresh_emby": False,
        },
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["created_collections"] == 1
    assert data["updated_collections"] == 1
    assert data["added_emby_items"] == 3  # em-2 补入已有合集 + em-5/em-6 新建合集
    assert data["updated_nfos"] == 4
    assert data["errors"] == []

    # 校验确实只给已有合集补了 em-2（没重复发 em-1），且新建了“深夜秘密诊所”
    assert any("/Collections/bs-100/Items" in u and "Ids=em-2" in u for u in posted_urls)
    assert any("/Collections?" in u and "Ids=em-5,em-6" in u for u in posted_urls)

    # 校验本地 .nfo 双保险回写：同时含 <series> 且首个 <set><name> 是系列名（排在演员 <set> 之前！）
    root_e = etree.fromstring(nfo_e.read_bytes())
    assert root_e.findtext("series") == "深夜秘密诊所"
    set_names = [el.findtext("name") for el in root_e.findall("set")]
    assert set_names[0] == "深夜秘密诊所"
    assert "三上悠亚" in set_names
