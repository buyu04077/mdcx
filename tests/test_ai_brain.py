from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from mdcx.config.manager import manager
from mdcx.config.models import Config, TranslateConfig, VaultConfig
from mdcx.core import ai_helpers
from mdcx.server.api.v1 import ai_brain as ai_brain_mod
from mdcx.server.api.v1 import files as files_mod
from mdcx.server.api.v1 import studio as studio_mod
from mdcx.server.config import API_KEY, API_KEY_HEADER
from server import create_app


@pytest.fixture()
def ai_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("MDCX_DEV", "true")
    vault_dir = tmp_path / "Vault"
    legacy_dir = tmp_path / "Legacy"
    vault_dir.mkdir(parents=True)
    legacy_dir.mkdir(parents=True)

    orig_cfg = manager.config.model_copy(deep=True)
    monkeypatch.setattr(ai_helpers, "DATA_ROOT", tmp_path)
    monkeypatch.setattr(manager, "_path", tmp_path / "config.json")
    monkeypatch.setattr(manager, "data_folder", tmp_path)
    monkeypatch.setattr(manager, "write_mark_file", lambda _p: None)
    monkeypatch.setattr(ai_brain_mod, "get_allowed_media_dirs", lambda: [tmp_path])
    monkeypatch.setattr(files_mod, "get_allowed_media_dirs", lambda: [tmp_path])
    monkeypatch.setattr(studio_mod, "get_allowed_media_dirs", lambda: [tmp_path])
    monkeypatch.setattr(studio_mod, "SAFE_DIRS", [tmp_path])

    manager.config = Config(
        media_path=str(tmp_path),
        media_paths=[str(tmp_path)],
        success_output_folder=str(legacy_dir),
        local_library=[str(legacy_dir)],
        api_key="",
        vault=VaultConfig(vault_dir=str(vault_dir)),
        translate_config=TranslateConfig(
            llm_url="https://api.deepseek.com/v1",  # type: ignore[arg-type]
            llm_model="deepseek-chat",
            llm_key="sk-test-fake-key",
        ),
    )

    ai_helpers.invalidate_ai_library_cache()
    app = create_app()
    client = TestClient(app, headers={API_KEY_HEADER: API_KEY})
    try:
        yield client, tmp_path, vault_dir, legacy_dir
    finally:
        ai_helpers.invalidate_ai_library_cache()
        manager.config = orig_cfg


def test_ai_quality_audit_detects_all_five_categories_and_ignores_clean(ai_env):
    client, _tmp, vault_dir, _legacy = ai_env

    # 1) 英文污染 + 缺失简介
    p1 = vault_dir / "ActorA" / "SSIS-001"
    p1.mkdir(parents=True)
    (p1 / "SSIS-001.nfo").write_text(
        "<movie><num>SSIS-001</num><title>Hot Office Romance With Beautiful Secretary</title><actor><name>三上悠亚</name></actor></movie>",
        encoding="utf-8",
    )

    # 2) 日文假名残留 + 标签爆炸（含噪音杂标）
    p2 = vault_dir / "ActorB" / "IPX-200"
    p2.mkdir(parents=True)
    tags_xml = "".join(
        f"<tag>{t}</tag>"
        for t in [
            "HD高画质",
            "単体作品",
            "独占配信",
            "4K",
            "巨乳",
            "巨乳",
            "剧情",
            "职场",
            "黑丝",
            "丝袜",
            "OL",
            "人妻",
            "美腿",
            "中文字幕",
        ]
    )
    (p2 / "IPX-200.nfo").write_text(
        f"<movie><num>IPX-200</num><title>温泉旅行で彼女と過ごす甘い夜</title><outline>これはテストの日本語説明文です。</outline><actor><name>桥本有菜</name></actor>{tags_xml}</movie>",
        encoding="utf-8",
    )

    # 3) 疑似串台（文件名是 ABP-888，NFO 里是 MIDE-999 且缺演员）
    p3 = vault_dir / "Unknown" / "ABP-888"
    p3.mkdir(parents=True)
    (p3 / "ABP-888.nfo").write_text(
        "<movie><num>MIDE-999</num><title>[4K] 22-sht.me 广告标题</title><outline>短</outline></movie>",
        encoding="utf-8",
    )

    # 4) 完全干净的 NFO（不应报警）
    p4 = vault_dir / "Clean" / "SONE-100"
    p4.mkdir(parents=True)
    (p4 / "SONE-100.nfo").write_text(
        "<movie><num>SONE-100</num><title>温泉旅馆的温柔假日</title>"
        "<outline>这是一段通顺且干净的简体中文剧情简介，没有任何广告和乱码内容。</outline>"
        "<actor><name>河北彩花</name></actor><tag>剧情</tag><tag>温泉</tag><tag>中文字幕</tag></movie>",
        encoding="utf-8",
    )

    resp = client.post("/api/v1/studio/ai/audit")
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["total_scanned"] == 4
    assert data["problem_count"] == 3
    assert data["healthy_count"] == 1
    assert data["counts_by_issue"]["english_pollution"] == 1
    assert data["counts_by_issue"]["japanese_residual"] == 1
    assert data["counts_by_issue"]["suspected_mismatch"] == 1
    assert data["counts_by_issue"]["tag_bloat"] == 1

    by_num = {it["number"]: it for it in data["items"]}
    assert "SONE-100" not in by_num
    assert "english_pollution" in by_num["SSIS-001"]["issues"]
    assert "japanese_residual" in by_num["IPX-200"]["issues"]
    assert "tag_bloat" in by_num["IPX-200"]["issues"]
    assert "suspected_mismatch" in by_num["MIDE-999"]["issues"]
    assert "junk_or_missing" in by_num["MIDE-999"]["issues"]


