import json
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
    summary: ConfigExportSummary


class ConfigImportRequest(BaseModel):
    content: str = Field(..., min_length=2, description="配置文件原文（支持 config.json / config.ini / 完整迁移包）")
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


@router.get("/list", operation_id="listConfigs", summary="列出所有配置文件")
async def list_configs() -> ConfigListResponse:
    """列出数据目录下所有可用的 JSON 配置文件以及当前激活项"""
    configs = sorted(p.stem for p in manager.data_folder.glob("*.json") if p.is_file() and p.stem != "webdav_profiles")
    current = Path(manager.file).stem
    if current and current not in configs:
        configs.insert(0, current)
    return ConfigListResponse(current=current, configs=configs)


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
) -> ConfigExportResponse:
    """导出标准 config.json 或包含 WebDAV 与内置 VPN 的完整迁移包。"""
    from mdcx.storage.registry import webdav_registry
    from mdcx.vpn import vpn_manager

    manager.load()
    profile_name = Path(manager.file).stem or "config"
    config_dict = manager.config.model_dump(mode="json")
    date_tag = datetime.now().strftime("%Y%m%d-%H%M")

    if mode == "config":
        content_text = json.dumps(config_dict, ensure_ascii=False, indent=2)
        return ConfigExportResponse(
            filename=f"{profile_name}-{date_tag}.json",
            content_text=content_text,
            summary=ConfigExportSummary(
                profile_name=profile_name,
                mode="config",
                webdav_count=0,
                has_vpn=False,
            ),
        )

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

    content_text = json.dumps(bundle, ensure_ascii=False, indent=2)
    return ConfigExportResponse(
        filename=f"mdcx-backup-{profile_name}-{date_tag}.json",
        content_text=content_text,
        summary=ConfigExportSummary(
            profile_name=profile_name,
            mode="bundle",
            webdav_count=len(webdav_list),
            has_vpn=vpn_snapshot is not None,
        ),
    )


@router.post("/import", operation_id="importConfig", summary="导入旧 Docker 配置或完整迁移包")
async def import_config(body: ConfigImportRequest) -> ConfigImportResponse:
    """
    自动识别并导入以下 3 种格式：
    1. 旧 Docker / 桌面版 config.json（v2 JSON 配置）
    2. 早期旧版 config.ini（v1 INI 配置，自动转换为 v2）
    3. 本应用导出的完整迁移包 mdcx-backup-*.json（可选同步恢复 WebDAV 与内置 VPN）
    """
    from mdcx.server.scheduler import scrape_scheduler
    from mdcx.storage.registry import WebDavProfile, webdav_registry
    from mdcx.vpn import vpn_manager
    from mdcx.vpn.manager import refresh_runtime_clients

    from .files import _validate_scrape_dir_relations

    cleaned_text = (body.content or "").lstrip("\ufeff").strip()
    if not cleaned_text:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="导入内容为空，请选择文件或粘贴配置文本。")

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
    elif body.filename.lower().endswith(".ini") or ("[" in cleaned_text and "=" in cleaned_text):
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
        candidate_stem = _sanitize_profile_stem(body.profile_name or body.filename)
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
