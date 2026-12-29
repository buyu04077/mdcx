from __future__ import annotations

import base64
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
import yaml
from fastapi.testclient import TestClient

from mdcx.vpn import (
    VpnManager,
    build_runtime_config,
    classify_region,
    parse_subscription_content,
    parse_userinfo_header,
)


def test_parse_clash_yaml_strips_unsafe_fields_and_deduplicates():
    raw_yaml = """
port: 7890
allow-lan: true
bind-address: "0.0.0.0"
external-controller: "0.0.0.0:9090"
secret: "leak"
proxies:
  - name: "🇯🇵 日本 01 | IPLC"
    type: vless
    server: jp1.example.com
    port: 443
    uuid: 11111111-1111-1111-1111-111111111111
  - name: "🇯🇵 日本 01 | IPLC"
    type: trojan
    server: jp2.example.com
    port: 443
    password: abc
  - name: "🇭🇰 香港 BGP 02"
    type: hysteria2
    server: hk.example.com
    port: 8443
    password: def
  - name: "剩余流量：120 GB"
    type: ss
    server: info.example.com
    port: 80
rules:
  - MATCH,DIRECT
"""
    res = parse_subscription_content(raw_yaml, fallback_name="TestAirport")
    assert res.format == "clash_yaml"
    assert len(res.nodes) == 4
    assert res.nodes[0].name == "🇯🇵 日本 01 | IPLC"
    assert res.nodes[0].region == "JP"
    assert res.nodes[1].name == "🇯🇵 日本 01 | IPLC (2)"
    assert res.nodes[2].region == "HK"
    assert res.nodes[3].is_info is True

    # 确认只保留 proxies，绝不保留机场下发的 allow-lan / external-controller / rules
    dumped = yaml.safe_load(res.provider_text)
    assert list(dumped.keys()) == ["proxies"]
    assert len(dumped["proxies"]) == 4


def test_parse_base64_and_raw_uri_subscriptions():
    uris = "\n".join(
        [
            "vless://11111111-1111-1111-1111-111111111111@jp.example.com:443?security=reality#Tokyo-01",
            "hysteria2://pass@sg.example.com:443/#%F0%9F%87%B8%F0%9F%87%AC%20Singapore%20Fast",
            "trojan://secret@us.example.com:443#US-LA",
        ]
    )
    b64 = base64.b64encode(uris.encode("utf-8")).decode("ascii")

    res_b64 = parse_subscription_content(b64)
    assert res_b64.format == "raw_uri"
    assert len(res_b64.nodes) == 3
    assert [n.region for n in res_b64.nodes] == ["JP", "SG", "US"]
    assert res_b64.nodes[1].name == "🇸🇬 Singapore Fast"

    res_raw = parse_subscription_content(uris)
    assert res_raw.format == "raw_uri"
    assert len(res_raw.nodes) == 3


def test_parse_userinfo_header():
    info = parse_userinfo_header("upload=1024; download=2048; total=1048576; expire=1900000000")
    assert info is not None
    assert info.upload == 1024
    assert info.download == 2048
    assert info.total == 1048576
    assert info.expire == 1900000000


def test_runtime_config_enforces_loopback_isolation_and_lan_direct():
    text = build_runtime_config(mixed_port=17890, controller_port=19090, secret="s3cr3t")
    cfg = yaml.safe_load(text)
    assert cfg["bind-address"] == "127.0.0.1"
    assert cfg["allow-lan"] is False
    assert cfg["external-controller"] == "127.0.0.1:19090"
    assert cfg["secret"] == "s3cr3t"
    assert cfg["mixed-port"] == 17890
    rules = cfg["rules"]
    assert "IP-CIDR,192.168.0.0/16,DIRECT,no-resolve" in rules
    assert "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve" in rules
    assert rules[-1] == "MATCH,PROXY"


def test_classify_region():
    assert classify_region("🇯🇵 东京 01")[0] == "JP"
    assert classify_region("Hong Kong IPLC")[0] == "HK"
    assert classify_region("台湾 彰化")[0] == "TW"
    assert classify_region("US West Coast")[0] == "US"
    assert classify_region("Unknown Mars")[0] == "OTHER"


