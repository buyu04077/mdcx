import json
import os
import re
import tempfile
from datetime import datetime
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel, Field, ValidationError

from mdcx.config.manager import manager
from mdcx.config.models import Config
from mdcx.config.v1 import ConfigV1, load_v1

from .utils import check_path_access

router = APIRouter(prefix="/config", tags=["配置管理"])

_LOCAL_PATH_FIELDS = (
    "media_path",
    "media_paths",
    "success_output_folder",
    "failed_output_folder",
    "softlink_path",
    "scrape_softlink_path",
)
_MAX_IMPORT_BYTES = 2 * 1024 * 1024  # 2 MB
_PATH_LIKE_RE = re.compile(r"^(?:webdav://|/|[A-Za-z]:[\\/]).+\.(?:json|ini|txt)$", re.IGNORECASE)


class ConfigListResponse(BaseModel):
    current: str = Field(description="当前激活的配置文件名 (不含扩展名)")
    configs: list[str] = Field(description="所有可用配置文件名列表 (不含扩展名)")


class ConfigExportSummary(BaseModel):
    profile_name: str
    mode: Literal["config", "bundle"]
    webdav_count: int = 0
    has_vpn: bool = False


class ConfigExportResponse(BaseModel):
    filename: str = Field(description="建议下载文件名")
    content_text: str = Field(description="序列化后的完整 JSON 文本")
    saved_path: str = Field(default="", description="当 save_to_nas=true 时在容器内落盘的绝对路径")
    host_hint: str = Field(default="", description="飞牛文件管理中的对应提示路径")
    summary: ConfigExportSummary


class ConfigBackupItem(BaseModel):
    name: str
    path: str
    size: int
    modified_at: str
    location: Literal["backups", "data"]


class ConfigBackupsResponse(BaseModel):
    backups_dir: str
    items: list[ConfigBackupItem]


class ConfigImportRequest(BaseModel):
    content: str = Field(default="", description="配置文件原文（支持 config.json / config.ini / 完整迁移包）")
    source_path: str = Field(
        default="",
        description="可选：直接从 NAS 容器路径（/data/... 或 /media/...）或 WebDAV URI（webdav://...）读取配置",
    )
    filename: str = Field(default="", description="原文件名（选填，辅助判断格式与新方案默认名）")
    target_mode: Literal["overwrite", "new_profile"] = Field(default="overwrite", description="覆盖当前方案或另存为新方案")
    profile_name: str = Field(default="", description="另存为新方案时的名称（不含 .json）")
    keep_local_paths: bool = Field(
        default=True,
        description="保留本机当前媒体/成功/失败/软链接目录，防止旧 Docker 路径覆盖当前飞牛目录",
    )
    clear_external_proxy: bool = Field(
        default=True,
        description="清空旧配置里的外部手动代理，避免残留旧 Docker 代理地址",
    )
    import_webdav: bool = Field(default=True, description="若为完整迁移包，同时合并导入 WebDAV 存储源")
    import_vpn: bool = Field(default=True, description="若为完整迁移包，同时恢复内置 VPN 订阅")


class ConfigImportResponse(BaseModel):
    detected_format: Literal["config_json", "config_ini", "bundle"]
    active_profile: str
    kept_local_paths: bool
    cleared_external_proxy: bool
    webdav_imported: int = 0
    vpn_restored: bool = False
    warnings: list[str] = Field(default_factory=list)
    message: str


def _parse_v1_ini_content(text: str) -> tuple[Config, list[str]]:
    with tempfile.TemporaryDirectory(prefix="mdcx-ini-import-") as tmpdir:
        ini_path = Path(tmpdir) / "import.ini"
        ini_path.write_text(text, encoding="utf-8")
        raw_dict, errs = load_v1(ini_path)
    cfg_v1 = ConfigV1(**raw_dict)
    cfg_v1.init()
    return cfg_v1.to_pydantic_model(), errs


