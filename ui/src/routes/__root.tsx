import { Box, CircularProgress } from "@mui/material";
import { createRootRoute, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { AxiosError } from "axios";
import { useEffect, useState } from "react";
import { apiGetScrapeSnapshot } from "@/api/studioApi";
import { client } from "@/client/client.gen";
import { getWebSocketConnections } from "@/client/sdk.gen";
import { WebSocketProvider } from "@/contexts/WebSocketProvider";
import { type WebSocketMessage, webSocketManager } from "@/hooks/useWebSocket";
import { type LogEntry, useLogStore } from "@/store/logStore";
import { type ShowDataPayload, useScrapeStore } from "@/store/scrapeStore";
import Layout from "../components/Layout";

export const Route = createRootRoute({
  component: () => {
    const navigate = useNavigate();
    const location = useLocation();
    const apiKey = (localStorage.getItem("apiKey") || "").trim();
    const isAuthPage = location.pathname === "/auth";
    const [authReady, setAuthReady] = useState<boolean>(Boolean(apiKey));

    // 同步确保当前渲染前 client 配置一致（有密钥携带，免密模式不传 auth）
    if (!isAuthPage) {
      client.setConfig({
        baseURL: import.meta.env.PROD ? "" : import.meta.env.PUBLIC_DEV_API_URL,
        auth: apiKey || undefined,
      });
    }

    useEffect(() => {
      if (isAuthPage) {
        return;
      }
      client.setConfig({
        baseURL: import.meta.env.PROD ? "" : import.meta.env.PUBLIC_DEV_API_URL,
        auth: apiKey || undefined,
      });

      getWebSocketConnections({ throwOnError: true })
        .then(async () => {
          setAuthReady(true);
          // 刷新页面或新设备接入时自动回放后端快照（任务队列/进度/近期日志）
          try {
            const snap = await apiGetScrapeSnapshot();
            useScrapeStore.getState().hydrateSnapshot(
              {
                running: snap.running,
                progress: snap.progress,
                status_text: snap.status_text,
                queue: snap.queue.map((q) => ({
                  ...q,
                  show_data: q.show_data as ShowDataPayload | null,
                })),
                failed_lines: snap.failed_lines,
              },
              { force: true },
            );
            if (snap.logs?.length) {
              useLogStore.getState().hydrateLogs(snap.logs as unknown as WebSocketMessage<LogEntry>[]);
            }
            useLogStore.getState().setLiveStatus({
              liveFilePath: snap.current_file_path ?? "",
              liveResultText: snap.result_text ?? "",
            });
          } catch {
            // 快照回放失败不阻塞页面主流程
          }
        })
        .catch((e: unknown) => {
          const status = e instanceof AxiosError ? e.response?.status : undefined;
          if (status === 401) {
            localStorage.removeItem("apiKey");
            setAuthReady(false);
            navigate({ to: "/auth", replace: true });
          } else {
            // 服务端短暂重启等非 401 错误时仍允许渲染工作台，避免免密模式下被误踢去输密钥
            setAuthReady(true);
          }
        });
    }, [apiKey, navigate, isAuthPage]);

    // WebSocket 重连成功时立即拉一次后端快照，补齐断连期间错过的进度与日志
    useEffect(() => {
      if (isAuthPage || !authReady) return;
      return webSocketManager.addOpenListener(() => {
        apiGetScrapeSnapshot()
          .then((snap) => {
            useScrapeStore.getState().hydrateSnapshot(
              {
                running: snap.running,
                progress: snap.progress,
                status_text: snap.status_text,
                queue: (snap.queue || []).map((q) => ({
                  ...q,
                  show_data: q.show_data as ShowDataPayload | null,
                })),
                failed_lines: snap.failed_lines || [],
              },
              { force: true },
            );
            if (snap.logs?.length) {
              useLogStore.getState().hydrateLogs(snap.logs as unknown as WebSocketMessage<LogEntry>[]);
            }
            useLogStore.getState().setLiveStatus({
              liveFilePath: snap.current_file_path ?? "",
              liveResultText: snap.result_text ?? "",
            });
          })
          .catch(() => {});
      });
    }, [authReady, isAuthPage]);

    if (isAuthPage) return <Outlet />;
    if (!authReady) {
      return (
        <Box sx={{ minHeight: "100dvh", display: "flex", alignItems: "center", justifyContent: "center" }}>
          <CircularProgress size={24} />
        </Box>
      );
    }

    return (
      <WebSocketProvider>
        <Layout>
          <Outlet />
        </Layout>
      </WebSocketProvider>
    );
  },
});
