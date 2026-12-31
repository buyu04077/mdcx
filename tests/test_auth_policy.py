from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from mdcx.server import auth_policy
from mdcx.server.auth_policy import AuthPolicyState, evaluate_request_auth


def _fake_request(
    *,
    peer_ip: str = "192.168.1.50",
    headers: dict[str, str] | None = None,
):
    lower_headers = {k.lower(): v for k, v in (headers or {}).items()}
    return SimpleNamespace(
        client=SimpleNamespace(host=peer_ip, port=54321),
        headers=lower_headers,
    )


def test_lan_and_fnos_bypass_vs_wan_protection():
    pol = AuthPolicyState(
        mode="lan_bypass",
        api_key="super-secret-wan-key",
        trusted_relay_domains=["fnos.net", "5ddd.com", "fnnas.com"],
    )

    # 1) 家庭局域网直连 -> 免密
    exempt, reason = evaluate_request_auth(
        _fake_request(peer_ip="192.168.1.88", headers={"host": "192.168.1.10:8000"}),
        policy=pol,
    )
    assert exempt is True
    assert reason == "lan_direct"

    # 2) IPv4-mapped IPv6 局域网直连 -> 免密
    exempt, reason = evaluate_request_auth(
        _fake_request(peer_ip="::ffff:192.168.1.88", headers={"host": "192.168.1.10:8000"}),
        policy=pol,
    )
    assert exempt is True
    assert reason == "lan_direct"

    # 3) 飞牛 5G FN Connect 中继（本机/Docker 桥接来源 + X-Forwarded-Host 为 fnos.net，含 5G 公网 XFF） -> 免密
    exempt, reason = evaluate_request_auth(
        _fake_request(
            peer_ip="172.17.0.1",
            headers={
                "host": "127.0.0.1:8000",
                "x-forwarded-host": "mynas.fnos.net",
                "x-forwarded-for": "114.114.114.114",
            },
        ),
        policy=pol,
    )
    assert exempt is True
    assert reason == "fnos_relay"

    # 4) 飞牛中继通过 Origin 指向 5ddd.com 且 Host 为本地 -> 免密
    exempt, reason = evaluate_request_auth(
        _fake_request(
            peer_ip="127.0.0.1",
            headers={
                "host": "127.0.0.1:8000",
                "origin": "https://abc123.5ddd.com",
                "x-forwarded-for": "203.0.113.9",
            },
        ),
        policy=pol,
    )
    assert exempt is True
    assert reason == "fnos_relay"

    # 5) 路由器端口映射外网直连 -> 强制密钥
    exempt, reason = evaluate_request_auth(
        _fake_request(peer_ip="203.0.113.5", headers={"host": "203.0.113.1:8000"}),
        policy=pol,
    )
    assert exempt is False
    assert reason == "wan_direct_ip"

    # 6) 外部攻击者伪造内网 Host 和 fnos.net Origin 企图绕过 -> 仍因 TCP Peer 为公网 IP 被直接拦截！
    exempt, reason = evaluate_request_auth(
        _fake_request(
            peer_ip="203.0.113.5",
            headers={
                "host": "192.168.1.10:8000",
                "x-forwarded-host": "fake.fnos.net",
                "origin": "https://fake.fnos.net",
            },
        ),
        policy=pol,
    )
    assert exempt is False
    assert reason == "wan_direct_ip"

    # 7) 自建 Nginx/Lucky 公网反代（本地网关 Peer + 公网 XFF + 自定义公网域名） -> 强制密钥
    exempt, reason = evaluate_request_auth(
        _fake_request(
            peer_ip="172.17.0.1",
            headers={
                "host": "mdcx.mydomain.com",
                "x-forwarded-for": "203.0.113.5",
            },
        ),
        policy=pol,
    )
    assert exempt is False
    assert reason == "wan_proxied_ip"

    # 8) 自建反代未传 X-Forwarded-For 但 Host 是公网域名 -> 强制密钥
    exempt, reason = evaluate_request_auth(
        _fake_request(
            peer_ip="172.17.0.1",
            headers={"host": "mdcx.mydomain.com"},
        ),
        policy=pol,
    )
    assert exempt is False
    assert reason == "wan_public_host"

    # 9) always 模式即使局域网也要密钥；none 模式全部免密
    pol_always = AuthPolicyState(mode="always", api_key="secret")
    assert evaluate_request_auth(_fake_request(peer_ip="192.168.1.88", headers={"host": "192.168.1.10:8000"}), policy=pol_always) == (
        False,
        "auth_always",
    )
    pol_none = AuthPolicyState(mode="none", api_key="secret")
    assert evaluate_request_auth(_fake_request(peer_ip="203.0.113.5", headers={"host": "mdcx.mydomain.com"}), policy=pol_none) == (
        True,
        "auth_disabled",
    )


def test_auth_policy_api_persists_and_hot_reloads(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("MDCX_DEV", "true")
    monkeypatch.setattr(auth_policy, "DATA_ROOT", tmp_path)
    auth_policy.reset_auth_policy_cache()

    import server
    from mdcx.server.config import API_KEY, API_KEY_HEADER

    client = TestClient(server.app)
    headers = {API_KEY_HEADER: API_KEY}

    try:
        r_get = client.get("/api/v1/studio/auth-policy", headers=headers)
        assert r_get.status_code == 200, r_get.text
        assert r_get.json()["has_api_key"] is True

        # 热更新为 lan_bypass 并更换外网密钥，无需重启即可生效且持久化到 auth_settings.json
        r_put = client.put(
            "/api/v1/studio/auth-policy",
            headers=headers,
            json={
                "mode": "lan_bypass",
                "api_key": "wan-only-key-999",
                "trusted_relay_domains": ["fnos.net", "5ddd.com", "my-relay.example"],
            },
        )
        assert r_put.status_code == 200, r_put.text
        body = r_put.json()
        assert body["mode"] == "lan_bypass"
        assert body["has_api_key"] is True
        assert "my-relay.example" in body["trusted_relay_domains"]
        assert (tmp_path / "auth_settings.json").is_file()

        # 旧密钥立刻失效（TestClient peer='testclient' 非内网 IP），新密钥立刻可用
        assert client.get("/api/v1/studio/auth-policy", headers=headers).status_code == 401
        r_new = client.get("/api/v1/studio/auth-policy", headers={API_KEY_HEADER: "wan-only-key-999"})
        assert r_new.status_code == 200
        assert r_new.json()["mode"] == "lan_bypass"

        # 清空内存缓存模拟重启后，仍能从 auth_settings.json 恢复策略
        auth_policy.reset_auth_policy_cache()
        reloaded = auth_policy.get_auth_policy()
        assert reloaded.mode == "lan_bypass"
        assert reloaded.api_key == "wan-only-key-999"
    finally:
        auth_policy.reset_auth_policy_cache()
