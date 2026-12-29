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
    inline_proxies: list[dict[str, Any]] | None = None,
) -> str:
    """
    生成严格仅限容器/本机回环访问的 mihomo 运行时配置（永不对外开放，自动直连局域网私有 IP）。
    - Clash YAML 订阅优先采用 inline_proxies 同步加载，彻底消除 proxy-providers 异步初始化竞态与路径限制；
    - Base64 / 多行 URI 订阅继续走 file proxy-provider 让 mihomo 原生解析各类 URI 协议。
    """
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
    }

    if inline_proxies:
        cfg["proxies"] = inline_proxies
        cfg["proxy-groups"] = [
            {
                "name": "PROXY",
                "type": "select",
                "proxies": [str(p["name"]) for p in inline_proxies],
            }
        ]
    else:
        cfg["proxy-providers"] = {
            "sub": {
                "type": "file",
                "path": f"./{provider_filename}",
                "health-check": {
                    "enable": False,
                },
            }
        }
        cfg["proxy-groups"] = [
            {
                "name": "PROXY",
                "type": "select",
                "use": ["sub"],
            }
        ]

    cfg["rules"] = list(PRIVATE_DIRECT_RULES)
    return yaml.safe_dump(cfg, allow_unicode=True, sort_keys=False, default_flow_style=False)
