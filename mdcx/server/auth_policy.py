from __future__ import annotations

import ipaddress
import json
import os
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal
from urllib.parse import urlparse

from fastapi.requests import HTTPConnection

from mdcx.consts import DATA_ROOT

from .config import API_KEY as ENV_API_KEY
from .config import IS_DEV

AuthMode = Literal["lan_bypass", "always", "none"]

DEFAULT_TRUSTED_RELAY_DOMAINS: tuple[str, ...] = (
    "fnos.net",
    "5ddd.com",
    "fnnas.com",
)

_AUTH_SETTINGS_LOCK = threading.Lock()


@dataclass
class AuthPolicyState:
    mode: AuthMode = "lan_bypass"
    api_key: str = ""
    trusted_relay_domains: list[str] = field(default_factory=lambda: list(DEFAULT_TRUSTED_RELAY_DOMAINS))


def _settings_file() -> Path:
    return DATA_ROOT / "auth_settings.json"


def _normalize_mode(raw: str | None, *, default: AuthMode) -> AuthMode:
    val = (raw or "").strip().lower()
    if val in ("lan_bypass", "lan", "smart", "auto"):
        return "lan_bypass"
    if val in ("always", "strict", "on", "required"):
        return "always"
    if val in ("none", "off", "disabled", "false"):
        return "none"
    return default


def _normalize_domains(raw: list[str] | str | None) -> list[str]:
    if raw is None:
        return list(DEFAULT_TRUSTED_RELAY_DOMAINS)
    items = raw.split(",") if isinstance(raw, str) else raw
    out: list[str] = []
    seen: set[str] = set()
    for item in items:
        clean = str(item or "").strip().lower().lstrip("*.")
        if clean and clean not in seen:
            seen.add(clean)
            out.append(clean)
    return out


def _default_mode_from_env() -> AuthMode:
    raw_mode = os.environ.get("MDCX_AUTH_MODE")
    if raw_mode:
        return _normalize_mode(raw_mode, default="lan_bypass")
    # 开发/测试模式默认保持 always（兼容全部现有单测）；生产环境默认智能分流（内网/飞牛免密，外网需密钥）
    if IS_DEV:
        return "always"
    return "lan_bypass"


def _load_initial_state() -> AuthPolicyState:
    env_domains = os.environ.get("MDCX_TRUSTED_RELAY_DOMAINS")
    state = AuthPolicyState(
        mode=_default_mode_from_env(),
        api_key=ENV_API_KEY,
        trusted_relay_domains=_normalize_domains(env_domains) if env_domains else list(DEFAULT_TRUSTED_RELAY_DOMAINS),
    )

    path = _settings_file()
    if path.is_file():
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                if isinstance(raw.get("mode"), str):
                    state.mode = _normalize_mode(raw["mode"], default=state.mode)
                if isinstance(raw.get("api_key"), str):
                    state.api_key = raw["api_key"].strip()
                if isinstance(raw.get("trusted_relay_domains"), list):
                    state.trusted_relay_domains = _normalize_domains(raw["trusted_relay_domains"])
        except Exception:
            pass
    return state


_STATE: AuthPolicyState | None = None


def get_auth_policy() -> AuthPolicyState:
    global _STATE
    with _AUTH_SETTINGS_LOCK:
        if _STATE is None:
            _STATE = _load_initial_state()
        return AuthPolicyState(
            mode=_STATE.mode,
            api_key=_STATE.api_key,
            trusted_relay_domains=list(_STATE.trusted_relay_domains),
        )


def reset_auth_policy_cache() -> None:
    """仅供单测重置内存缓存。"""
    global _STATE
    with _AUTH_SETTINGS_LOCK:
        _STATE = None


def update_auth_policy(
    *,
    mode: AuthMode | None = None,
    api_key: str | None = None,
    trusted_relay_domains: list[str] | None = None,
) -> AuthPolicyState:
    global _STATE
    with _AUTH_SETTINGS_LOCK:
        cur = _STATE if _STATE is not None else _load_initial_state()
        if mode is not None:
            cur.mode = _normalize_mode(mode, default=cur.mode)
        if api_key is not None:
            cur.api_key = api_key.strip()
        if trusted_relay_domains is not None:
            cur.trusted_relay_domains = _normalize_domains(trusted_relay_domains)
        _STATE = cur

        path = _settings_file()
        path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "mode": cur.mode,
            "api_key": cur.api_key,
            "trusted_relay_domains": cur.trusted_relay_domains,
        }
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(path)
        return AuthPolicyState(
            mode=cur.mode,
            api_key=cur.api_key,
            trusted_relay_domains=list(cur.trusted_relay_domains),
        )


def mask_api_key(key: str) -> str:
    clean = (key or "").strip()
    if not clean:
        return ""
    if len(clean) <= 4:
        return "•" * len(clean)
    return f"{clean[:2]}{'•' * min(8, len(clean) - 4)}{clean[-2:]}"


def _parse_ip(raw: str | None) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    s = (raw or "").strip()
    if not s:
        return None
    if s.startswith("[") and "]" in s:
        s = s[1 : s.index("]")]
    elif s.count(":") == 1 and "." in s:
        # IPv4:port
        s = s.split(":", 1)[0]
    if "%" in s:
        # IPv6 zone index (e.g. fe80::1%eth0)
        s = s.split("%", 1)[0]
    try:
        ip = ipaddress.ip_address(s)
        if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
            return ip.ipv4_mapped
        return ip
    except ValueError:
        return None


