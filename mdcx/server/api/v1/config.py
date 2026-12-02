from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel, Field

from mdcx.config.manager import manager
from mdcx.config.models import Config

from .utils import check_path_access

router = APIRouter(prefix="/config", tags=["配置管理"])


class ConfigListResponse(BaseModel):
    current: str = Field(description="当前激活的配置文件名 (不含扩展名)")
    configs: list[str] = Field(description="所有可用配置文件名列表 (不含扩展名)")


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
    from mdcx.config.computed import Computed
    from mdcx.server.scheduler import scrape_scheduler

    from .files import _validate_scrape_dir_relations

    _validate_scrape_dir_relations(
        new_config.get_media_paths(),
        new_config.success_output_folder,
    )
    proxy_raw = (new_config.proxy or "").strip()
    if proxy_raw and not any(proxy_raw.startswith(s) for s in ("http://", "https://", "socks5://", "socks5h://")):
        new_config.proxy = f"http://{proxy_raw}"
    manager.config = new_config
    manager.computed = Computed(new_config)
    manager.save()
    scrape_scheduler.notify_config_changed()
    return manager.config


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
