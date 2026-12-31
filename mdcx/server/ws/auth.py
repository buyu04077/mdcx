import base64
from urllib.parse import parse_qs

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Receive, Scope, Send

from ..config import API_KEY_HEADER

SMUGGLE_PREFIX = "base64.ws.key."


class WebSocketProtocolBearerMiddleware:
    """
    此中间件实现了对浏览器 WebSocket 认证的支持, 使其可与 HTTP/其它 WebSocket Client 共用认证逻辑.

    支持两种传递方式：
    1. 优先从 `sec-websocket-protocol` 中解析 `base64.ws.key.<b64>`；
    2. 兼容部分反代/App WebView 剥离非标子协议头的场景：回退从 query 参数 `?api_key=...` 读取密钥。
    """

    def __init__(self, app: ASGIApp, protocol_prefix: str = SMUGGLE_PREFIX, actual_header: str = API_KEY_HEADER):
        self.app = app
        self.protocol_prefix = protocol_prefix
        self.actual_header = actual_header

    async def __call__(self, scope: Scope, receive: Receive, send: Send):
        if scope["type"] == "websocket":
            headers = MutableHeaders(scope=scope)
            extracted = False
            protocol_str = headers.get("sec-websocket-protocol", None)
            if protocol_str is not None:
                protocols = [p.strip() for p in protocol_str.split(",")]
                for proto in protocols:
                    if proto.startswith(self.protocol_prefix):
                        b64token = proto[len(self.protocol_prefix) :]
                        try:
                            token_bytes = base64.urlsafe_b64decode(b64token + "=" * (-len(b64token) % 4))
                            token = token_bytes.decode("utf-8")
                            headers[self.actual_header] = token
                            extracted = True
                        except Exception:
                            pass
                        break
            if not extracted and not headers.get(self.actual_header):
                raw_qs = (scope.get("query_string") or b"").decode("utf-8", errors="ignore")
                if raw_qs:
                    params = parse_qs(raw_qs)
                    q_key = (params.get("api_key") or [""])[0].strip()
                    if q_key:
                        headers[self.actual_header] = q_key
        await self.app(scope, receive, send)
