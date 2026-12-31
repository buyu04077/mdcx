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
const MAX_LOGS = 600;
const FLUSH_INTERVAL_MS = 120;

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

// 批量缓冲队列：将刮削期间高频逐条 WS 日志合并为每 120ms 一次状态更新，大幅降低手机端重渲染卡顿
let pendingLogs: WebSocketMessage<LogEntry>[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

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
      pendingLogs.push(log);
      if (flushTimer !== null) return;
      flushTimer = setTimeout(() => {
        flushTimer = null;
        if (pendingLogs.length === 0) return;
        const batch = pendingLogs;
        pendingLogs = [];
        set((state) => {
          const merged = state.logs.concat(batch);
          return { logs: merged.length > MAX_LOGS ? merged.slice(-MAX_LOGS) : merged };
        });
      }, FLUSH_INTERVAL_MS);
    },

    hydrateLogs: (incoming) =>
      set((state) => {
        if (state.logs.length > 0 || incoming.length === 0) return state;
        const cleaned = incoming.filter(isValidLogMessage);
        return { logs: cleaned.slice(-MAX_LOGS) };
      }),

    setLiveStatus: (patch) =>
      set((state) => {
        const nextFile = patch.liveFilePath !== undefined ? patch.liveFilePath : state.liveFilePath;
        const nextResult = patch.liveResultText !== undefined ? patch.liveResultText : state.liveResultText;
        if (nextFile === state.liveFilePath && nextResult === state.liveResultText) return state;
        return { liveFilePath: nextFile, liveResultText: nextResult };
      }),

    clearLogs: () => {
      pendingLogs = [];
      if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      set({ logs: [] });
    },
  })),
);
