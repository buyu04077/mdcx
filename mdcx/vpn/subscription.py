from __future__ import annotations

import base64
import json
import re
import urllib.parse
from dataclasses import dataclass, field
from typing import Any

import httpx
import yaml

SUPPORTED_URI_SCHEMES = (
    "vmess://",
    "vless://",
    "trojan://",
    "ss://",
    "ssr://",
    "hysteria2://",
    "hy2://",
    "hysteria://",
    "tuic://",
    "anytls://",
    "socks5://",
    "socks://",
    "http://",
    "https://",
    "wireguard://",
    "wg://",
)

INFO_NODE_PATTERNS = re.compile(
    r"(剩余流量|套餐到期|过期时间|距离下次重置|官网|最新地址|客服|群组|通知|公告|expire|traffic|reset|remaining)",
    re.IGNORECASE,
)

REGION_RULES: list[tuple[str, str, re.Pattern[str]]] = [
    (
        "JP",
        "日本",
        re.compile(
            r"(🇯🇵|日本|东京|東京|大阪|埼玉|京都|冲绳|福岡|福冈|\bJP\b|\bJPN\b|Japan|Tokyo|Osaka)", re.IGNORECASE
        ),
    ),
    ("HK", "香港", re.compile(r"(🇭🇰|香港|深港|沪港|广港|\bHK\b|\bHKG\b|Hong\s*Kong)", re.IGNORECASE)),
    ("TW", "台湾", re.compile(r"(🇹🇼|台湾|台灣|台北|新北|台中|高雄|\bTW\b|\bTWN\b|Taiwan|Taipei)", re.IGNORECASE)),
    ("SG", "新加坡", re.compile(r"(🇸🇬|新加坡|狮城|獅城|\bSG\b|\bSGP\b|Singapore)", re.IGNORECASE)),
    (
        "US",
        "美国",
        re.compile(
            r"(🇺🇸|美国|美國|洛杉矶|圣何塞|西雅图|纽约|芝加哥|硅谷|达拉斯|\bUS\b|\bUSA\b|United\s*States|America)",
            re.IGNORECASE,
        ),
    ),
    ("KR", "韩国", re.compile(r"(🇰🇷|韩国|韓國|首尔|春川|\bKR\b|\bKOR\b|Korea|Seoul)", re.IGNORECASE)),
    ("UK", "英国", re.compile(r"(🇬🇧|英国|英國|伦敦|\bUK\b|\bGB\b|United\s*Kingdom|London)", re.IGNORECASE)),
    ("DE", "德国", re.compile(r"(🇩🇪|德国|德國|法兰克福|\bDE\b|\bDEU\b|Germany|Frankfurt)", re.IGNORECASE)),
]


@dataclass(slots=True)
class SubscriptionUserInfo:
    upload: int = 0
    download: int = 0
    total: int = 0
    expire: int | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "upload": self.upload,
            "download": self.download,
            "total": self.total,
            "expire": self.expire,
        }


@dataclass(slots=True)
class ParsedNodeMeta:
    name: str
    protocol: str = "unknown"
    region: str = "OTHER"
    region_label: str = "其他"
    is_info: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "protocol": self.protocol,
            "region": self.region,
            "region_label": self.region_label,
            "is_info": self.is_info,
        }


@dataclass(slots=True)
class SubscriptionParseResult:
    format: str  # "clash_yaml" | "raw_uri"
    provider_text: str
    nodes: list[ParsedNodeMeta] = field(default_factory=list)
    subscription_name: str = ""
    userinfo: SubscriptionUserInfo | None = None


def classify_region(name: str) -> tuple[str, str]:
    for code, label, pattern in REGION_RULES:
        if pattern.search(name):
            return code, label
    return "OTHER", "其他"


def is_info_placeholder_node(name: str) -> bool:
    return bool(INFO_NODE_PATTERNS.search(name or ""))


def parse_userinfo_header(header_val: str | None) -> SubscriptionUserInfo | None:
    if not header_val:
        return None
    kv: dict[str, int] = {}
    for part in header_val.split(";"):
        if "=" not in part:
            continue
        k, v = part.split("=", 1)
        k = k.strip().lower()
        v = v.strip()
        try:
            kv[k] = int(float(v))
        except ValueError:
            continue
    if not kv:
        return None
    return SubscriptionUserInfo(
        upload=max(0, kv.get("upload", 0)),
        download=max(0, kv.get("download", 0)),
        total=max(0, kv.get("total", 0)),
        expire=kv.get("expire") if kv.get("expire", 0) > 0 else None,
    )


def _extract_filename_from_disposition(header_val: str | None) -> str:
    if not header_val:
        return ""
    # RFC 5987 filename*=UTF-8''...
    m = re.search(r"filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\s]+)", header_val)
    if m:
        return urllib.parse.unquote(m.group(1)).strip().strip('"').strip("'")
    m2 = re.search(r'filename\s*=\s*"?([^";]+)"?', header_val)
    if m2:
        raw = m2.group(1).strip()
        try:
            return urllib.parse.unquote(raw)
        except Exception:
            return raw
    return ""


