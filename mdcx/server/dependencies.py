from fastapi import HTTPException, status
from fastapi.openapi.models import APIKey, APIKeyIn
from fastapi.requests import HTTPConnection
from fastapi.security.api_key import APIKeyBase

from .auth_policy import evaluate_request_auth, get_auth_policy
from .config import API_KEY_HEADER


class APIKeyHeader(APIKeyBase):
    """
    同时支持 HTTP 和 WebSocket 的智能内外网 API Key 认证：
    - lan_bypass 模式：家庭局域网直连与飞牛官方入口免密钥，外网直连/反代域名强制校验密钥；
    - always 模式：内外网全量强制校验密钥；
    - none 模式：完全免密。
    """

    def __init__(self, *, name: str, scheme_name: str | None = None, description: str | None = None):
        self.model: APIKey = APIKey(**{"in": APIKeyIn.header}, name=name, description=description)  # type: ignore[arg-type]
        self.scheme_name = scheme_name or self.__class__.__name__

    async def __call__(self, request: HTTPConnection) -> str | None:
        policy = get_auth_policy()
        exempt, _reason = evaluate_request_auth(request, policy=policy)
        if exempt:
            return ""
        api_key = (request.headers.get(self.model.name) or "").strip()
        if api_key and api_key == policy.api_key:
            return api_key
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid API Key")


api_key_header = APIKeyHeader(name=API_KEY_HEADER)
