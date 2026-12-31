from __future__ import annotations

from typing import Any, Literal

import yaml

RoutingMode = Literal["global", "smart"]

# 严格本地回环隔离 + 局域网私有网段直连（始终最高优先级，绝不走代理）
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
]

# 国内大模型官方 API 域名（始终直连，避免走海外代理节点触发拦截、断连或白耗机场流量）
DOMESTIC_LLM_DIRECT_DOMAINS: tuple[str, ...] = (
    "deepseek.com",
    "siliconflow.cn",
    "siliconflow.com",
    "bigmodel.cn",
    "moonshot.cn",
    "aliyuncs.com",
    "volces.com",
    "volcengine.com",
    "lingyiwanwu.com",
    "minimaxi.com",
    "minimax.chat",
    "baichuan-ai.com",
    "xf-yun.com",
    "hunyuan.cloud.tencent.com",
    "tencentcloudapi.com",
    "baidubce.com",
    "stepfun.com",
    "01.ai",
    "modelscope.cn",
)

# 智能刮削分流：必须或强烈建议使用日本 IP 的站点（DMM / FANZA / MGStage / Graphis / 日本片商官网）
JP_ONLY_DOMAIN_SUFFIXES: tuple[str, ...] = (
    "dmm.co.jp",
    "dmm.com",
    "fanza.com",
    "fanza.jp",
    "mgstage.com",
    "getchu.com",
    "xcity.jp",
    "graphis.ne.jp",
    "adult.contents.fc2.com",
    "faleno.jp",
    "dahlia-av.jp",
    "prestige-av.com",
    "s1s1s1.com",
    "moodyz.com",
    "madonna-av.com",
    "wanz-factory.com",
    "ideapocket.com",
    "kirakira-av.com",
    "av-e-body.com",
    "bi-av.com",
    "premium-beauty.com",
    "miman.jp",
    "tameikegoro.jp",
    "fitch-av.com",
    "kawaiikawaii.jp",
    "befreebe.com",
    "muku.tv",
    "attackers.net",
    "mko-labo.net",
    "dasdas.jp",
    "mvg.jp",
    "av-opera.jp",
    "oppai-av.com",
    "v-av.com",
    "to-satsu.com",
    "bibian-av.com",
    "honnaka.jp",
    "rookie-av.jp",
)

# 智能刮削分流：强烈建议走非日默认通道的核心站点（防日本节点触发 JavDB / Cloudflare 拦截）
NON_JP_PREFERRED_DOMAIN_SUFFIXES: tuple[str, ...] = (
    "javdb.com",
    "javbus.com",
    "airav.io",
    "paycalling.com",
    "theporndb.net",
    "javlibrary.com",
    "jav321.com",
    "github.com",
    "githubusercontent.com",
)


def build_rules(
    *,
    routing_mode: RoutingMode = "global",
    extra_jp_domains: list[str] | None = None,
    extra_default_domains: list[str] | None = None,
) -> list[str]:
    rules = list(PRIVATE_DIRECT_RULES)
    for dom in DOMESTIC_LLM_DIRECT_DOMAINS:
        rules.append(f"DOMAIN-SUFFIX,{dom},DIRECT")
    if routing_mode == "smart":
        seen_default: set[str] = set()
        for dom in (*NON_JP_PREFERRED_DOMAIN_SUFFIXES, *(extra_default_domains or ())):
            d = dom.strip().lower().lstrip(".")
            if d and d not in seen_default:
                seen_default.add(d)
                rules.append(f"DOMAIN-SUFFIX,{d},PROXY")

        seen_jp: set[str] = set()
        for dom in (*JP_ONLY_DOMAIN_SUFFIXES, *(extra_jp_domains or ())):
            d = dom.strip().lower().lstrip(".")
            if d and d not in seen_jp and d not in seen_default:
                seen_jp.add(d)
                rules.append(f"DOMAIN-SUFFIX,{d},JP_PROXY")

    rules.append("MATCH,PROXY")
    return rules


def build_runtime_config(
    *,
    mixed_port: int,
    controller_port: int,
    secret: str,
    provider_filename: str = "provider.yaml",
    inline_proxies: list[dict[str, Any]] | None = None,
    routing_mode: RoutingMode = "global",
    extra_jp_domains: list[str] | None = None,
    extra_default_domains: list[str] | None = None,
) -> str:
    """
    生成严格仅限容器/本机回环访问的 mihomo 运行时配置（永不对外开放，自动直连局域网私有 IP）。
    - routing_mode == "global"：单一 PROXY 策略组，外网全局走所选节点；
    - routing_mode == "smart"：双策略组（PROXY 默认非日组 + JP_PROXY 日本专属组），DMM/MGStage/片商走 JP_PROXY，JavDB/GitHub 等走 PROXY。
    - Clash YAML 订阅优先采用 inline_proxies 同步加载；Base64 / 多行 URI 走 file proxy-provider。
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
        names = [str(p["name"]) for p in inline_proxies]
        cfg["proxies"] = inline_proxies
        groups: list[dict[str, Any]] = [
            {
                "name": "PROXY",
                "type": "select",
                "proxies": names,
            }
        ]
        if routing_mode == "smart":
            groups.append(
                {
                    "name": "JP_PROXY",
                    "type": "select",
                    "proxies": names,
                }
            )
        cfg["proxy-groups"] = groups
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
        groups = [
            {
                "name": "PROXY",
                "type": "select",
                "use": ["sub"],
            }
        ]
        if routing_mode == "smart":
            groups.append(
                {
                    "name": "JP_PROXY",
                    "type": "select",
                    "use": ["sub"],
                }
            )
        cfg["proxy-groups"] = groups

    cfg["rules"] = build_rules(
        routing_mode=routing_mode,
        extra_jp_domains=extra_jp_domains,
        extra_default_domains=extra_default_domains,
    )
    return yaml.safe_dump(cfg, allow_unicode=True, sort_keys=False, default_flow_style=False)
