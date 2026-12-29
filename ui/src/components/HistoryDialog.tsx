import {
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  InputAdornment,
  List,
  ListItemButton,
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
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  apiClearHistory,
  apiDeleteHistoryRun,
  apiListHistoryItems,
  apiListHistoryRuns,
  type HistoryRecordItem,
} from "@/api/studioApi";
import { CloseIcon, RefreshIcon, SearchIcon, TrashIcon } from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";
import type { ScrapeQueueItem } from "@/store/scrapeStore";

interface HistoryDialogProps {
  open: boolean;
  onClose: () => void;
  onInspectItem: (item: ScrapeQueueItem) => void;
}

function historyToQueueItem(rec: HistoryRecordItem): ScrapeQueueItem {
  return {
    id: `hist-${rec.id}`,
    code: rec.number || `ITEM-${rec.id}`,
    title: rec.title || rec.number,
    originalTitle: rec.original_title || "",
    actor: rec.actor || "—",
    release: rec.release_date || "—",
    runtime: rec.runtime ? `${rec.runtime} min` : "—",
    studio: rec.studio || "—",
    series: rec.series || "—",
    definition: rec.definition || "—",
    website: rec.website || "—",
    status: rec.status === "succ" ? "done" : "failed",
    tags: rec.tags
      ? rec.tags
          .split(/[,，/]/)
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 6)
      : [],
    filePath: rec.file_path || "—",
    outputPath: rec.output_path || "—",
    posterPath: rec.poster_path || "",
    thumbPath: rec.thumb_path || "",
    posterUrl: rec.poster_url || "",
    thumbUrl: rec.thumb_url || "",
    posterSize: "",
    outline: rec.outline || "",
    timestamp: rec.created_at.slice(11, 19) || rec.created_at,
  };
}