def test_ai_polish_preview_apply_and_one_click_rollback(ai_env, monkeypatch: pytest.MonkeyPatch):
    client, _tmp, vault_dir, _legacy = ai_env

    nfo_dir = vault_dir / "三上悠亚" / "SSIS-555"
    nfo_dir.mkdir(parents=True)
    nfo_file = nfo_dir / "SSIS-555.nfo"
    original_xml = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        "<movie><num>SSIS-555</num><title>English Bad Title [FHD]</title>"
        "<outline>Bad machine translation</outline><actor><name>三上悠亚</name></actor>"
        "<tag>HD高画质</tag><tag>中文字幕</tag><tag>単体作品</tag></movie>"
    )
    nfo_file.write_text(original_xml, encoding="utf-8")

    async def _fake_ask(**_kwargs):
        return (
            "<think>checking...</think>\n```json\n"
            + json.dumps(
                {
                    "items": [
                        {
                            "number": "SSIS-555",
                            "title": "办公室雨夜的意外邂逅",
                            "outline": "加班后的静谧办公室里，两人因一场突如其来的大雨拉近了距离，展开细腻的情感交织。",
                            "tagline": "雨夜职场，细腻反转",
                            "series": "职场物语",
                            "tags": ["剧情", "职场", "OL", "4K", "高清"],
                        }
                    ]
                },
                ensure_ascii=False,
            )
            + "\n```"
        )

    monkeypatch.setattr(manager.computed.llm_client, "ask", _fake_ask)

    # 1) Preview returns clean diff, strips noise tags (4K/高清), AND preserves core 中文字幕
    r_prev = client.post(
        "/api/v1/studio/ai/polish-preview",
        json={"nfo_paths": [nfo_file.as_posix()], "title_style": "concise", "tag_mode": "standardize"},
    )
    assert r_prev.status_code == 200, r_prev.text
    prev = r_prev.json()
    assert prev["succeeded"] == 1
    diff = prev["items"][0]
    assert diff["after"]["title"] == "办公室雨夜的意外邂逅"
    assert diff["after"]["tagline"] == "雨夜职场，细腻反转"
    assert diff["after"]["series"] == "职场物语"
    tags_after = diff["after"]["tag"].split(",")
    assert "剧情" in tags_after and "职场" in tags_after
    assert "中文字幕" in tags_after  # 核心属性标绝不丢失
    assert "4K" not in tags_after and "高清" not in tags_after  # 噪音杂标已洗掉
    assert nfo_file.read_text(encoding="utf-8") == original_xml  # 预演绝不改动磁盘

    # 2) Apply writes updated XML + creates rollback snapshot
    r_apply = client.post(
        "/api/v1/studio/ai/polish-apply",
        json={
            "items": [
                {
                    "nfo_path": nfo_file.as_posix(),
                    "title": diff["after"]["title"],
                    "outline": diff["after"]["outline"],
                    "tag": diff["after"]["tag"],
                    "series": diff["after"]["series"],
                    "tagline": diff["after"]["tagline"],
                }
            ],
            "refresh_emby": False,
        },
    )
    assert r_apply.status_code == 200, r_apply.text
    apply_data = r_apply.json()
    assert apply_data["updated"] == 1
    snap_id = apply_data["snapshot_batch_id"]
    written = nfo_file.read_text(encoding="utf-8")
    assert "办公室雨夜的意外邂逅" in written
    assert "<tagline>雨夜职场，细腻反转</tagline>" in written
    assert "<series>职场物语</series>" in written

    # 3) List snapshots & 1-click rollback restores original XML byte-for-byte
    r_snaps = client.get("/api/v1/studio/ai/snapshots")
    assert r_snaps.status_code == 200
    assert any(s["batch_id"] == snap_id for s in r_snaps.json())

    r_rb = client.post("/api/v1/studio/ai/rollback", json={"batch_id": snap_id, "refresh_emby": False})
    assert r_rb.status_code == 200, r_rb.text
    assert r_rb.json()["restored"] == 1
    assert nfo_file.read_text(encoding="utf-8") == original_xml


