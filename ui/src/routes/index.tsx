import {
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  InputAdornment,
  LinearProgress,
  Paper,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { lazy, memo, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  apiGetFailedList,
  apiGetScrapeSnapshot,
  apiGetScrapeStatus,
  apiRetryFailedList,
  apiStartScrape,
  apiStopScrape,
  type FailedListItem,
} from "@/api/studioApi";
import { apiGetVpnStatus } from "@/api/vpnApi";
import { getCurrentConfigOptions } from "@/client/@tanstack/react-query.gen";
import {
  ChevronRightIcon,
  CloseIcon,
  DownloadIcon,
  EyeOffIcon,
  FolderIcon,
  HistoryIcon,
  PlayIcon,
  SearchIcon,
  ShieldIcon,
  StopIcon,
  TerminalIcon,
} from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";
import type { WebSocketMessage } from "@/hooks/useWebSocket";
import { type LogEntry, useLogStore } from "@/store/logStore";
import { type QueueItemStatus, type ScrapeQueueItem, type ShowDataPayload, useScrapeStore } from "@/store/scrapeStore";

const HistoryDialog = lazy(() => import("@/components/HistoryDialog").then((m) => ({ default: m.HistoryDialog })));
const InspectorDrawer = lazy(() =>
  import("@/components/InspectorDrawer").then((m) => ({ default: m.InspectorDrawer })),
);
const ScrapePreviewDialog = lazy(() =>
  import("@/components/ScrapePreviewDialog").then((m) => ({ default: m.ScrapePreviewDialog })),
);

export const Route = createFileRoute("/")({
  component: ScrapeHomePage,
});

type FilterType = "all" | QueueItemStatus;

const QueueItemRow = memo(function QueueItemRow({
  item,
  onOpen,
}: {
  item: ScrapeQueueItem;
  onOpen: (item: ScrapeQueueItem) => void;
}) {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];

  const badge =
    item.status === "done"
      ? { label: "成功", color: tokens.ok, bg: "rgba(5, 150, 105, 0.1)" }
      : item.status === "failed"
        ? { label: "失败", color: tokens.err, bg: "rgba(225, 29, 72, 0.1)" }
        : { label: "进行中", color: tokens.warn, bg: "rgba(217, 119, 6, 0.12)" };

  return (
    <Box
      onClick={() => onOpen(item)}
      sx={{
        px: 2,
        py: 1.35,
        cursor: "pointer",
        display: "flex",
        alignItems: "center",
        gap: 1.25,
        borderBottom: `1px solid ${tokens.border}`,
        "&:last-child": { borderBottom: "none" },
        "&:active": { bgcolor: tokens.hover },
      }}
    >
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, mb: 0.3 }}>
          <Typography variant="subtitle2" className="mono" sx={{ fontWeight: 700, fontSize: "0.85rem" }}>
            {item.code}
          </Typography>
          <Chip
            size="small"
            label={badge.label}
            sx={{ height: 19, fontSize: "0.64rem", fontWeight: 700, bgcolor: badge.bg, color: badge.color }}
          />
          {item.website && item.website !== "—" && (
            <Typography variant="caption" className="mono" color="text.disabled" sx={{ fontSize: "0.68rem" }}>
              {item.website}
            </Typography>
          )}
        </Box>
        <Typography variant="body2" noWrap sx={{ fontWeight: 500, fontSize: "0.82rem" }}>
          {item.title}
        </Typography>
        <Typography variant="caption" color="text.disabled" noWrap sx={{ display: "block", fontSize: "0.7rem" }}>
          {item.actor !== "—" ? item.actor : item.filePath}
        </Typography>
      </Box>
      <ChevronRightIcon sx={{ fontSize: 16, color: "text.disabled", flexShrink: 0 }} />
    </Box>
  );
});