def _sanitize_profile_stem(raw_name: str) -> str:
    stem = raw_name.strip()
    for suffix in (".json", ".ini"):
        if stem.lower().endswith(suffix):
            stem = stem[: -len(suffix)]
    cleaned = re.sub(r"[^a-zA-Z0-9_\-\u4e00-\u9fff]+", "_", stem).strip("._-")
    return cleaned[:48]


def _looks_like_file_path(text: str) -> bool:
    if "\n" in text or "\r" in text:
        return False
    return bool(_PATH_LIKE_RE.match(text.strip()))


async def _read_config_from_source_path(raw_path: str) -> tuple[str, str]:
    """从容器已挂载路径（/data、/media 等安全目录）或 WebDAV URI 读取配置文件文本。"""
    from mdcx.storage import WebDavError, is_webdav_uri, parse_webdav_uri, webdav_registry

    from .files import get_allowed_media_dirs

    cleaned = raw_path.strip()
    if is_webdav_uri(cleaned):
        try:
            profile_id, remote_path = parse_webdav_uri(cleaned)
            async with webdav_registry.create_client(profile_id) as wd_client:
                raw_bytes = await wd_client.read_bytes(remote_path)
        except KeyError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
        except (ValueError, WebDavError) as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"读取 WebDAV 配置文件失败：{exc}") from exc
        if len(raw_bytes) > _MAX_IMPORT_BYTES:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="配置文件超过 2 MB 上限。")
        name = Path(remote_path).name or "config.json"
        return raw_bytes.decode("utf-8-sig", errors="replace"), name

    allowed_dirs = [d.resolve(strict=False) for d in (*get_allowed_media_dirs(), Path(manager.data_folder))]
    p = Path(cleaned)
    try:
        resolved = p.resolve(strict=False)
    except OSError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"无法解析路径：{cleaned}") from exc

    if not any(resolved.is_relative_to(root) for root in allowed_dirs):
        data_hint = "/var/apps/mdcx/shares/mdcx/data" if Path(manager.data_folder).as_posix() == "/data" else str(manager.data_folder)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"容器无法直接访问宿主机路径「{cleaned}」（Docker 容器内仅挂载了 /media 与 /data）。"
                f"请先把该文件复制到媒体目录（/media）或应用数据目录（{data_hint}），"
                "或直接在飞牛「文件管理」打开该文件复制里面的 JSON 全文粘贴导入。"
            ),
        )

    if not resolved.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"未找到配置文件：{cleaned}")

    size = resolved.stat().st_size
    if size > _MAX_IMPORT_BYTES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="配置文件超过 2 MB 上限。")

    return resolved.read_text(encoding="utf-8-sig", errors="replace"), resolved.name


@router.get("/list", operation_id="listConfigs", summary="列出所有配置文件")
async def list_configs() -> ConfigListResponse:
    """列出数据目录下所有可用的 JSON 配置文件以及当前激活项"""
    configs = sorted(p.stem for p in manager.data_folder.glob("*.json") if p.is_file() and p.stem != "webdav_profiles")
    current = Path(manager.file).stem
    if current and current not in configs:
        configs.insert(0, current)
    return ConfigListResponse(current=current, configs=configs)


@router.get("/backups", operation_id="listConfigBackups", summary="列出 NAS 数据目录与备份目录中的可导入配置文件")
async def list_config_backups() -> ConfigBackupsResponse:
    """扫描 /data/backups 与 /data 下可直接点击导入的 .json/.ini 文件，免去手机端选文件限制。"""
    data_root = Path(manager.data_folder).resolve()
    backups_dir = data_root / "backups"
    items: list[ConfigBackupItem] = []

    def _scan(folder: Path, loc: Literal["backups", "data"]) -> None:
        if not folder.is_dir():
            return
        for entry in folder.iterdir():
            if not entry.is_file():
                continue
            if entry.suffix.lower() not in (".json", ".ini"):
                continue
            if loc == "data" and entry.name in ("webdav_profiles.json",):
                continue
            try:
                st = entry.stat()
            except OSError:
                continue
            items.append(
                ConfigBackupItem(
                    name=entry.name,
                    path=entry.as_posix(),
                    size=st.st_size,
                    modified_at=datetime.fromtimestamp(st.st_mtime).isoformat(timespec="seconds"),
                    location=loc,
                )
            )

    _scan(backups_dir, "backups")
    _scan(data_root, "data")
    items.sort(key=lambda x: (0 if x.location == "backups" else 1, x.modified_at), reverse=False)
    # backups 内按修改时间倒序展示最新备份在前
    backups_part = sorted([i for i in items if i.location == "backups"], key=lambda x: x.modified_at, reverse=True)
    data_part = sorted([i for i in items if i.location == "data"], key=lambda x: x.modified_at, reverse=True)
    return ConfigBackupsResponse(
        backups_dir=backups_dir.as_posix(),
        items=(backups_part + data_part)[:40],
    )


