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
