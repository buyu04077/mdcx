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
  Paper,
  TextField,
  Tooltip,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { useTheme as useMuiTheme } from "@mui/material/styles";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import {
  apiClearSuccessList,
  apiGetFailedList,
  apiGetHistorySummary,
  apiGetSchedulerStatus,
  apiGetScrapeStatus,
  apiGetSuccessList,
  apiRetryFailedList,
  apiStartScrape,
  apiStopScrape,
  apiUpdateSuccessList,
} from "@/api/studioApi";
import { apiGetVpnStatus } from "@/api/vpnApi";
import { getCurrentConfigOptions } from "@/client/@tanstack/react-query.gen";
import { FileBrowser } from "@/components/FileBrowser";
import { HistoryDialog } from "@/components/HistoryDialog";
import { InspectorDrawer } from "@/components/InspectorDrawer";
import { ActorRadarDialog } from "@/components/ActorRadarDialog";
import { EmbyCollectionsDialog } from "@/components/EmbyCollectionsDialog";
import { LibraryAuditDialog } from "@/components/LibraryAuditDialog";
import { MetadataVaultDialog } from "@/components/MetadataVaultDialog";
import { MultiSourcePickerDialog } from "@/components/MultiSourcePicker";
import { ScrapePreviewDialog } from "@/components/ScrapePreviewDialog";
import {
  ChevronRightIcon,
  CloseIcon,
  CloudIcon,
  DownloadIcon,
  EyeOffIcon,
  FolderIcon,
  MonitorIcon,
  MoonIcon,
  PlayIcon,
  SearchIcon,
  ShieldIcon,
  SlidersIcon,
  StopIcon,
  SunIcon,
  TrashIcon,
  WrenchIcon,
} from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";
import { type QueueItemStatus, type ScrapeQueueItem, useScrapeStore } from "@/store/scrapeStore";

export const Route = createFileRoute("/")({
  component: WorkbenchPage,
});

type FilterType = "all" | QueueItemStatus;