def _decode_base64_text(raw: str) -> str | None:
    compact = re.sub(r"\s+", "", raw)
    if not compact or len(compact) < 8:
        return None
    if not re.fullmatch(r"[A-Za-z0-9+/=_-]+", compact):
        return None
    padded = compact + "=" * (-len(compact) % 4)
    for decoder in (base64.b64decode, base64.urlsafe_b64decode):
        try:
            decoded_bytes = decoder(padded)
            text = decoded_bytes.decode("utf-8", errors="strict")
            if any(scheme in text for scheme in SUPPORTED_URI_SCHEMES):
                return text
        except Exception:
            continue
    return None


def _parse_single_uri_meta(uri: str, index: int) -> ParsedNodeMeta:
    low = uri.lower()
    scheme = uri.split("://", 1)[0].lower() if "://" in uri else "unknown"
    name = ""

    if low.startswith("vmess://"):
        payload = uri[8:].strip()
        padded = payload + "=" * (-len(payload) % 4)
        for decoder in (base64.b64decode, base64.urlsafe_b64decode):
            try:
                obj = json.loads(decoder(padded).decode("utf-8", errors="ignore"))
                if isinstance(obj, dict) and obj.get("ps"):
                    name = str(obj["ps"]).strip()
                    break
            except Exception:
                continue
    elif "#" in uri:
        frag = uri.rsplit("#", 1)[1].strip()
        if frag:
            name = urllib.parse.unquote(frag).strip()

    if not name:
        name = f"{scheme.upper()}-{index}"

    region, region_label = classify_region(name)
    return ParsedNodeMeta(
        name=name,
        protocol=scheme,
        region=region,
        region_label=region_label,
        is_info=is_info_placeholder_node(name),
    )


def _extract_uri_lines(text: str) -> list[str]:
    lines: list[str] = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        low = line.lower()
        if any(low.startswith(s) for s in SUPPORTED_URI_SCHEMES):
            lines.append(line)
    return lines


def sanitize_clash_proxies(raw_proxies: list[Any]) -> tuple[list[dict[str, Any]], list[ParsedNodeMeta]]:
    """清洗 Clash/Mihomo proxies 列表：去重命名、移除容器不安全或悬空引用字段、规整端口类型。"""
    sanitized_proxies: list[dict[str, Any]] = []
    nodes: list[ParsedNodeMeta] = []
    seen_names: dict[str, int] = {}

    for item in raw_proxies:
        if not isinstance(item, dict):
            continue
        raw_name = str(item.get("name") or "").strip()
        proxy_type = str(item.get("type") or "").strip().lower()
        server = str(item.get("server") or "").strip()
        if not raw_name or not proxy_type or not server:
            continue

        # 防止同名节点导致 mihomo 启动失败
        count = seen_names.get(raw_name, 0)
        seen_names[raw_name] = count + 1
        final_name = raw_name if count == 0 else f"{raw_name} ({count + 1})"

        clean_item = dict(item)
        clean_item["name"] = final_name
        # 剔除可能绑定宿主机网卡或路由标记的字段
        clean_item.pop("interface-name", None)
        clean_item.pop("routing-mark", None)
        # 规范字符串端口为整数
        raw_port = clean_item.get("port")
        if isinstance(raw_port, str) and raw_port.strip().isdigit():
            clean_item["port"] = int(raw_port.strip())

        sanitized_proxies.append(clean_item)

        region, region_label = classify_region(final_name)
        nodes.append(
            ParsedNodeMeta(
                name=final_name,
                protocol=proxy_type,
                region=region,
                region_label=region_label,
                is_info=is_info_placeholder_node(final_name),
            )
        )

    # 移除指向已剥离策略组的悬空 dialer-proxy，避免 mihomo 校验报错
    valid_names = {p["name"] for p in sanitized_proxies}
    for p in sanitized_proxies:
        dp = p.get("dialer-proxy")
        if dp and str(dp) not in valid_names:
            p.pop("dialer-proxy", None)

    return sanitized_proxies, nodes