@pytest.mark.asyncio
async def test_vpn_manager_import_and_persist_without_binary(tmp_path: Path):
    mgr = VpnManager(data_dir=tmp_path / "vpn")
    raw_uris = "vless://uuid@jp.example.com:443#JP-Node-1\ntrojan://pw@hk.example.com:443#HK-Node-2"

    with patch("mdcx.vpn.manager.find_mihomo_binary", return_value=None):
        status = await mgr.import_subscription(raw_uris, auto_enable=True)
        assert status["core_installed"] is False
        assert status["local_only"] is True
        assert status["node_count"] == 2
        assert status["selected_node"] == "JP-Node-1"
        assert (tmp_path / "vpn" / "provider.yaml").is_file()
        assert (tmp_path / "vpn" / "state.json").is_file()

        # 确认新实例能够从单目录持久化中恢复状态
        mgr2 = VpnManager(data_dir=tmp_path / "vpn")
        status2 = await mgr2.get_status_payload()
        assert status2["node_count"] == 2
        assert status2["selected_node"] == "JP-Node-1"


@pytest.mark.asyncio
async def test_vpn_manager_select_fastest_with_mock_controller(tmp_path: Path):
    mgr = VpnManager(data_dir=tmp_path / "vpn")
    raw_uris = "\n".join(
        [
            "vless://u@a.com:443#JP-Slow",
            "vless://u@b.com:443#JP-Fast",
            "vless://u@c.com:443#HK-Fastest",
        ]
    )
    with patch("mdcx.vpn.manager.find_mihomo_binary", return_value=None):
        await mgr.import_subscription(raw_uris, auto_enable=False)

    mock_proc = AsyncMock()
    mock_proc.returncode = None
    mgr._proc = mock_proc

    async def fake_controller(method: str, path: str, **kwargs):
        if method == "GET" and path == "/proxies":
            return {
                "proxies": {
                    "PROXY": {"all": ["JP-Slow", "JP-Fast", "HK-Fastest"], "now": mgr.get_state().selected_node},
                    "JP-Slow": {"type": "Vless", "history": []},
                    "JP-Fast": {"type": "Vless", "history": []},
                    "HK-Fastest": {"type": "Vless", "history": []},
                }
            }
        if method == "GET" and path == "/group/PROXY/delay":
            return {"JP-Slow": 280, "JP-Fast": 75, "HK-Fastest": 42}
        if method == "PUT" and path == "/proxies/PROXY":
            return {}
        return {}

    with patch.object(mgr, "_controller_request", side_effect=fake_controller):
        res_jp = await mgr.select_fastest(region="JP")
        assert res_jp["best_node"] == "JP-Fast"
        assert res_jp["best_delay_ms"] == 75
        assert mgr.get_state().selected_node == "JP-Fast"

        res_non_jp = await mgr.select_fastest(region="NON_JP")
        assert res_non_jp["best_node"] == "HK-Fastest"
        assert res_non_jp["best_delay_ms"] == 42

    mgr._proc = None