def test_actor_alias_scan_local_and_ai_apply_with_rollback(ai_env, monkeypatch: pytest.MonkeyPatch):
    client, _tmp, vault_dir, _legacy = ai_env

    # 1) 本地分裂：三上悠亜 vs 三上悠亚（2 部）+ AI 跨语种分裂：Karen Kaede vs 枫可怜
    cases = [
        ("SSIS-001", "三上悠亜"),
        ("SSIS-002", "三上悠亚"),
        ("IPX-301", "Karen Kaede"),
        ("IPX-302", "枫可怜"),
    ]
    nfo_paths = {}
    for num, actor in cases:
        d = vault_dir / actor / num
        d.mkdir(parents=True)
        fp = d / f"{num}.nfo"
        fp.write_text(
            f"<movie><num>{num}</num><title>{num}</title><actor><name>{actor}</name></actor></movie>",
            encoding="utf-8",
        )
        nfo_paths[num] = fp

    # 0-Token 本地扫描即应发现「三上悠亜 / 三上悠亚」分裂
    r_local = client.post("/api/v1/studio/ai/actors/scan", json={"use_ai": False})
    assert r_local.status_code == 200, r_local.text
    local_groups = r_local.json()["groups"]
    assert any(
        {"三上悠亜", "三上悠亚"}.issubset({v["name"] for v in g["variants"]}) for g in local_groups
    )

    # 开启 AI 识别额外发现 Karen Kaede <-> 枫可怜
    async def _fake_actor_ai(**_kwargs):
        return json.dumps(
            {
                "groups": [
                    {"target": "枫可怜", "aliases": ["Karen Kaede", "枫可怜"], "reason": "英文艺名与中文艺名对应"}
                ]
            },
            ensure_ascii=False,
        )

    monkeypatch.setattr(manager.computed.llm_client, "ask", _fake_actor_ai)
    r_ai = client.post("/api/v1/studio/ai/actors/scan", json={"use_ai": True})
    assert r_ai.status_code == 200, r_ai.text
    assert r_ai.json()["ai_used"] is True
    assert any(g["target_name"] == "枫可怜" and g["source"] == "ai" for g in r_ai.json()["groups"])

    # 执行批量合并 + 验证回滚快照
    r_apply = client.post(
        "/api/v1/studio/ai/actors/apply",
        json={
            "groups": [
                {"target_name": "三上悠亚", "aliases": ["三上悠亜", "三上悠亚"]},
                {"target_name": "枫可怜", "aliases": ["Karen Kaede", "枫可怜"]},
            ],
            "refresh_emby": False,
        },
    )
    assert r_apply.status_code == 200, r_apply.text
    assert r_apply.json()["updated_nfos"] == 2
    assert "<name>三上悠亚</name>" in nfo_paths["SSIS-001"].read_text(encoding="utf-8")
    assert "<name>枫可怜</name>" in nfo_paths["IPX-301"].read_text(encoding="utf-8")

    # 回滚恢复原状
    snap_id = r_apply.json()["snapshot_batch_id"]
    r_rb = client.post("/api/v1/studio/ai/rollback", json={"batch_id": snap_id, "refresh_emby": False})
    assert r_rb.status_code == 200
    assert "<name>三上悠亜</name>" in nfo_paths["SSIS-001"].read_text(encoding="utf-8")
    assert "<name>Karen Kaede</name>" in nfo_paths["IPX-301"].read_text(encoding="utf-8")


