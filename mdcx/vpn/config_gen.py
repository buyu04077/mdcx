from __future__ import annotations

from typing import Any

import yaml

# 严格本地回环隔离 + 局域网私有网段直连 + 外网全局走 PROXY 组
PRIVATE_DIRECT_RULES: list[str] = [
    "IP-CIDR,127.0.0.0/8,DIRECT,no-resolve",
    "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve",
    "IP-CIDR,172.16.0.0/12,DIRECT,no-resolve",
    "IP-CIDR,192.168.0.0/16,DIRECT,no-resolve",
    "IP-CIDR,100.64.0.0/10,DIRECT,no-resolve",
    "IP-CIDR,169.254.0.0/16,DIRECT,no-resolve",
    "IP-CIDR6,::1/128,DIRECT,no-resolve",
    "IP-CIDR6,fc00::/7,DIRECT,no-resolve",
    "IP-CIDR6,fe80::/10,DIRECT,no-resolve",
    "DOMAIN-SUFFIX,local,DIRECT",
    "DOMAIN-SUFFIX,lan,DIRECT",
    "DOMAIN-SUFFIX,localhost,DIRECT",
    "MATCH,PROXY",
]


def build_runtime_config(
    *,
    mixed_port: int,
    controller_port: int,
    secret: str,
    provider_filename: str = "provider.yaml",
) -> str:
    """生成严格仅限容器/本机回环访问的 mihomo 运行时配置（永不对外开放，自动直连局域网私有 IP）。"""
    cfg: dict[str, Any] = {
        "mixed-port": mixed_port,
        "bind-address": "127.0.0.1",
        "allow-lan": False,
        "ipv6": False,
        "mode": "rule",
        "log-level": "warning",
        "external-controller": f"127.0.0.1:{controller_port}",
        "secret": secret,
        "profile": {
            "store-selected": False,
        },
        "dns": {
            "enable": False,
        },
        "proxy-providers": {
            "sub": {
                "type": "file",
                "path": f"./{provider_filename}",
                "health-check": {
                    "enable": False,
                },
            }
        },
        "proxy-groups": [
            {
                "name": "PROXY",
                "type": "select",
                "use": ["sub"],
            }
        ],
        "rules": list(PRIVATE_DIRECT_RULES),
    }
    return yaml.safe_dump(cfg, allow_unicode=True, sort_keys=False, default_flow_style=False)