def test_vpn_api_endpoints_require_auth_and_respond(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("MDCX_DEV", "true")
    from mdcx.server.config import API_KEY, API_KEY_HEADER
    from mdcx.vpn import vpn_manager as global_vpn_mgr
    from server import create_app

    monkeypatch.setattr(global_vpn_mgr, "_override_dir", tmp_path / "vpn_api")
    monkeypatch.setattr(global_vpn_mgr, "_state", None)
    monkeypatch.setattr(global_vpn_mgr, "_loaded_dir", None)

    app = create_app()
    client = TestClient(app)

    # 未携带密钥返回 401
    r_unauth = client.get("/api/v1/vpn/status")
    assert r_unauth.status_code == 401

    headers = {API_KEY_HEADER: API_KEY}
    r_status = client.get("/api/v1/vpn/status", headers=headers)
    assert r_status.status_code == 200
    body = r_status.json()
    assert body["local_only"] is True
    assert body["node_count"] == 0

    # 导入节点测试
    with patch("mdcx.vpn.manager.find_mihomo_binary", return_value=None):
        r_imp = client.post(
            "/api/v1/vpn/import",
            headers=headers,
            json={"source": "vless://u@jp.example.com:443#JP-01", "auto_enable": False},
        )
        assert r_imp.status_code == 200
        assert r_imp.json()["node_count"] == 1

        r_clr = client.delete("/api/v1/vpn/subscription", headers=headers)
        assert r_clr.status_code == 200
        assert r_clr.json()["node_count"] == 0


def test_sanitize_clash_proxies_strips_dangling_dialer_and_normalizes_port():
    raw_yaml = """
proxies:
  - name: "TW-Node-1"
    type: trojan
    server: tw1.example.com
    port: "443"
    password: abc
    interface-name: eth0
    routing-mark: 666
    dialer-proxy: "已剥离的中转组"
  - name: "TW-Node-2"
    type: anytls
    server: tw2.example.com
    port: 443
    password: def
    dialer-proxy: "TW-Node-1"
"""
    res = parse_subscription_content(raw_yaml)
    dumped = yaml.safe_load(res.provider_text)
    p1, p2 = dumped["proxies"]
    assert p1["port"] == 443
    assert "interface-name" not in p1
    assert "routing-mark" not in p1
    assert "dialer-proxy" not in p1  # 指向不存在策略组时自动剔除
    assert p2["dialer-proxy"] == "TW-Node-1"  # 指向同订阅有效节点时保留


def test_runtime_config_inline_proxies_mode():
    proxies = [
        {"name": "TW-Trojan", "type": "trojan", "server": "a.example.com", "port": 443, "password": "x"},
        {"name": "TW-AnyTLS", "type": "anytls", "server": "b.example.com", "port": 443, "password": "y"},
    ]
    text = build_runtime_config(
        mixed_port=17890,
        controller_port=19090,
        secret="sec",
        inline_proxies=proxies,
    )
    cfg = yaml.safe_load(text)
    assert "proxy-providers" not in cfg
    assert [p["name"] for p in cfg["proxies"]] == ["TW-Trojan", "TW-AnyTLS"]
    assert cfg["proxy-groups"][0]["proxies"] == ["TW-Trojan", "TW-AnyTLS"]
    assert cfg["bind-address"] == "127.0.0.1"
    assert cfg["allow-lan"] is False


@pytest.mark.asyncio
async def test_vpn_manager_re_enable_waits_for_proxies_race_and_inlines_clash(tmp_path: Path):
    """复现关闭后再开启：/version 先于 /proxies 就绪时必须等待节点出现，且 Clash YAML 自动内联 proxies。"""
    mgr = VpnManager(data_dir=tmp_path / "vpn")
    clash_yaml = """
proxies:
  - name: "TW-Trojan-01"
    type: trojan
    server: tw1.example.com
    port: 443
    password: secret
  - name: "JP-AnyTLS-02"
    type: anytls
    server: jp2.example.com
    port: 443
    password: secret
"""
    with patch("mdcx.vpn.manager.find_mihomo_binary", return_value=None):
        await mgr.import_subscription(clash_yaml, auto_enable=False)

    fake_bin = tmp_path / "mihomo"
    fake_bin.write_text("", encoding="utf-8")

    # 模拟 mihomo -t 通过 + mihomo 主进程常驻
    class _FakeProc:
        def __init__(self, rc=None, out=b""):
            self.returncode = rc
            self.stdout = AsyncMock()
            self.stdout.readline = AsyncMock(return_value=b"")
            self._out = out
            self.terminated = False

        async def communicate(self):
            return self._out, b""

        def terminate(self):
            self.terminated = True
            self.returncode = 0

        def kill(self):
            self.terminated = True
            self.returncode = -9

        async def wait(self):
            return self.returncode

    spawned: list[_FakeProc] = []

    async def fake_exec(*args, **kwargs):
        if "-t" in args:
            return _FakeProc(rc=0, out=b"test is successful\n")
        p = _FakeProc(rc=None)
        spawned.append(p)
        return p

    # 模拟 /version 立刻 200，但 /proxies 前 2 次返回空/COMPATIBLE，第 3 次返回真实节点
    proxies_calls = {"n": 0}

    class _FakeResp:
        def __init__(self, code: int, payload: dict):
            self.status_code = code
            self._payload = payload
            self.content = b"{}"
            self.text = "{}"

        def json(self):
            return self._payload

    class _FakeClient:
        def __init__(self, *args, **kwargs):
            assert kwargs.get("trust_env") is False

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, url: str, **kwargs):
            if url.endswith("/version"):
                return _FakeResp(200, {"version": "v1.19.10"})
            if url.endswith("/proxies"):
                proxies_calls["n"] += 1
                if proxies_calls["n"] == 1:
                    return _FakeResp(200, {"proxies": {}})
                if proxies_calls["n"] == 2:
                    return _FakeResp(200, {"proxies": {"PROXY": {"all": ["COMPATIBLE"], "now": "COMPATIBLE"}}})
                return _FakeResp(
                    200,
                    {
                        "proxies": {
                            "PROXY": {"all": ["TW-Trojan-01", "JP-AnyTLS-02"], "now": "TW-Trojan-01"},
                            "TW-Trojan-01": {"type": "Trojan", "history": []},
                            "JP-AnyTLS-02": {"type": "AnyTLS", "history": []},
                        }
                    },
                )
            return _FakeResp(200, {})

        async def request(self, method: str, url: str, **kwargs):
            if method == "GET" and url.endswith("/proxies"):
                return _FakeResp(
                    200,
                    {
                        "proxies": {
                            "PROXY": {"all": ["TW-Trojan-01", "JP-AnyTLS-02"], "now": "TW-Trojan-01"},
                            "TW-Trojan-01": {"type": "Trojan", "history": []},
                            "JP-AnyTLS-02": {"type": "AnyTLS", "history": []},
                        }
                    },
                )
            return _FakeResp(204, {})

    with (
        patch("mdcx.vpn.manager.find_mihomo_binary", return_value=fake_bin),
        patch("asyncio.create_subprocess_exec", side_effect=fake_exec),
        patch("mdcx.vpn.manager.httpx.AsyncClient", _FakeClient),
        patch("mdcx.vpn.manager.refresh_runtime_clients"),
    ):
        # 1. 先关闭
        st_off = await mgr.set_enabled(False)
        assert st_off["enabled"] is False
        assert st_off["running"] is False

        # 2. 再次开启（经历前两次空 /proxies 竞态后仍成功拉起）
        st_on = await mgr.set_enabled(True)
        assert st_on["enabled"] is True
        assert st_on["running"] is True
        assert st_on["selected_node"] == "TW-Trojan-01"
        assert proxies_calls["n"] >= 3

        # 确认生成的是 inline proxies，不含 proxy-providers
        runtime_cfg = yaml.safe_load(mgr.runtime_config_file.read_text(encoding="utf-8"))
        assert "proxy-providers" not in runtime_cfg
        assert len(runtime_cfg["proxies"]) == 2

        await mgr.set_enabled(False)
        assert spawned[-1].terminated is True