def parse_subscription_content(raw_text: str, *, fallback_name: str = "") -> SubscriptionParseResult:
    """
    解析任意常见一键导入订阅内容，并剥离任何机场下发的非节点配置（如 allow-lan / rules / external-controller）：
    - Clash / Mihomo YAML（带 proxies 列表）→ 输出干净的 `proxies: [...]` YAML
    - Base64 通用订阅（v2ray/vmess/vless/trojan/ss/hysteria2/tuic）→ 解码后输出干净的多行 URI
    - 明文多行节点 URI → 直接清洗后输出多行 URI
    """
    cleaned = (raw_text or "").lstrip("\ufeff").strip()
    if not cleaned:
        raise ValueError("订阅内容为空，请检查导入链接是否有效。")

    # 1. 优先检测是否为明文节点 URI 列表（避免单条 URI 被 yaml 当成标量字符串）
    direct_uris = _extract_uri_lines(cleaned)
    if direct_uris:
        nodes = [_parse_single_uri_meta(u, idx) for idx, u in enumerate(direct_uris, 1)]
        return SubscriptionParseResult(
            format="raw_uri",
            provider_text="\n".join(direct_uris) + "\n",
            nodes=nodes,
            subscription_name=fallback_name,
        )

    # 2. 尝试 Base64 通用订阅解码
    decoded_b64 = _decode_base64_text(cleaned)
    if decoded_b64:
        b64_uris = _extract_uri_lines(decoded_b64)
        if b64_uris:
            nodes = [_parse_single_uri_meta(u, idx) for idx, u in enumerate(b64_uris, 1)]
            return SubscriptionParseResult(
                format="raw_uri",
                provider_text="\n".join(b64_uris) + "\n",
                nodes=nodes,
                subscription_name=fallback_name,
            )

    # 3. 尝试 Clash / Mihomo YAML
    try:
        parsed = yaml.safe_load(cleaned)
    except yaml.YAMLError as e:
        raise ValueError(f"无法解析订阅内容（既非有效的 Clash YAML 也非通用 Base64/URI 订阅）：{e}") from e

    raw_proxies: list[Any] = []
    if isinstance(parsed, dict) and isinstance(parsed.get("proxies"), list):
        raw_proxies = parsed["proxies"]
    elif isinstance(parsed, list):
        raw_proxies = parsed

    if not raw_proxies:
        raise ValueError("订阅中未找到任何可用代理节点（缺少 proxies 字段或节点列表为空）。")

    sanitized_proxies, nodes = sanitize_clash_proxies(raw_proxies)

    if not sanitized_proxies:
        raise ValueError("订阅中未包含格式完整的有效代理节点。")

    provider_yaml = yaml.safe_dump(
        {"proxies": sanitized_proxies},
        allow_unicode=True,
        sort_keys=False,
        default_flow_style=False,
    )
    return SubscriptionParseResult(
        format="clash_yaml",
        provider_text=provider_yaml,
        nodes=nodes,
        subscription_name=fallback_name,
    )


async def fetch_and_parse_subscription(
    source: str,
    *,
    fallback_proxy: str | None = None,
    timeout: float = 20.0,
) -> SubscriptionParseResult:
    """支持输入 HTTP(S) 一键订阅链接，或直接粘贴节点 URI / Base64 / YAML 内容。"""
    raw = (source or "").strip()
    if not raw:
        raise ValueError("请输入订阅链接或节点内容。")

    # 若不是单一 HTTP(S) URL，或直接包含多行/节点协议头，则按文本直接解析
    is_http_url = (
        "\n" not in raw and "\r" not in raw and raw.lower().startswith(("http://", "https://")) and " " not in raw
    )
    if not is_http_url:
        return parse_subscription_content(raw, fallback_name="手动导入节点")

    # 优先用 Clash.Meta UA 请求，绝大多数机场会直接下发完整 Clash YAML（含全部 VLESS/Hysteria2 节点）
    headers_candidates = [
        {"User-Agent": "clash.meta/1.19.10", "Accept": "*/*"},
        {"User-Agent": "ClashMetaForAndroid/2.11.0", "Accept": "*/*"},
    ]

    async def _do_fetch(proxy_url: str | None) -> httpx.Response:
        last_err: Exception | None = None
        async with httpx.AsyncClient(
            proxy=proxy_url,
            verify=False,
            timeout=httpx.Timeout(timeout, connect=min(timeout, 10.0)),
            follow_redirects=True,
        ) as hc:
            for hdr in headers_candidates:
                try:
                    resp = await hc.get(raw, headers=hdr)
                    if resp.status_code == 200 and resp.text.strip():
                        return resp
                    last_err = ValueError(f"订阅服务器返回 HTTP {resp.status_code}")
                except Exception as exc:
                    last_err = exc
        raise ValueError(f"拉取订阅失败：{last_err}")

    resp: httpx.Response | None = None
    direct_error: Exception | None = None
    try:
        resp = await _do_fetch(None)
    except Exception as exc:
        direct_error = exc
        if fallback_proxy:
            try:
                resp = await _do_fetch(fallback_proxy)
            except Exception as proxy_exc:
                raise ValueError(
                    f"直连与经由当前代理拉取订阅均失败（直连：{direct_error}；代理：{proxy_exc}）"
                ) from proxy_exc
        else:
            raise

    parsed_url = urllib.parse.urlsplit(raw)
    disp_name = _extract_filename_from_disposition(resp.headers.get("content-disposition"))
    sub_name = disp_name or parsed_url.hostname or "订阅导入"
    userinfo = parse_userinfo_header(resp.headers.get("subscription-userinfo"))

    result = parse_subscription_content(resp.text, fallback_name=sub_name)
    result.subscription_name = sub_name
    result.userinfo = userinfo
    return result
