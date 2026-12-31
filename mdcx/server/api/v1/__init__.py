from fastapi import APIRouter, Security

from ...dependencies import api_key_header
from .ai_brain import router as ai_brain_router
from .collections import router as collections_router
from .config import router as config_router
from .files import router as files_router
from .history import router as history_router
from .legacy import router as legacy_router
from .network import router as network_router
from .scheduler import router as scheduler_router
from .studio import router as studio_router
from .vault import router as vault_router
from .vpn import router as vpn_router
from .webdav import router as webdav_router
from .ws import router as ws_router

api = APIRouter(prefix="/api/v1", dependencies=[Security(api_key_header)])
api.include_router(config_router)
api.include_router(ws_router)
api.include_router(files_router)
api.include_router(legacy_router)
api.include_router(network_router)
api.include_router(webdav_router)
api.include_router(scheduler_router)
api.include_router(studio_router)
api.include_router(collections_router)
api.include_router(vault_router)
api.include_router(history_router)
api.include_router(vpn_router)
api.include_router(ai_brain_router)