@pytest.mark.asyncio
async def test_vpn_manager_auto_prunes_single_bad_node_via_mihomo_test(tmp_path: Path):
    """若订阅中混入 1 个内核不兼容节点，_validate_and_prune_inline_proxies 应只剔除坏节点并保留其余可用节点。"""
    mgr = VpnManager(data_dir=tmp_path / "vpn")
    mgr.vpn_dir.mkdir(parents=True, exist_ok=True)
    fake_bin = tmp_path / "mihomo"
    fake_bin.write_text("", encoding="utf-8")

    proxies = [
        {"name": "Good-1", "type": "trojan", "server": "a.com", "port": 443, "password": "1"},
        {"name": "Broken-Node", "type": "badproto", "server": "b.com", "port": 443},
        {"name": "Good-2", "type": "trojan", "server": "c.com", "port": 443, "password": "2"},
    ]

    class _TestProc:
        def __init__(self, rc: int, out: bytes):
            self.returncode = rc
            self._out = out

        async def communicate(self):
            return self._out, b""

    async def fake_exec(*args, **kwargs):
        cfg = yaml.safe_load(mgr.runtime_config_file.read_text(encoding="utf-8"))
        names = [p["name"] for p in cfg.get("proxies") or []]
        if "Broken-Node" in names:
            idx = names.index("Broken-Node")
            return _TestProc(1, f"ERR parse config error: proxy {idx} error: unsupported proxy type: badproto\n".encode())
        return _TestProc(0, b"configuration file test is successful\n")

    with patch("asyncio.create_subprocess_exec", side_effect=fake_exec):
        valid, skipped = await mgr._validate_and_prune_inline_proxies(fake_bin, proxies, {})
        assert [p["name"] for p in valid] == ["Good-1", "Good-2"]
        assert skipped == ["Broken-Node"]


