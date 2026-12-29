import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  TextField,
  Tooltip,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { useTheme as useMuiTheme } from "@mui/material/styles";
import { useMutation } from "@tanstack/react-query";
import { AxiosError } from "axios";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  apiExecutePreviewScrape,
  apiPreviewScrape,
  type PreviewScrapeItem,
  type PreviewScrapeResponse,
} from "@/api/studioApi";
import { CloseIcon, PlayIcon, RefreshIcon } from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";

interface ScrapePreviewDialogProps {
  open: boolean;
  onClose: () => void;
  onStarted: () => void;
}

interface EditablePreviewRow extends PreviewScrapeItem {
  editedNumber: string;
}

function formatSizeMb(mb: number): string {
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(0)} MB`;
}

function getErrDetail(err: unknown): string {
  if (err instanceof AxiosError) {
    return (err.response?.data as { detail?: string } | undefined)?.detail || err.message;
  }
  return String(err);
}

export function ScrapePreviewDialog({ open, onClose, onStarted }: ScrapePreviewDialogProps) {
  const { resolvedMode } = useTheme();
  const muiTheme = useMuiTheme();
  const isMobile = useMediaQuery(muiTheme.breakpoints.down("sm"), { noSsr: true });
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const { showSuccess, showError } = useToast();

  const [meta, setMeta] = useState<Omit<PreviewScrapeResponse, "items"> | null>(null);
  const [rows, setRows] = useState<EditablePreviewRow[]>([]);
  const [filter, setFilter] = useState<"all" | "warn" | "selected">("all");
  const [scanError, setScanError] = useState<string | null>(null);

  const { mutateAsync: runPreviewScan, isPending: isScanning } = useMutation({ mutationFn: apiPreviewScrape });
  const execMut = useMutation({ mutationFn: apiExecutePreviewScrape });

  const runScan = useCallback(async () => {
    setScanError(null);
    try {
      const res = await runPreviewScan();
      setMeta({
        source_dirs: res.source_dirs,
        success_folder: res.success_folder,
        min_file_size_mb: res.min_file_size_mb,
        total_found: res.total_found,
        duplicate_in_library: res.duplicate_in_library,
        duplicate_in_batch: res.duplicate_in_batch,
        missing_number: res.missing_number,
        too_small_count: res.too_small_count,
      });
      setRows(res.items.map((it) => ({ ...it, editedNumber: it.number })));
    } catch (err) {
      setScanError(getErrDetail(err));
    }
  }, [runPreviewScan]);

  useEffect(() => {
    if (open) {
      setFilter("all");
      runScan();
    }
  }, [open, runScan]);

  const selectedRows = useMemo(() => rows.filter((r) => r.selected), [rows]);
  const warnRowsCount = useMemo(() => rows.filter((r) => r.warnings.length > 0).length, [rows]);

  const visibleRows = useMemo(() => {
    if (filter === "warn") return rows.filter((r) => r.warnings.length > 0);
    if (filter === "selected") return rows.filter((r) => r.selected);
    return rows;
  }, [rows, filter]);

  const toggleRow = (path: string) => {
    setRows((prev) => prev.map((r) => (r.path === path ? { ...r, selected: !r.selected } : r)));
  };

  const updateRowNumber = (path: string, nextVal: string) => {
    setRows((prev) =>
      prev.map((r) =>
        r.path === path
          ? {
              ...r,
              editedNumber: nextVal,
              selected: nextVal.trim() ? true : r.selected,
            }
          : r,
      ),
    );
  };

  const selectNormalOnly = () => {
    setRows((prev) =>
      prev.map((r) => ({
        ...r,
        selected: Boolean(r.editedNumber.trim()) && !r.too_small && !r.duplicate_in_library,
      })),
    );
  };

  const handleExecute = async () => {
    if (selectedRows.length === 0) {
      showError("请至少勾选 1 部待刮削影片");
      return;
    }
    try {
      const res = await execMut.mutateAsync(
        selectedRows.map((r) => ({
          path: r.path,
          number: r.editedNumber.trim(),
          original_number: r.number,
        })),
      );
      showSuccess(res.message);
      onStarted();
      onClose();
    } catch (err) {
      showError(`启动精准刮削失败：${getErrDetail(err)}`);
    }
  };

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
            刮削前预演 & 人工校对台
          </Typography>
          <Typography variant="caption" color="text.secondary">
            纯只读预扫描（零文件移动），可先核对番号、排查重复与勾除不想刮的文件
          </Typography>
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
          <Tooltip title="重新预检扫描">
            <IconButton size="small" onClick={runScan} disabled={isScanning}>
              <RefreshIcon sx={{ fontSize: 16 }} />
            </IconButton>
          </Tooltip>
          <IconButton size="small" onClick={onClose}>
            <CloseIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </Box>
      </DialogTitle>

      <DialogContent sx={{ p: 2, display: "flex", flexDirection: "column", gap: 1.5 }}>
        {isScanning ? (
          <Box sx={{ py: 8, display: "flex", flexDirection: "column", alignItems: "center", gap: 1.5 }}>
            <CircularProgress size={26} />
            <Typography variant="caption" color="text.secondary">
              正在只读扫描待刮削目录并比对媒体库查重...
            </Typography>
          </Box>
        ) : scanError ? (
          <Alert
            severity="error"
            action={
              <Button size="small" color="inherit" onClick={runScan}>
                重试
              </Button>
            }
          >
            {scanError}
          </Alert>
        ) : rows.length === 0 ? (
          <Box sx={{ py: 8, textAlign: "center" }}>
            <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 0.5 }}>
              待刮削目录暂无视频文件
            </Typography>
            <Typography variant="caption" color="text.secondary">
              扫描目录：{meta?.source_dirs.join(" · ") || "./media"}
            </Typography>
          </Box>
        ) : (
          <>
            {/* Summary Badges */}
            {meta && (
              <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.65 }}>
                <Chip
                  size="small"
                  label={`共 ${meta.total_found} 部`}
                  sx={{ height: 25, fontSize: "0.72rem", fontWeight: 700, bgcolor: tokens.active, color: tokens.accent }}
                />
                <Chip
                  size="small"
                  label={`已勾选 ${selectedRows.length}`}
                  sx={{
                    height: 25,
                    fontSize: "0.72rem",
                    fontWeight: 700,
                    bgcolor: "rgba(5, 150, 105, 0.12)",
                    color: tokens.ok,
                  }}
                />
                {meta.duplicate_in_library > 0 && (
                  <Chip
                    size="small"
                    label={`库内重复 ${meta.duplicate_in_library}`}
                    sx={{
                      height: 25,
                      fontSize: "0.72rem",
                      fontWeight: 700,
                      bgcolor: "rgba(217, 119, 6, 0.14)",
                      color: tokens.warn,
                    }}
                  />
                )}
                {meta.missing_number > 0 && (
                  <Chip
                    size="small"
                    label={`未识别番号 ${meta.missing_number}`}
                    sx={{
                      height: 25,
                      fontSize: "0.72rem",
                      fontWeight: 700,
                      bgcolor: "rgba(225, 29, 72, 0.12)",
                      color: tokens.err,
                    }}
                  />
                )}
                {meta.too_small_count > 0 && (
                  <Chip
                    size="small"
                    label={`疑似样片 ${meta.too_small_count}`}
                    sx={{ height: 25, fontSize: "0.72rem", bgcolor: tokens.surfaceSubtle, color: "text.secondary" }}
                  />
                )}
              </Box>
            )}

            {/* Filter & Batch Select Bar */}
            <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 0.75 }}>
              <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.6 }}>
                {(
                  [
                    ["all", `全部 (${rows.length})`],
                    ["warn", `需关注 (${warnRowsCount})`],
                    ["selected", `已勾选 (${selectedRows.length})`],
                  ] as const
                ).map(([k, label]) => {
                  const active = filter === k;
                  return (
                    <Chip
                      key={k}
                      size="small"
                      label={label}
                      onClick={() => setFilter(k)}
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

              <Box sx={{ display: "flex", gap: 0.5 }}>
                <Button size="small" variant="text" onClick={selectNormalOnly} sx={{ fontSize: "0.72rem", px: 1 }}>
                  仅选正常
                </Button>
                <Button
                  size="small"
                  variant="text"
                  onClick={() => setRows((prev) => prev.map((r) => ({ ...r, selected: true })))}
                  sx={{ fontSize: "0.72rem", px: 1 }}
                >
                  全选
                </Button>
                <Button
                  size="small"
                  variant="text"
                  onClick={() => setRows((prev) => prev.map((r) => ({ ...r, selected: false })))}
                  sx={{ fontSize: "0.72rem", px: 1 }}
                >
                  全不选
                </Button>
              </Box>
            </Box>

            {/* Proofreading Cards */}
            <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
              {visibleRows.map((row) => {
                const modified = row.editedNumber.trim() !== row.number;
                return (
                  <Box
                    key={row.path}
                    sx={{
                      p: 1.4,
                      borderRadius: "16px",
                      border: row.selected ? `1.5px solid ${tokens.accent}` : `1px solid ${tokens.border}`,
                      bgcolor: row.selected ? tokens.active : tokens.surfaceSubtle,
                      display: "flex",
                      flexDirection: "column",
                      gap: 0.85,
                    }}
                  >
                    <Box sx={{ display: "flex", alignItems: "flex-start", gap: 0.75 }}>
                      <Checkbox
                        size="small"
                        checked={row.selected}
                        onChange={() => toggleRow(row.path)}
                        sx={{ p: 0.25, mt: 0.15 }}
                      />
                      <Box sx={{ minWidth: 0, flex: 1 }}>
                        <Typography variant="body2" className="mono" sx={{ fontWeight: 700, fontSize: "0.8rem", wordBreak: "break-all" }}>
                          {row.name}
                        </Typography>
                        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.5, mt: 0.4, alignItems: "center" }}>
                          <Chip
                            size="small"
                            className="mono"
                            label={formatSizeMb(row.size_mb)}
                            sx={{ height: 20, fontSize: "0.66rem", bgcolor: tokens.surface }}
                          />
                          {row.resolution_hint && (
                            <Chip
                              size="small"
                              label={row.resolution_hint}
                              sx={{ height: 20, fontSize: "0.66rem", bgcolor: tokens.surface, fontWeight: 700 }}
                            />
                          )}
                          {row.has_sub && (
                            <Chip
                              size="small"
                              label="中字"
                              sx={{
                                height: 20,
                                fontSize: "0.66rem",
                                fontWeight: 700,
                                bgcolor: "rgba(5, 150, 105, 0.14)",
                                color: tokens.ok,
                              }}
                            />
                          )}
                          {row.mosaic_hint && (
                            <Chip
                              size="small"
                              label={row.mosaic_hint}
                              sx={{
                                height: 20,
                                fontSize: "0.66rem",
                                fontWeight: 700,
                                bgcolor: "rgba(217, 119, 6, 0.14)",
                                color: tokens.warn,
                              }}
                            />
                          )}
                          {modified && (
                            <Chip
                              size="small"
                              label="已手改番号"
                              sx={{
                                height: 20,
                                fontSize: "0.66rem",
                                fontWeight: 700,
                                bgcolor: tokens.accent,
                                color: "#ffffff",
                              }}
                            />
                          )}
                        </Box>
                      </Box>
                    </Box>

                    {/* Inline Editable Number Field */}
                    <Box sx={{ pl: 3.5 }}>
                      <TextField
                        size="small"
                        fullWidth
                        label="识别番号（可直接手改）"
                        placeholder="输入正确番号，如 SSIS-001"
                        value={row.editedNumber}
                        onChange={(e) => updateRowNumber(row.path, e.target.value)}
                        slotProps={{ input: { className: "mono", sx: { fontSize: "0.8rem", bgcolor: tokens.surface } } }}
                      />
                    </Box>

                    {/* Warnings & Existing Library Matches */}
                    {row.warnings.length > 0 && (
                      <Box sx={{ pl: 3.5, display: "flex", flexDirection: "column", gap: 0.35 }}>
                        {row.warnings.map((w) => (
                          <Typography key={w} variant="caption" sx={{ color: tokens.warn, fontWeight: 600 }}>
                            • {w}
                          </Typography>
                        ))}
                        {row.library_matches.slice(0, 2).map((m) => (
                          <Typography
                            key={m}
                            variant="caption"
                            className="mono"
                            color="text.disabled"
                            sx={{ wordBreak: "break-all", fontSize: "0.68rem" }}
                          >
                            库内已有：{m}
                          </Typography>
                        ))}
                      </Box>
                    )}
                  </Box>
                );
              })}
            </Box>
          </>
        )}
      </DialogContent>

      <DialogActions
        sx={{ px: 2.25, py: 1.5, borderTop: `1px solid ${tokens.border}`, justifyContent: "space-between" }}
      >
        <Button size="small" variant="outlined" onClick={onClose} sx={{ borderRadius: 999 }}>
          取消
        </Button>
        <Button
          size="small"
          variant="contained"
          disabled={execMut.isPending || isScanning || selectedRows.length === 0}
          startIcon={
            execMut.isPending ? <CircularProgress size={13} color="inherit" /> : <PlayIcon sx={{ fontSize: 12 }} />
          }
          onClick={handleExecute}
          sx={{ borderRadius: 999, px: 2.25, fontWeight: 700 }}
        >
          {execMut.isPending ? "启动中..." : `确认刮削已选 (${selectedRows.length} 部)`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