_LOCAL_IPV4_NETS: tuple[ipaddress.IPv4Network, ...] = (
    ipaddress.IPv4Network("127.0.0.0/8"),
    ipaddress.IPv4Network("10.0.0.0/8"),
    ipaddress.IPv4Network("172.16.0.0/12"),
    ipaddress.IPv4Network("192.168.0.0/16"),
    ipaddress.IPv4Network("169.254.0.0/16"),
    ipaddress.IPv4Network("100.64.0.0/10"),  # Tailscale / ZeroTier / 运营商内网隧道
)

_LOCAL_IPV6_NETS: tuple[ipaddress.IPv6Network, ...] = (
    ipaddress.IPv6Network("::1/128"),
    ipaddress.IPv6Network("fc00::/7"),
    ipaddress.IPv6Network("fe80::/10"),
)


def _is_private_or_local_ip(raw: str | None) -> bool:
    ip = _parse_ip(raw)
    if ip is None:
        return False
    if isinstance(ip, ipaddress.IPv4Address):
        return any(ip in net for net in _LOCAL_IPV4_NETS)
    return any(ip in net for net in _LOCAL_IPV6_NETS)


def _extract_hostname(raw_host_or_url: str | None) -> str:
    s = (raw_host_or_url or "").strip()
    if not s:
        return ""
    # X-Forwarded-Host 可能是逗号分隔列表，取最左侧原始访问域名
    if "," in s:
        s = s.split(",", 1)[0].strip()
    if "://" in s:
        parsed = urlparse(s)
        host = parsed.hostname or ""
        return host.strip().lower().rstrip(".")
    # 处理 host:port 或 [::1]:8000
    if s.startswith("["):
        end = s.find("]")
        if end != -1:
            return s[1:end].strip().lower()
    if s.count(":") == 1:
        s = s.split(":", 1)[0]
    return s.strip().lower().rstrip(".")


def _matches_trusted_relay(hostname: str, trusted_domains: list[str]) -> bool:
    if not hostname:
        return False
    for domain in trusted_domains:
        d = domain.strip().lower().lstrip("*.")
        if not d:
            continue
        if hostname == d or hostname.endswith("." + d):
            return True
    return False


def _is_local_hostname(hostname: str) -> bool:
    if not hostname:
        return False
    if hostname in ("localhost", "host.docker.internal", "mdcx"):
        return True
    if _is_private_or_local_ip(hostname):
        return True
    if "." not in hostname:
        # 单段内网主机名（如 fnos、nas），排除测试占位 host 以外均视为局域网主机名
        return hostname != "testserver"
    if hostname.endswith((".local", ".lan", ".home.arpa", ".internal", ".localdomain")):
        return True
    return False


def _extract_forwarded_ips(request: HTTPConnection) -> list[str]:
    ips: list[str] = []
    xff = request.headers.get("x-forwarded-for", "")
    if xff:
        for part in xff.split(","):
            p = part.strip()
            if p:
                ips.append(p)
    for hdr in ("cf-connecting-ip", "x-real-ip"):
        v = (request.headers.get(hdr) or "").strip()
        if v:
            ips.append(v)
    return ips


def evaluate_request_auth(
    request: HTTPConnection,
    *,
    policy: AuthPolicyState | None = None,
) -> tuple[bool, str]:
    """判定当前 HTTP/WebSocket 请求是否可免密钥放行。

    Returns:
        (exempt_from_key, channel_reason)
    """
    pol = policy if policy is not None else get_auth_policy()

    if pol.mode == "none" or not pol.api_key:
        return True, "auth_disabled"

    if pol.mode == "always":
        return False, "auth_always"

    # ==================== lan_bypass（智能内外网分流） ====================
    # Step A：TCP 直连对端 IP 必须是私网/回环（不可被外部攻击者通过 HTTP 头伪造）
    peer_host = request.client.host if request.client else ""
    if not _is_private_or_local_ip(peer_host):
        return False, "wan_direct_ip"

    # 提取请求域名（优先 X-Forwarded-Host，其次 Host）
    fwd_host = _extract_hostname(request.headers.get("x-forwarded-host"))
    direct_host = _extract_hostname(request.headers.get("host"))
    effective_host = fwd_host or direct_host
    origin_host = _extract_hostname(request.headers.get("origin"))
    referer_host = _extract_hostname(request.headers.get("referer"))

    # Step B：飞牛客户端 / FN Connect 官方中继（前提已满足 Step A 对端为本机/内网隧道）
    # 飞牛自身已经过系统账号登录校验；若 Host/X-Forwarded-Host 是信任的飞牛域名，
    # 或者 Host 为本机/内网地址且 Origin/Referer 来自飞牛域名，则直接免密放行
    if _matches_trusted_relay(effective_host, pol.trusted_relay_domains):
        return True, "fnos_relay"
    if _is_local_hostname(effective_host) and (
        _matches_trusted_relay(origin_host, pol.trusted_relay_domains)
        or _matches_trusted_relay(referer_host, pol.trusted_relay_domains)
    ):
        return True, "fnos_relay"

    # Step C：反代转发 IP 校验（拦截 Nginx / Lucky / Caddy / Cloudflare Tunnel 等自建公网反代）
    forwarded_ips = _extract_forwarded_ips(request)
    for fip in forwarded_ips:
        if _parse_ip(fip) is not None and not _is_private_or_local_ip(fip):
            return False, "wan_proxied_ip"

    # Step D：访问域名校验（拦截未传 X-Forwarded-For 的自建公网反代域名或公网 IP）
    if _is_local_hostname(effective_host):
        return True, "lan_direct"

    return False, "wan_public_host"