@pytest.mark.asyncio
async def test_vpn_manager_toggle_failure_stops_leaked_process(tmp_path: Path):
    """开启失败时必须立即停止已拉起的 mihomo 子进程，防止僵尸进程残留占口。"""
    mgr = VpnManager(data_dir=tmp_path / "vpn")
    with patch("mdcx.vpn.manager.find_mihomo_binary", return_value=None):
        await mgr.import_subscription("vless://u@jp.example.com:443#JP-01", auto_enable=False)

    stop_mock = AsyncMock()
    with (
        patch.object(mgr, "_start_core_locked", new=AsyncMock()),
        patch.object(mgr, "_apply_node_selection_locked", side_effect=RuntimeError("mock boom")),
        patch.object(mgr, "_stop_core_locked", stop_mock),
        patch("mdcx.vpn.manager.refresh_runtime_clients"),
    ):
        with pytest.raises(RuntimeError, match="mock boom"):
            await mgr.set_enabled(True)
        assert stop_mock.await_count == 1
        assert mgr.get_state().enabled is False


def test_runtime_config_smart_routing_splits_jp_and_default_domains():
    """智能分流模式必须生成 PROXY + JP_PROXY 双组，局域网直连最高优先，DMM/片商走 JP_PROXY，JavDB 走 PROXY。"""
    proxies = [
        {"name": "HK-Fast", "type": "trojan", "server": "hk.example.com", "port": 443, "password": "x"},
        {"name": "JP-Tokyo", "type": "trojan", "server": "jp.example.com", "port": 443, "password": "y"},
    ]
    text = build_runtime_config(
        mixed_port=17890,
        controller_port=19090,
        secret="sec",
        inline_proxies=proxies,
        routing_mode="smart",
        extra_jp_domains=["mirror-dmm.example.jp"],
        extra_default_domains=["javdb521.com"],
    )
    cfg = yaml.safe_load(text)
    group_names = [g["name"] for g in cfg["proxy-groups"]]
    assert group_names == ["PROXY", "JP_PROXY"]
    assert cfg["proxy-groups"][1]["proxies"] == ["HK-Fast", "JP-Tokyo"]

    rules = cfg["rules"]
    assert rules[0] == "IP-CIDR,127.0.0.0/8,DIRECT,no-resolve"
    assert "DOMAIN-SUFFIX,dmm.co.jp,JP_PROXY" in rules
    assert "DOMAIN-SUFFIX,mgstage.com,JP_PROXY" in rules
    assert "DOMAIN-SUFFIX,moodyz.com,JP_PROXY" in rules
    assert "DOMAIN-SUFFIX,mirror-dmm.example.jp,JP_PROXY" in rules
    assert "DOMAIN-SUFFIX,javdb.com,PROXY" in rules
    assert "DOMAIN-SUFFIX,javdb521.com,PROXY" in rules
    assert rules[-1] == "MATCH,PROXY"