@router.get("/", operation_id="getCurrentConfig", summary="获取当前配置")
async def get_config() -> Config:
    manager.load()
    return manager.config


@router.put("/", operation_id="updateConfig", summary="更新配置")
async def update_config(new_config: Config) -> Config:
    from mdcx.server.scheduler import scrape_scheduler
    from mdcx.vpn.manager import refresh_runtime_clients

    from .files import _validate_scrape_dir_relations

    _validate_scrape_dir_relations(
        new_config.get_media_paths(),
        new_config.success_output_folder,
    )
    proxy_raw = (new_config.proxy or "").strip()
    if proxy_raw and not any(proxy_raw.startswith(s) for s in ("http://", "https://", "socks5://", "socks5h://")):
        new_config.proxy = f"http://{proxy_raw}"
    manager.config = new_config
    refresh_runtime_clients()
    manager.save()
    scrape_scheduler.notify_config_changed()
    return manager.config


@router.get("/export", operation_id="exportConfig", summary="导出当前配置或完整迁移包")
async def export_config(
    mode: Annotated[Literal["config", "bundle"], Query(description="config=纯 config.json；bundle=完整迁移包")] = "bundle",
    include_webdav: Annotated[bool, Query(description="完整迁移包中是否包含 WebDAV 存储源")] = True,
    include_vpn: Annotated[bool, Query(description="完整迁移包中是否包含内置 VPN 订阅快照")] = True,
    save_to_nas: Annotated[bool, Query(description="是否同时保存到 NAS /data/backups/ 目录（适配手机 App）")] = False,
) -> ConfigExportResponse:
    """导出标准 config.json 或包含 WebDAV 与内置 VPN 的完整迁移包。"""
    from mdcx.storage.registry import webdav_registry
    from mdcx.vpn import vpn_manager

    manager.load()
    profile_name = Path(manager.file).stem or "config"
    config_dict = manager.config.model_dump(mode="json")
    date_tag = datetime.now().strftime("%Y%m%d-%H%M")

    if mode == "config":
        filename = f"{profile_name}-{date_tag}.json"
        content_text = json.dumps(config_dict, ensure_ascii=False, indent=2)
        summary = ConfigExportSummary(
            profile_name=profile_name,
            mode="config",
            webdav_count=0,
            has_vpn=False,
        )
    else:
        webdav_list = [p.model_dump(mode="json") for p in webdav_registry.list_profiles()] if include_webdav else []
        vpn_snapshot = vpn_manager.export_bundle_snapshot() if include_vpn else None

        bundle: dict[str, Any] = {
            "mdcx_export": True,
            "schema_version": 1,
            "exported_at": datetime.now().isoformat(timespec="seconds"),
            "profile_name": profile_name,
            "config": config_dict,
        }
        if include_webdav:
            bundle["webdav_profiles"] = webdav_list
        if include_vpn and vpn_snapshot is not None:
            bundle["vpn"] = vpn_snapshot

        filename = f"mdcx-backup-{profile_name}-{date_tag}.json"
        content_text = json.dumps(bundle, ensure_ascii=False, indent=2)
        summary = ConfigExportSummary(
            profile_name=profile_name,
            mode="bundle",
            webdav_count=len(webdav_list),
            has_vpn=vpn_snapshot is not None,
        )

    saved_path = ""
    host_hint = ""
    if save_to_nas:
        backups_dir = Path(manager.data_folder).resolve() / "backups"
        backups_dir.mkdir(parents=True, exist_ok=True)
        target = backups_dir / filename
        check_path_access(target, backups_dir)
        tmp = target.with_suffix(".json.tmp")
        tmp.write_text(content_text, encoding="utf-8")
        os.replace(tmp, target)
        saved_path = target.as_posix()
        if Path(manager.data_folder).as_posix() == "/data":
            host_hint = f"/var/apps/mdcx/shares/mdcx/data/backups/{filename}"
        else:
            host_hint = saved_path

    return ConfigExportResponse(
        filename=filename,
        content_text=content_text,
        saved_path=saved_path,
        host_hint=host_hint,
        summary=summary,
    )


