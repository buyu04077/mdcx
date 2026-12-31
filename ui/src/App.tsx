import "./App.css";
import CssBaseline from "@mui/material/CssBaseline";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { client } from "./client/client.gen";
import { ThemeProvider } from "./contexts/ThemeProvider";
import { ToastProvider } from "./contexts/ToastProvider";
import { webSocketManager } from "./hooks/useWebSocket";
import { routeTree } from "./routeTree.gen";
import { type LogEntry, useLogStore } from "./store/logStore";
import { type ShowDataPayload, useScrapeStore } from "./store/scrapeStore";

const router = createRouter({ routeTree });
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

// 同步预注入已保存的 API Key，避免 F5 刷新首屏请求早于 useEffect 触发 401 误清空登录态
const savedApiKey = typeof window !== "undefined" ? localStorage.getItem("apiKey") : null;
client.setConfig({
  baseURL: import.meta.env.PROD ? "" : import.meta.env.PUBLIC_DEV_API_URL,
  auth: savedApiKey || undefined,
});

// Add interceptor to handle invalid API Key
client.instance.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      localStorage.removeItem("apiKey");
      client.setConfig({
        baseURL: import.meta.env.PROD ? "" : import.meta.env.PUBLIC_DEV_API_URL,
        auth: undefined,
      });
      if (window.location.pathname !== "/auth") {
        router.navigate({ to: "/auth" });
      }
    }
    return Promise.reject(error);
  },
);

// 注册全局 WebSocket 消息处理器
webSocketManager.addHandler<LogEntry>("qt_signal", (payload, msg) => {
  if (!payload || typeof payload !== "object") return;
  const logStore = useLogStore.getState();
  const store = useScrapeStore.getState();

  // 仅真正日志通道进入实时日志终端；状态栏信号单独更新状态条，彻底避免刷屏
  if (payload.name === "log_text" || payload.name === "detail_log" || payload.name === "net_info") {
    logStore.addLog(msg);
  }

  switch (payload.name) {
    case "file_path": {
      if (typeof payload.data === "string") {
        logStore.setLiveStatus({ liveFilePath: payload.data.trim() });
      }
      break;
    }
    case "label_result": {
      if (typeof payload.data === "string") {
        logStore.setLiveStatus({ liveResultText: payload.data.trim() });
      }
      break;
    }
    case "show_list_name": {
      const d = payload.data as { status?: "succ" | "fail"; show_data?: ShowDataPayload | null; real_number?: string };
      if (d?.status) {
        store.upsertFromSignal(d.status, d.show_data ?? null, d.real_number ?? "");
      }
      break;
    }
    case "set_main_info": {
      const d = payload.data as { show_data?: ShowDataPayload | null };
      if (d?.show_data) {
        store.updateActiveFromMainInfo(d.show_data);
      }
      break;
    }
    case "net_info": {
      if (typeof payload.data === "string" && payload.data.trim()) {
        store.addNetLog(payload.data);
      }
      break;
    }
    case "scrape_state": {
      const d = payload.data as { running?: boolean };
      if (typeof d?.running === "boolean") {
        store.setRunning(d.running);
      }
      break;
    }
    case "scrape_info": {
      if (typeof payload.data === "string" && payload.data.trim()) {
        store.setStatusText(payload.data.trim());
      }
      break;
    }
    case "logs_failed_settext": {
      if (typeof payload.data === "string") {
        store.setFailedLines(payload.data);
      }
      break;
    }
    case "logs_failed_show": {
      if (typeof payload.data === "string") {
        store.appendFailedLine(payload.data);
      }
      break;
    }
    default:
      break;
  }
});

webSocketManager.addHandler<{ progress?: number; percentage?: number; description?: string }>("progress", (payload) => {
  if (!payload) return;
  const pct = typeof payload.percentage === "number" ? payload.percentage : (payload.progress ?? 0);
  useScrapeStore.getState().setProgress(pct, payload.description);
});

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

const App = () => {
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <CssBaseline />
          <RouterProvider router={router} />
        </ToastProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
};

export default App;