@pytest.mark.asyncio
async def test_vpn_manager_smart_routing_dual_channel_and_auto_pair(tmp_path: Path):
    """验证切换智能分流自动选区、热切 JP_PROXY 通道及一键双通道测速配对。"""
    mgr = VpnManager(data_dir=tmp_path / "vpn")
    raw_uris = "\n".join(
        [
            "vless://u@jp1.com:443#JP-Slow",
            "vless://u@jp2.com:443#JP-Fast",
            "trojan://u@hk1.com:443#HK-Slow",
            "trojan://u@sg1.com:443#SG-Fast",
        ]
    )
    with patch("mdcx.vpn.manager.find_mihomo_binary", return_value=None):
        await mgr.import_subscription(raw_uris, auto_enable=False)

    # 切到智能分流时自动将主通道设为非日、日区通道设为日本
    st_smart = await mgr.set_routing_mode("smart", auto_pick_nodes=True)
    assert st_smart["routing_mode"] == "smart"
    assert st_smart["selected_node"] in ("HK-Slow", "SG-Fast")
    assert st_smart["jp_selected_node"] in ("JP-Slow", "JP-Fast")

    # 模拟运行态热切换 JP_PROXY 与一键双通道测速配对
    mock_proc = AsyncMock()
    mock_proc.returncode = None
    mgr._proc = mock_proc
    put_calls: list[tuple[str, str]] = []

    async def fake_controller(method: str, path: str, **kwargs):
        if method == "GET" and path == "/proxies":
            st = mgr.get_state()
            all_nodes = ["JP-Slow", "JP-Fast", "HK-Slow", "SG-Fast"]
            return {
                "proxies": {
                    "PROXY": {"all": all_nodes, "now": st.selected_node},
                    "JP_PROXY": {"all": all_nodes, "now": st.jp_selected_node},
                    "JP-Slow": {"type": "Vless", "history": []},
                    "JP-Fast": {"type": "Vless", "history": []},
                    "HK-Slow": {"type": "Trojan", "history": []},
                    "SG-Fast": {"type": "Trojan", "history": []},
                }
            }
        if method == "GET" and path == "/group/PROXY/delay":
            return {"JP-Slow": 210, "JP-Fast": 48, "HK-Slow": 130, "SG-Fast": 32}
        if method == "PUT":
            put_calls.append((path, kwargs.get("json_body", {}).get("name", "")))
            return {}
        return {}

    with (
        patch.object(mgr, "_controller_request", side_effect=fake_controller),
        patch("mdcx.vpn.manager.refresh_runtime_clients"),
    ):
        res_jp = await mgr.select_node("JP-Fast", group="JP_PROXY")
        assert res_jp["jp_selected_node"] == "JP-Fast"
        assert ("/proxies/JP_PROXY", "JP-Fast") in put_calls

        pair_res = await mgr.smart_auto_pair()
        assert pair_res["routing_mode"] == "smart"
        assert pair_res["best_node"] == "SG-Fast"
        assert pair_res["best_delay_ms"] == 32
        assert pair_res["best_jp_node"] == "JP-Fast"
        assert pair_res["best_jp_delay_ms"] == 48
        assert pair_res["selected_node"] == "SG-Fast"
        assert pair_res["jp_selected_node"] == "JP-Fast"

        # 导出并还原迁移快照，验证智能分流模式与双通道节点全部保留
        snap = mgr.export_bundle_snapshot()
        assert snap is not None
        assert snap["routing_mode"] == "smart"
        assert snap["jp_selected_node"] == "JP-Fast"

        mgr2 = VpnManager(data_dir=tmp_path / "vpn_restored")
        with patch("mdcx.vpn.manager.find_mihomo_binary", return_value=None):
            ok, warn = await mgr2.restore_bundle_snapshot(snap)
        assert ok is True
        assert warn is None
        assert mgr2.get_state().routing_mode == "smart"
        assert mgr2.get_state().selected_node == "SG-Fast"
        assert mgr2.get_state().jp_selected_node == "JP-Fast"

    mgr._proc = None