@router.post("/import", operation_id="importConfig", summary="导入旧 Docker 配置或完整迁移包")
async def import_config(body: ConfigImportRequest) -> ConfigImportResponse:
    """
    自动识别并导入以下 3 种格式（支持直接传文本或传入 NAS/WebDAV 文件路径 source_path）：
    1. 旧 Docker / 桌面版 config.json（v2 JSON 配置）
    2. 早期旧版 config.ini（v1 INI 配置，自动转换为 v2）
    3. 本应用导出的完整迁移包 mdcx-backup-*.json（可选同步恢复 WebDAV 与内置 VPN）
    """
    from mdcx.server.scheduler import scrape_scheduler
    from mdcx.storage.registry import WebDavProfile, webdav_registry
    from mdcx.vpn import vpn_manager
    from mdcx.vpn.manager import refresh_runtime_clients

    from .files import _validate_scrape_dir_relations

    effective_filename = (body.filename or "").strip()
    source_path = (body.source_path or "").strip()
    raw_content = (body.content or "").lstrip("\ufeff").strip()

    # 若用户直接把路径（如 /media/config.json、webdav://... 或宿主机路径）贴进了文本输入框，自动转为路径读取或给出精准提示
    if not source_path and raw_content and _looks_like_file_path(raw_content):
        source_path = raw_content
        raw_content = ""

    if source_path:
        cleaned_text, detected_name = await _read_config_from_source_path(source_path)
        cleaned_text = cleaned_text.lstrip("\ufeff").strip()
        if not effective_filename:
            effective_filename = detected_name
    else:
        cleaned_text = raw_content

    if not cleaned_text:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="导入内容为空，请选择 NAS/本地文件或粘贴配置文本。",
        )

    detected_format: Literal["config_json", "config_ini", "bundle"]
    warnings: list[str] = []
    webdav_raw_list: list[Any] = []
    vpn_raw_snapshot: dict[str, Any] | None = None
    imported_cfg: Config

    # 1. 优先尝试 JSON 解析（区分完整迁移包 vs 标准 config.json）
    parsed_json: Any = None
    json_error: Exception | None = None
    try:
        parsed_json = json.loads(cleaned_text)
    except json.JSONDecodeError as exc:
        json_error = exc

    if isinstance(parsed_json, dict):
        if parsed_json.get("mdcx_export") is True and isinstance(parsed_json.get("config"), dict):
            detected_format = "bundle"
            raw_cfg = dict(parsed_json["config"])
            if isinstance(parsed_json.get("webdav_profiles"), list):
                webdav_raw_list = parsed_json["webdav_profiles"]
            if isinstance(parsed_json.get("vpn"), dict):
                vpn_raw_snapshot = parsed_json["vpn"]
        else:
            detected_format = "config_json"
            raw_cfg = dict(parsed_json)

        try:
            warnings.extend(Config.update(raw_cfg))
            imported_cfg = Config.model_validate(raw_cfg)
        except ValidationError as exc:
            first_err = exc.errors()[0] if exc.errors() else {}
            loc = ".".join(str(x) for x in first_err.get("loc", []))
            msg = first_err.get("msg", str(exc))
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"JSON 配置校验失败（字段 {loc or '未知'}：{msg}），请确认是有效的 MDCx 配置文件。",
            ) from exc
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"解析 JSON 配置失败：{exc}",
            ) from exc
    elif effective_filename.lower().endswith(".ini") or ("[" in cleaned_text and "=" in cleaned_text):
        detected_format = "config_ini"
        try:
            imported_cfg, ini_errs = _parse_v1_ini_content(cleaned_text)
            if ini_errs:
                warnings.extend(ini_errs[:8])
                if len(ini_errs) > 8:
                    warnings.append(f"其余 {len(ini_errs) - 8} 条旧版字段提示已省略")
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"解析旧版 config.ini 失败：{exc}",
            ) from exc
    else:
        err_hint = f"（JSON 语法错误：{json_error.msg}）" if isinstance(json_error, json.JSONDecodeError) else ""
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"无法识别的配置文件格式{err_hint}，请上传或粘贴 MDCx 的 config.json、config.ini 或本应用导出的备份 JSON。",
        )

    # 2. 应用迁移安全保护选项（保留本机目录 / 清空旧外部代理）
    manager.load()
    current_cfg = manager.config.model_copy(deep=True)
    if body.keep_local_paths:
        for field_name in _LOCAL_PATH_FIELDS:
            setattr(imported_cfg, field_name, getattr(current_cfg, field_name))

    if body.clear_external_proxy:
        imported_cfg.use_proxy = False
        imported_cfg.proxy = ""
    else:
        proxy_raw = (imported_cfg.proxy or "").strip()
        if proxy_raw and not any(proxy_raw.startswith(s) for s in ("http://", "https://", "socks5://", "socks5h://")):
            imported_cfg.proxy = f"http://{proxy_raw}"

    try:
        _validate_scrape_dir_relations(imported_cfg.get_media_paths(), imported_cfg.success_output_folder)
    except HTTPException as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail=f"{exc.detail}（建议勾选「保留本机当前媒体目录」后再导入）",
        ) from exc

    # 3. 落盘（覆盖当前方案 或 另存为新方案并切换）
    if body.target_mode == "new_profile":
        candidate_stem = _sanitize_profile_stem(body.profile_name or effective_filename)
        if not candidate_stem or candidate_stem == "webdav_profiles":
            candidate_stem = f"imported_{datetime.now().strftime('%m%d_%H%M')}"
        new_path = Path(manager.data_folder) / f"{candidate_stem}.json"
        check_path_access(new_path, manager.data_folder)
        if new_path.exists():
            candidate_stem = f"{candidate_stem}_{datetime.now().strftime('%H%M%S')}"
            new_path = Path(manager.data_folder) / f"{candidate_stem}.json"
            check_path_access(new_path, manager.data_folder)
        manager.path = str(new_path.resolve())

    manager.config = imported_cfg
    manager.save()
    refresh_runtime_clients()
    scrape_scheduler.notify_config_changed()

    active_profile = Path(manager.file).stem or "config"

    # 4. 完整迁移包附加项恢复：WebDAV 存储源与内置 VPN 订阅
    webdav_imported = 0
    if detected_format == "bundle" and body.import_webdav and webdav_raw_list:
        for raw_item in webdav_raw_list:
            if not isinstance(raw_item, dict):
                continue
            try:
                prof = WebDavProfile.model_validate(raw_item)
                existing = webdav_registry.get_profile(prof.id)
                if existing is not None:
                    webdav_registry.update_profile(
                        prof.id,
                        name=prof.name,
                        url=prof.url,
                        username=prof.username,
                        password=prof.password if prof.password else None,
                        root_path=prof.root_path,
                        verify_ssl=prof.verify_ssl,
                        timeout=prof.timeout,
                        auth_type=prof.auth_type,
                        enabled=prof.enabled,
                    )
                else:
                    webdav_registry.create_profile(
                        profile_id=prof.id,
                        name=prof.name,
                        url=prof.url,
                        username=prof.username,
                        password=prof.password,
                        root_path=prof.root_path,
                        verify_ssl=prof.verify_ssl,
                        timeout=prof.timeout,
                        auth_type=prof.auth_type,
                        enabled=prof.enabled,
                    )
                webdav_imported += 1
            except Exception as exc:
                warnings.append(f"跳过无效 WebDAV 源：{exc}")

    vpn_restored = False
    if detected_format == "bundle" and body.import_vpn and vpn_raw_snapshot:
        vpn_restored, vpn_warn = await vpn_manager.restore_bundle_snapshot(vpn_raw_snapshot)
        if vpn_warn:
            warnings.append(vpn_warn)

    format_label = {
        "bundle": "完整迁移包",
        "config_json": "config.json",
        "config_ini": "旧版 config.ini",
    }[detected_format]
    extras: list[str] = []
    if webdav_imported > 0:
        extras.append(f"合并 {webdav_imported} 个 WebDAV 源")
    if vpn_restored:
        extras.append("已恢复内置 VPN 订阅")
    extra_str = f"（{'，'.join(extras)}）" if extras else ""

    return ConfigImportResponse(
        detected_format=detected_format,
        active_profile=active_profile,
        kept_local_paths=body.keep_local_paths,
        cleared_external_proxy=body.clear_external_proxy,
        webdav_imported=webdav_imported,
        vpn_restored=vpn_restored,
        warnings=warnings,
        message=f"已成功导入{format_label}并生效至方案「{active_profile}.json」{extra_str}",
    )


