from __future__ import annotations

import asyncio
import json
import os
import re
import secrets
import shutil
import urllib.parse
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx
import yaml

from ..consts import DATA_ROOT, MAIN_PATH
from ..signals import signal
from .config_gen import (
    JP_ONLY_DOMAIN_SUFFIXES,
    RoutingMode,
    build_runtime_config,
)
from .subscription import (
    SubscriptionUserInfo,
    classify_region,
    fetch_and_parse_subscription,
    is_info_placeholder_node,
    sanitize_clash_proxies,
)

DEFAULT_TEST_URL = "https://www.gstatic.com/generate_204"
DEFAULT_MIXED_PORT = int(os.environ.get("MDCX_VPN_PORT", "17890") or "17890")
DEFAULT_CONTROLLER_PORT = int(os.environ.get("MDCX_VPN_API_PORT", "19090") or "19090")
_RESERVED_PROXY_NAMES = frozenset({"DIRECT", "REJECT", "COMPATIBLE"})
_MIHOMO_PROXY_INDEX_ERR_RE = re.compile(r"proxy\s+(\d+)\s+error", re.IGNORECASE)
_JP_SITE_KEYS = frozenset({"dmm", "mgstage", "getchu", "xcity", "fc2", "faleno", "dahlia", "prestige"})
_NON_JP_SITE_KEYS = frozenset({"javdb", "javbus", "airav_cc", "avsex", "javlibrary", "jav321", "theporndb"})


@dataclass
class VpnState:
    enabled: bool = False
    routing_mode: RoutingMode = "global"
    subscription_url: str = ""
    subscription_name: str = ""
    selected_node: str = ""
    jp_selected_node: str = ""
    format: str = ""
    nodes_meta: list[dict[str, Any]] = field(default_factory=list)
    userinfo: dict[str, Any] | None = None
    updated_at: str | None = None
    last_error: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "enabled": self.enabled,
            "routing_mode": self.routing_mode,
            "subscription_url": self.subscription_url,
            "subscription_name": self.subscription_name,
            "selected_node": self.selected_node,
            "jp_selected_node": self.jp_selected_node,
            "format": self.format,
            "nodes_meta": self.nodes_meta,
            "userinfo": self.userinfo,
            "updated_at": self.updated_at,
            "last_error": self.last_error,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> VpnState:
        raw_mode = str(data.get("routing_mode") or "global")
        mode: RoutingMode = "smart" if raw_mode == "smart" else "global"
        return cls(
            enabled=bool(data.get("enabled", False)),
            routing_mode=mode,
            subscription_url=str(data.get("subscription_url") or ""),
            subscription_name=str(data.get("subscription_name") or ""),
            selected_node=str(data.get("selected_node") or ""),
            jp_selected_node=str(data.get("jp_selected_node") or ""),
            format=str(data.get("format") or ""),
            nodes_meta=list(data.get("nodes_meta") or []),
            userinfo=data.get("userinfo") if isinstance(data.get("userinfo"), dict) else None,
            updated_at=str(data["updated_at"]) if data.get("updated_at") else None,
            last_error=str(data.get("last_error") or ""),
        )


def find_mihomo_binary() -> Path | None:
    """查找内置 mihomo 可执行文件（Docker 默认位于 /usr/local/bin/mihomo，亦支持本地开发放 bin/mihomo）。"""
    env_bin = os.environ.get("MDCX_MIHOMO_BIN", "").strip()
    if env_bin:
        p = Path(env_bin).expanduser()
        if p.is_file():
            return p

    candidates = [
        Path("/usr/local/bin/mihomo"),
        Path("/usr/bin/mihomo"),
        MAIN_PATH / "bin" / "mihomo",
        MAIN_PATH / "bin" / "mihomo.exe",
    ]
    for cand in candidates:
        if cand.is_file():
            return cand

    for name in ("mihomo", "mihomo.exe"):
        found = shutil.which(name)
        if found:
            return Path(found)
    return None


def _get_manager():
    from ..config.manager import manager

    return manager


def refresh_runtime_clients() -> None:
    """重建 manager.computed 并触发异步关闭旧的 HTTP/LLM 连接池，使代理切换即时生效。"""
    from ..config.computed import Computed

    mgr = _get_manager()
    old_computed = getattr(mgr, "computed", None)
    mgr.computed = Computed(mgr.config)
    if old_computed is None:
        return

    async def _close_old() -> None:
        try:
            old_web = getattr(old_computed, "async_client", None)
            if old_web is not None and getattr(old_web, "curl_session", None) is not None:
                await old_web.curl_session.close()
        except Exception:
            pass
        try:
            old_llm = getattr(old_computed, "llm_client", None)
            if old_llm is not None and getattr(old_llm, "client", None) is not None:
                await old_llm.client.close()
            if old_llm is not None and getattr(old_llm, "_direct_client", None) is not None:
                await old_llm._direct_client.close()
        except Exception:
            pass

    try:
        loop = asyncio.get_running_loop()
        loop.create_task(_close_old())
    except RuntimeError:
        pass