function WorkbenchPage() {
  const { mode, resolvedMode, setMode } = useTheme();
  const muiTheme = useMuiTheme();
  const isMobile = useMediaQuery(muiTheme.breakpoints.down("sm"), { noSsr: true });
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const navigate = useNavigate();
  const { showInfo, showSuccess, showError } = useToast();

  const items = useScrapeStore((s) => s.items);
  const progress = useScrapeStore((s) => s.progress);
  const isRunning = useScrapeStore((s) => s.isRunning);
  const statusText = useScrapeStore((s) => s.statusText);
  const setRunning = useScrapeStore((s) => s.setRunning);
  const clearQueue = useScrapeStore((s) => s.clearQueue);
  const triggerGlobalHidePreview = useScrapeStore((s) => s.triggerGlobalHidePreview);

  const configQ = useQuery({ ...getCurrentConfigOptions(), retry: false });
  const vpnQ = useQuery({
    queryKey: ["vpnStatus"],
    queryFn: apiGetVpnStatus,
    retry: false,
    refetchInterval: 20000,
  });
  const statusQ = useQuery({
    queryKey: ["scrapeStatus"],
    queryFn: apiGetScrapeStatus,
    retry: false,
    refetchInterval: 10000,
  });
  const schedulerQ = useQuery({
    queryKey: ["schedulerStatus"],
    queryFn: apiGetSchedulerStatus,
    retry: false,
    refetchInterval: 30000,
  });
  const historySummaryQ = useQuery({
    queryKey: ["historySummary"],
    queryFn: apiGetHistorySummary,
    retry: false,
    refetchInterval: 30000,
  });

  const startScrape = useMutation({ mutationFn: (useRemain: boolean) => apiStartScrape(useRemain) });
  const stopScrape = useMutation({ mutationFn: apiStopScrape });
  const updateSuccessMut = useMutation({ mutationFn: apiUpdateSuccessList });
  const clearSuccessMut = useMutation({ mutationFn: apiClearSuccessList });
  const retryFailedMut = useMutation({ mutationFn: apiRetryFailedList });

  const [filter, setFilter] = useState<FilterType>("all");
  const [search, setSearch] = useState("");
  const [selectedItem, setSelectedItem] = useState<ScrapeQueueItem | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [inspectedPath, setInspectedPath] = useState<string | null>(null);

  const [successDialogOpen, setSuccessDialogOpen] = useState(false);
  const [successText, setSuccessText] = useState("");
  const [failedDialogOpen, setFailedDialogOpen] = useState(false);
  const [failedItems, setFailedItems] = useState<{ path: string; reason: string }[]>([]);
  const [historyDialogOpen, setHistoryDialogOpen] = useState(false);
  const [previewDialogOpen, setPreviewDialogOpen] = useState(false);
  const [auditDialogOpen, setAuditDialogOpen] = useState(false);
  const [multiSourceDialogOpen, setMultiSourceDialogOpen] = useState(false);
  const [actorRadarDialogOpen, setActorRadarDialogOpen] = useState(false);
  const [collectionsDialogOpen, setCollectionsDialogOpen] = useState(false);
  const [vaultDialogOpen, setVaultDialogOpen] = useState(false);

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
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (filter !== "all" && item.status !== filter) return false;
      if (!q) return true;
      return (
        item.code.toLowerCase().includes(q) ||
        item.title.toLowerCase().includes(q) ||
        item.actor.toLowerCase().includes(q)
      );
    });
  }, [items, filter, search]);

  const rawConfig = configQ.data as Record<string, unknown> | undefined;
  const configuredMediaPaths = useMemo(() => {
    const arr = Array.isArray(rawConfig?.media_paths)
      ? (rawConfig.media_paths as string[]).filter((s) => typeof s === "string" && s.trim())
      : [];
    if (arr.length > 0) return arr;
    const single = typeof rawConfig?.media_path === "string" ? rawConfig.media_path.trim() : "";
    return single ? [single] : ["./media"];
  }, [rawConfig]);
  const activeMediaPath = inspectedPath || configuredMediaPaths[0] || "./media";
  const activeSuccessFolder = String(rawConfig?.success_output_folder ?? "JAV_output");
  const drainSourceEnabled = rawConfig?.drain_source_dir !== false;
  const vaultCfg = rawConfig?.vault as { split_scrape_enabled?: boolean; video_output_dir?: string } | undefined;
  const splitScrapeActive = Boolean(vaultCfg?.split_scrape_enabled);
  const splitVideoTarget = (vaultCfg?.video_output_dir || "").trim() || activeSuccessFolder;
  const runningNow = isRunning || Boolean(statusQ.data?.running);

  const vpnRunning = Boolean(vpnQ.data?.running && vpnQ.data?.enabled);
  const vpnSmart = Boolean(vpnRunning && vpnQ.data?.routing_mode === "smart");
  const activeVpnNode = vpnQ.data?.nodes?.find((n) => n.name === vpnQ.data?.selected_node);
  const vpnTitle = vpnRunning
    ? vpnSmart
      ? `${vpnQ.data?.selected_node || "主"} / ${vpnQ.data?.jp_selected_node || "日"}`
      : vpnQ.data?.selected_node || "已连接"
    : vpnQ.data?.proxy_mode === "manual"
      ? "外部代理"
      : "点击一键导入";

  const handleThemeCycle = () => {
    const next = mode === "light" ? "dark" : mode === "dark" ? "system" : "light";
    setMode(next);
  };

  const handleStartScrape = async (useRemain = false) => {
    showInfo(useRemain ? "正在续刮上次未完成任务..." : "正在启动批量刮削...");
    try {
      await startScrape.mutateAsync(useRemain);
      setRunning(true);
      showSuccess("刮削任务已启动，队列将实时更新");
      statusQ.refetch();
    } catch (error) {
      showError(`刮削任务启动失败: ${error}`);
    }
  };

  const handleStopScrape = async () => {
    showInfo("正在停止刮削任务...");
    try {
      await stopScrape.mutateAsync();
      setRunning(false);
      showSuccess("已停止刮削并保存成功列表");
      statusQ.refetch();
    } catch (error) {
      showError(`停止失败: ${error}`);
    }
  };

  const handleOpenSuccessDialog = async () => {
    setSuccessDialogOpen(true);
    try {
      const resp = await apiGetSuccessList();
      setSuccessText(resp.items.join("\n"));
    } catch (e) {
      showError(`读取成功列表失败: ${e}`);
    }
  };

  const handleSaveSuccessList = async () => {
    try {
      const lines = successText
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      await updateSuccessMut.mutateAsync(lines);
      showSuccess(`已保存 ${lines.length} 条成功历史记录`);
      statusQ.refetch();
      setSuccessDialogOpen(false);
    } catch (e) {
      showError(`保存失败: ${e}`);
    }
  };

  const handleClearSuccessList = async () => {
    try {
      await clearSuccessMut.mutateAsync();
      setSuccessText("");
      showSuccess("已清空成功历史记录");
      statusQ.refetch();
    } catch (e) {
      showError(`清空失败: ${e}`);
    }
  };

  const handleOpenFailedDialog = async () => {
    setFailedDialogOpen(true);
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
      setRunning(true);
      showSuccess(resp.message);
      setFailedDialogOpen(false);
    } catch (e) {
      showError(`启动失败列表重刮失败: ${e}`);
    }
  };

  const handleExportFailedTxt = () => {
    if (failedItems.length === 0) return;
    const content = failedItems.map((i) => `${i.path}\t${i.reason}`).join("\n");
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `mdcx-failed-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    showSuccess("已导出失败列表 .txt");
  };

  const handleOpenInspector = (item: ScrapeQueueItem) => {
    setSelectedItem(item);
    setDrawerOpen(true);
  };

  const renderStatusBadge = (status: QueueItemStatus) => {
    const map = {
      done: { label: "成功", color: tokens.ok, bg: "rgba(5, 150, 105, 0.1)" },
      failed: { label: "失败", color: tokens.err, bg: "rgba(225, 29, 72, 0.1)" },
      running: { label: "处理中", color: tokens.warn, bg: "rgba(217, 119, 6, 0.12)" },
    }[status];
    return (
      <Box
        sx={{
          display: "inline-flex",
          alignItems: "center",
          gap: 0.6,
          px: 1.15,
          py: 0.25,
          borderRadius: 999,
          bgcolor: map.bg,
          flexShrink: 0,
        }}
      >
        <Box
          component="span"
          className={status === "running" ? "obsidian-pulse" : undefined}
          sx={{ width: 6, height: 6, borderRadius: "50%", bgcolor: map.color }}
        />
        <Typography variant="caption" sx={{ color: map.color, fontWeight: 700, fontSize: "0.7rem" }}>
          {map.label}
        </Typography>
      </Box>
    );
  };

  const historyRunsCount = historySummaryQ.data?.total_runs ?? 0;
  const successTotalCount = statusQ.data?.success_count ?? 0;
  const failedTotalCount = statusQ.data?.failed_count ?? 0;
  const remainCount = statusQ.data?.remain_count ?? 0;

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1.75 }}>
      {/* 1. Scheme A: fnOS Blue Vibrant Gradient Hero Card */}
      <Box
        sx={{
          borderRadius: "22px",
          p: 2.25,
          color: "#ffffff",
          background: runningNow
            ? "linear-gradient(135deg, #059669 0%, #10b981 55%, #34d399 100%)"
            : "linear-gradient(135deg, #1d4ed8 0%, #2563eb 52%, #3b82f6 100%)",
          boxShadow: runningNow
            ? "0 12px 28px rgba(5, 150, 105, 0.28)"
            : "0 12px 28px rgba(37, 99, 235, 0.26)",
          display: "flex",
          flexDirection: "column",
          gap: 1.75,
        }}
      >
        <Box sx={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 1.5 }}>
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="caption" sx={{ color: "rgba(255,255,255,0.85)", fontWeight: 500, display: "block" }}>
              {runningNow ? `正在整理媒体库 · 已完成 ${progress}%` : "飞牛媒体整理引擎就绪"}
            </Typography>
            <Typography
              variant="h5"
              sx={{
                color: "#ffffff",
                fontWeight: 800,
                fontSize: "1.3rem",
                mt: 0.35,
                letterSpacing: "-0.02em",
              }}
            >
              {runningNow ? "刮削运行中" : remainCount > 0 ? `${remainCount} 部待续刮` : "一键整理媒体库"}
            </Typography>
            {statusText && statusText !== "就绪" && (
              <Typography variant="caption" noWrap sx={{ color: "rgba(255,255,255,0.82)", display: "block", mt: 0.35 }}>
                {statusText}
              </Typography>
            )}
          </Box>

          <Box sx={{ display: "flex", alignItems: "center", gap: 0.65, flexShrink: 0 }}>
            <Tooltip title="无图隐私锁：隐藏所有展开封面">
              <IconButton
                size="small"
                onClick={() => {
                  triggerGlobalHidePreview();
                  showInfo("已隐藏所有封面预览");
                }}
                sx={{
                  color: "#ffffff",
                  bgcolor: "rgba(255,255,255,0.18)",
                  "&:hover": { bgcolor: "rgba(255,255,255,0.28)", color: "#ffffff" },
                }}
              >
                <EyeOffIcon sx={{ fontSize: 16 }} />
              </IconButton>
            </Tooltip>
            <Tooltip title="切换亮色 / 深色主题">
              <IconButton
                size="small"
                onClick={handleThemeCycle}
                sx={{
                  color: "#ffffff",
                  bgcolor: "rgba(255,255,255,0.18)",
                  "&:hover": { bgcolor: "rgba(255,255,255,0.28)", color: "#ffffff" },
                }}
              >
                {mode === "light" ? (
                  <SunIcon sx={{ fontSize: 16 }} />
                ) : mode === "dark" ? (
                  <MoonIcon sx={{ fontSize: 16 }} />
                ) : (
                  <MonitorIcon sx={{ fontSize: 16 }} />
                )}
              </IconButton>
            </Tooltip>
            <Tooltip title="工具箱（单文件补刮 / 软链接 / Emby 演员头像）">
              <IconButton
                size="small"
                onClick={() => navigate({ to: "/tool" })}
                sx={{
                  color: "#ffffff",
                  bgcolor: "rgba(255,255,255,0.18)",
                  "&:hover": { bgcolor: "rgba(255,255,255,0.28)", color: "#ffffff" },
                }}
              >
                <WrenchIcon sx={{ fontSize: 16 }} />
              </IconButton>
            </Tooltip>
          </Box>
        </Box>

        {runningNow && (
          <Box sx={{ height: 6, borderRadius: 999, bgcolor: "rgba(255,255,255,0.26)", overflow: "hidden" }}>
            <Box
              sx={{
                height: "100%",
                width: `${Math.max(4, progress)}%`,
                bgcolor: "#ffffff",
                borderRadius: 999,
                transition: "width 0.3s ease",
              }}
            />
          </Box>
        )}

        <Box sx={{ display: "flex", gap: 1 }}>
          {runningNow ? (
            <Button
              fullWidth
              onClick={handleStopScrape}
              disabled={stopScrape.isPending}
              startIcon={<StopIcon sx={{ fontSize: 13 }} />}
              sx={{
                py: 1.15,
                borderRadius: "14px",
                bgcolor: "#ffffff",
                color: "#e11d48",
                fontWeight: 800,
                fontSize: "0.875rem",
                "&:hover": { bgcolor: "rgba(255,255,255,0.92)", color: "#e11d48" },
              }}
            >
              {stopScrape.isPending ? "正在停止..." : "停止当前任务"}
            </Button>
          ) : (
            <Button
              fullWidth
              onClick={() => handleStartScrape(false)}
              disabled={startScrape.isPending}
              startIcon={<PlayIcon sx={{ fontSize: 13 }} />}
              sx={{
                py: 1.15,
                borderRadius: "14px",
                bgcolor: "#ffffff",
                color: "#2563eb",
                fontWeight: 800,
                fontSize: "0.875rem",
                boxShadow: "0 4px 12px rgba(15, 23, 42, 0.1)",
                "&:hover": { bgcolor: "rgba(255,255,255,0.93)", color: "#1d4ed8" },
              }}
            >
              {startScrape.isPending ? "正在启动..." : "一键开始刮削"}
            </Button>
          )}
          {!runningNow && (
            <Button
              onClick={() => setPreviewDialogOpen(true)}
              sx={{
                py: 1.15,
                px: 2,
                borderRadius: "14px",
                bgcolor: "rgba(255,255,255,0.22)",
                color: "#ffffff",
                fontWeight: 700,
                flexShrink: 0,
                "&:hover": { bgcolor: "rgba(255,255,255,0.32)", color: "#ffffff" },
              }}
            >
              预检校对
            </Button>
          )}
          {remainCount > 0 && !runningNow && (
            <Button
              onClick={() => handleStartScrape(true)}
              sx={{
                py: 1.15,
                px: 2,
                borderRadius: "14px",
                bgcolor: "rgba(255,255,255,0.2)",
                color: "#ffffff",
                fontWeight: 700,
                flexShrink: 0,
                "&:hover": { bgcolor: "rgba(255,255,255,0.3)", color: "#ffffff" },
              }}
            >
              续刮
            </Button>
          )}
        </Box>
      </Box>

      {/* 2. Scheme A: Asymmetric Bento Grid */}
      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 1.5 }}>
        {/* Left Big Tile: Built-in Private VPN */}
        <Paper
          onClick={() => navigate({ to: "/network" })}
          sx={{
            p: 2,
            borderRadius: "20px",
            cursor: "pointer",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            minHeight: 118,
            "&:hover": { borderColor: tokens.accent },
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
            <Box
              sx={{
                width: 36,
                height: 36,
                borderRadius: "12px",
                bgcolor: vpnRunning ? "rgba(5, 150, 105, 0.12)" : tokens.surfaceSubtle,
                color: vpnRunning ? tokens.ok : "text.secondary",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <ShieldIcon sx={{ fontSize: 18 }} />
            </Box>
            <Chip
              size="small"
              className="mono"
              label={
                vpnRunning
                  ? vpnSmart
                    ? "智能分流"
                    : activeVpnNode?.delay_ms
                      ? `${activeVpnNode.delay_ms}ms`
                      : "运行中"
                  : "已关闭"
              }
              sx={{
                height: 22,
                fontSize: "0.7rem",
                fontWeight: 700,
                bgcolor: vpnRunning ? "rgba(5, 150, 105, 0.12)" : tokens.surfaceSubtle,
                color: vpnRunning ? tokens.ok : "text.disabled",
              }}
            />
          </Box>
          <Box sx={{ mt: 1.5, minWidth: 0 }}>
            <Typography variant="caption" color="text.disabled" sx={{ display: "block", fontSize: "0.7rem" }}>
              {vpnSmart ? "内置代理 · 双通道分流" : "内置私有代理"}
            </Typography>
            <Typography variant="subtitle2" noWrap sx={{ fontWeight: 700, mt: 0.2 }}>
              {vpnTitle}
            </Typography>
          </Box>
        </Paper>

        {/* Right Stacked Tiles */}
        <Box sx={{ display: "grid", gridTemplateRows: "1fr 1fr", gap: 1.25 }}>
          <Paper
            onClick={() => navigate({ to: "/settings" })}
            sx={{
              px: 1.75,
              py: 1.25,
              borderRadius: "18px",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 1,
              "&:hover": { borderColor: tokens.accent },
            }}
          >
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="caption" color="text.disabled" sx={{ display: "block", fontSize: "0.7rem" }}>
                定时巡检
              </Typography>
              <Typography variant="subtitle2" noWrap sx={{ fontWeight: 700, mt: 0.15 }}>
                {schedulerQ.data?.enabled ? `每 ${schedulerQ.data.interval_minutes} 分钟` : "未开启"}
              </Typography>
            </Box>
            <Box
              component="span"
              sx={{
                width: 8,
                height: 8,
                borderRadius: "50%",
                bgcolor: schedulerQ.data?.enabled ? tokens.ok : tokens.textMuted,
                flexShrink: 0,
              }}
            />
          </Paper>

          <Paper
            onClick={() => setHistoryDialogOpen(true)}
            sx={{
              px: 1.75,
              py: 1.25,
              borderRadius: "18px",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 1,
              "&:hover": { borderColor: tokens.accent },
            }}
          >
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="caption" color="text.disabled" sx={{ display: "block", fontSize: "0.7rem" }}>
                成功 / 失败
              </Typography>
              <Typography variant="subtitle2" className="mono tabular-nums" sx={{ fontWeight: 800, mt: 0.15 }}>
                <Box component="span" sx={{ color: tokens.ok }}>
                  {successTotalCount}
                </Box>
                <Box component="span" sx={{ color: "text.disabled", mx: 0.5 }}>
                  /
                </Box>
                <Box component="span" sx={{ color: failedTotalCount > 0 ? tokens.err : "text.secondary" }}>
                  {failedTotalCount}
                </Box>
              </Typography>
            </Box>
            <ChevronRightIcon sx={{ fontSize: 16, color: "text.disabled", flexShrink: 0 }} />
          </Paper>
        </Box>
      </Box>

      {/* 3. Scheme A: Media Directory Bento Card */}
      <Paper sx={{ p: 2, borderRadius: "20px", display: "flex", flexDirection: "column", gap: 1.25 }}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.85, minWidth: 0 }}>
            <Typography variant="subtitle2" noWrap sx={{ fontWeight: 700, flexShrink: 0 }}>
              媒体目录
            </Typography>
            {configuredMediaPaths.length > 1 && (
              <Chip
                size="small"
                className="mono"
                label={`${configuredMediaPaths.length} 个`}
                sx={{ height: 20, fontSize: "0.68rem", bgcolor: tokens.active, color: tokens.accent, fontWeight: 600 }}
              />
            )}
          </Box>
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.25, flexShrink: 0 }}>
            <Button size="small" variant="text" onClick={() => setBrowserOpen(true)} sx={{ px: 1, minWidth: "auto" }}>
              浏览
            </Button>
            <Button
              size="small"
              variant="text"
              onClick={() => navigate({ to: "/files" })}
              sx={{ px: 1, minWidth: "auto", color: tokens.accent, fontWeight: 700 }}
            >
              管理 ›
            </Button>
          </Box>
        </Box>

        <Box
          onClick={() => setBrowserOpen(true)}
          sx={{
            px: 1.5,
            py: 1.1,
            borderRadius: "14px",
            bgcolor: tokens.surfaceSubtle,
            display: "flex",
            alignItems: "center",
            gap: 1,
            cursor: "pointer",
            minWidth: 0,
          }}
        >
          {activeMediaPath.startsWith("webdav://") ? (
            <CloudIcon sx={{ fontSize: 16, color: tokens.accent, flexShrink: 0 }} />
          ) : (
            <FolderIcon sx={{ fontSize: 16, color: tokens.accent, flexShrink: 0 }} />
          )}
          <Typography variant="body2" className="mono" noWrap sx={{ fontWeight: 500, fontSize: "0.82rem", flex: 1 }}>
            {activeMediaPath}
            {configuredMediaPaths.length > 1 ? ` (+${configuredMediaPaths.length - 1})` : ""}
          </Typography>
        </Box>

        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75 }}>
          <Chip
            size="small"
            className="mono"
            label={
              splitScrapeActive
                ? `分离模式：视频平铺→${splitVideoTarget} · 资料→仓库C`
                : `成功 → ${activeSuccessFolder}`
            }
            sx={{
              height: 24,
              fontSize: "0.7rem",
              bgcolor: splitScrapeActive ? "rgba(5, 150, 105, 0.12)" : tokens.active,
              color: splitScrapeActive ? tokens.ok : tokens.accent,
              fontWeight: 700,
            }}
          />
          {drainSourceEnabled && (
            <Chip
              size="small"
              label="自动清理杂文件"
              sx={{ height: 24, fontSize: "0.7rem", bgcolor: "rgba(5, 150, 105, 0.1)", color: tokens.ok, fontWeight: 600 }}
            />
          )}
          <Chip
            size="small"
            onClick={() => setAuditDialogOpen(true)}
            label="媒体库体检 · 洗版"
            sx={{
              height: 24,
              fontSize: "0.7rem",
              fontWeight: 700,
              bgcolor: tokens.active,
              color: tokens.accent,
            }}
          />
          <Chip
            size="small"
            onClick={() => setMultiSourceDialogOpen(true)}
            label="多源挑片 · 换封面"
            sx={{
              height: 24,
              fontSize: "0.7rem",
              fontWeight: 700,
              bgcolor: tokens.active,
              color: tokens.accent,
            }}
          />
          <Chip
            size="small"
            onClick={() => setActorRadarDialogOpen(true)}
            label="演员收藏雷达"
            sx={{
              height: 24,
              fontSize: "0.7rem",
              fontWeight: 700,
              bgcolor: tokens.active,
              color: tokens.accent,
            }}
          />
          <Chip
            size="small"
            onClick={() => setCollectionsDialogOpen(true)}
            label="Emby 智能合集"
            sx={{
              height: 24,
              fontSize: "0.7rem",
              fontWeight: 700,
              bgcolor: tokens.active,
              color: tokens.accent,
            }}
          />
          <Chip
            size="small"
            onClick={() => setVaultDialogOpen(true)}
            label="元数据仓库 · .strm"
            sx={{
              height: 24,
              fontSize: "0.7rem",
              fontWeight: 700,
              bgcolor: tokens.active,
              color: tokens.accent,
            }}
          />
          <Chip
            size="small"
            onClick={() => setHistoryDialogOpen(true)}
            label={`历史 ${historyRunsCount} 批`}
            sx={{ height: 24, fontSize: "0.7rem", bgcolor: tokens.surfaceSubtle, color: "text.secondary" }}
          />
          <Chip
            size="small"
            onClick={handleOpenSuccessDialog}
            label={`成功库 ${successTotalCount}`}
            sx={{ height: 24, fontSize: "0.7rem", bgcolor: tokens.surfaceSubtle, color: "text.secondary" }}
          />
          <Chip
            size="small"
            onClick={handleOpenFailedDialog}
            label={`失败清单 ${failedTotalCount}`}
            sx={{
              height: 24,
              fontSize: "0.7rem",
              bgcolor: failedTotalCount > 0 ? "rgba(225, 29, 72, 0.1)" : tokens.surfaceSubtle,
              color: failedTotalCount > 0 ? tokens.err : "text.secondary",
            }}
          />
        </Box>
      </Paper>

      {/* 4. Scheme A: Unified Card Queue (No PC Table) */}
      <Paper sx={{ overflow: "hidden", borderRadius: "20px" }}>
        <Box
          sx={{
            p: 2,
            borderBottom: `1px solid ${tokens.border}`,
            display: "flex",
            flexDirection: "column",
            gap: 1.25,
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
              <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                近期结果
              </Typography>
              <Typography variant="caption" className="mono tabular-nums" color="text.disabled">
                ({filteredItems.length})
              </Typography>
            </Box>
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
              <Typography variant="caption" color="text.disabled">
                点击检视 NFO
              </Typography>
              {items.length > 0 && (
                <Tooltip title="清空当前会话结果队列">
                  <IconButton size="small" onClick={clearQueue}>
                    <TrashIcon sx={{ fontSize: 15 }} />
                  </IconButton>
                </Tooltip>
              )}
            </Box>
          </Box>

          {/* 4-Column Equal Segment Bar */}
          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
              p: 0.4,
              borderRadius: "14px",
              bgcolor: tokens.surfaceSubtle,
              gap: 0.35,
            }}
          >
            {(
              [
                { id: "all", label: "全部", count: counts.all },
                { id: "done", label: "成功", count: counts.done },
                { id: "running", label: "进行", count: counts.running },
                { id: "failed", label: "失败", count: counts.failed },
              ] as const
            ).map((tab) => {
              const active = filter === tab.id;
              return (
                <Button
                  key={tab.id}
                  size="small"
                  onClick={() => setFilter(tab.id)}
                  sx={{
                    px: 0.5,
                    py: 0.55,
                    minWidth: 0,
                    borderRadius: "10px",
                    fontSize: "0.75rem",
                    bgcolor: active ? tokens.surface : "transparent",
                    color: active ? tokens.accent : "text.secondary",
                    fontWeight: active ? 700 : 500,
                    boxShadow: active ? "0 1px 3px rgba(15,23,42,0.08)" : "none",
                    "&:hover": { bgcolor: active ? tokens.surface : tokens.hover },
                  }}
                >
                  <span>{tab.label}</span>
                  <Box component="span" className="mono tabular-nums" sx={{ ml: 0.4, opacity: 0.75, fontSize: "0.7rem" }}>
                    {tab.count}
                  </Box>
                </Button>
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
        </Box>

        {filteredItems.length === 0 ? (
          <Box
            sx={{
              py: 5,
              px: 2.5,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              textAlign: "center",
              gap: 1.25,
            }}
          >
            <Box
              sx={{
                width: 44,
                height: 44,
                borderRadius: "14px",
                bgcolor: tokens.active,
                color: tokens.accent,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {runningNow ? <StopIcon sx={{ fontSize: 16 }} /> : <PlayIcon sx={{ fontSize: 17 }} />}
            </Box>
            <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
              {items.length === 0 ? (runningNow ? "正在扫描与刮削..." : "队列空闲") : "没有匹配的记录"}
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ maxWidth: 320, lineHeight: 1.6 }}>
              {items.length === 0
                ? "点击顶部蓝色卡片一键整理媒体库，或点下方进入单文件补刮与规则设置。"
                : "尝试清空搜索词或切换状态筛选。"}
            </Typography>
            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1, mt: 0.5, justifyContent: "center" }}>
              <Button
                variant="outlined"
                size="small"
                startIcon={<WrenchIcon sx={{ fontSize: 14 }} />}
                onClick={() => navigate({ to: "/tool" })}
              >
                单文件补刮
              </Button>
              <Button
                variant="outlined"
                size="small"
                startIcon={<SlidersIcon sx={{ fontSize: 14 }} />}
                onClick={() => navigate({ to: "/settings" })}
              >
                整理规则
              </Button>
            </Box>
          </Box>
        ) : (
          <Box sx={{ p: 1.5, display: "flex", flexDirection: "column", gap: 1 }}>
            {filteredItems.map((item) => {
              const isSelected = drawerOpen && selectedItem?.id === item.id;
              return (
                <Box
                  key={item.id}
                  onClick={() => handleOpenInspector(item)}
                  sx={{
                    p: 1.5,
                    borderRadius: "16px",
                    border: `1.5px solid ${isSelected ? tokens.accent : "transparent"}`,
                    bgcolor: isSelected ? tokens.active : tokens.surfaceSubtle,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 1.25,
                    cursor: "pointer",
                    transition: "background-color 0.15s ease, border-color 0.15s ease",
                    "&:hover": { borderColor: isSelected ? tokens.accent : tokens.borderStrong },
                  }}
                >
                  <Box sx={{ minWidth: 0, flex: 1 }}>
                    <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                      <Typography variant="body2" className="mono" sx={{ fontWeight: 700 }}>
                        {item.code}
                      </Typography>
                      <Typography variant="caption" color="text.disabled" noWrap>
                        {item.actor}
                      </Typography>
                      <Typography variant="caption" className="mono" color="text.disabled" sx={{ ml: "auto", fontSize: "0.68rem" }}>
                        {item.timestamp}
                      </Typography>
                    </Box>
                    <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block", mt: 0.35 }}>
                      {item.title}
                    </Typography>
                  </Box>
                  {renderStatusBadge(item.status)}
                </Box>
              );
            })}
          </Box>
        )}
      </Paper>

      <InspectorDrawer item={selectedItem} open={drawerOpen} onClose={() => setDrawerOpen(false)} />

      <Dialog open={browserOpen} onClose={() => setBrowserOpen(false)} maxWidth="sm" fullWidth fullScreen={isMobile}>
        <DialogTitle
          sx={{
            px: 2.5,
            py: 1.5,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderBottom: `1px solid ${tokens.border}`,
          }}
        >
          <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
            浏览服务器目录
          </Typography>
          <IconButton size="small" onClick={() => setBrowserOpen(false)}>
            <CloseIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ p: 2 }}>
          <FileBrowser
            initialPath={activeMediaPath}
            selectionType="directory"
            onSelect={(paths) => {
              if (paths[0]) {
                setInspectedPath(paths[0]);
                showSuccess(`已定位目录: ${paths[0]}`);
              }
              setBrowserOpen(false);
            }}
          />
        </DialogContent>
      </Dialog>

      <Dialog
        open={successDialogOpen}
        onClose={() => setSuccessDialogOpen(false)}
        maxWidth="sm"
        fullWidth
        fullScreen={isMobile}
      >
        <DialogTitle
          sx={{
            px: 2.5,
            py: 1.5,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderBottom: `1px solid ${tokens.border}`,
          }}
        >
          <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
            成功刮削历史记录（success.txt）
          </Typography>
          <IconButton size="small" onClick={() => setSuccessDialogOpen(false)}>
            <CloseIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ p: 2 }}>
          <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 1.25 }}>
            每行一个已刮削路径，可按需删减行以允许重新刮削，点击保存生效。
          </Typography>
          <TextField
            multiline
            fullWidth
            minRows={12}
            maxRows={20}
            value={successText}
            onChange={(e) => setSuccessText(e.target.value)}
            placeholder="暂无成功刮削历史记录"
            slotProps={{ input: { className: "mono", sx: { fontSize: "0.8rem" } } }}
          />
        </DialogContent>
        <DialogActions
          sx={{ px: 2.5, py: 1.5, borderTop: `1px solid ${tokens.border}`, justifyContent: "space-between" }}
        >
          <Button
            size="small"
            color="error"
            variant="outlined"
            onClick={handleClearSuccessList}
            disabled={clearSuccessMut.isPending}
          >
            清空全部
          </Button>
          <Box sx={{ display: "flex", gap: 1 }}>
            <Button size="small" variant="outlined" onClick={() => setSuccessDialogOpen(false)}>
              取消
            </Button>
            <Button
              size="small"
              variant="contained"
              onClick={handleSaveSuccessList}
              disabled={updateSuccessMut.isPending}
            >
              {updateSuccessMut.isPending ? "保存中..." : "保存修改"}
            </Button>
          </Box>
        </DialogActions>
      </Dialog>

      <Dialog
        open={failedDialogOpen}
        onClose={() => setFailedDialogOpen(false)}
        maxWidth="sm"
        fullWidth
        fullScreen={isMobile}
      >
        <DialogTitle
          sx={{
            px: 2.5,
            py: 1.5,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderBottom: `1px solid ${tokens.border}`,
          }}
        >
          <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
            本次失败文件列表 ({failedItems.length})
          </Typography>
          <IconButton size="small" onClick={() => setFailedDialogOpen(false)}>
            <CloseIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ p: 2 }}>
          {failedItems.length === 0 ? (
            <Box sx={{ py: 6, textAlign: "center" }}>
              <Typography variant="body2" color="text.disabled">
                当前会话暂无失败记录
              </Typography>
            </Box>
          ) : (
            <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
              {failedItems.map((item, idx) => (
                <Box
                  key={`${item.path}-${idx}`}
                  sx={{
                    p: 1.35,
                    borderRadius: "14px",
                    bgcolor: tokens.surfaceSubtle,
                    border: `1px solid ${tokens.border}`,
                  }}
                >
                  <Typography variant="caption" className="mono" sx={{ wordBreak: "break-all", fontWeight: 700 }}>
                    {idx + 1}. {item.path}
                  </Typography>
                  <Typography variant="caption" sx={{ display: "block", color: tokens.err, mt: 0.35 }}>
                    {item.reason}
                  </Typography>
                </Box>
              ))}
            </Box>
          )}
        </DialogContent>
        <DialogActions
          sx={{ px: 2.5, py: 1.5, borderTop: `1px solid ${tokens.border}`, justifyContent: "space-between" }}
        >
          <Button
            size="small"
            variant="outlined"
            startIcon={<DownloadIcon sx={{ fontSize: 14 }} />}
            onClick={handleExportFailedTxt}
            disabled={failedItems.length === 0}
          >
            导出 .txt
          </Button>
          <Box sx={{ display: "flex", gap: 1 }}>
            <Button size="small" variant="outlined" onClick={() => setFailedDialogOpen(false)}>
              关闭
            </Button>
            <Button
              size="small"
              variant="contained"
              onClick={handleRetryFailed}
              disabled={failedItems.length === 0 || retryFailedMut.isPending}
            >
              一键重刮失败项
            </Button>
          </Box>
        </DialogActions>
      </Dialog>

      <HistoryDialog
        open={historyDialogOpen}
        onClose={() => setHistoryDialogOpen(false)}
        onInspectItem={(item) => handleOpenInspector(item)}
      />

      <ScrapePreviewDialog
        open={previewDialogOpen}
        onClose={() => setPreviewDialogOpen(false)}
        onStarted={() => {
          setRunning(true);
          statusQ.refetch();
        }}
      />

      <LibraryAuditDialog
        open={auditDialogOpen}
        onClose={() => setAuditDialogOpen(false)}
        onRescrapeStarted={() => {
          setRunning(true);
          statusQ.refetch();
        }}
      />

      <MultiSourcePickerDialog open={multiSourceDialogOpen} onClose={() => setMultiSourceDialogOpen(false)} />

      <ActorRadarDialog open={actorRadarDialogOpen} onClose={() => setActorRadarDialogOpen(false)} />

      <EmbyCollectionsDialog open={collectionsDialogOpen} onClose={() => setCollectionsDialogOpen(false)} />

      <MetadataVaultDialog
        open={vaultDialogOpen}
        onClose={() => setVaultDialogOpen(false)}
        onInspectItem={(item) => handleOpenInspector(item)}
      />
    </Box>
  );
}
