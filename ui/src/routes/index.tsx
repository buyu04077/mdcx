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
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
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
import { getCurrentConfigOptions } from "@/client/@tanstack/react-query.gen";
import { FileBrowser } from "@/components/FileBrowser";
import { HistoryDialog } from "@/components/HistoryDialog";
import { InspectorDrawer } from "@/components/InspectorDrawer";
import {
  CloseIcon,
  CloudIcon,
  DownloadIcon,
  FolderIcon,
  ListIcon,
  PlayIcon,
  RefreshIcon,
  SearchIcon,
  SlidersIcon,
  StopIcon,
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
  const { resolvedMode } = useTheme();
  const muiTheme = useMuiTheme();
  const isMobile = useMediaQuery(muiTheme.breakpoints.down("md"));
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const navigate = useNavigate();
  const { showInfo, showSuccess, showError } = useToast();

  const items = useScrapeStore((s) => s.items);
  const progress = useScrapeStore((s) => s.progress);
  const isRunning = useScrapeStore((s) => s.isRunning);
  const statusText = useScrapeStore((s) => s.statusText);
  const setRunning = useScrapeStore((s) => s.setRunning);
  const clearQueue = useScrapeStore((s) => s.clearQueue);

  const configQ = useQuery({ ...getCurrentConfigOptions(), retry: false });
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

  // Success & Failed history dialogs
  const [successDialogOpen, setSuccessDialogOpen] = useState(false);
  const [successText, setSuccessText] = useState("");
  const [failedDialogOpen, setFailedDialogOpen] = useState(false);
  const [failedItems, setFailedItems] = useState<{ path: string; reason: string }[]>([]);
  const [historyDialogOpen, setHistoryDialogOpen] = useState(false);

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
  const runningNow = isRunning || Boolean(statusQ.data?.running);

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

  const renderStatus = (status: QueueItemStatus) => {
    const map = {
      done: { label: "成功", color: tokens.ok },
      failed: { label: "失败", color: tokens.err },
      running: { label: "处理中", color: tokens.warn },
    }[status];
    return (
      <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.85, justifyContent: "flex-end" }}>
        <Box
          component="span"
          className={status === "running" ? "obsidian-pulse" : undefined}
          sx={{ width: 6, height: 6, borderRadius: "50%", bgcolor: map.color }}
        />
        <Typography variant="caption" sx={{ color: map.color, fontWeight: 500 }}>
          {map.label}
        </Typography>
      </Box>
    );
  };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
      {/* Top KPI + Hairline Progress Card */}
      <Paper sx={{ overflow: "hidden" }}>
        <Box
          sx={{
            px: 2.5,
            py: 2,
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 2,
          }}
        >
          {/* Left: Directory & Status */}
          <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 2.5, minWidth: 0 }}>
            <Box sx={{ minWidth: 0 }}>
              <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, mb: 0.4 }}>
                <Typography variant="caption" sx={{ color: "text.disabled" }}>
                  待刮削目录
                </Typography>
                {configuredMediaPaths.length > 1 && (
                  <Tooltip title={configuredMediaPaths.join("\n")}>
                    <Chip
                      size="small"
                      label={`共 ${configuredMediaPaths.length} 个`}
                      variant="outlined"
                      className="mono"
                      sx={{ height: 18, fontSize: "0.66rem" }}
                    />
                  </Tooltip>
                )}
                {drainSourceEnabled && (
                  <Chip
                    size="small"
                    label="源目录仅留失败视频·其余删除"
                    variant="outlined"
                    sx={{ height: 18, fontSize: "0.66rem", color: tokens.ok, borderColor: tokens.border }}
                  />
                )}
                {schedulerQ.data && (
                  <Chip
                    size="small"
                    label={
                      schedulerQ.data.enabled ? `定时巡检: 每 ${schedulerQ.data.interval_minutes}m` : "定时巡检: 关闭"
                    }
                    variant="outlined"
                    onClick={() => navigate({ to: "/settings" })}
                    sx={{
                      height: 18,
                      fontSize: "0.66rem",
                      cursor: "pointer",
                      color: schedulerQ.data.enabled ? tokens.ok : "text.disabled",
                      borderColor: tokens.border,
                    }}
                  />
                )}
              </Box>
              <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                {activeMediaPath.startsWith("webdav://") ? (
                  <Chip
                    size="small"
                    icon={<CloudIcon sx={{ fontSize: 13 }} />}
                    label="WebDAV 远程"
                    color="primary"
                    sx={{ height: 22, fontSize: "0.7rem" }}
                  />
                ) : (
                  <FolderIcon sx={{ fontSize: 14, color: "text.secondary" }} />
                )}
                <Tooltip title={configuredMediaPaths.join("\n")}>
                  <Typography variant="body2" className="mono" sx={{ fontWeight: 500 }}>
                    {activeMediaPath}
                    {configuredMediaPaths.length > 1 ? ` (+${configuredMediaPaths.length - 1})` : ""}
                  </Typography>
                </Tooltip>
                <Button
                  size="small"
                  variant="text"
                  onClick={() => setBrowserOpen(true)}
                  sx={{ px: 1, py: 0.15, minWidth: "auto", fontSize: "0.72rem" }}
                >
                  浏览
                </Button>
                <Button
                  size="small"
                  variant="text"
                  onClick={() => navigate({ to: "/files" })}
                  sx={{ px: 1, py: 0.15, minWidth: "auto", fontSize: "0.72rem" }}
                >
                  NAS 管理
                </Button>
                <Button
                  size="small"
                  variant="text"
                  onClick={() => navigate({ to: "/settings" })}
                  sx={{ px: 1, py: 0.15, minWidth: "auto", fontSize: "0.72rem" }}
                >
                  配置目录
                </Button>
              </Box>
              <Typography
                variant="caption"
                color="text.disabled"
                className="mono"
                sx={{ display: "block", mt: 0.35, fontSize: "0.7rem" }}
              >
                成功 → {activeSuccessFolder} · 失败视频以单独文件保留在原待刮削目录
              </Typography>
            </Box>

            <Box
              sx={{
                display: { xs: "none", md: "flex" },
                alignItems: "center",
                gap: 2.5,
                pl: 2.5,
                borderLeft: `1px solid ${tokens.border}`,
              }}
            >
              <Box>
                <Typography variant="caption" sx={{ color: "text.disabled", display: "block" }}>
                  队列总数
                </Typography>
                <Typography variant="subtitle1" className="mono tabular-nums" sx={{ fontWeight: 600 }}>
                  {counts.all}
                </Typography>
              </Box>
              <Box>
                <Typography variant="caption" sx={{ color: "text.disabled", display: "block" }}>
                  成功
                </Typography>
                <Typography
                  variant="subtitle1"
                  className="mono tabular-nums"
                  sx={{ fontWeight: 600, color: tokens.ok }}
                >
                  {counts.done}
                </Typography>
              </Box>
              <Box>
                <Typography variant="caption" sx={{ color: "text.disabled", display: "block" }}>
                  失败
                </Typography>
                <Typography
                  variant="subtitle1"
                  className="mono tabular-nums"
                  sx={{ fontWeight: 600, color: counts.failed > 0 ? tokens.err : "text.secondary" }}
                >
                  {counts.failed}
                </Typography>
              </Box>
              <Box>
                <Typography variant="caption" sx={{ color: "text.disabled", display: "block" }}>
                  进度
                </Typography>
                <Typography variant="subtitle1" className="mono tabular-nums" sx={{ fontWeight: 600 }}>
                  {progress}%
                </Typography>
              </Box>
            </Box>
          </Box>

          {/* Right: History Lists, Filter Pills & Search */}
          <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1 }}>
            <Button
              variant="outlined"
              size="small"
              startIcon={<ListIcon sx={{ fontSize: 13 }} />}
              onClick={() => setHistoryDialogOpen(true)}
            >
              任务历史 ({historySummaryQ.data?.total_runs ?? 0})
            </Button>
            <Button variant="outlined" size="small" onClick={handleOpenSuccessDialog}>
              成功记录 ({statusQ.data?.success_count ?? 0})
            </Button>
            <Button
              variant="outlined"
              size="small"
              onClick={handleOpenFailedDialog}
              sx={{
                color: (statusQ.data?.failed_count ?? 0) > 0 ? tokens.err : "text.secondary",
              }}
            >
              失败列表 ({statusQ.data?.failed_count ?? 0})
            </Button>

            {(statusQ.data?.remain_count ?? 0) > 0 && !runningNow && (
              <Button
                variant="outlined"
                size="small"
                startIcon={<RefreshIcon sx={{ fontSize: 13 }} />}
                onClick={() => handleStartScrape(true)}
              >
                续刮剩余 ({statusQ.data?.remain_count})
              </Button>
            )}

            <Box
              sx={{
                display: "inline-flex",
                p: 0.4,
                borderRadius: 2,
                bgcolor: tokens.surfaceSubtle,
                border: `1px solid ${tokens.border}`,
                gap: 0.25,
              }}
            >
              {(
                [
                  { id: "all", label: "全部", count: counts.all },
                  { id: "done", label: "成功", count: counts.done },
                  { id: "running", label: "处理中", count: counts.running },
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
                      px: 1.15,
                      py: 0.3,
                      minWidth: "auto",
                      borderRadius: 1.5,
                      bgcolor: active ? tokens.active : "transparent",
                      color: active ? "text.primary" : "text.disabled",
                      fontWeight: active ? 600 : 450,
                      "&:hover": { bgcolor: active ? tokens.active : tokens.hover },
                    }}
                  >
                    {tab.label}
                    <Box component="span" className="mono tabular-nums" sx={{ ml: 0.5, opacity: 0.7 }}>
                      {tab.count}
                    </Box>
                  </Button>
                );
              })}
            </Box>

            <TextField
              size="small"
              placeholder="筛选番号 / 标题 / 演员..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              sx={{ width: { xs: "100%", sm: 190 } }}
              slotProps={{
                input: {
                  startAdornment: (
                    <InputAdornment position="start">
                      <SearchIcon sx={{ fontSize: 14, color: "text.disabled" }} />
                    </InputAdornment>
                  ),
                },
              }}
            />

            {items.length > 0 && (
              <Tooltip title="清空当前会话结果队列">
                <IconButton size="small" onClick={clearQueue}>
                  <TrashIcon sx={{ fontSize: 15 }} />
                </IconButton>
              </Tooltip>
            )}
          </Box>
        </Box>

        {/* 2px Hairline Progress Bar */}
        <Box sx={{ height: 2, width: "100%", bgcolor: tokens.surfaceSubtle }}>
          <Box
            sx={{
              height: "100%",
              width: `${progress}%`,
              bgcolor: tokens.accent,
              transition: "width 0.3s ease",
            }}
          />
        </Box>
      </Paper>

      {/* A1 Full-Width Queue Table / Mobile Cards (Zero Default Images) */}
      <TableContainer component={Paper} sx={{ overflowX: "auto" }}>
        {filteredItems.length === 0 ? (
          <Box
            sx={{
              py: { xs: 6, md: 10 },
              px: { xs: 2, md: 3 },
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              textAlign: "center",
              gap: 1.5,
            }}
          >
            <Box
              sx={{
                width: 40,
                height: 40,
                borderRadius: 2,
                bgcolor: tokens.surfaceSubtle,
                border: `1px solid ${tokens.border}`,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "text.secondary",
                mb: 0.5,
              }}
            >
              {runningNow ? <StopIcon sx={{ fontSize: 15 }} /> : <PlayIcon sx={{ fontSize: 16 }} />}
            </Box>
            <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
              {items.length === 0 ? (runningNow ? "刮削任务运行中..." : "刮削队列空闲") : "没有匹配的记录"}
            </Typography>
            <Typography variant="body2" sx={{ color: "text.disabled", maxWidth: 460 }}>
              {items.length === 0
                ? `当前工作台采用无图极简模式（状态：${statusText}）。点击下方启动刮削后，结果会实时流式呈现在此列表中；点击任意项可打开检视器查看元数据、在线编辑 NFO、单条重刮与按需预览封面。`
                : "尝试清空筛选词或切换状态分类。"}
            </Typography>
            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1, mt: 1, justifyContent: "center" }}>
              {runningNow ? (
                <Button
                  variant="outlined"
                  size="small"
                  startIcon={<StopIcon sx={{ fontSize: 13 }} />}
                  onClick={handleStopScrape}
                  disabled={stopScrape.isPending}
                  sx={{ borderColor: tokens.err, color: tokens.err }}
                >
                  {stopScrape.isPending ? "停止中..." : "停止当前刮削"}
                </Button>
              ) : (
                <Button
                  variant="contained"
                  size="small"
                  startIcon={<PlayIcon sx={{ fontSize: 13 }} />}
                  onClick={() => handleStartScrape(false)}
                  disabled={startScrape.isPending}
                >
                  {startScrape.isPending ? "正在启动..." : "开始刮削"}
                </Button>
              )}
              <Button
                variant="outlined"
                size="small"
                startIcon={<FolderIcon sx={{ fontSize: 14 }} />}
                onClick={() => setBrowserOpen(true)}
              >
                浏览服务器目录
              </Button>
              <Button
                variant="outlined"
                size="small"
                startIcon={<WrenchIcon sx={{ fontSize: 14 }} />}
                onClick={() => navigate({ to: "/tool" })}
              >
                单文件 / 工具箱
              </Button>
              <Button
                variant="outlined"
                size="small"
                startIcon={<SlidersIcon sx={{ fontSize: 14 }} />}
                onClick={() => navigate({ to: "/settings" })}
              >
                配置目录与规则
              </Button>
            </Box>
          </Box>
        ) : isMobile ? (
          <Box sx={{ p: 1.25, display: "flex", flexDirection: "column", gap: 1 }}>
            {filteredItems.map((item) => {
              const isSelected = drawerOpen && selectedItem?.id === item.id;
              return (
                <Box
                  key={item.id}
                  onClick={() => handleOpenInspector(item)}
                  sx={{
                    p: 1.35,
                    borderRadius: 1.75,
                    border: `1px solid ${isSelected ? tokens.borderStrong : tokens.border}`,
                    bgcolor: isSelected ? tokens.active : tokens.surfaceSubtle,
                    display: "flex",
                    flexDirection: "column",
                    gap: 0.55,
                    cursor: "pointer",
                  }}
                >
                  <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                    <Typography variant="body2" className="mono" sx={{ fontWeight: 700 }}>
                      {item.code}
                    </Typography>
                    {renderStatus(item.status)}
                  </Box>
                  <Typography
                    variant="body2"
                    sx={{
                      fontSize: "0.82rem",
                      fontWeight: 500,
                      display: "-webkit-box",
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: "vertical",
                      overflow: "hidden",
                    }}
                  >
                    {item.title}
                  </Typography>
                  <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1, mt: 0.25 }}>
                    <Typography variant="caption" color="text.secondary" noWrap sx={{ flex: 1 }}>
                      {item.actor}
                    </Typography>
                    <Typography variant="caption" className="mono tabular-nums" color="text.disabled">
                      {item.timestamp}
                    </Typography>
                  </Box>
                </Box>
              );
            })}
          </Box>
        ) : (
          <Table size="small" aria-label="scrape queue table">
            <TableHead>
              <TableRow>
                <TableCell sx={{ width: 130 }}>番号</TableCell>
                <TableCell>标题</TableCell>
                <TableCell sx={{ width: 160, display: { xs: "none", md: "table-cell" } }}>演员</TableCell>
                <TableCell sx={{ width: 200, display: { xs: "none", sm: "table-cell" } }}>规格 / 标签</TableCell>
                <TableCell align="right" sx={{ width: 88, display: { xs: "none", sm: "table-cell" } }}>
                  时间
                </TableCell>
                <TableCell align="right" sx={{ width: 92 }}>
                  状态
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {filteredItems.map((item) => {
                const isSelected = drawerOpen && selectedItem?.id === item.id;
                return (
                  <TableRow
                    key={item.id}
                    hover
                    onClick={() => handleOpenInspector(item)}
                    sx={{
                      cursor: "pointer",
                      bgcolor: isSelected ? tokens.active : "transparent",
                      "&:last-child td": { borderBottom: 0 },
                    }}
                  >
                    <TableCell>
                      <Typography variant="body2" className="mono" sx={{ fontWeight: 600 }}>
                        {item.code}
                      </Typography>
                    </TableCell>
                    <TableCell sx={{ maxWidth: 380 }}>
                      <Typography
                        variant="body2"
                        sx={{
                          fontWeight: 500,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {item.title}
                      </Typography>
                    </TableCell>
                    <TableCell sx={{ display: { xs: "none", md: "table-cell" }, maxWidth: 160 }}>
                      <Typography
                        variant="caption"
                        sx={{
                          color: "text.secondary",
                          display: "block",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {item.actor}
                      </Typography>
                    </TableCell>
                    <TableCell sx={{ display: { xs: "none", sm: "table-cell" } }}>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, overflow: "hidden" }}>
                        {item.tags.slice(0, 2).map((tag) => (
                          <Chip key={tag} label={tag} size="small" variant="outlined" />
                        ))}
                      </Box>
                    </TableCell>
                    <TableCell align="right" sx={{ display: { xs: "none", sm: "table-cell" } }}>
                      <Typography variant="caption" className="mono tabular-nums" sx={{ color: "text.disabled" }}>
                        {item.timestamp}
                      </Typography>
                    </TableCell>
                    <TableCell align="right">{renderStatus(item.status)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </TableContainer>

      {filteredItems.length > 0 && (
        <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", px: 0.5 }}>
          <Typography variant="caption" sx={{ color: "text.disabled" }}>
            点击任意一行滑出右侧检视器（支持编辑 NFO / 单条重刮 / 封面按住偷看，按 H 键全局隐藏）
          </Typography>
          <Typography variant="caption" className="mono tabular-nums" sx={{ color: "text.disabled" }}>
            显示 {filteredItems.length} / {items.length}
          </Typography>
        </Box>
      )}

      {/* A1 Slide-Over Inspector Drawer */}
      <InspectorDrawer item={selectedItem} open={drawerOpen} onClose={() => setDrawerOpen(false)} />

      {/* Server Directory Browser Dialog */}
      <Dialog open={browserOpen} onClose={() => setBrowserOpen(false)} maxWidth="md" fullWidth fullScreen={isMobile}>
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
          <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
            浏览服务器目录
          </Typography>
          <IconButton size="small" onClick={() => setBrowserOpen(false)}>
            <CloseIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ p: 2.5 }}>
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

      {/* Success History List Dialog (success.txt) */}
      <Dialog open={successDialogOpen} onClose={() => setSuccessDialogOpen(false)} maxWidth="md" fullWidth fullScreen={isMobile}>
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
          <Box>
            <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
              已刮削成功文件列表 (success.txt)
            </Typography>
            <Typography variant="caption" sx={{ color: "text.disabled" }}>
              在此列表中的文件下次刮削将被自动跳过，每行一条路径，可直接编辑保存或清空
            </Typography>
          </Box>
          <IconButton size="small" onClick={() => setSuccessDialogOpen(false)}>
            <CloseIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ p: 2.5 }}>
          <TextField
            multiline
            fullWidth
            minRows={10}
            maxRows={18}
            placeholder="暂无成功刮削历史记录"
            value={successText}
            onChange={(e) => setSuccessText(e.target.value)}
            slotProps={{ input: { className: "mono", sx: { fontSize: "0.78rem" } } }}
          />
        </DialogContent>
        <DialogActions
          sx={{ px: 2.5, py: 1.5, borderTop: `1px solid ${tokens.border}`, justifyContent: "space-between" }}
        >
          <Button
            variant="outlined"
            size="small"
            color="error"
            startIcon={<TrashIcon sx={{ fontSize: 13 }} />}
            onClick={handleClearSuccessList}
            disabled={clearSuccessMut.isPending}
          >
            清空全部记录
          </Button>
          <Box sx={{ display: "flex", gap: 1 }}>
            <Button variant="outlined" size="small" onClick={() => setSuccessDialogOpen(false)}>
              取消
            </Button>
            <Button
              variant="contained"
              size="small"
              onClick={handleSaveSuccessList}
              disabled={updateSuccessMut.isPending}
            >
              {updateSuccessMut.isPending ? "保存中..." : "保存列表"}
            </Button>
          </Box>
        </DialogActions>
      </Dialog>

      {/* Failed List Dialog */}
      <Dialog open={failedDialogOpen} onClose={() => setFailedDialogOpen(false)} maxWidth="md" fullWidth>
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
          <Box>
            <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
              失败文件列表 ({failedItems.length})
            </Typography>
            <Typography variant="caption" sx={{ color: "text.disabled" }}>
              查看本次刮削失败路径及原因，支持一键重刮或导出 .txt 排查
            </Typography>
          </Box>
          <IconButton size="small" onClick={() => setFailedDialogOpen(false)}>
            <CloseIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ p: 2.5 }}>
          {failedItems.length === 0 ? (
            <Box sx={{ py: 6, textAlign: "center" }}>
              <Typography variant="caption" color="text.disabled">
                当前没有失败文件记录
              </Typography>
            </Box>
          ) : (
            <Box sx={{ display: "flex", flexDirection: "column", gap: 1, maxHeight: 380, overflowY: "auto" }}>
              {failedItems.map((fi) => (
                <Box
                  key={`${fi.path}-${fi.reason}`}
                  sx={{
                    p: 1.25,
                    borderRadius: 1.5,
                    bgcolor: tokens.surfaceSubtle,
                    border: `1px solid ${tokens.border}`,
                  }}
                >
                  <Typography variant="caption" className="mono" sx={{ display: "block", wordBreak: "break-all" }}>
                    {fi.path}
                  </Typography>
                  <Typography variant="caption" sx={{ color: tokens.err, display: "block", mt: 0.4 }}>
                    {fi.reason}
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
            variant="outlined"
            size="small"
            startIcon={<DownloadIcon sx={{ fontSize: 13 }} />}
            onClick={handleExportFailedTxt}
            disabled={failedItems.length === 0}
          >
            导出 .txt
          </Button>
          <Box sx={{ display: "flex", gap: 1 }}>
            <Button variant="outlined" size="small" onClick={() => setFailedDialogOpen(false)}>
              关闭
            </Button>
            <Button
              variant="contained"
              size="small"
              startIcon={<RefreshIcon sx={{ fontSize: 13 }} />}
              onClick={handleRetryFailed}
              disabled={failedItems.length === 0 || retryFailedMut.isPending}
            >
              {retryFailedMut.isPending ? "启动中..." : "一键重刮失败列表"}
            </Button>
          </Box>
        </DialogActions>
      </Dialog>

      {/* SQLite Task Runs & Items History Dialog */}
      <HistoryDialog
        open={historyDialogOpen}
        onClose={() => setHistoryDialogOpen(false)}
        onInspectItem={(histItem) => handleOpenInspector(histItem)}
      />
    </Box>
  );
}
