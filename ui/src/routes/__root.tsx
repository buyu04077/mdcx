import { createRootRoute, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { apiGetScrapeSnapshot } from "@/api/studioApi";
import { client } from "@/client/client.gen";
import { getWebSocketConnections } from "@/client/sdk.gen";
import { WebSocketProvider } from "@/contexts/WebSocketProvider";
import { webSocketManager, type WebSocketMessage } from "@/hooks/useWebSocket";
import { type LogEntry, useLogStore } from "@/store/logStore";
import { type ShowDataPayload, useScrapeStore } from "@/store/scrapeStore";
import Layout from "../components/Layout";

export const Route = createRootRoute({
  component: () => {
    const navigate = useNavigate();
    const location = useLocation();
    const apiKey = localStorage.getItem("apiKey");
    const [_isValidated, setIsValidated] = useState(false);
    const isAuthPage = location.pathname === "/auth";

    // 同步确保当前渲染前 client 已携带最新 apiKey
    if (!isAuthPage && apiKey) {
      client.setConfig({ baseURL: import.meta.env.PROD ? "" : import.meta.env.PUBLIC_DEV_API_URL, auth: apiKey });
    }

    useEffect(() => {
      if (isAuthPage) {
        return;
      }
      if (apiKey) {
        client.setConfig({ baseURL: import.meta.env.PROD ? "" : import.meta.env.PUBLIC_DEV_API_URL, auth: apiKey });
        getWebSocketConnections()
          .then(async () => {
            setIsValidated(true);
            // 刷新页面或新设备接入时自动回放后端快照（任务队列/进度/近期日志）
            try {
              const snap = await apiGetScrapeSnapshot();
              useScrapeStore.getState().hydrateSnapshot({
                running: snap.running,
                progress: snap.progress,
                status_text: snap.status_text,
                queue: snap.queue.map((q) => ({
                  ...q,
                  show_data: q.show_data as ShowDataPayload | null,
                })),
                failed_lines: snap.failed_lines,
              });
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
          .catch((e) => {
            console.error("Failed to fetch connections:", e);
            localStorage.removeItem("apiKey");
            navigate({ to: "/auth", replace: true });
          });
      } else {
        navigate({ to: "/auth", replace: true });
      }
    }, [apiKey, navigate, isAuthPage]);

    // WebSocket 重连成功时立即拉一次后端快照，补齐断连期间错过的进度与日志
    useEffect(() => {
      if (isAuthPage || !apiKey) return;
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
    }, [apiKey, isAuthPage]);

    if (isAuthPage) return <Outlet />;
    if (!apiKey) return null;

    return (
      <WebSocketProvider>
        <Layout>
          <Outlet />
        </Layout>
      </WebSocketProvider>
    );
  },
});
