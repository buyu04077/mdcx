from functools import cached_property
from pathlib import Path

from pydantic import Field, ValidationError, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from .var import is_server


class Config(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="MDCX_",
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    host: str = Field(default="localhost")
    port: int = Field(default=8000)
    data_dir: str | None = Field(default=None, description="容器/单目录持久化根目录（MDCX_DATA_DIR）")

    api_key: str = Field(default="")
    safe_dirs: str | None = Field(default=None, description="逗号分隔的路径列表, 指定哪些目录可以被访问.")
    cors_origins: str = Field(
        default="http://localhost:3010,http://127.0.0.1:3010,http://localhost:8000,http://127.0.0.1:8000",
        description="逗号分隔的允许跨域来源列表；如需放开全部可设为 '*'",
    )

    dev: bool = Field(default=False)

    @field_validator("dev", mode="before")
    @classmethod
    def validate_dev(cls, v):
        """将环境变量转换为布尔值"""
        if isinstance(v, str):
            return v.lower() in ("true", "1", "yes", "on")
        return bool(v) if v is not None else False

    @model_validator(mode="after")
    def validate_config(self):
        """验证整体配置（生产环境允许 MDCX_API_KEY 留空以关闭访问密钥，适合内网免密使用）"""
        raw_key = (self.api_key or "").strip()
        explicit_disabled = raw_key.lower() in ("none", "off", "false", "disabled")
        if explicit_disabled:
            self.api_key = ""
        else:
            self.api_key = raw_key

        # 开发模式下设置默认值（除非显式禁用密钥，否则保留 test 以兼容鉴权单测）
        if self.dev or not is_server:
            if self.host not in ("localhost", "127.0.0.1") and not self.host.startswith("192.168"):
                raise ValueError(
                    f"不允许在开发模式下监听非本地地址 {self.host}:{self.port}"
                    # todo 考虑任何情况下都不允许监听非本地地址, 必须使用 reverse proxy
                )
            if not self.api_key and not explicit_disabled:
                self.api_key = "test"
            if not self.safe_dirs:
                self.safe_dirs = "~"

        # 验证必需配置
        if not self.safe_dirs:
            raise ValueError("必须设置环境变量 MDCX_SAFE_DIRS")
        return self

    @cached_property
    def safe_dirs_list(self) -> list[Path]:
        """获取解析后的安全目录列表（自动去重并容忍单个离线外接盘路径，避免整体启动崩溃）"""
        if not self.safe_dirs:
            raise ValueError("必须设置环境变量 MDCX_SAFE_DIRS")
        raw_parts = [p.strip() for p in self.safe_dirs.split(",") if p.strip()]
        if not raw_parts:
            raise ValueError("环境变量 MDCX_SAFE_DIRS 必须包含至少一个路径")
        valid_dirs: list[Path] = []
        seen: set[Path] = set()
        invalid_dirs: list[str] = []
        for raw in raw_parts:
            p = Path(raw).expanduser().resolve()
            if p.is_dir():
                if p not in seen:
                    seen.add(p)
                    valid_dirs.append(p)
            else:
                invalid_dirs.append(str(p))
        if not valid_dirs:
            raise ValueError(f"以下路径不是有效的目录: {', '.join(invalid_dirs)}")
        return valid_dirs


try:
    settings = Config()
    HOST = settings.host
    PORT = settings.port
    IS_DEV = settings.dev
    API_KEY_HEADER = "X-API-KEY"
    API_KEY = settings.api_key
    AUTH_REQUIRED = bool(API_KEY)
    SAFE_DIRS = settings.safe_dirs_list
    CORS_ORIGINS = [o.strip() for o in settings.cors_origins.split(",") if o.strip()] or ["*"]
    WS_PROTOCOL = "v1.mdcx"
except ValidationError as e:
    print(f"服务器配置验证失败: {e}")
    exit(1)
