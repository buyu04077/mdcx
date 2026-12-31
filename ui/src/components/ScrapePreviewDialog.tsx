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
  apiDeleteLibraryItems,
  apiExecutePreviewScrape,
  apiPreviewScrape,
  type PreviewScrapeItem,
  type PreviewScrapeResponse,
} from "@/api/studioApi";
import { CloseIcon, PlayIcon, RefreshIcon, TrashIcon } from "@/components/ObsidianIcons";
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
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);

  const { mutateAsync: runPreviewScan, isPending: isScanning } = useMutation({ mutationFn: apiPreviewScrape });
  const execMut = useMutation({ mutationFn: apiExecutePreviewScrape });
  const deleteMut = useMutation({
    mutationFn: (paths: string[]) => apiDeleteLibraryItems(paths, false),
  });

  const runScan = useCallback(async () => {
    setScanError(null);
    setConfirmDeletePath(null);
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

  // 未勾选的重复副本或过小样片：支持在确认弹窗里一键手动清理
  const uncheckedRemovableRows = useMemo(
    () =>
      rows.filter(
        (r) =>
          !r.selected &&
          (r.too_small || r.duplicate_in_library || (r.duplicate_in_batch && r.recommended_in_batch === false)),
      ),
    [rows],
  );
  const uncheckedRemovableMb = useMemo(
    () => uncheckedRemovableRows.reduce((acc, r) => acc + (r.size_mb || 0), 0),
    [uncheckedRemovableRows],
  );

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
        selected:
          Boolean(r.editedNumber.trim()) &&
          !r.too_small &&
          !r.duplicate_in_library &&
          (!r.duplicate_in_batch || r.recommended_in_batch !== false),
      })),
    );
  };

  const handleDeleteSingle = async (row: EditablePreviewRow) => {
    try {
      const res = await deleteMut.mutateAsync([row.path]);
      if (res.errors.length > 0) {
        showError(`删除失败：${res.errors[0]}`);
        return;
      }
      setRows((prev) => prev.filter((r) => r.path !== row.path));
      setConfirmDeletePath(null);
      showSuccess(`已删除 ${row.name}（释放 ${formatSizeMb(row.size_mb)}）`);
    } catch (err) {
      showError(`删除失败：${getErrDetail(err)}`);
    }
  };

  const handleBatchDeleteUnchecked = async () => {
    if (uncheckedRemovableRows.length === 0) return;
    const targets = uncheckedRemovableRows.map((r) => r.path);
    try {
      const res = await deleteMut.mutateAsync(targets);
      const targetSet = new Set(targets);
      setRows((prev) => prev.filter((r) => !targetSet.has(r.path)));
      setBatchDeleteOpen(false);
      if (res.errors.length > 0) {
        showError(`${res.message}（部分失败：${res.errors[0]}）`);
      } else {
        showSuccess(res.message);
      }
    } catch (err) {
      showError(`批量删除失败：${getErrDetail(err)}`);
    }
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

      <DialogContent sx={{ p: 2, display: "flex", flexDirection: "column", gap: 1.4 }}>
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
                  label={`共 ${rows.length} 部`}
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
                {meta.duplicate_in_batch > 0 && (
                  <Chip
                    size="small"
                    label={`同批重复 ${meta.duplicate_in_batch}`}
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

            {/* Safety Notice + Quick Batch Delete for Unchecked Duplicates */}
            <Box
              sx={{
                px: 1.4,
                py: 1,
                borderRadius: "12px",
                bgcolor: tokens.surfaceSubtle,
                border: `1px solid ${tokens.border}`,
                display: "flex",
                flexDirection: "column",
                gap: 0.75,
              }}
            >
              <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.5 }}>
                取消勾选的大视频会安全保留在目录 A，不会被源目录清理误删；同批重复已自动仅勾画质/体积最优的 1 份，多余副本可点右侧垃圾桶手动删掉。
              </Typography>
              {uncheckedRemovableRows.length > 0 && (
                <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 0.75 }}>
                  <Typography variant="caption" sx={{ fontWeight: 700, color: tokens.warn }}>
                    检测到 {uncheckedRemovableRows.length} 个未勾选的重复副本/样片（共 {formatSizeMb(uncheckedRemovableMb)}）
                  </Typography>
                  <Button
                    size="small"
                    variant="outlined"
                    color="error"
                    startIcon={<TrashIcon sx={{ fontSize: 13 }} />}
                    onClick={() => setBatchDeleteOpen(true)}
                    disabled={deleteMut.isPending}
                    sx={{ borderRadius: 999, py: 0.25, px: 1.25, fontSize: "0.72rem" }}
                  >
                    一键清理未选重复
                  </Button>
                </Box>
              )}
            </Box>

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
                const confirming = confirmDeletePath === row.path;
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
                          {row.duplicate_in_batch && row.recommended_in_batch !== false && (
                            <Chip
                              size="small"
                              label="同批最优"
                              sx={{
                                height: 20,
                                fontSize: "0.66rem",
                                fontWeight: 700,
                                bgcolor: "rgba(5, 150, 105, 0.14)",
                                color: tokens.ok,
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

                      {/* 2-Step Inline Delete Button */}
                      <Box sx={{ flexShrink: 0, display: "flex", alignItems: "center", gap: 0.4 }}>
                        {confirming ? (
                          <>
                            <Button
                              size="small"
                              variant="contained"
                              color="error"
                              disabled={deleteMut.isPending}
                              onClick={() => handleDeleteSingle(row)}
                              sx={{
                                borderRadius: 999,
                                px: 1.1,
                                py: 0.2,
                                minWidth: "auto",
                                fontSize: "0.68rem",
                                fontWeight: 700,
                                color: "#fff",
                                "&:hover": { color: "#fff" },
                              }}
                            >
                              确认删
                            </Button>
                            <IconButton size="small" onClick={() => setConfirmDeletePath(null)} sx={{ p: 0.35 }}>
                              <CloseIcon sx={{ fontSize: 13 }} />
                            </IconButton>
                          </>
                        ) : (
                          <Tooltip title="手动删除该原视频文件">
                            <IconButton
                              size="small"
                              color="error"
                              onClick={() => setConfirmDeletePath(row.path)}
                              sx={{ p: 0.45, opacity: 0.72, "&:hover": { opacity: 1 } }}
                            >
                              <TrashIcon sx={{ fontSize: 15 }} />
                            </IconButton>
                          </Tooltip>
                        )}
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
          sx={{ borderRadius: 999, px: 2.25, fontWeight: 700, color: "#fff", "&:hover": { color: "#fff" } }}
        >
          {execMut.isPending ? "启动中..." : `确认刮削已选 (${selectedRows.length} 部)`}
        </Button>
      </DialogActions>

      {/* Batch Delete Confirmation Dialog */}
      <Dialog open={batchDeleteOpen} onClose={() => setBatchDeleteOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle sx={{ fontWeight: 700, fontSize: "0.95rem" }}>确认删除未勾选的重复/样片？</DialogTitle>
        <DialogContent sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
          <Typography variant="caption" color="text.secondary">
            将永久删除以下 {uncheckedRemovableRows.length} 个未勾选的重复副本或广告小视频（预计释放{" "}
            {formatSizeMb(uncheckedRemovableMb)}），已勾选的正式影片不受影响：
          </Typography>
          <Box
            sx={{
              maxHeight: 220,
              overflowY: "auto",
              p: 1,
              borderRadius: "10px",
              bgcolor: tokens.surfaceSubtle,
              display: "flex",
              flexDirection: "column",
              gap: 0.5,
            }}
          >
            {uncheckedRemovableRows.map((r) => (
              <Typography key={r.path} variant="caption" className="mono" sx={{ fontSize: "0.7rem", wordBreak: "break-all" }}>
                • {r.name} ({formatSizeMb(r.size_mb)})
              </Typography>
            ))}
          </Box>
        </DialogContent>
        <DialogActions sx={{ px: 2, pb: 1.5 }}>
          <Button size="small" variant="outlined" onClick={() => setBatchDeleteOpen(false)} sx={{ borderRadius: 999 }}>
            取消
          </Button>
          <Button
            size="small"
            variant="contained"
            color="error"
            disabled={deleteMut.isPending}
            onClick={handleBatchDeleteUnchecked}
            sx={{ borderRadius: 999, fontWeight: 700, color: "#fff", "&:hover": { color: "#fff" } }}
          >
            {deleteMut.isPending ? "删除中..." : `永久删除 (${uncheckedRemovableRows.length} 个)`}
          </Button>
        </DialogActions>
      </Dialog>
    </Dialog>
  );
}
