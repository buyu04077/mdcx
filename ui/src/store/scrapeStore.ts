import { create } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";

export type QueueItemStatus = "done" | "failed" | "running";

export interface ShowDataPayload {
  show_name?: string;
  file_info?: {
    number?: string;
    file_name?: string;
    file_path?: string;
    file_show_path?: string;
    folder_path?: string;
    definition?: string;
    codec?: string;
    has_sub?: boolean;
    mosaic?: string;
    website_name?: string;
  };
  data?: {
    number?: string;
    title?: string;
    originaltitle?: string;
    actor?: string;
    release?: string;
    runtime?: string;
    studio?: string;
    series?: string;
    tag?: string;
    website?: string;
    poster?: string;
    thumb?: string;
    outline?: string;
  };
  other?: {
    poster_path?: string | null;
    thumb_path?: string | null;
    fanart_path?: string | null;
    poster_size?: [number, number];
    thumb_size?: [number, number];
  };
}

export interface ScrapeQueueItem {
  id: string;
  code: string;
  title: string;
  originalTitle: string;
  actor: string;
  release: string;
  runtime: string;
  studio: string;
  series: string;
  definition: string;
  website: string;
  status: QueueItemStatus;
  tags: string[];
  filePath: string;
  outputPath: string;
  posterPath: string;
  thumbPath: string;
  posterUrl: string;
  thumbUrl: string;
  posterSize: string;
  outline: string;
  timestamp: string;
}

export interface NetworkLogEntry {
  id: string;
  timestamp: string;
  text: string;
}

interface ScrapeStore {
  items: ScrapeQueueItem[];
  progress: number;
  isRunning: boolean;
  statusText: string;
  netLogs: NetworkLogEntry[];
  failedLines: string[];
  privacyNonce: number;
  startedAt: number;

  upsertFromSignal: (status: "succ" | "fail", showData: ShowDataPayload | null, realNumber: string) => void;
  updateActiveFromMainInfo: (showData: ShowDataPayload | null) => void;
  setProgress: (percentage: number, description?: string) => void;
  setRunning: (running: boolean) => void;
  beginScrapeRun: () => void;
  setStatusText: (text: string) => void;
  addNetLog: (text: string) => void;
  clearNetLogs: () => void;
  setFailedLines: (text: string) => void;
  appendFailedLine: (text: string) => void;
  hydrateSnapshot: (
    snap: {
      running: boolean;
      progress: number;
      status_text: string;
      queue: { status: "succ" | "fail"; show_data: ShowDataPayload | null; real_number: string; timestamp?: string }[];
      failed_lines: string[];
    },
    options?: { force?: boolean },
  ) => void;
  loadHistoryItems: (items: ScrapeQueueItem[]) => void;
  clearQueue: () => void;
  triggerGlobalHidePreview: () => void;
}

const formatNow = () =>
  new Date().toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });

function toQueueItem(
  status: QueueItemStatus,
  showData: ShowDataPayload | null,
  fallbackCode = "",
): ScrapeQueueItem | null {
  if (!showData && !fallbackCode) return null;
  const fi = showData?.file_info;
  const d = showData?.data;
  const o = showData?.other;

  const code = (fallbackCode || d?.number || fi?.number || showData?.show_name || "UNKNOWN").trim();
  const rawTags: string[] = [];
  if (fi?.definition) rawTags.push(fi.definition);
  if (fi?.has_sub) rawTags.push("中文字幕");
  if (fi?.mosaic) rawTags.push(fi.mosaic);
  if (d?.tag) {
    d.tag
      .split(/[,，/]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 6)
      .forEach((t) => {
        if (!rawTags.includes(t)) rawTags.push(t);
      });
  }

  const pSize = o?.poster_size && o.poster_size[0] > 0 ? `${o.poster_size[0]}×${o.poster_size[1]}` : "";

  return {
    id: `${code}-${fi?.file_path || Date.now()}`,
    code,
    title: d?.title || showData?.show_name || fi?.file_name || code,
    originalTitle: d?.originaltitle || "",
    actor: d?.actor || "—",
    release: d?.release || "—",
    runtime: d?.runtime ? `${d.runtime} min` : "—",
    studio: d?.studio || "—",
    series: d?.series || "—",
    definition: fi?.definition || "—",
    website: d?.website || fi?.website_name || "—",
    status,
    tags: rawTags,
    filePath: String(fi?.file_path || fi?.file_show_path || "—"),
    outputPath: String(fi?.folder_path || "—"),
    posterPath: o?.poster_path ? String(o.poster_path) : "",
    thumbPath: o?.thumb_path ? String(o.thumb_path) : "",
    posterUrl: d?.poster || "",
    thumbUrl: d?.thumb || "",
    posterSize: pSize,
    outline: d?.outline || "",
    timestamp: formatNow(),
  };
}