function ScrapeHomePage() {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showSuccess, showError, showInfo } = useToast();

  const items = useScrapeStore((s) => s.items);
  const isRunning = useScrapeStore((s) => s.isRunning);
  const progress = useScrapeStore((s) => s.progress);
  const statusText = useScrapeStore((s) => s.statusText);
  const setRunning = useScrapeStore((s) => s.setRunning);
  const beginScrapeRun = useScrapeStore((s) => s.beginScrapeRun);
  const hydrateSnapshot = useScrapeStore((s) => s.hydrateSnapshot);
  const triggerPrivacyHide = useScrapeStore((s) => s.triggerGlobalHidePreview);
  const liveFilePath = useLogStore((s) => s.liveFilePath);
  const liveResultText = useLogStore((s) => s.liveResultText);

  const configQ = useQuery({ ...getCurrentConfigOptions(), retry: false });
  const statusQ = useQuery({
    queryKey: ["scrapeStatus"],
    queryFn: apiGetScrapeStatus,
    staleTime: 10_000,
    retry: false,
  });
  const vpnQ = useQuery({
    queryKey: ["vpnStatus"],
    queryFn: apiGetVpnStatus,
    staleTime: 60_000,
    retry: false,
  });

  // 双保险同步：运行期间每 2 秒自动拉取后端权威快照，即使手机/飞牛 App 拦截或断开 WebSocket，进度条与队列也实时推进并在结束时自动收尾
  const shouldPollSnapshot = isRunning || Boolean(statusQ.data?.running);
  const snapshotQ = useQuery({
    queryKey: ["scrapeSnapshotLive"],
    queryFn: apiGetScrapeSnapshot,
    enabled: shouldPollSnapshot,
    refetchInterval: shouldPollSnapshot ? 2000 : false,
    staleTime: 0,
    retry: false,
  });

  const prevRunningRef = useRef(false);
  const applySnapshot = useCallback(
    (snap: Awaited<ReturnType<typeof apiGetScrapeSnapshot>>) => {
      hydrateSnapshot(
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
      useLogStore.getState().setLiveStatus({
        liveFilePath: snap.current_file_path ?? "",
        liveResultText: snap.result_text ?? "",
      });
      if (snap.logs?.length) {
        useLogStore.getState().hydrateLogs(snap.logs as unknown as WebSocketMessage<LogEntry>[]);
      }
    },
    [hydrateSnapshot],
  );

  useEffect(() => {
    if (snapshotQ.data) {
      applySnapshot(snapshotQ.data);
    }
  }, [snapshotQ.data, applySnapshot]);

  // 监测从运行中 -> 完成结束：自动刷新失败数、剩余任务数与片库预览缓存
  useEffect(() => {
    if (prevRunningRef.current && !isRunning) {
      queryClient.invalidateQueries({ queryKey: ["scrapeStatus"] });
      queryClient.invalidateQueries({ queryKey: ["unifiedLibraryPreview"] });
    }
    prevRunningRef.current = isRunning;
  }, [isRunning, queryClient]);

  // 手机切回前台 / 解锁屏幕时立即补拉一次后端快照
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        apiGetScrapeSnapshot()
          .then((snap) => {
            applySnapshot(snap);
            if (!snap.running) {
              queryClient.invalidateQueries({ queryKey: ["scrapeStatus"] });
            }
          })
          .catch(() => {});
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [applySnapshot, queryClient]);

  const startScrape = useMutation({ mutationFn: (useRemain: boolean) => apiStartScrape(useRemain) });
  const stopScrape = useMutation({ mutationFn: apiStopScrape });
  const retryFailedMut = useMutation({ mutationFn: apiRetryFailedList });

  const [filter, setFilter] = useState<FilterType>("all");
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);

  const [selectedItem, setSelectedItem] = useState<ScrapeQueueItem | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [failedOpen, setFailedOpen] = useState(false);
  const [failedItems, setFailedItems] = useState<FailedListItem[]>([]);

  const rawConfig = configQ.data as Record<string, unknown> | undefined;
  const configuredMediaPaths = useMemo(() => {
    const arr = Array.isArray(rawConfig?.media_paths)
      ? (rawConfig.media_paths as string[]).filter((s) => typeof s === "string" && s.trim())
      : [];
    if (arr.length > 0) return arr;
    const single = typeof rawConfig?.media_path === "string" ? rawConfig.media_path.trim() : "";
    return single ? [single] : ["./media"];
  }, [rawConfig]);
  const dirA = configuredMediaPaths[0] || "./media";
  const dirB = String(rawConfig?.success_output_folder ?? "JAV_output");
  const vaultCfg = rawConfig?.vault as
    | { split_scrape_enabled?: boolean; video_output_dir?: string; vault_dir?: string }
    | undefined;
  const splitMode = Boolean(vaultCfg?.split_scrape_enabled);
  const flatVideoDirB = (vaultCfg?.video_output_dir || "").trim() || dirB;
  const vaultDirC = (vaultCfg?.vault_dir || "").trim() || "MDCx_Vault";

  const runningNow = isRunning;
  const failedTotal = statusQ.data?.failed_count ?? 0;
  const remainCount = statusQ.data?.remain_count ?? 0;

  const vpnRunning = Boolean(vpnQ.data?.running && vpnQ.data?.enabled);
  const vpnSmart = Boolean(vpnRunning && vpnQ.data?.routing_mode === "smart");
  const vpnLabel = vpnRunning
    ? vpnSmart
      ? `智能分流 · ${vpnQ.data?.selected_node || "主"}`
      : vpnQ.data?.selected_node || "代理已开"
    : "代理未开启";

  const counts = useMemo(
    () => ({
      all: items.length,
      done: items.filter((i) => i.status === "done").length,
      running: items.filter((i) => i.status === "running").length,
      failed: items.filter((i) => i.status === "failed").length,
    }),
    [items],
  );

  const filteredItems = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return items.filter((item) => {
      if (filter !== "all" && item.status !== filter) return false;
      if (!q) return true;
      return (
        item.code.toLowerCase().includes(q) ||
        item.title.toLowerCase().includes(q) ||
        item.actor.toLowerCase().includes(q)
      );
    });
  }, [items, filter, deferredSearch]);

  const handleStart = async (useRemain = false) => {
    showInfo(useRemain ? "正在续刮上次未完成任务..." : "正在启动批量刮削...");
    try {
      await startScrape.mutateAsync(useRemain);
      beginScrapeRun();
      showSuccess("刮削任务已启动");
      statusQ.refetch();
    } catch (error) {
      showError(`启动失败: ${error}`);
    }
  };

  const handleStop = async () => {
    try {
      await stopScrape.mutateAsync();
      setRunning(false);
      showSuccess("已停止刮削");
      statusQ.refetch();
    } catch (error) {
      showError(`停止失败: ${error}`);
    }
  };

  const handleOpenFailed = async () => {
    setFailedOpen(true);
    try {
      const resp = await apiGetFailedList();
      setFailedItems(resp.items);
    } catch (e) {
      showError(`读取失败列表失败: ${e}`);
    }
  };

  const handleRetryFailed = async () => {
    try {
      const resp = await retryFailedMut.mutateAsync();
      beginScrapeRun();
      showSuccess(resp.message);
      setFailedOpen(false);
    } catch (e) {
      showError(`重刮失败: ${e}`);
    }
  };

  const handleExportFailedTxt = () => {
    if (failedItems.length === 0) return;
    const text = failedItems.map((f) => `${f.path}\t# ${f.reason}`).join("\n");
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `mdcx-failed-${new Date().toISOString().slice(0, 10)}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
      {/* 1. Compact Status Strip (VPN pill + Quick Level-2 icons) */}
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
        <Chip
          size="small"
          onClick={() => navigate({ to: "/network" })}
          icon={<ShieldIcon sx={{ fontSize: 14 }} />}
          label={vpnLabel}
          sx={{
            height: 30,
            maxWidth: "60%",
            fontSize: "0.73rem",
            fontWeight: 700,
            bgcolor: vpnRunning ? "rgba(5, 150, 105, 0.12)" : tokens.surface,
            color: vpnRunning ? tokens.ok : "text.secondary",
            border: `1px solid ${vpnRunning ? "rgba(5, 150, 105, 0.25)" : tokens.border}`,
            "& .MuiChip-icon": { color: vpnRunning ? tokens.ok : "text.disabled" },
          }}
        />

        <Box sx={{ display: "flex", alignItems: "center", gap: 0.6 }}>
          <Tooltip title="一键隐私隐藏封面 (H)">
            <IconButton
              size="small"
              onClick={() => {
                triggerPrivacyHide();
                showInfo("已全局隐藏所有封面预览");
              }}
              sx={{ bgcolor: tokens.surface, border: `1px solid ${tokens.border}`, p: 0.75 }}
            >
              <EyeOffIcon sx={{ fontSize: 16 }} />
            </IconButton>
          </Tooltip>
          <Tooltip title="任务历史">
            <IconButton
              size="small"
              onClick={() => setHistoryOpen(true)}
              sx={{ bgcolor: tokens.surface, border: `1px solid ${tokens.border}`, p: 0.75 }}
            >
              <HistoryIcon sx={{ fontSize: 16 }} />
            </IconButton>
          </Tooltip>
          <Button
            size="small"
            variant="outlined"
            startIcon={<TerminalIcon sx={{ fontSize: 14 }} />}
            onClick={() => navigate({ to: "/logs" })}
            sx={{ borderRadius: 999, px: 1.25, py: 0.45, fontSize: "0.73rem", bgcolor: tokens.surface }}
          >
            日志
          </Button>
        </Box>
      </Box>

      {/* 2. Scheme A Minimal Blue Hero Scrape Card */}
      <Box
        sx={{
          borderRadius: "22px",
          p: 2.25,
          color: "#ffffff",
          background: runningNow
            ? "linear-gradient(135deg, #1e40af 0%, #2563eb 55%, #0284c7 100%)"
            : "linear-gradient(135deg, #1d4ed8 0%, #2563eb 60%, #3b82f6 100%)",
          boxShadow: "0 8px 22px rgba(37, 99, 235, 0.24)",
          display: "flex",
          flexDirection: "column",
          gap: 1.5,
        }}
      >
        <Box>
          <Typography variant="caption" sx={{ color: "rgba(255,255,255,0.82)", display: "block" }}>
            {runningNow ? statusText || "正在执行刮削整理..." : splitMode ? "A → B 平铺纯视频 · C 元数据仓" : "手动精品整理引擎就绪"}
          </Typography>
          <Typography variant="h6" sx={{ fontWeight: 800, color: "#ffffff", mt: 0.2 }}>
            {runningNow ? `整理进行中 ${Math.round(progress)}%` : "开始整理媒体库"}
          </Typography>
          {runningNow && (liveResultText || liveFilePath) && (
            <Typography
              variant="caption"
              className="mono"
              noWrap
              sx={{ color: "rgba(255,255,255,0.88)", display: "block", mt: 0.35, fontSize: "0.7rem" }}
            >
              {liveResultText || liveFilePath.replace(/\s+/g, " ")}
            </Typography>
          )}
        </Box>

        {/* Clean Flow Path Pill */}
        <Box
          onClick={() => navigate({ to: "/settings" })}
          sx={{
            px: 1.35,
            py: 0.85,
            borderRadius: "12px",
            bgcolor: "rgba(255,255,255,0.14)",
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1,
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
            <FolderIcon sx={{ fontSize: 15, color: "#ffffff", flexShrink: 0 }} />
            <Typography variant="caption" className="mono" noWrap sx={{ color: "#ffffff", fontWeight: 600 }}>
              {dirA}
              {configuredMediaPaths.length > 1 ? ` (+${configuredMediaPaths.length - 1})` : ""}
              {" → "}
              {splitMode ? `${flatVideoDirB} + ${vaultDirC}` : dirB}
            </Typography>
          </Box>
          <Typography variant="caption" sx={{ color: "rgba(255,255,255,0.85)", flexShrink: 0, fontWeight: 600 }}>
            目录 ›
          </Typography>
        </Box>

        {runningNow && (
          <LinearProgress
            variant={progress > 0 ? "determinate" : "indeterminate"}
            value={progress}
            sx={{
              height: 6,
              borderRadius: 999,
              bgcolor: "rgba(255,255,255,0.22)",
              "& .MuiLinearProgress-bar": { bgcolor: "#ffffff", borderRadius: 999 },
            }}
          />
        )}

        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
          {runningNow ? (
            <Button
              variant="contained"
              fullWidth
              startIcon={<StopIcon sx={{ fontSize: 15 }} />}
              onClick={handleStop}
              disabled={stopScrape.isPending}
              sx={{
                py: 1.05,
                borderRadius: "13px",
                bgcolor: "#ffffff",
                color: "#e11d48",
                fontWeight: 700,
                boxShadow: "none",
                "&:hover": { bgcolor: "#fff1f2", color: "#e11d48" },
              }}
            >
              停止当前刮削
            </Button>
          ) : (
            <>
              <Button
                variant="contained"
                startIcon={<SearchIcon sx={{ fontSize: 15 }} />}
                onClick={() => setPreviewOpen(true)}
                sx={{
                  flex: "1 1 115px",
                  py: 1.05,
                  borderRadius: "13px",
                  bgcolor: "rgba(255,255,255,0.18)",
                  color: "#ffffff",
                  fontWeight: 700,
                  border: "1px solid rgba(255,255,255,0.32)",
                  boxShadow: "none",
                  "&:hover": { bgcolor: "rgba(255,255,255,0.26)", color: "#ffffff" },
                }}
              >
                预检校对
              </Button>
              <Button
                variant="contained"
                startIcon={<PlayIcon sx={{ fontSize: 15 }} />}
                onClick={() => handleStart(false)}
                disabled={startScrape.isPending}
                sx={{
                  flex: "1.4 1 140px",
                  py: 1.05,
                  borderRadius: "13px",
                  bgcolor: "#ffffff",
                  color: "#1d4ed8",
                  fontWeight: 700,
                  boxShadow: "none",
                  "&:hover": { bgcolor: "#f8fafc", color: "#1d4ed8" },
                }}
              >
                一键开始刮削
              </Button>
              {remainCount > 0 && (
                <Button
                  size="small"
                  onClick={() => handleStart(true)}
                  sx={{
                    width: "100%",
                    borderRadius: "10px",
                    color: "#ffffff",
                    bgcolor: "rgba(255,255,255,0.14)",
                    fontWeight: 600,
                  }}
                >
                  继续上次未完成 ({remainCount})
                </Button>
              )}
            </>
          )}
        </Box>
      </Box>

      {/* Failed Alert Strip (only rendered when failures exist) */}
      {failedTotal > 0 && (
        <Paper
          onClick={handleOpenFailed}
          sx={{
            px: 2,
            py: 1.25,
            borderRadius: "16px",
            cursor: "pointer",
            bgcolor: "rgba(225, 29, 72, 0.08)",
            border: "1px solid rgba(225, 29, 72, 0.25)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <Typography variant="caption" sx={{ color: tokens.err, fontWeight: 700 }}>
            有 {failedTotal} 个刮削失败文件待处理
          </Typography>
          <Typography variant="caption" sx={{ color: tokens.err, fontWeight: 700 }}>
            查看 / 重刮 ›
          </Typography>
        </Paper>
      )}

      {/* 3. Recent Scrape Queue Card */}
      <Paper sx={{ borderRadius: "20px", overflow: "hidden" }}>
        <Box sx={{ p: 1.75, borderBottom: `1px solid ${tokens.border}`, display: "flex", flexDirection: "column", gap: 1 }}>
          <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
              本次任务队列 ({counts.all})
            </Typography>
            <Button size="small" variant="text" onClick={() => navigate({ to: "/library" })} sx={{ minWidth: "auto", fontSize: "0.72rem" }}>
              查看全部片库 ›
            </Button>
          </Box>

          {items.length > 0 && (
            <>
              <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.55 }}>
                {(
                  [
                    ["all", `全部 ${counts.all}`],
                    ["done", `成功 ${counts.done}`],
                    ["running", `进行 ${counts.running}`],
                    ["failed", `失败 ${counts.failed}`],
                  ] as const
                ).map(([id, label]) => {
                  const active = filter === id;
                  return (
                    <Chip
                      key={id}
                      size="small"
                      label={label}
                      onClick={() => setFilter(id)}
                      sx={{
                        height: 24,
                        fontSize: "0.7rem",
                        fontWeight: active ? 700 : 500,
                        bgcolor: active ? tokens.accent : tokens.surfaceSubtle,
                        color: active ? "#ffffff" : "text.secondary",
                        "&:hover": { bgcolor: active ? tokens.accent : tokens.hover },
                      }}
                    />
                  );
                })}
              </Box>
              <TextField
                size="small"
                fullWidth
                placeholder="筛选番号 / 标题 / 演员..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                slotProps={{
                  input: {
                    startAdornment: (
                      <InputAdornment position="start">
                        <SearchIcon sx={{ fontSize: 15, color: "text.disabled" }} />
                      </InputAdornment>
                    ),
                  },
                }}
              />
            </>
          )}
        </Box>

        {filteredItems.length === 0 ? (
          <Box sx={{ py: 4.5, px: 2, textAlign: "center" }}>
            <Typography variant="body2" color="text.secondary" sx={{ fontWeight: 600 }}>
              {items.length === 0 ? "当前没有运行中的刮削任务" : "无匹配结果"}
            </Typography>
            <Typography variant="caption" color="text.disabled" sx={{ display: "block", mt: 0.5 }}>
              已刮削的历史作品可在底部「片库」直接浏览、改 NFO 与预览封面
            </Typography>
          </Box>
        ) : (
          <Box>
            {filteredItems.map((item) => (
              <QueueItemRow
                key={item.id}
                item={item}
                onOpen={(it) => {
                  setSelectedItem(it);
                  setDrawerOpen(true);
                }}
              />
            ))}
          </Box>
        )}
      </Paper>

      {/* Failed List Dialog */}
      <Dialog open={failedOpen} onClose={() => setFailedOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", py: 1.5 }}>
          <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
            失败清单 ({failedItems.length})
          </Typography>
          <IconButton size="small" onClick={() => setFailedOpen(false)}>
            <CloseIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
          {failedItems.length === 0 ? (
            <Typography variant="caption" color="text.disabled" sx={{ py: 3, textAlign: "center" }}>
              当前没有失败文件
            </Typography>
          ) : (
            failedItems.map((f) => (
              <Box key={f.path} sx={{ p: 1.25, borderRadius: "12px", bgcolor: tokens.surfaceSubtle }}>
                <Typography variant="caption" className="mono" sx={{ display: "block", fontWeight: 700, wordBreak: "break-all" }}>
                  {f.path}
                </Typography>
                <Typography variant="caption" sx={{ color: tokens.err, display: "block", mt: 0.25 }}>
                  {f.reason}
                </Typography>
              </Box>
            ))
          )}
        </DialogContent>
        <DialogActions sx={{ px: 2.5, py: 1.5, justifyContent: "space-between" }}>
          <Button size="small" variant="outlined" startIcon={<DownloadIcon sx={{ fontSize: 14 }} />} onClick={handleExportFailedTxt} disabled={failedItems.length === 0}>
            导出 .txt
          </Button>
          <Button size="small" variant="contained" onClick={handleRetryFailed} disabled={failedItems.length === 0 || retryFailedMut.isPending}>
            一键重刮失败项
          </Button>
        </DialogActions>
      </Dialog>

      {/* Lazy-Loaded Heavy Drawers & Modals */}
      <Suspense fallback={null}>
        {drawerOpen && <InspectorDrawer item={selectedItem} open={drawerOpen} onClose={() => setDrawerOpen(false)} />}
        {previewOpen && (
          <ScrapePreviewDialog
            open={previewOpen}
            onClose={() => setPreviewOpen(false)}
            onStarted={() => {
              beginScrapeRun();
              statusQ.refetch();
            }}
          />
        )}
        {historyOpen && (
          <HistoryDialog
            open={historyOpen}
            onClose={() => setHistoryOpen(false)}
            onInspectItem={(item) => {
              setSelectedItem(item);
              setDrawerOpen(true);
            }}
          />
        )}
      </Suspense>
    </Box>
  );
}
