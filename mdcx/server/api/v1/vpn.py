from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field

from mdcx.vpn import vpn_manager

router = APIRouter(prefix="/vpn", tags=["内置代理"])


class VpnImportRequest(BaseModel):
    source: str = Field(..., min_length=4, description="一键订阅导入链接（HTTP/HTTPS）或节点文本/Base64/YAML")
    auto_enable: bool = Field(default=True, description="导入后自动开启内置代理")
    auto_select_fastest: bool = Field(default=False, description="导入后自动测速并切至最快节点")


class VpnToggleRequest(BaseModel):
    enabled: bool = Field(..., description="是否开启内置代理")


class VpnSelectNodeRequest(BaseModel):
    node: str = Field(..., min_length=1, description="目标节点名称")


class VpnTestDelayRequest(BaseModel):
    node: str | None = Field(default=None, description="指定测速单个节点；留空则并发测速全部节点")
    test_url: str = Field(default="https://www.gstatic.com/generate_204", description="测速目标 URL")
    timeout_ms: int = Field(default=5000, ge=1000, le=15000, description="单节点超时时间（毫秒）")


class VpnSelectFastestRequest(BaseModel):
    region: str | None = Field(default=None, description="可选地区过滤：ALL / JP / NON_JP / HK / TW / SG / US 等")
    test_url: str = Field(default="https://www.gstatic.com/generate_204")
    timeout_ms: int = Field(default=5000, ge=1000, le=15000)


@router.get("/status", summary="获取内置代理状态与节点列表", operation_id="getVpnStatus")
async def get_vpn_status() -> dict[str, Any]:
    return await vpn_manager.get_status_payload()


@router.post("/import", summary="一键导入订阅链接并解析节点", operation_id="importVpnSubscription")
async def import_vpn_subscription(body: VpnImportRequest) -> dict[str, Any]:
    try:
        return await vpn_manager.import_subscription(
            body.source,
            auto_enable=body.auto_enable,
            auto_select_fastest=body.auto_select_fastest,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc))


@router.post("/refresh", summary="更新已保存的订阅链接", operation_id="refreshVpnSubscription")
async def refresh_vpn_subscription() -> dict[str, Any]:
    try:
        return await vpn_manager.refresh_subscription()
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc))


@router.post("/toggle", summary="开启或关闭内置代理", operation_id="toggleVpn")
async def toggle_vpn(body: VpnToggleRequest) -> dict[str, Any]:
    try:
        return await vpn_manager.set_enabled(body.enabled)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc))


@router.post("/select", summary="热切换代理节点", operation_id="selectVpnNode")
async def select_vpn_node(body: VpnSelectNodeRequest) -> dict[str, Any]:
    try:
        return await vpn_manager.select_node(body.node)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc))


@router.post("/test", summary="节点延迟测速（单点或全量并发）", operation_id="testVpnDelay")
async def test_vpn_delay(body: VpnTestDelayRequest | None = None) -> dict[str, Any]:
    payload = body or VpnTestDelayRequest()
    try:
        delays = await vpn_manager.test_delay(
            node_name=payload.node,
            test_url=payload.test_url,
            timeout_ms=payload.timeout_ms,
        )
        return {"delays": delays, "tested": len(delays)}
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc))


@router.post("/select-fastest", summary="自动测速并切换到最快节点", operation_id="selectFastestVpnNode")
async def select_fastest_vpn_node(body: VpnSelectFastestRequest | None = None) -> dict[str, Any]:
    payload = body or VpnSelectFastestRequest()
    try:
        return await vpn_manager.select_fastest(
            region=payload.region,
            test_url=payload.test_url,
            timeout_ms=payload.timeout_ms,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc))


@router.delete("/subscription", summary="清空订阅并关闭内置代理", operation_id="clearVpnSubscription")
async def clear_vpn_subscription() -> dict[str, Any]:
    return await vpn_manager.clear_subscription()
