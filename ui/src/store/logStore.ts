import { create } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";
import type { WebSocketMessage } from "@/hooks/useWebSocket";

// 日志条目接口, 对应服务器上 qt signal message
export interface LogEntry {
  name: string;
  data: string | object | null;
}

const LOG_CHANNELS = new Set(["log_text", "detail_log", "net_info"]);
const NOISE_ONLY_RE = /^[\s=\-_*👇👆]+$/u;

function isValidLogMessage(msg: WebSocketMessage<LogEntry>): boolean {
  const name = msg.data?.name || "";
  if (!LOG_CHANNELS.has(name)) return false;
  const body = msg.data?.data;
  if (typeof body === "string") {
    const trimmed = body.trim();
    if (!trimmed || NOISE_ONLY_RE.test(trimmed)) return false;
  }
  return body !== null && body !== undefined;
}

interface LogStore {
  logs: WebSocketMessage<LogEntry>[];
  liveFilePath: string;
  liveResultText: string;

  // Actions
  addLog: (log: WebSocketMessage<LogEntry>) => void;
  hydrateLogs: (logs: WebSocketMessage<LogEntry>[]) => void;
  setLiveStatus: (patch: { liveFilePath?: string; liveResultText?: string }) => void;
  clearLogs: () => void;
}

export const useLogStore = create<LogStore>()(
  subscribeWithSelector((set) => ({
    logs: [],
    liveFilePath: "",
    liveResultText: "",

    addLog: (log) => {
      if (!isValidLogMessage(log)) return;
      set((state) => {
        const newLogs = [...state.logs, log];
        if (newLogs.length > 1000) {
          return { logs: newLogs.slice(-1000) };
        }
        return { logs: newLogs };
      });
    },

    hydrateLogs: (incoming) =>
      set((state) => {
        if (state.logs.length > 0 || incoming.length === 0) return state;
        const cleaned = incoming.filter(isValidLogMessage);
        return { logs: cleaned.slice(-1000) };
      }),

    setLiveStatus: (patch) =>
      set((state) => ({
        liveFilePath: patch.liveFilePath !== undefined ? patch.liveFilePath : state.liveFilePath,
        liveResultText: patch.liveResultText !== undefined ? patch.liveResultText : state.liveResultText,
      })),

    clearLogs: () => set({ logs: [] }),
  })),
);
