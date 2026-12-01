import asyncio
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles


def init():
    # 设置为服务器模式
    from mdcx.server import var

    var.is_server = True

    # 使用 ServerSignals 替代默认信号
    from mdcx.server.signals import signal
    from mdcx.signals import set_signal

    set_signal(signal)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    from mdcx.server.signals import signal

    signal.set_event_loop(asyncio.get_running_loop())
    yield


def create_app() -> FastAPI:
    init()

    from mdcx.server.api.v1 import api
    from mdcx.server.ws.auth import WebSocketProtocolBearerMiddleware

    app = FastAPI(title="MDCx API", version="2.0.0", lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.add_middleware(WebSocketProtocolBearerMiddleware)

    app.include_router(api)
    app.mount("/", StaticFiles(directory="ui/dist", html=True), name="ui")

    return app


app = create_app()


if __name__ == "__main__":
    import uvicorn

    from mdcx.server.config import HOST, PORT

    uvicorn.run("server:app", host=HOST, port=PORT, reload=False)