@router.delete("/", operation_id="deleteConfig", summary="删除配置文件")
async def delete_config(name: Annotated[str, Query(description="待删除的配置文件名 (不含扩展名)")]):
    if f"{name}.json" == manager.file:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="无法删除当前激活的配置文件.")
    p = Path(manager.data_folder) / f"{name}.json"
    check_path_access(p, manager.data_folder)
    p.unlink(True)


@router.post("/reset", operation_id="resetConfig", summary="重置配置")
async def reset_config() -> Config:
    """将当前配置重置为默认值"""
    manager.reset()
    manager.load()
    return manager.config


@router.post("/create", operation_id="createConfig", summary="创建配置文件")
async def create_config(name: Annotated[str, Query(description="配置文件名 (不含扩展名)")]):
    """创建指定名称的配置文件"""
    clean_name = name.strip()
    if not clean_name:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="配置文件名不能为空.")
    p = Path(manager.data_folder) / f"{clean_name}.json"
    check_path_access(p, manager.data_folder)
    if p.exists():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"名称为 {clean_name} 的配置文件已存在.")
    p.write_text(Config().model_dump_json(indent=2), encoding="UTF-8")


class ConfigSwitchResponse(BaseModel):
    config: Config
    errors: list[str] = Field(description="加载配置时发生的错误信息列表")


@router.post("/switch", operation_id="switchConfig", summary="切换配置")
async def switch_config(
    name: Annotated[str, Query(description="待切换的配置文件名 (不含扩展名)")],
) -> ConfigSwitchResponse:
    """切换到现有的配置文件。"""
    new_path = Path(manager.data_folder) / f"{name}.json"
    check_path_access(new_path, manager.data_folder)
    if not new_path.exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"配置文件 {name}.json 不存在.")
    manager.path = str(new_path.resolve())
    errors = manager.load()
    return ConfigSwitchResponse(config=manager.config, errors=errors)


@router.get("/schema", response_model=dict, operation_id="getConfigSchema", summary="获取配置架构")
async def get_config_schema():
    """返回配置的JSON架构。"""
    return Config.json_schema()


@router.get("/ui_schema", response_model=dict, operation_id="getConfigUISchema", summary="获取UI架构")
async def get_ui_schema():
    """返回配置的UI架构。"""
    return Config.ui_schema()


@router.get("/default", operation_id="getDefaultConfig", summary="获取默认配置")
async def get_default_config() -> Config:
    """返回默认配置。"""
    return Config()