def test_ai_semantic_search_and_similar_works(ai_env, monkeypatch: pytest.MonkeyPatch):
    client, _tmp, vault_dir, _legacy = ai_env

    samples = [
        ("SSIS-101", "温泉旅馆的秘密假日", "三上悠亚", "2024-03-01", "S1", "温泉物语", ["剧情", "温泉", "旅行", "中文字幕"], "两人在深山温泉旅馆度过安静的周末。"),
        ("SSIS-102", "海滨温泉与她的约定", "三上悠亚", "2024-05-10", "S1", "温泉物语", ["剧情", "温泉", "纯爱", "中文字幕"], "毕业旅行入住温泉旅馆后的温馨故事。"),
        ("IPX-401", "职场加班夜的秘密", "桥本有菜", "2021-08-12", "IdeaPocket", "职场系列", ["职场", "OL", "黑丝"], "公司加班后的都市职场剧情。"),
    ]
    for num, title, actor, rel, studio, series, tags, outline in samples:
        d = vault_dir / actor / num
        d.mkdir(parents=True)
        t_xml = "".join(f"<tag>{t}</tag>" for t in tags)
        (d / f"{num}.nfo").write_text(
            f"<movie><num>{num}</num><title>{title}</title><actor><name>{actor}</name></actor>"
            f"<premiered>{rel}</premiered><year>{rel[:4]}</year><studio>{studio}</studio>"
            f"<series>{series}</series><outline>{outline}</outline>{t_xml}</movie>",
            encoding="utf-8",
        )

    # 1) 本地自然语言搜索（带年份与中字过滤）
    r_local = client.post("/api/v1/studio/ai/search", json={"query": "2023年后 温泉 剧情 中字", "use_ai": False})
    assert r_local.status_code == 200, r_local.text
    nums = [it["number"] for it in r_local.json()["items"]]
    assert "SSIS-101" in nums and "SSIS-102" in nums
    assert "IPX-401" not in nums  # 2021 年被过滤掉

    # 2) AI 扩词 + 重排搜索
    calls = {"n": 0}

    async def _fake_search_ai(**_kwargs):
        calls["n"] += 1
        if calls["n"] == 1:
            return json.dumps({"min_year": 2020, "max_year": None, "require_sub": False, "keywords": ["公司", "OL", "职场", "办公室"], "exclude": []})
        return json.dumps({"matches": [{"number": "IPX-401", "score": 95, "reason": "精准契合都市职场与OL设定"}]})

    monkeypatch.setattr(manager.computed.llm_client, "ask", _fake_search_ai)
    r_ai = client.post("/api/v1/studio/ai/search", json={"query": "帮我找公司办公室那部", "use_ai": True})
    assert r_ai.status_code == 200, r_ai.text
    assert r_ai.json()["ai_used"] is True
    assert r_ai.json()["items"][0]["number"] == "IPX-401"
    assert "职场" in r_ai.json()["items"][0]["match_reason"]

    # 3) 找相似作品：SSIS-101 最相似的一定是 SSIS-102（同系列+同演员+共同标签温泉/剧情）
    r_sim = client.post("/api/v1/studio/ai/similar", json={"number": "SSIS-101", "limit": 5})
    assert r_sim.status_code == 200, r_sim.text
    assert r_sim.json()["items"][0]["number"] == "SSIS-102"
    assert "同系列" in r_sim.json()["items"][0]["match_reason"]