export function HistoryDialog({ open, onClose, onInspectItem }: HistoryDialogProps) {
  const { resolvedMode } = useTheme();
  const muiTheme = useMuiTheme();
  const isMobile = useMediaQuery(muiTheme.breakpoints.down("md"));
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const { showSuccess, showError } = useToast();
  const queryClient = useQueryClient();

  const [selectedRunId, setSelectedRunId] = useState<number | null>(null);
  const [statusFilter, setStatusFilter] = useState<"all" | "succ" | "fail">("all");
  const [query, setQuery] = useState("");

  const runsQ = useQuery({
    queryKey: ["historyRuns"],
    queryFn: () => apiListHistoryRuns(40, 0),
    enabled: open,
    retry: false,
  });

  const itemsQ = useQuery({
    queryKey: ["historyItems", selectedRunId, statusFilter, query],
    queryFn: () =>
      apiListHistoryItems({
        run_id: selectedRunId ?? undefined,
        status: statusFilter === "all" ? undefined : statusFilter,
        q: query.trim() || undefined,
        limit: 150,
      }),
    enabled: open,
    retry: false,
  });

  const deleteRunMut = useMutation({ mutationFn: apiDeleteHistoryRun });
  const clearAllMut = useMutation({ mutationFn: apiClearHistory });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["historyRuns"] });
    queryClient.invalidateQueries({ queryKey: ["historyItems"] });
    queryClient.invalidateQueries({ queryKey: ["historySummary"] });
  };

  const handleDeleteRun = async (runId: number) => {
    try {
      await deleteRunMut.mutateAsync(runId);
      if (selectedRunId === runId) setSelectedRunId(null);
      refresh();
      showSuccess(`已删除历史批次 #${runId}`);
    } catch (e) {
      showError(`删除失败: ${e}`);
    }
  };

  const handleClearAll = async () => {
    try {
      await clearAllMut.mutateAsync();
      setSelectedRunId(null);
      refresh();
      showSuccess("已清空全部 SQLite 历史记录");
    } catch (e) {
      showError(`清空失败: ${e}`);
    }
  };

  const runs = runsQ.data?.runs || [];
  const items = itemsQ.data?.items || [];

  return (
    <Dialog open={open} onClose={onClose} maxWidth="lg" fullWidth fullScreen={isMobile}>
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
          <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
            SQLite 任务批次与历史明细
          </Typography>
          <Typography variant="caption" color="text.secondary">
            持久化记录每次手动/定时刮削的批次统计与明细；点击任意明细行可在检视抽屉查看 NFO 与远程封面
          </Typography>
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
          <Tooltip title="刷新">
            <IconButton size="small" onClick={refresh}>
              <RefreshIcon sx={{ fontSize: 16 }} />
            </IconButton>
          </Tooltip>
          <IconButton size="small" onClick={onClose}>
            <CloseIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </Box>
      </DialogTitle>

      <DialogContent
        sx={{
          p: 2,
          display: "grid",
          gridTemplateColumns: { xs: "1fr", md: "270px minmax(0, 1fr)" },
          gap: 2,
          minHeight: 460,
        }}
      >
        {/* Left: Batch Runs List */}
        <Box
          sx={{
            border: `1px solid ${tokens.border}`,
            borderRadius: 1.5,
            overflow: "hidden",
            display: "flex",
            flexDirection: "column",
          }}
        >
          <Box sx={{ px: 1.5, py: 1, borderBottom: `1px solid ${tokens.border}`, bgcolor: tokens.surfaceSubtle }}>
            <Typography variant="caption" sx={{ fontWeight: 600, color: "text.secondary" }}>
              历史批次 ({runs.length})
            </Typography>
          </Box>
          <List dense disablePadding sx={{ overflow: "auto", maxHeight: 420, flex: 1 }}>
            <ListItemButton selected={selectedRunId === null} onClick={() => setSelectedRunId(null)} sx={{ py: 0.9 }}>
              <Typography variant="body2" sx={{ fontSize: "0.8rem", fontWeight: selectedRunId === null ? 600 : 400 }}>
                全部批次明细
              </Typography>
            </ListItemButton>
            {runs.map((r) => (
              <ListItemButton
                key={r.id}
                selected={selectedRunId === r.id}
                onClick={() => setSelectedRunId(r.id)}
                sx={{
                  py: 1,
                  px: 1.25,
                  borderTop: `1px solid ${tokens.border}`,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "stretch",
                  gap: 0.4,
                }}
              >
                <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 0.5 }}>
                  <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
                    <Typography variant="caption" className="mono" sx={{ fontWeight: 600 }}>
                      #{r.id}
                    </Typography>
                    <Chip
                      size="small"
                      label={r.trigger_mode === "scheduled" ? "定时" : "手动"}
                      variant="outlined"
                      sx={{ height: 18, fontSize: "0.64rem" }}
                    />
                    <Chip
                      size="small"
                      label={r.storage_type === "webdav" ? "WebDAV" : "本地"}
                      variant="outlined"
                      sx={{ height: 18, fontSize: "0.64rem" }}
                    />
                  </Box>
                  <IconButton
                    size="small"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteRun(r.id);
                    }}
                  >
                    <TrashIcon sx={{ fontSize: 12 }} />
                  </IconButton>
                </Box>
                <Typography variant="caption" color="text.secondary" className="mono" sx={{ fontSize: "0.7rem" }}>
                  {r.started_at.replace("T", " ")} · {r.duration_sec}s
                </Typography>
                <Typography variant="caption" className="mono" sx={{ fontSize: "0.7rem" }}>
                  总 {r.total_count} · <span style={{ color: tokens.ok }}>成 {r.success_count}</span> ·{" "}
                  <span style={{ color: r.failed_count > 0 ? tokens.err : undefined }}>败 {r.failed_count}</span>
                </Typography>
              </ListItemButton>
            ))}
          </List>
        </Box>

        {/* Right: Searchable Items Table */}
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1.25, minWidth: 0 }}>
          <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1 }}>
            <TextField
              size="small"
              placeholder="搜索番号 / 标题 / 演员 / 路径..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              sx={{ flex: 1, minWidth: 200 }}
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
            {(
              [
                ["all", "全部"],
                ["succ", "成功"],
                ["fail", "失败"],
              ] as const
            ).map(([k, label]) => (
              <Chip
                key={k}
                size="small"
                label={label}
                variant={statusFilter === k ? "filled" : "outlined"}
                color={statusFilter === k ? "primary" : "default"}
                onClick={() => setStatusFilter(k)}
                sx={{ height: 26, fontSize: "0.72rem" }}
              />
            ))}
          </Box>

          {itemsQ.isLoading ? (
            <Box sx={{ py: 8, display: "flex", justifyContent: "center" }}>
              <CircularProgress size={22} />
            </Box>
          ) : (
            <TableContainer sx={{ border: `1px solid ${tokens.border}`, borderRadius: 1.5, maxHeight: 380 }}>
              <Table size="small" stickyHeader sx={{ tableLayout: "fixed" }}>
                <TableHead>
                  <TableRow>
                    <TableCell sx={{ width: 112 }}>番号</TableCell>
                    <TableCell>标题 / 路径</TableCell>
                    <TableCell sx={{ width: 96 }}>演员</TableCell>
                    <TableCell sx={{ width: 68 }}>状态</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {items.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={4} align="center" sx={{ py: 6 }}>
                        <Typography variant="caption" color="text.disabled">
                          暂无持久化刮削历史记录（完成一次刮削后将自动入库）
                        </Typography>
                      </TableCell>
                    </TableRow>
                  ) : (
                    items.map((rec) => (
                      <TableRow
                        key={rec.id}
                        hover
                        onClick={() => {
                          onInspectItem(historyToQueueItem(rec));
                          onClose();
                        }}
                        sx={{ cursor: "pointer" }}
                      >
                        <TableCell>
                          <Typography variant="caption" className="mono" sx={{ fontWeight: 600 }}>
                            {rec.number || "—"}
                          </Typography>
                        </TableCell>
                        <TableCell sx={{ overflow: "hidden" }}>
                          <Typography variant="body2" noWrap sx={{ fontSize: "0.78rem" }}>
                            {rec.title || rec.file_path}
                          </Typography>
                          <Typography
                            variant="caption"
                            color="text.disabled"
                            className="mono"
                            noWrap
                            sx={{ display: "block", fontSize: "0.68rem" }}
                          >
                            {rec.file_path}
                          </Typography>
                        </TableCell>
                        <TableCell sx={{ overflow: "hidden" }}>
                          <Typography variant="caption" noWrap color="text.secondary">
                            {rec.actor || "—"}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          <Typography
                            variant="caption"
                            sx={{ fontWeight: 600, color: rec.status === "succ" ? tokens.ok : tokens.err }}
                          >
                            {rec.status === "succ" ? "成功" : "失败"}
                          </Typography>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </Box>
      </DialogContent>

      <DialogActions
        sx={{ px: 2.5, py: 1.5, borderTop: `1px solid ${tokens.border}`, justifyContent: "space-between" }}
      >
        <Button
          size="small"
          color="error"
          variant="outlined"
          disabled={runs.length === 0 || clearAllMut.isPending}
          onClick={handleClearAll}
        >
          清空全部历史
        </Button>
        <Button size="small" variant="contained" onClick={onClose}>
          关闭
        </Button>
      </DialogActions>
    </Dialog>
  );
}