class VpnManager:
    """单容器私有内置代理管理器（托管 mihomo 子进程，仅监听 127.0.0.1，绝不对外开放）。"""

    def __init__(
        self,
        *,
        data_dir: Path | None = None,
        mixed_port: int = DEFAULT_MIXED_PORT,
        controller_port: int = DEFAULT_CONTROLLER_PORT,
    ):
        self._override_dir = data_dir
        self.mixed_port = mixed_port
        self.controller_port = controller_port
        self._secret = secrets.token_hex(24)
        self._proc: asyncio.subprocess.Process | None = None
        self._stdout_task: asyncio.Task[None] | None = None
        self._lock = asyncio.Lock()
        self._recent_logs: deque[str] = deque(maxlen=120)
        self._delays: dict[str, int | None] = {}
        self._state: VpnState | None = None
        self._loaded_dir: Path | None = None

    @property
    def vpn_dir(self) -> Path:
        if self._override_dir is not None:
            return self._override_dir
        try:
            return Path(_get_manager().data_folder) / "vpn"
        except Exception:
            return Path(DATA_ROOT) / "vpn"

    @property
    def state_file(self) -> Path:
        return self.vpn_dir / "state.json"

    @property
    def provider_file(self) -> Path:
        return self.vpn_dir / "provider.yaml"

    @property
    def runtime_config_file(self) -> Path:
        return self.vpn_dir / "runtime.yaml"

    @property
    def proxy_url(self) -> str:
        return f"http://127.0.0.1:{self.mixed_port}"

    @property
    def controller_base(self) -> str:
        return f"http://127.0.0.1:{self.controller_port}"

    def _controller_headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self._secret}"}

    @property
    def is_running(self) -> bool:
        return self._proc is not None and self._proc.returncode is None

    @property
    def core_installed(self) -> bool:
        return find_mihomo_binary() is not None

    def get_state(self) -> VpnState:
        current_dir = self.vpn_dir
        if self._state is not None and self._loaded_dir == current_dir:
            return self._state
        self._loaded_dir = current_dir
        if self.state_file.is_file():
            try:
                raw = json.loads(self.state_file.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    self._state = VpnState.from_dict(raw)
                    return self._state
            except Exception:
                pass
        self._state = VpnState()
        return self._state

    def _save_state(self) -> None:
        st = self.get_state()
        self.vpn_dir.mkdir(parents=True, exist_ok=True)
        tmp = self.state_file.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(st.to_dict(), ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, self.state_file)

    def get_effective_proxy_url(self) -> str | None:
        if not self.is_running:
            return None
        st = self.get_state()
        if st.enabled:
            return self.proxy_url
        return None

    async def startup(self) -> None:
        """应用启动时恢复上次启用状态（若之前已导入订阅并启用）。"""
        st = self.get_state()
        if st.enabled and self.provider_file.is_file() and self.core_installed:
            async with self._lock:
                try:
                    await self._start_core_locked()
                    await self._apply_active_selections_locked(ignore_missing=True)
                    refresh_runtime_clients()
                    mode_tag = "智能分流" if st.routing_mode == "smart" else "全局代理"
                    signal.show_net_info(
                        f"🛡️ 已自动恢复内置代理（{mode_tag} · 主通道：{st.selected_node or '默认'}"
                        + (f" · 日区：{st.jp_selected_node}" if st.routing_mode == "smart" and st.jp_selected_node else "")
                        + "）"
                    )
                except Exception as exc:
                    await self._stop_core_locked()
                    st.last_error = f"自动启动内置代理失败：{exc}"
                    self._save_state()
                    signal.show_net_info(f"⚠️ {st.last_error}")

    async def shutdown(self) -> None:
        async with self._lock:
            await self._stop_core_locked()

    async def _drain_output(self, proc: asyncio.subprocess.Process) -> None:
        if proc.stdout is None:
            return
        try:
            while True:
                line = await proc.stdout.readline()
                if not line:
                    break
                text = line.decode("utf-8", errors="replace").strip()
                if text:
                    self._recent_logs.append(text)
        except asyncio.CancelledError:
            pass
        except Exception:
            pass

    async def _stop_core_locked(self) -> None:
        proc = self._proc
        self._proc = None
        if self._stdout_task is not None:
            self._stdout_task.cancel()
            try:
                await self._stdout_task
            except asyncio.CancelledError:
                pass
            self._stdout_task = None
        if proc is not None and proc.returncode is None:
            try:
                proc.terminate()
                await asyncio.wait_for(proc.wait(), timeout=3.0)
            except TimeoutError:
                try:
                    proc.kill()
                    await proc.wait()
                except Exception:
                    pass
            except Exception:
                pass

    def _build_mihomo_env(self) -> dict[str, str]:
        env = os.environ.copy()
        vpn_dir_str = str(self.vpn_dir.resolve())
        existing = env.get("SAFE_PATHS", "").strip()
        if existing:
            parts = [p for p in existing.split(os.pathsep) if p]
            if vpn_dir_str not in parts:
                parts.append(vpn_dir_str)
            env["SAFE_PATHS"] = os.pathsep.join(parts)
        else:
            env["SAFE_PATHS"] = vpn_dir_str
        return env

    def _load_inline_clash_proxies(self) -> list[dict[str, Any]] | None:
        """若持久化 provider.yaml 是 Clash YAML，直接提取并二次清洗出 inline proxies，彻底避免 file provider 竞态。"""
        if not self.provider_file.is_file():
            return None
        try:
            raw_text = self.provider_file.read_text(encoding="utf-8").lstrip("\ufeff").strip()
            if not raw_text:
                return None
            # 明文多行 URI（如 vless:// / trojan://）直接交由 mihomo file provider 解析
            first_line = raw_text.splitlines()[0].strip()
            if "://" in first_line and not first_line.startswith(("proxies:", "-")):
                return None
            parsed = yaml.safe_load(raw_text)
        except Exception:
            return None

        raw_list: list[Any] = []
        if isinstance(parsed, dict) and isinstance(parsed.get("proxies"), list):
            raw_list = parsed["proxies"]
        elif isinstance(parsed, list):
            raw_list = parsed
        if not raw_list:
            return None

        cleaned, _ = sanitize_clash_proxies(raw_list)
        return cleaned or None

    def _collect_custom_routing_domains(self) -> tuple[list[str], list[str]]:
        """从用户自定义站点镜像配置中提取额外分流域名，使自定义镜像站也自动命中智能分流规则。"""
        extra_jp: list[str] = []
        extra_default: list[str] = []
        try:
            site_configs = getattr(_get_manager().config, "site_configs", None) or {}
            for site_key, site_cfg in site_configs.items():
                custom_url = getattr(site_cfg, "custom_url", None)
                if not custom_url:
                    continue
                host = (urllib.parse.urlsplit(str(custom_url)).hostname or "").strip().lower()
                if not host:
                    continue
                key_str = str(getattr(site_key, "value", site_key)).lower()
                if key_str in _JP_SITE_KEYS:
                    extra_jp.append(host)
                elif key_str in _NON_JP_SITE_KEYS:
                    extra_default.append(host)
        except Exception:
            pass
        return extra_jp, extra_default

    def _pick_default_node_for_group(self, candidates: list[str], *, group: str) -> str:
        real = [n for n in candidates if not is_info_placeholder_node(n)]
        pool = real or candidates
        if not pool:
            return ""
        if group == "JP_PROXY":
            jp_nodes = [n for n in pool if classify_region(n)[0] == "JP"]
            return jp_nodes[0] if jp_nodes else pool[0]
        # 主通道在 smart 模式下优先挑非日节点，避免 JavDB 被日区拦截
        if self.get_state().routing_mode == "smart":
            non_jp = [n for n in pool if classify_region(n)[0] != "JP"]
            if non_jp:
                return non_jp[0]
        return pool[0]

    async def _validate_and_prune_inline_proxies(
        self,
        binary: Path,
        proxies: list[dict[str, Any]],
        env: dict[str, str],
        *,
        routing_mode: RoutingMode = "global",
        extra_jp: list[str] | None = None,
        extra_default: list[str] | None = None,
    ) -> tuple[list[dict[str, Any]], list[str]]:
        """
        用 `mihomo -t` 预检 inline proxies；若订阅中混入个别不兼容节点（如旧格式/缺失字段），
        仅剔除对应报错节点并保留其余全部可用节点，避免单个坏节点导致整份订阅无法启动。
        """
        working = list(proxies)
        skipped: list[str] = []
        max_prune = min(max(len(working) - 1, 0), 25)

        for _ in range(max_prune + 1):
            runtime_yaml = build_runtime_config(
                mixed_port=self.mixed_port,
                controller_port=self.controller_port,
                secret=self._secret,
                provider_filename=self.provider_file.name,
                inline_proxies=working,
                routing_mode=routing_mode,
                extra_jp_domains=extra_jp,
                extra_default_domains=extra_default,
            )
            self.runtime_config_file.write_text(runtime_yaml, encoding="utf-8")

            try:
                chk = await asyncio.create_subprocess_exec(
                    str(binary),
                    "-t",
                    "-d",
                    str(self.vpn_dir),
                    "-f",
                    str(self.runtime_config_file),
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.STDOUT,
                    env=env,
                )
                out_bytes, _ = await asyncio.wait_for(chk.communicate(), timeout=5.0)
            except TimeoutError:
                try:
                    chk.kill()
                    await chk.wait()
                except Exception:
                    pass
                return working, skipped
            except Exception:
                return working, skipped

            if chk.returncode == 0:
                return working, skipped

            out_text = (out_bytes or b"").decode("utf-8", errors="replace").strip()
            for line in out_text.splitlines()[-5:]:
                if line.strip():
                    self._recent_logs.append(line.strip())

            m = _MIHOMO_PROXY_INDEX_ERR_RE.search(out_text)
            if m and len(working) > 1:
                bad_idx = int(m.group(1))
                if 0 <= bad_idx < len(working):
                    removed = working.pop(bad_idx)
                    skipped.append(str(removed.get("name") or f"#{bad_idx}"))
                    continue
            # 无法定位单节点或全部均不兼容，停止裁剪交由启动阶段透出真实内核日志
            break

        return working, skipped

    async def _start_core_locked(self) -> None:
        binary = find_mihomo_binary()
        if binary is None:
            raise RuntimeError(
                "当前环境未内置 mihomo 代理内核（Docker / 飞牛镜像默认已内置，本地开发可将 mihomo 放入 bin/ 目录）。"
            )
        if not self.provider_file.is_file():
            raise RuntimeError("尚未导入有效订阅，请先粘贴一键导入链接。")

        await self._stop_core_locked()
        self.vpn_dir.mkdir(parents=True, exist_ok=True)
        self._secret = secrets.token_hex(24)
        self._recent_logs.clear()

        st = self.get_state()
        routing_mode: RoutingMode = st.routing_mode
        extra_jp, extra_default = self._collect_custom_routing_domains()
        env = self._build_mihomo_env()
        inline_proxies = self._load_inline_clash_proxies()
        skipped_nodes: list[str] = []

        if inline_proxies:
            inline_proxies, skipped_nodes = await self._validate_and_prune_inline_proxies(
                binary,
                inline_proxies,
                env,
                routing_mode=routing_mode,
                extra_jp=extra_jp,
                extra_default=extra_default,
            )
            runtime_yaml = build_runtime_config(
                mixed_port=self.mixed_port,
                controller_port=self.controller_port,
                secret=self._secret,
                provider_filename=self.provider_file.name,
                inline_proxies=inline_proxies,
                routing_mode=routing_mode,
                extra_jp_domains=extra_jp,
                extra_default_domains=extra_default,
            )
            self.runtime_config_file.write_text(runtime_yaml, encoding="utf-8")
            if skipped_nodes:
                signal.show_net_info(
                    f"⚠️ 已自动跳过 {len(skipped_nodes)} 个内核不兼容节点：{', '.join(skipped_nodes[:3])}"
                )
        else:
            runtime_yaml = build_runtime_config(
                mixed_port=self.mixed_port,
                controller_port=self.controller_port,
                secret=self._secret,
                provider_filename=self.provider_file.name,
                routing_mode=routing_mode,
                extra_jp_domains=extra_jp,
                extra_default_domains=extra_default,
            )
            self.runtime_config_file.write_text(runtime_yaml, encoding="utf-8")

        proc = await asyncio.create_subprocess_exec(
            str(binary),
            "-d",
            str(self.vpn_dir),
            "-f",
            str(self.runtime_config_file),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
            env=env,
        )
        self._proc = proc
        self._stdout_task = asyncio.create_task(self._drain_output(proc))

        # 轮询等待本地 Controller 就绪且 PROXY 策略组加载出真实节点（最多 8 秒），消除 /version -> /proxies 启动竞态
        version_ready = False
        nodes_ready = False
        provider_nudged = False
        async with httpx.AsyncClient(timeout=1.5, trust_env=False) as hc:
            for attempt in range(40):
                if proc.returncode is not None:
                    break
                try:
                    if not version_ready:
                        v_resp = await hc.get(f"{self.controller_base}/version", headers=self._controller_headers())
                        if v_resp.status_code == 200:
                            version_ready = True

                    if version_ready:
                        p_resp = await hc.get(f"{self.controller_base}/proxies", headers=self._controller_headers())
                        if p_resp.status_code == 200:
                            p_data = p_resp.json()
                            group = (p_data.get("proxies") or {}).get("PROXY") or {}
                            live_nodes = [
                                str(n) for n in (group.get("all") or []) if str(n) not in _RESERVED_PROXY_NAMES
                            ]
                            if live_nodes:
                                nodes_ready = True
                                break
                        # 若为 file provider 模式且 0.8s 后仍未就绪，主动触发一次 provider 刷新
                        if inline_proxies is None and not provider_nudged and attempt >= 4:
                            provider_nudged = True
                            try:
                                await hc.put(
                                    f"{self.controller_base}/providers/proxies/sub",
                                    headers=self._controller_headers(),
                                )
                            except Exception:
                                pass
                except Exception:
                    pass
                await asyncio.sleep(0.2)

        if not version_ready:
            tail = " | ".join(list(self._recent_logs)[-5:])
            await self._stop_core_locked()
            raise RuntimeError(f"内置代理内核启动超时或异常退出：{tail or '无日志输出'}")

        if not nodes_ready:
            tail = " | ".join(list(self._recent_logs)[-5:])
            await self._stop_core_locked()
            extra = f"（内核日志：{tail}）" if tail else ""
            raise RuntimeError(f"订阅中未加载出任何可用节点，请检查订阅链接格式。{extra}")

    async def _controller_request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
        timeout: float = 10.0,
    ) -> dict[str, Any]:
        if not self.is_running:
            raise RuntimeError("内置代理内核未运行")
        async with httpx.AsyncClient(timeout=timeout, trust_env=False) as hc:
            resp = await hc.request(
                method,
                f"{self.controller_base}{path}",
                headers=self._controller_headers(),
                params=params,
                json=json_body,
            )
            if resp.status_code >= 400:
                detail = resp.text[:300]
                raise RuntimeError(f"代理内核接口错误 (HTTP {resp.status_code}): {detail}")
            if not resp.content:
                return {}
            return resp.json()

    async def _fetch_live_group_info(self, group_name: str = "PROXY") -> tuple[list[str], str, dict[str, dict[str, Any]]]:
        data = await self._controller_request("GET", "/proxies", timeout=5.0)
        proxies = data.get("proxies") or {}
        group = proxies.get(group_name) or {}
        node_names: list[str] = [str(n) for n in (group.get("all") or []) if str(n) not in _RESERVED_PROXY_NAMES]
        current_now = str(group.get("now") or "")
        return node_names, current_now, proxies

    async def _apply_node_selection_locked(
        self,
        node_name: str,
        *,
        group: str = "PROXY",
        ignore_missing: bool = False,
    ) -> str:
        node_names, current_now, _ = await self._fetch_live_group_info(group)
        if not node_names:
            tail = " | ".join(list(self._recent_logs)[-5:])
            extra = f"（内核日志：{tail}）" if tail else ""
            raise RuntimeError(f"订阅中未加载出任何可用节点，请检查订阅链接格式。{extra}")

        target = node_name
        if target not in node_names:
            if not ignore_missing:
                raise ValueError(f"未找到节点：{node_name}")
            target = self._pick_default_node_for_group(node_names, group=group)

        if target != current_now:
            encoded_group = urllib.parse.quote(group, safe="")
            await self._controller_request("PUT", f"/proxies/{encoded_group}", json_body={"name": target}, timeout=5.0)

        st = self.get_state()
        if group == "JP_PROXY":
            st.jp_selected_node = target
        else:
            st.selected_node = target
        st.last_error = ""
        self._save_state()
        return target

    async def _apply_active_selections_locked(self, *, ignore_missing: bool = True) -> tuple[str, str]:
        st = self.get_state()
        main_sel = await self._apply_node_selection_locked(
            st.selected_node,
            group="PROXY",
            ignore_missing=ignore_missing,
        )
        jp_sel = st.jp_selected_node
        if st.routing_mode == "smart":
            jp_sel = await self._apply_node_selection_locked(
                st.jp_selected_node,
                group="JP_PROXY",
                ignore_missing=ignore_missing,
            )
        return main_sel, jp_sel

    async def import_subscription(
        self,
        source: str,
        *,
        auto_enable: bool = True,
        auto_select_fastest: bool = False,
    ) -> dict[str, Any]:
        """导入一键订阅链接或节点文本，自动清洗并生效。"""
        fallback_proxy = self.proxy_url if self.is_running else None
        parsed = await fetch_and_parse_subscription(source, fallback_proxy=fallback_proxy)

        async with self._lock:
            self.vpn_dir.mkdir(parents=True, exist_ok=True)
            tmp_provider = self.provider_file.with_suffix(".yaml.tmp")
            tmp_provider.write_text(parsed.provider_text, encoding="utf-8")
            os.replace(tmp_provider, self.provider_file)

            st = self.get_state()
            raw_source = source.strip()
            if "\n" not in raw_source and raw_source.lower().startswith(("http://", "https://")):
                st.subscription_url = raw_source
            st.subscription_name = parsed.subscription_name or st.subscription_name or "已导入订阅"
            st.format = parsed.format
            st.nodes_meta = [n.to_dict() for n in parsed.nodes]
            st.userinfo = parsed.userinfo.to_dict() if isinstance(parsed.userinfo, SubscriptionUserInfo) else None
            st.updated_at = datetime.now().isoformat(timespec="seconds")
            st.last_error = ""
            self._delays.clear()

            # 默认挑选第一个非信息占位节点（并为日区通道预挑日本节点）
            all_node_names = [n.name for n in parsed.nodes]
            all_name_set = set(all_node_names)
            if st.selected_node not in all_name_set:
                st.selected_node = self._pick_default_node_for_group(all_node_names, group="PROXY")
            if st.jp_selected_node not in all_name_set:
                st.jp_selected_node = self._pick_default_node_for_group(all_node_names, group="JP_PROXY")

            should_run = auto_enable or st.enabled
            if should_run:
                st.enabled = True
                self._save_state()
                if self.core_installed:
                    try:
                        await self._start_core_locked()
                        selected, jp_sel = await self._apply_active_selections_locked(ignore_missing=True)
                        refresh_runtime_clients()
                        signal.show_net_info(
                            f"🛡️ 已导入订阅「{st.subscription_name}」（共 {len(parsed.nodes)} 个节点），主通道：{selected}"
                            + (f"，日区：{jp_sel}" if st.routing_mode == "smart" and jp_sel else "")
                        )
                    except Exception as exc:
                        await self._stop_core_locked()
                        st.enabled = False
                        st.last_error = str(exc)
                        self._save_state()
                        refresh_runtime_clients()
                        raise
                else:
                    st.last_error = "订阅已保存，但当前本机未安装 mihomo 内核（Docker / 飞牛镜像会自动内置并生效）。"
                    self._save_state()
            else:
                self._save_state()

        if auto_select_fastest and self.is_running:
            try:
                await self.select_fastest()
            except Exception:
                pass

        return await self.get_status_payload()

    async def refresh_subscription(self) -> dict[str, Any]:
        st = self.get_state()
        if not st.subscription_url:
            raise ValueError("尚未保存订阅链接，请先粘贴一键导入链接。")
        return await self.import_subscription(st.subscription_url, auto_enable=st.enabled, auto_select_fastest=False)

    async def set_enabled(self, enabled: bool) -> dict[str, Any]:
        async with self._lock:
            st = self.get_state()
            if enabled:
                if not self.provider_file.is_file():
                    raise ValueError("请先导入订阅链接或节点，再开启内置代理。")
                st.enabled = True
                st.last_error = ""
                self._save_state()
                try:
                    await self._start_core_locked()
                    selected, jp_sel = await self._apply_active_selections_locked(ignore_missing=True)
                    signal.show_net_info(
                        f"🛡️ 内置代理已开启（仅本应用生效 · 主通道：{selected}"
                        + (f" · 日区：{jp_sel}" if st.routing_mode == "smart" and jp_sel else "")
                        + "）"
                    )
                except Exception as exc:
                    await self._stop_core_locked()
                    st.enabled = False
                    st.last_error = str(exc)
                    self._save_state()
                    refresh_runtime_clients()
                    raise
            else:
                st.enabled = False
                st.last_error = ""
                await self._stop_core_locked()
                self._save_state()
                signal.show_net_info("🔌 内置代理已关闭，恢复直连或手动代理配置。")
            refresh_runtime_clients()
        return await self.get_status_payload()

    async def set_routing_mode(self, routing_mode: RoutingMode, *, auto_pick_nodes: bool = True) -> dict[str, Any]:
        """切换代理分流模式：global（全局单节点）或 smart（DMM/片商走 JP_PROXY，JavDB/GitHub 等走 PROXY）。"""
        mode: RoutingMode = "smart" if routing_mode == "smart" else "global"
        async with self._lock:
            st = self.get_state()
            prev_mode = st.routing_mode
            st.routing_mode = mode
            st.last_error = ""

            known_names = [str(m.get("name")) for m in st.nodes_meta if isinstance(m, dict) and m.get("name")]
            if mode == "smart" and auto_pick_nodes and known_names:
                # 若日区通道未选或当前选的非日本节点，自动补齐一个日本节点
                if not st.jp_selected_node or st.jp_selected_node not in known_names or classify_region(st.jp_selected_node)[0] != "JP":
                    st.jp_selected_node = self._pick_default_node_for_group(known_names, group="JP_PROXY")
                # 若主通道当前选的是日本节点且存在非日节点，自动切到非日节点防 JavDB 拦截
                if not st.selected_node or st.selected_node not in known_names or classify_region(st.selected_node)[0] == "JP":
                    non_jp_default = self._pick_default_node_for_group(known_names, group="PROXY")
                    if non_jp_default:
                        st.selected_node = non_jp_default

            self._save_state()

            if self.is_running and prev_mode != mode:
                try:
                    await self._start_core_locked()
                    main_sel, jp_sel = await self._apply_active_selections_locked(ignore_missing=True)
                    refresh_runtime_clients()
                    if mode == "smart":
                        signal.show_net_info(
                            f"🧭 已开启智能刮削分流：日区 DMM/片商 → {jp_sel} · 默认 JavDB → {main_sel}"
                        )
                    else:
                        signal.show_net_info(f"🌐 已切回单节点全局转发：{main_sel}")
                except Exception as exc:
                    st.routing_mode = prev_mode
                    st.last_error = str(exc)
                    self._save_state()
                    raise
        return await self.get_status_payload()

    async def select_node(self, node_name: str, *, group: str = "PROXY") -> dict[str, Any]:
        target_group = "JP_PROXY" if group == "JP_PROXY" else "PROXY"
        async with self._lock:
            st = self.get_state()
            if target_group == "JP_PROXY" and st.routing_mode != "smart":
                st.routing_mode = "smart"
                st.jp_selected_node = node_name
                self._save_state()
                if self.is_running:
                    await self._start_core_locked()
                    main_sel, jp_sel = await self._apply_active_selections_locked(ignore_missing=True)
                    refresh_runtime_clients()
                    signal.show_net_info(f"🧭 已自动开启智能分流并设置日区节点：{jp_sel}（主通道：{main_sel}）")
                    return await self.get_status_payload()

            if not self.is_running:
                if not self.provider_file.is_file():
                    raise ValueError("请先导入订阅链接。")
                if target_group == "JP_PROXY":
                    st.jp_selected_node = node_name
                else:
                    st.selected_node = node_name
                if self.core_installed:
                    st.enabled = True
                    st.last_error = ""
                    self._save_state()
                    try:
                        await self._start_core_locked()
                        selected = await self._apply_node_selection_locked(
                            node_name,
                            group=target_group,
                            ignore_missing=False,
                        )
                        if st.routing_mode == "smart":
                            other_group = "PROXY" if target_group == "JP_PROXY" else "JP_PROXY"
                            other_node = st.selected_node if other_group == "PROXY" else st.jp_selected_node
                            await self._apply_node_selection_locked(
                                other_node,
                                group=other_group,
                                ignore_missing=True,
                            )
                        refresh_runtime_clients()
                        label = "日区 DMM 通道" if target_group == "JP_PROXY" else "内置代理"
                        signal.show_net_info(f"🛡️ 已开启{label}并切换至节点：{selected}")
                    except Exception as exc:
                        await self._stop_core_locked()
                        st.enabled = False
                        st.last_error = str(exc)
                        self._save_state()
                        refresh_runtime_clients()
                        raise
                else:
                    self._save_state()
            else:
                selected = await self._apply_node_selection_locked(
                    node_name,
                    group=target_group,
                    ignore_missing=False,
                )
                label = "日区 DMM 通道" if target_group == "JP_PROXY" else "主通道"
                signal.show_net_info(f"⚡ 已热切换{label}节点：{selected}")
        return await self.get_status_payload()

    async def test_delay(
        self,
        *,
        node_name: str | None = None,
        test_url: str = DEFAULT_TEST_URL,
        timeout_ms: int = 5000,
    ) -> dict[str, int | None]:
        if not self.is_running:
            raise RuntimeError("请先开启内置代理后再执行节点测速。")

        results: dict[str, int | None] = {}
        if node_name:
            encoded = urllib.parse.quote(node_name, safe="")
            try:
                data = await self._controller_request(
                    "GET",
                    f"/proxies/{encoded}/delay",
                    params={"url": test_url, "timeout": timeout_ms},
                    timeout=(timeout_ms / 1000.0) + 3.0,
                )
                delay = int(data.get("delay", 0))
                results[node_name] = delay if delay > 0 else None
            except Exception:
                results[node_name] = None
            self._delays[node_name] = results[node_name]
            return results

        # 整组并发测速（mihomo 原生支持 /group/PROXY/delay，速度极快）
        node_names, _, _ = await self._fetch_live_group_info()
        try:
            data = await self._controller_request(
                "GET",
                "/group/PROXY/delay",
                params={"url": test_url, "timeout": timeout_ms},
                timeout=(timeout_ms / 1000.0) + 8.0,
            )
            for name in node_names:
                val = data.get(name)
                delay = int(val) if isinstance(val, int | float) and val > 0 else None
                results[name] = delay
                self._delays[name] = delay
            return results
        except Exception:
            # 回退并发逐个测速
            sem = asyncio.Semaphore(12)

            async def _probe(n: str) -> None:
                async with sem:
                    enc = urllib.parse.quote(n, safe="")
                    try:
                        d = await self._controller_request(
                            "GET",
                            f"/proxies/{enc}/delay",
                            params={"url": test_url, "timeout": timeout_ms},
                            timeout=(timeout_ms / 1000.0) + 2.0,
                        )
                        v = int(d.get("delay", 0))
                        results[n] = v if v > 0 else None
                    except Exception:
                        results[n] = None
                    self._delays[n] = results[n]

            await asyncio.gather(*(_probe(n) for n in node_names))
            return results

    async def select_fastest(
        self,
        *,
        region: str | None = None,
        group: str = "PROXY",
        test_url: str = DEFAULT_TEST_URL,
        timeout_ms: int = 5000,
    ) -> dict[str, Any]:
        delays = await self.test_delay(test_url=test_url, timeout_ms=timeout_ms)
        candidates: list[tuple[int, str]] = []
        for name, ms in delays.items():
            if ms is None or ms <= 0 or is_info_placeholder_node(name):
                continue
            code, _ = classify_region(name)
            if region and region != "ALL":
                if region == "NON_JP":
                    if code == "JP":
                        continue
                elif code != region:
                    continue
            candidates.append((ms, name))

        if not candidates:
            raise ValueError("未找到可用的低延迟节点，请检查网络或订阅是否有效。")

        candidates.sort(key=lambda x: x[0])
        best_ms, best_name = candidates[0]
        payload = await self.select_node(best_name, group=group)
        signal.show_net_info(f"🚀 已自动切换至最快节点：{best_name} ({best_ms}ms)")
        payload["best_node"] = best_name
        payload["best_delay_ms"] = best_ms
        return payload

    async def smart_auto_pair(
        self,
        *,
        test_url: str = DEFAULT_TEST_URL,
        timeout_ms: int = 5000,
    ) -> dict[str, Any]:
        """一键双通道测速配对：同时选出最快非日节点（主通道/JavDB）+ 最快日本节点（日区通道/DMM），并启用智能分流。"""
        delays = await self.test_delay(test_url=test_url, timeout_ms=timeout_ms)
        jp_candidates: list[tuple[int, str]] = []
        non_jp_candidates: list[tuple[int, str]] = []
        all_candidates: list[tuple[int, str]] = []

        for name, ms in delays.items():
            if ms is None or ms <= 0 or is_info_placeholder_node(name):
                continue
            all_candidates.append((ms, name))
            if classify_region(name)[0] == "JP":
                jp_candidates.append((ms, name))
            else:
                non_jp_candidates.append((ms, name))

        if not all_candidates:
            raise ValueError("测速后未发现任何可用节点，请检查网络或更新订阅。")

        all_candidates.sort(key=lambda x: x[0])
        jp_candidates.sort(key=lambda x: x[0])
        non_jp_candidates.sort(key=lambda x: x[0])

        best_main_ms, best_main = non_jp_candidates[0] if non_jp_candidates else all_candidates[0]
        best_jp_ms, best_jp = jp_candidates[0] if jp_candidates else all_candidates[0]

        async with self._lock:
            st = self.get_state()
            need_restart = st.routing_mode != "smart"
            st.routing_mode = "smart"
            st.selected_node = best_main
            st.jp_selected_node = best_jp
            self._save_state()

            if need_restart and self.is_running:
                await self._start_core_locked()
            if self.is_running:
                await self._apply_active_selections_locked(ignore_missing=True)
                refresh_runtime_clients()

        signal.show_net_info(
            f"⚡ 智能分流双通道配对完成：主通道(JavDB) → {best_main} ({best_main_ms}ms) · 日区(DMM) → {best_jp} ({best_jp_ms}ms)"
        )
        payload = await self.get_status_payload()
        payload["best_node"] = best_main
        payload["best_delay_ms"] = best_main_ms
        payload["best_jp_node"] = best_jp
        payload["best_jp_delay_ms"] = best_jp_ms
        return payload

    async def clear_subscription(self) -> dict[str, Any]:
        async with self._lock:
            await self._stop_core_locked()
            self.provider_file.unlink(missing_ok=True)
            self.runtime_config_file.unlink(missing_ok=True)
            self._delays.clear()
            self._state = VpnState()
            self._save_state()
            refresh_runtime_clients()
            signal.show_net_info("🗑️ 已清除内置代理订阅并恢复直连。")
        return await self.get_status_payload()

    def export_bundle_snapshot(self) -> dict[str, Any] | None:
        """导出内置 VPN 迁移快照（包含订阅链接、选定节点与清洗后的 provider 节点表，用于换机/备份恢复）。"""
        st = self.get_state()
        has_provider = self.provider_file.is_file()
        if not st.subscription_url and not has_provider and not st.nodes_meta:
            return None
        provider_text = ""
        if has_provider:
            try:
                provider_text = self.provider_file.read_text(encoding="utf-8")
            except Exception:
                provider_text = ""
        return {
            "enabled": st.enabled,
            "routing_mode": st.routing_mode,
            "subscription_url": st.subscription_url,
            "subscription_name": st.subscription_name,
            "selected_node": st.selected_node,
            "jp_selected_node": st.jp_selected_node,
            "format": st.format,
            "nodes_meta": st.nodes_meta,
            "userinfo": st.userinfo,
            "updated_at": st.updated_at,
            "provider_text": provider_text,
        }

    async def restore_bundle_snapshot(self, snap: dict[str, Any]) -> tuple[bool, str | None]:
        """从迁移包恢复内置 VPN 订阅与节点；若离线 provider_text 存在则直接落盘无需外网重拉。"""
        if not isinstance(snap, dict):
            return False, None

        provider_text = str(snap.get("provider_text") or "").strip()
        sub_url = str(snap.get("subscription_url") or "").strip()
        want_enabled = bool(snap.get("enabled", False))
        want_mode: RoutingMode = "smart" if str(snap.get("routing_mode") or "") == "smart" else "global"
        target_node = str(snap.get("selected_node") or "").strip()
        target_jp_node = str(snap.get("jp_selected_node") or "").strip()

        if not provider_text and not sub_url:
            return False, None

        if provider_text:
            from .subscription import parse_subscription_content

            parsed = parse_subscription_content(
                provider_text,
                fallback_name=str(snap.get("subscription_name") or "备份导入订阅"),
            )
            async with self._lock:
                await self._stop_core_locked()
                self.vpn_dir.mkdir(parents=True, exist_ok=True)
                tmp_provider = self.provider_file.with_suffix(".yaml.tmp")
                tmp_provider.write_text(parsed.provider_text, encoding="utf-8")
                os.replace(tmp_provider, self.provider_file)

                st = self.get_state()
                st.routing_mode = want_mode
                st.subscription_url = sub_url
                st.subscription_name = str(snap.get("subscription_name") or parsed.subscription_name or "备份导入订阅")
                st.format = parsed.format
                st.nodes_meta = [n.to_dict() for n in parsed.nodes]
                st.userinfo = snap.get("userinfo") if isinstance(snap.get("userinfo"), dict) else None
                st.updated_at = str(snap.get("updated_at") or datetime.now().isoformat(timespec="seconds"))
                st.last_error = ""
                all_names_list = [n.name for n in parsed.nodes]
                all_names = set(all_names_list)
                st.selected_node = (
                    target_node
                    if target_node and target_node in all_names
                    else self._pick_default_node_for_group(all_names_list, group="PROXY")
                )
                st.jp_selected_node = (
                    target_jp_node
                    if target_jp_node and target_jp_node in all_names
                    else self._pick_default_node_for_group(all_names_list, group="JP_PROXY")
                )
                self._delays.clear()

                if want_enabled and self.core_installed:
                    st.enabled = True
                    self._save_state()
                    try:
                        await self._start_core_locked()
                        await self._apply_active_selections_locked(ignore_missing=True)
                        refresh_runtime_clients()
                    except Exception as exc:
                        await self._stop_core_locked()
                        st.enabled = False
                        st.last_error = str(exc)
                        self._save_state()
                        refresh_runtime_clients()
                        return True, f"VPN 订阅已导入，但自动开启失败：{exc}"
                else:
                    st.enabled = False
                    self._save_state()
                    refresh_runtime_clients()
            return True, None

        # 仅有订阅链接时尝试在线拉取
        try:
            await self.import_subscription(sub_url, auto_enable=want_enabled, auto_select_fastest=False)
            if target_node and self.is_running:
                try:
                    await self.select_node(target_node)
                except Exception:
                    pass
            return True, None
        except Exception as exc:
            return False, f"VPN 订阅链接在线恢复失败（主配置已导入成功）：{exc}"

    async def get_status_payload(self) -> dict[str, Any]:
        st = self.get_state()
        meta_by_name = {str(m.get("name")): m for m in st.nodes_meta if isinstance(m, dict) and m.get("name")}
        nodes: list[dict[str, Any]] = []
        active_node = st.selected_node
        active_jp_node = st.jp_selected_node

        if self.is_running:
            try:
                live_names, live_now, live_map = await self._fetch_live_group_info("PROXY")
                if live_now:
                    active_node = live_now
                if st.routing_mode == "smart":
                    jp_group = live_map.get("JP_PROXY") or {}
                    jp_now = str(jp_group.get("now") or "")
                    if jp_now:
                        active_jp_node = jp_now
                for name in live_names:
                    meta = meta_by_name.get(name) or {}
                    live_item = live_map.get(name) or {}
                    protocol = str(live_item.get("type") or meta.get("protocol") or "unknown").lower()
                    region = str(meta.get("region") or "")
                    region_label = str(meta.get("region_label") or "")
                    if not region:
                        region, region_label = classify_region(name)

                    delay_ms = self._delays.get(name)
                    if delay_ms is None:
                        hist = live_item.get("history") or []
                        if hist and isinstance(hist[-1], dict):
                            d = hist[-1].get("delay")
                            if isinstance(d, int | float) and d > 0:
                                delay_ms = int(d)

                    nodes.append(
                        {
                            "name": name,
                            "protocol": protocol,
                            "region": region,
                            "region_label": region_label,
                            "is_info": bool(meta.get("is_info", is_info_placeholder_node(name))),
                            "delay_ms": delay_ms,
                            "selected": name == active_node,
                            "selected_jp": st.routing_mode == "smart" and name == active_jp_node,
                        }
                    )
            except Exception as exc:
                st.last_error = str(exc)

        if not nodes and st.nodes_meta:
            for meta in st.nodes_meta:
                name = str(meta.get("name") or "")
                if not name:
                    continue
                nodes.append(
                    {
                        "name": name,
                        "protocol": str(meta.get("protocol") or "unknown"),
                        "region": str(meta.get("region") or "OTHER"),
                        "region_label": str(meta.get("region_label") or "其他"),
                        "is_info": bool(meta.get("is_info", False)),
                        "delay_ms": self._delays.get(name),
                        "selected": name == active_node,
                        "selected_jp": st.routing_mode == "smart" and name == active_jp_node,
                    }
                )

        mgr = _get_manager()
        if st.enabled and self.is_running:
            proxy_mode = "builtin"
            effective_proxy = self.proxy_url
        elif mgr.config.use_proxy and (mgr.config.proxy or "").strip():
            proxy_mode = "manual"
            effective_proxy = mgr.config.proxy.strip()
        else:
            proxy_mode = "direct"
            effective_proxy = None

        return {
            "core_installed": self.core_installed,
            "running": self.is_running,
            "enabled": st.enabled,
            "routing_mode": st.routing_mode,
            "proxy_mode": proxy_mode,
            "effective_proxy": effective_proxy,
            "local_only": True,
            "mixed_port": self.mixed_port,
            "subscription_url": st.subscription_url,
            "subscription_name": st.subscription_name,
            "selected_node": active_node,
            "jp_selected_node": active_jp_node,
            "jp_domain_count": len(JP_ONLY_DOMAIN_SUFFIXES),
            "format": st.format,
            "node_count": len(nodes),
            "nodes": nodes,
            "userinfo": st.userinfo,
            "updated_at": st.updated_at,
            "last_error": st.last_error,
        }