def test_ai_theme_collections_and_emby_taste_radar(ai_env, monkeypatch: pytest.MonkeyPatch):
    client, _tmp, vault_dir, _legacy = ai_env

    samples = [
        ("SSIS-201", "温泉假期第一夜", "三上悠亚", "2024-02-01", "S1", ["剧情", "温泉", "中文字幕"]),
        ("SSIS-202", "温泉旅馆的重逢", "三上悠亚", "2024-04-01", "S1", ["剧情", "温泉", "中文字幕"]),
        ("SSIS-203", "深山温泉的秘密", "三上悠亚", "2024-06-01", "S1", ["剧情", "温泉", "中文字幕"]),
        ("IPX-501", "职场OL日常", "桥本有菜", "2023-01-01", "IdeaPocket", ["职场", "OL"]),
    ]
    for num, title, actor, rel, studio, tags in samples:
        d = vault_dir / actor / num
        d.mkdir(parents=True)
        t_xml = "".join(f"<tag>{t}</tag>" for t in tags)
        (d / f"{num}.nfo").write_text(
            f"<movie><num>{num}</num><title>{title}</title><actor><name>{actor}</name></actor>"
            f"<premiered>{rel}</premiered><year>{rel[:4]}</year><studio>{studio}</studio>{t_xml}</movie>",
            encoding="utf-8",
        )

    # 1) 主题策展：Mock AI 返回跨系列主题提案
    async def _fake_theme_ai(**_kwargs):
        return json.dumps(
            {
                "themes": [
                    {
                        "name": "冬日温泉剧情精选",
                        "badge": "温泉",
                        "description": "精选温泉背景与细腻剧情的高质感作品",
                        "numbers": ["SSIS-201", "SSIS-202", "SSIS-203"],
                    }
                ]
            },
            ensure_ascii=False,
        )

    monkeypatch.setattr(manager.computed.llm_client, "ask", _fake_theme_ai)
    r_th = client.post("/api/v1/studio/ai/theme-collections", json={"min_items": 2, "use_ai": True})
    assert r_th.status_code == 200, r_th.text
    th_data = r_th.json()
    assert th_data["ai_used"] is True
    assert th_data["themes"][0]["name"] == "冬日温泉剧情精选"
    assert th_data["themes"][0]["total_count"] == 3

    # 2) Emby 口味雷达：模拟用户红心收藏 SSIS-201 & 观看过 SSIS-202，未看 SSIS-203 和 IPX-501
    async def _fake_emby_watch():
        return (
            True,
            "已同步 Emby 观影行为（4 部影片）",
            [
                {"Id": "e1", "Name": "SSIS-201", "Path": "/Vault/SSIS-201.strm", "UserData": {"IsFavorite": True, "Played": True, "PlayCount": 3}},
                {"Id": "e2", "Name": "SSIS-202", "Path": "/Vault/SSIS-202.strm", "UserData": {"IsFavorite": False, "Played": True, "PlayCount": 2}},
                {"Id": "e3", "Name": "SSIS-203", "Path": "/Vault/SSIS-203.strm", "UserData": {"IsFavorite": False, "Played": False, "PlayCount": 0}},
                {"Id": "e4", "Name": "IPX-501", "Path": "/Vault/IPX-501.strm", "UserData": {"IsFavorite": False, "Played": False, "PlayCount": 0}},
            ],
        )

    async def _fake_taste_ai(**_kwargs):
        return json.dumps(
            {
                "persona_title": "温泉剧情系鉴赏家",
                "persona_summary": "你偏爱三上悠亚与 S1 的剧情温泉系中字作品。",
                "pitches": [{"number": "SSIS-203", "pitch": "同演员同题材的中字遗珠，今晚必看！"}],
            },
            ensure_ascii=False,
        )

    monkeypatch.setattr(ai_brain_mod, "fetch_emby_user_watch_data", _fake_emby_watch)
    monkeypatch.setattr(manager.computed.llm_client, "ask", _fake_taste_ai)

    r_tr = client.post("/api/v1/studio/ai/taste-radar", json={"use_ai": True})
    assert r_tr.status_code == 200, r_tr.text
    tr = r_tr.json()
    assert tr["signal_mode"] == "emby_behavior"
    assert tr["favorite_count"] == 1
    assert tr["played_count"] == 2
    assert tr["unwatched_count"] == 2
    assert tr["persona_title"] == "温泉剧情系鉴赏家"
    assert tr["top_actors"][0]["name"] == "三上悠亚"
    # 未看遗珠第一名必须是高度契合的 SSIS-203（不是 IPX-501）
    assert tr["unwatched_gems"][0]["number"] == "SSIS-203"
    assert "必看" in tr["unwatched_gems"][0]["match_reason"]


