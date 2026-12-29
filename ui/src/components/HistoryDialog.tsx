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
import { ChevronRightIcon, CloseIcon, RefreshIcon, SearchIcon, TrashIcon } from "@/components/ObsidianIcons";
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
  const isMobile = useMediaQuery(muiTheme.breakpoints.down("sm"), { noSsr: true });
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
      showSuccess("已清空全部历史记录");
    } catch (e) {
      showError(`清空失败: ${e}`);
    }
  };

  const runs = runsQ.data?.runs || [];
  const items = itemsQ.data?.items || [];
  const activeRun = runs.find((r) => r.id === selectedRunId) || null;

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth fullScreen={isMobile}>
      <DialogTitle
        sx={{
          px: 2.25,
          py: 1.5,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          borderBottom: `1px solid ${tokens.border}`,
        }}
      >
        <Box>
          <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
            刮削任务历史
          </Typography>
          <Typography variant="caption" color="text.secondary">
            点击任意条目可在检视抽屉查看元数据、编辑 NFO 与预览封面
          </Typography>
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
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

      <DialogContent sx={{ p: 2, display: "flex", flexDirection: "column", gap: 1.5 }}>
        {/* Wrapping Batch Run Selector Chips */}
        <Box sx={{ display: "flex", flexDirection: "column", gap: 0.75 }}>
          <Typography variant="caption" color="text.disabled" sx={{ fontWeight: 600 }}>
            历史批次 ({runs.length})
          </Typography>
          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.65 }}>
            <Chip
              size="small"
              label="全部批次"
              onClick={() => setSelectedRunId(null)}
              sx={{
                height: 28,
                fontSize: "0.73rem",
                fontWeight: selectedRunId === null ? 700 : 500,
                bgcolor: selectedRunId === null ? tokens.accent : tokens.surfaceSubtle,
                color: selectedRunId === null ? "#ffffff" : "text.secondary",
                "&:hover": { bgcolor: selectedRunId === null ? tokens.accent : tokens.hover },
              }}
            />
            {runs.slice(0, 12).map((r) => {
              const active = selectedRunId === r.id;
              return (
                <Chip
                  key={r.id}
                  size="small"
                  className="mono"
                  label={`#${r.id} · ${r.success_count}/${r.total_count}`}
                  onClick={() => setSelectedRunId(r.id)}
                  sx={{
                    height: 28,
                    fontSize: "0.72rem",
                    fontWeight: active ? 700 : 500,
                    bgcolor: active ? tokens.accent : tokens.surfaceSubtle,
                    color: active ? "#ffffff" : "text.secondary",
                    "&:hover": { bgcolor: active ? tokens.accent : tokens.hover },
                  }}
                />
              );
            })}
          </Box>

          {activeRun && (
            <Box
              sx={{
                px: 1.4,
                py: 0.9,
                borderRadius: "12px",
                bgcolor: tokens.surfaceSubtle,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: 1,
              }}
            >
              <Box>
                <Typography variant="caption" className="mono" sx={{ fontWeight: 700, display: "block" }}>
                  批次 #{activeRun.id} · {activeRun.trigger_mode === "scheduled" ? "定时" : "手动"} ·{" "}
                  {activeRun.storage_type === "webdav" ? "WebDAV" : "本地"}
                </Typography>
                <Typography variant="caption" color="text.secondary" className="mono">
                  {activeRun.started_at.replace("T", " ")} · {activeRun.duration_sec}s · 成 {activeRun.success_count} /
                  败 {activeRun.failed_count}
                </Typography>
              </Box>
              <Button
                size="small"
                color="error"
                variant="text"
                startIcon={<TrashIcon sx={{ fontSize: 13 }} />}
                onClick={() => handleDeleteRun(activeRun.id)}
              >
                删此批次
              </Button>
            </Box>
          )}
        </Box>

        {/* Search & Status Filter */}
        <Box sx={{ display: "flex", flexDirection: "column", gap: 0.9 }}>
          <TextField
            size="small"
            fullWidth
            placeholder="搜索番号 / 标题 / 演员 / 路径..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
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
          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.65 }}>
            {(
              [
                ["all", "全部"],
                ["succ", "成功"],
                ["fail", "失败"],
              ] as const
            ).map(([k, label]) => {
              const active = statusFilter === k;
              return (
                <Chip
                  key={k}
                  size="small"
                  label={label}
                  onClick={() => setStatusFilter(k)}
                  sx={{
                    height: 27,
                    fontSize: "0.73rem",
                    fontWeight: active ? 700 : 500,
                    bgcolor: active ? tokens.accent : tokens.surfaceSubtle,
                    color: active ? "#ffffff" : "text.secondary",
                    "&:hover": { bgcolor: active ? tokens.accent : tokens.hover },
                  }}
                />
              );
            })}
          </Box>
        </Box>

        {/* Unified History Record Cards (Zero PC Table) */}
        {itemsQ.isLoading ? (
          <Box sx={{ py: 8, display: "flex", justifyContent: "center" }}>
            <CircularProgress size={22} />
          </Box>
        ) : items.length === 0 ? (
          <Box sx={{ py: 6, textAlign: "center" }}>
            <Typography variant="caption" color="text.disabled">
              暂无持久化刮削历史记录（完成一次刮削后将自动入库）
            </Typography>
          </Box>
        ) : (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 0.85, maxHeight: isMobile ? "none" : 380, overflowY: "auto" }}>
            {items.map((rec) => {
              const ok = rec.status === "succ";
              return (
                <Box
                  key={rec.id}
                  onClick={() => {
                    onInspectItem(historyToQueueItem(rec));
                    onClose();
                  }}
                  sx={{
                    p: 1.35,
                    borderRadius: "14px",
                    border: `1px solid ${tokens.border}`,
                    bgcolor: tokens.surfaceSubtle,
                    cursor: "pointer",
                    display: "flex",
                    flexDirection: "column",
                    gap: 0.45,
                    "&:hover": { borderColor: tokens.accent, bgcolor: tokens.hover },
                  }}
                >
                  <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                    <Typography variant="body2" className="mono" sx={{ fontWeight: 700 }}>
                      {rec.number || "—"}
                    </Typography>
                    <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.6 }}>
                      <Chip
                        size="small"
                        label={ok ? "成功" : "失败"}
                        sx={{
                          height: 20,
                          fontSize: "0.68rem",
                          fontWeight: 700,
                          bgcolor: ok ? "rgba(5, 150, 105, 0.12)" : "rgba(225, 29, 72, 0.12)",
                          color: ok ? tokens.ok : tokens.err,
                        }}
                      />
                      <ChevronRightIcon sx={{ fontSize: 14, color: "text.disabled" }} />
                    </Box>
                  </Box>
                  <Typography variant="body2" noWrap sx={{ fontSize: "0.8rem", fontWeight: 500 }}>
                    {rec.title || rec.file_path}
                  </Typography>
                  <Typography variant="caption" color="text.disabled" className="mono" noWrap>
                    {rec.actor ? `${rec.actor} · ` : ""}
                    {rec.file_path}
                  </Typography>
                </Box>
              );
            })}
          </Box>
        )}
      </DialogContent>

      <DialogActions
        sx={{ px: 2.25, py: 1.5, borderTop: `1px solid ${tokens.border}`, justifyContent: "space-between" }}
      >
        <Button
          size="small"
          color="error"
          variant="outlined"
          disabled={runs.length === 0 || clearAllMut.isPending}
          onClick={handleClearAll}
          sx={{ borderRadius: 999 }}
        >
          清空全部
        </Button>
        <Button size="small" variant="contained" onClick={onClose} sx={{ borderRadius: 999, px: 2 }}>
          关闭
        </Button>
      </DialogActions>
    </Dialog>
  );
}