export const useScrapeStore = create<ScrapeStore>()(
  subscribeWithSelector((set) => ({
    items: [],
    progress: 0,
    isRunning: false,
    statusText: "就绪",
    netLogs: [],
    failedLines: [],
    privacyNonce: 0,
    startedAt: 0,

    upsertFromSignal: (status, showData, realNumber) =>
      set((state) => {
        const nextItem = toQueueItem(status === "succ" ? "done" : "failed", showData, realNumber);
        if (!nextItem) return state;
        const existingIndex = state.items.findIndex((i) => i.code === nextItem.code);
        if (existingIndex >= 0) {
          const updated = [...state.items];
          updated[existingIndex] = { ...updated[existingIndex], ...nextItem };
          return { items: updated };
        }
        return { items: [nextItem, ...state.items].slice(0, 500) };
      }),

    updateActiveFromMainInfo: (showData) =>
      set((state) => {
        const nextItem = toQueueItem("running", showData);
        if (!nextItem || nextItem.code === "UNKNOWN") return state;
        const existingIndex = state.items.findIndex((i) => i.code === nextItem.code);
        if (existingIndex >= 0) {
          const prev = state.items[existingIndex];
          // Don't downgrade already finalized item back to running
          const status = prev.status === "done" || prev.status === "failed" ? prev.status : "running";
          const updated = [...state.items];
          updated[existingIndex] = { ...prev, ...nextItem, status };
          return { items: updated, isRunning: true };
        }
        return { items: [nextItem, ...state.items].slice(0, 500), isRunning: true };
      }),

    setProgress: (percentage, description) =>
      set((state) => {
        const pct = Math.max(0, Math.min(100, Math.round(percentage)));
        const validDesc = description && description !== "Processing..." ? description : undefined;
        // 绝不把启动瞬间的 0% 误判为 isRunning=false；运行态仅由 scrape_state / snapshot 权威更新
        return {
          progress: pct,
          isRunning: state.isRunning || (pct > 0 && pct < 100),
          ...(validDesc ? { statusText: validDesc } : {}),
        };
      }),

    setRunning: (running) =>
      set((state) => ({
        isRunning: running,
        startedAt: running ? state.startedAt || Date.now() : 0,
      })),

    beginScrapeRun: () =>
      set({
        isRunning: true,
        progress: 0,
        statusText: "正在扫描待刮削目录...",
        items: [],
        failedLines: [],
        startedAt: Date.now(),
      }),

    setStatusText: (text) => set({ statusText: text }),

    addNetLog: (text) =>
      set((state) => ({
        netLogs: [...state.netLogs, { id: `${Date.now()}-${Math.random()}`, timestamp: formatNow(), text }].slice(-200),
      })),

    clearNetLogs: () => set({ netLogs: [] }),

    setFailedLines: (text) =>
      set({
        failedLines: text
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean),
      }),

    appendFailedLine: (text) =>
      set((state) => ({
        failedLines: [...state.failedLines, text.trim()].filter(Boolean),
      })),

    hydrateSnapshot: (snap, options) =>
      set((state) => {
        const force = Boolean(options?.force);
        const hydratedItems: ScrapeQueueItem[] = [];
        for (const ev of snap.queue || []) {
          const item = toQueueItem(ev.status === "succ" ? "done" : "failed", ev.show_data, ev.real_number);
          if (item) {
            if (ev.timestamp) item.timestamp = ev.timestamp;
            hydratedItems.push(item);
          }
        }
        // 启动宽限期（2.5 秒内）：防止点击启动后立即拉取快照读到后端尚未置 True 的旧 running=false
        const inStartupGrace = !snap.running && state.isRunning && state.startedAt > 0 && Date.now() - state.startedAt < 2500;
        const nextRunning = inStartupGrace ? true : snap.running;

        let nextItems = state.items;
        if (force || state.items.length === 0) {
          if (hydratedItems.length > 0) {
            if (nextRunning) {
              const doneCodes = new Set(hydratedItems.map((i) => i.code));
              const activePending = state.items.filter((i) => i.status === "running" && !doneCodes.has(i.code));
              nextItems = [...activePending, ...hydratedItems].slice(0, 500);
            } else {
              nextItems = hydratedItems;
            }
          } else if (nextRunning && !inStartupGrace) {
            nextItems = state.items.filter((i) => i.status === "running");
          }
        }

        return {
          isRunning: nextRunning,
          startedAt: nextRunning ? state.startedAt : 0,
          progress: inStartupGrace ? state.progress : Math.max(0, Math.min(100, Math.round(snap.progress ?? 0))),
          statusText: inStartupGrace ? state.statusText : snap.status_text || state.statusText,
          items: nextItems,
          failedLines:
            force || state.failedLines.length === 0 ? snap.failed_lines || [] : state.failedLines,
        };
      }),

    loadHistoryItems: (items) => set({ items }),

    clearQueue: () => set({ items: [], progress: 0, isRunning: false, statusText: "就绪" }),

    triggerGlobalHidePreview: () => set((state) => ({ privacyNonce: state.privacyNonce + 1 })),
  })),
);