def test_ai_status_instant_without_disk_scan_and_inline_llm_update(ai_env, monkeypatch: pytest.MonkeyPatch):
    client, _tmp, _vault, _legacy = ai_env

    # 1) 验证 GET /status 绝不触发同步扫盘，直接返回当前 LLM 配置与脱敏 Key
    def _boom_scan(*_a, **_kw):
        raise AssertionError("GET /studio/ai/status 不应触发磁盘遍历")

    monkeypatch.setattr(ai_helpers, "scan_library_nfo_records", _boom_scan)
    r_st = client.get("/api/v1/studio/ai/status")
    assert r_st.status_code == 200, r_st.text
    st = r_st.json()
    assert st["llm_configured"] is True
    assert st["llm_model"] == "deepseek-chat"
    assert st["llm_key_set"] is True
    assert st["llm_key_masked"] == "sk-t...-key"
    assert st["total_library_nfos"] == -1  # 冷缓存未扫描，绝不阻塞

    # 2) 验证弹窗快捷更新接口 PUT /llm-config：修改 Host/Model 且留空 Key 时保留原 Key
    r_upd = client.put(
        "/api/v1/studio/ai/llm-config",
        json={
            "llm_url": "https://api.deepseek.com/",
            "llm_model": "deepseek-reasoner",
        },
    )
    assert r_upd.status_code == 200, r_upd.text
    upd = r_upd.json()
    assert upd["llm_configured"] is True
    assert upd["llm_model"] == "deepseek-reasoner"
    assert upd["llm_url"] == "https://api.deepseek.com/"
    assert upd["llm_key_set"] is True
    assert manager.config.translate_config.llm_key == "sk-test-fake-key"

    # 3) 验证显式清空 Key 用于局域网 Ollama
    r_ollama = client.put(
        "/api/v1/studio/ai/llm-config",
        json={
            "llm_url": "http://127.0.0.1:11434/v1",
            "llm_model": "qwen2.5:7b",
            "clear_key": True,
        },
    )
    assert r_ollama.status_code == 200, r_ollama.text
    ol = r_ollama.json()
    assert ol["llm_configured"] is True
    assert ol["llm_key_set"] is False


def test_llm_connectivity_does_not_pass_max_tokens_and_handles_reasoning_models(ai_env, monkeypatch: pytest.MonkeyPatch):
    client, _tmp, _vault, _legacy = ai_env
    captured_calls: list[dict] = []

    class _DummyMsg:
        content = ""
        reasoning_content = "thinking ok"

    class _DummyChoice:
        message = _DummyMsg()

    class _DummyChat:
        choices = [_DummyChoice()]

    class _DummyCompletions:
        async def create(self, **kwargs):
            captured_calls.append(kwargs)
            if "temperature" in kwargs:
                raise RuntimeError("temperature is not supported for this model")
            return _DummyChat()

    class _DummyOpenAI:
        def __init__(self):
            self.chat = type("C", (), {"completions": _DummyCompletions()})()

        async def close(self):
            return None

    class _FakeLLMClient:
        def __init__(self, **_kwargs):
            self.client = _DummyOpenAI()

    monkeypatch.setattr(ai_helpers, "LLMClient", _FakeLLMClient)
    r = client.post("/api/v1/studio/ai/test-llm", json={})
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["ok"] is True
    assert len(captured_calls) == 2
    assert "max_tokens" not in captured_calls[0]
    assert "temperature" not in captured_calls[1]


def test_domestic_and_local_llm_bypass_proxy_while_overseas_uses_proxy(monkeypatch: pytest.MonkeyPatch):
    from mdcx.vpn import manager as vpn_mod
    from mdcx.vpn.config_gen import build_runtime_config
    from mdcx.vpn.manager import resolve_llm_proxy, should_bypass_proxy_for_llm

    monkeypatch.setattr(vpn_mod, "get_effective_proxy", lambda _cfg=None: "http://127.0.0.1:17890")

    # 国内官方大模型与局域网模型必须直连（绕过代理）
    for url in (
        "https://api.deepseek.com/",
        "https://api.deepseek.com/v1",
        "https://api.siliconflow.cn/v1",
        "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "https://ark.cn-beijing.volces.com/api/v3",
        "http://127.0.0.1:11434/v1",
        "http://192.168.1.88:11434/v1",
        "http://host.docker.internal:11434/v1",
    ):
        assert should_bypass_proxy_for_llm(url) is True, url
        assert resolve_llm_proxy(url) is None, url

    # 海外大模型仍走内置 VPN 代理
    for url in (
        "https://api.openai.com/v1",
        "https://generativelanguage.googleapis.com/v1beta/openai/",
        "https://openrouter.ai/api/v1",
    ):
        assert should_bypass_proxy_for_llm(url) is False, url
        assert resolve_llm_proxy(url) == "http://127.0.0.1:17890", url

    # Mihomo 规则表同步包含 DeepSeek 直连放行
    yaml_text = build_runtime_config(mixed_port=17890, controller_port=19090, secret="s")
    assert "DOMAIN-SUFFIX,deepseek.com,DIRECT" in yaml_text