vpn_manager = VpnManager()


def get_effective_proxy(config=None) -> str | None:
    """获取当前全局生效代理：内置私有 VPN 启用并运行时优先接管，否则回退配置中的手动外部代理。"""
    builtin = vpn_manager.get_effective_proxy_url()
    if builtin:
        return builtin
    cfg = config if config is not None else _get_manager().config
    if getattr(cfg, "use_proxy", False):
        raw = (getattr(cfg, "proxy", "") or "").strip()
        if raw:
            return raw
    return None


def should_bypass_proxy_for_llm(base_url: str) -> bool:
    """判断某个 LLM API Host 是否应自动绕过代理直连（局域网/本机 Ollama 与国内大模型官方域名）。"""
    import ipaddress
    from urllib.parse import urlparse

    from .config_gen import DOMESTIC_LLM_DIRECT_DOMAINS

    raw = (base_url or "").strip()
    if not raw:
        return False
    parsed = urlparse(raw if "://" in raw else f"https://{raw}")
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host:
        return False
    if host in ("localhost", "host.docker.internal") or host.endswith((".local", ".lan", ".cn")):
        return True
    try:
        ip = ipaddress.ip_address(host)
        if ip.is_loopback or ip.is_private or ip.is_link_local:
            return True
    except ValueError:
        pass
    return any(host == dom or host.endswith(f".{dom}") for dom in DOMESTIC_LLM_DIRECT_DOMAINS)


def resolve_llm_proxy(base_url: str, config=None) -> str | None:
    """为 LLM 请求解析实际代理：国内大模型与本机/局域网端点自动直连，海外端点走全局有效代理。"""
    if should_bypass_proxy_for_llm(base_url):
        return None
    return get_effective_proxy(config)
