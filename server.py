import asyncio
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles


def init():
    # 设置为服务器模式
    from mdcx.server import var

    var.is_server = True

    # 使用 ServerSignals 替代默认信号并挂接 SQLite 历史持久化钩子
    from mdcx.server.signals import signal
    from mdcx.signals import set_signal
    from mdcx.storage.history_db import history_db

    set_signal(signal)
    if not signal._on_run_start:
        signal.register_history_hooks(
            on_start=lambda trigger: history_db.start_run(trigger_mode=trigger),
            on_item=lambda st, data, num: history_db.record_item(st, data, num),
            on_end=lambda stopped: history_db.finish_run(stopped=stopped),
        )


@asynccontextmanager
async def lifespan(_app: FastAPI):
    from mdcx.server.scheduler import scrape_scheduler
    from mdcx.server.signals import signal
    from mdcx.vpn import vpn_manager

    signal.set_event_loop(asyncio.get_running_loop())
    await vpn_manager.startup()
    scrape_scheduler.start()
    try:
        yield
    finally:
        await scrape_scheduler.stop()
        await vpn_manager.shutdown()


def create_app() -> FastAPI:
    init()

    from mdcx.server.api.v1 import api
    from mdcx.server.auth_policy import evaluate_request_auth, get_auth_policy
    from mdcx.server.config import CORS_ORIGINS
    from mdcx.server.ws.auth import WebSocketProtocolBearerMiddleware

    app = FastAPI(title="MDCx API", version="2.0.0", lifespan=lifespan)
    allow_all = "*" in CORS_ORIGINS
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"] if allow_all else CORS_ORIGINS,
        allow_credentials=not allow_all,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.add_middleware(WebSocketProtocolBearerMiddleware)

    app.include_router(api)

    @app.get("/health", include_in_schema=False)
    async def healthcheck(request: Request):
        """无鉴权轻量健康检查端点（供 Docker HEALTHCHECK / 反代探活及前端探测当前通道鉴权状态使用）"""
        pol = get_auth_policy()
        exempt, channel = evaluate_request_auth(request, policy=pol)
        return {
            "status": "ok",
            "version": "2.13.0",
            "auth_mode": pol.mode,
            "auth_required": not exempt,
            "channel": channel,
        }

    ui_dist = Path("ui/dist").resolve()
    if ui_dist.is_dir():
        static_dir = ui_dist / "static"
        if static_dir.is_dir():
            app.mount("/static", StaticFiles(directory=str(static_dir)), name="ui-static")

        @app.get("/{full_path:path}", include_in_schema=False)
        async def spa_fallback(full_path: str):
            """SPA History 回退：支持在 8000 端口直接刷新 /files、/settings 等任意前端子路由"""
            if full_path == "api" or full_path.startswith("api/"):
                raise HTTPException(status_code=404, detail="Not Found")
            if full_path:
                candidate = (ui_dist / full_path).resolve()
                if candidate.is_relative_to(ui_dist) and candidate.is_file():
                    return FileResponse(candidate)
            index_file = ui_dist / "index.html"
            if index_file.is_file():
                return FileResponse(index_file)
            raise HTTPException(status_code=404, detail="WebUI build artifacts not found in ui/dist")

    return app


app = create_app()


if __name__ == "__main__":
    import uvicorn

    from mdcx.server.config import HOST, PORT

    uvicorn.run("server:app", host=HOST, port=PORT, reload=False)
