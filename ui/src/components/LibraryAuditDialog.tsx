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
  Typography,
  useMediaQuery,
} from "@mui/material";
import { useTheme as useMuiTheme } from "@mui/material/styles";
import { useMutation } from "@tanstack/react-query";
import { AxiosError } from "axios";
import { useCallback, useEffect, useState } from "react";
import {
  apiAuditLibrary,
  apiBatchRescrapeLibrary,
  apiDeleteLibraryItems,
  type LibraryAuditResponse,
} from "@/api/studioApi";
import { CloseIcon, PlayIcon, RefreshIcon, TrashIcon } from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";

interface LibraryAuditDialogProps {
  open: boolean;
  onClose: () => void;
  onRescrapeStarted?: () => void;
}

function formatMb(mb: number): string {
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}

function getErrDetail(err: unknown): string {
  if (err instanceof AxiosError) {
    return (err.response?.data as { detail?: string } | undefined)?.detail || err.message;
  }
  return String(err);
}

export function LibraryAuditDialog({ open, onClose, onRescrapeStarted }: LibraryAuditDialogProps) {
  const { resolvedMode } = useTheme();
  const muiTheme = useMuiTheme();
  const isMobile = useMediaQuery(muiTheme.breakpoints.down("sm"), { noSsr: true });
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const { showSuccess, showError } = useToast();

  const [tab, setTab] = useState<"dup" | "missing" | "orphan">("dup");
  const [report, setReport] = useState<LibraryAuditResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedDupDelete, setSelectedDupDelete] = useState<Set<string>>(new Set());
  const [selectedMissing, setSelectedMissing] = useState<Set<string>>(new Set());
  const [selectedOrphans, setSelectedOrphans] = useState<Set<string>>(new Set());

  const { mutateAsync: runAuditReq, isPending: isAuditing } = useMutation({ mutationFn: apiAuditLibrary });
  const deleteMut = useMutation({
    mutationFn: ({ paths, deleteSidecars }: { paths: string[]; deleteSidecars: boolean }) =>
      apiDeleteLibraryItems(paths, deleteSidecars),
  });
  const rescrapeMut = useMutation({ mutationFn: apiBatchRescrapeLibrary });

  const runAudit = useCallback(async () => {
    setErrorMsg(null);
    try {
      const res = await runAuditReq("");
      setReport(res);
      // 洗版默认预勾选所有「非推荐保留」的旧版，但必须由用户人工确认点击删除按钮才执行
      const autoOld = new Set<string>();
      for (const g of res.duplicate_groups) {
        for (const c of g.copies) {
          if (!c.recommended_keep) autoOld.add(c.path);
        }
      }
      setSelectedDupDelete(autoOld);
      setSelectedMissing(new Set());
      setSelectedOrphans(new Set());
    } catch (err) {
      setErrorMsg(getErrDetail(err));
    }
  }, [runAuditReq]);

  useEffect(() => {
    if (open) {
      runAudit();
    }
  }, [open, runAudit]);

  const toggleInSet = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, key: string) => {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleDeleteDuplicates = async (paths: string[]) => {
    if (paths.length === 0) return;
    try {
      const res = await deleteMut.mutateAsync({ paths, deleteSidecars: true });
      showSuccess(res.message);
      await runAudit();
    } catch (err) {
      showError(`清理失败：${getErrDetail(err)}`);
    }
  };

  const handleDeleteOrphans = async () => {
    const targets = Array.from(selectedOrphans);
    if (targets.length === 0) return;
    try {
      const res = await deleteMut.mutateAsync({ paths: targets, deleteSidecars: false });
      showSuccess(res.message);
      await runAudit();
    } catch (err) {
      showError(`清理孤儿残留失败：${getErrDetail(err)}`);
    }
  };

  const handleBatchRescrape = async () => {
    if (!report || selectedMissing.size === 0) return;
    const picked = report.missing_items
      .filter((m) => selectedMissing.has(m.path))
      .map((m) => ({ path: m.path, number: m.number, original_number: m.number }));
    try {
      const res = await rescrapeMut.mutateAsync(picked);
      showSuccess(res.message);
      onRescrapeStarted?.();
      onClose();
    } catch (err) {
      showError(`启动补刮失败：${getErrDetail(err)}`);
    }
  };

  const dupCount = report?.duplicate_groups.length ?? 0;
  const missingCount = report?.missing_items.length ?? 0;
  const orphanCount = report?.orphan_items.length ?? 0;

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
            媒体库体检 & 洗版中心
          </Typography>
          <Typography variant="caption" color="text.secondary">
            手动体检整理库：重复番号洗版、缺损 NFO/封面补刮、孤儿残留清理
          </Typography>
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
          <IconButton size="small" onClick={runAudit} disabled={isAuditing}>
            <RefreshIcon sx={{ fontSize: 16 }} />
          </IconButton>
          <IconButton size="small" onClick={onClose}>
            <CloseIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </Box>
      </DialogTitle>

      <DialogContent sx={{ p: 2, display: "flex", flexDirection: "column", gap: 1.5 }}>
        {isAuditing ? (
          <Box sx={{ py: 8, display: "flex", flexDirection: "column", alignItems: "center", gap: 1.5 }}>
            <CircularProgress size={26} />
            <Typography variant="caption" color="text.secondary">
              正在扫描整理库影片、NFO、封面与孤儿残留...
            </Typography>
          </Box>
        ) : errorMsg ? (
          <Alert
            severity="error"
            action={
              <Button size="small" color="inherit" onClick={runAudit}>
                重试
              </Button>
            }
          >
            {errorMsg}
          </Alert>
        ) : report ? (
          <>
            {/* Summary Metrics */}
            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.65, alignItems: "center" }}>
              <Chip
                size="small"
                className="mono"
                label={`已扫 ${report.total_videos} 部`}
                sx={{ height: 25, fontSize: "0.72rem", fontWeight: 700, bgcolor: tokens.active, color: tokens.accent }}
              />
              {report.reclaimable_mb > 0 && (
                <Chip
                  size="small"
                  className="mono"
                  label={`洗版可释放 ${formatMb(report.reclaimable_mb)}`}
                  sx={{
                    height: 25,
                    fontSize: "0.72rem",
                    fontWeight: 700,
                    bgcolor: "rgba(5, 150, 105, 0.12)",
                    color: tokens.ok,
                  }}
                />
              )}
              <Typography variant="caption" className="mono" color="text.disabled" noWrap sx={{ maxWidth: "100%" }}>
                {report.target_dir}
              </Typography>
            </Box>

            {/* 3-Tab Switcher */}
            <Box
              sx={{
                display: "grid",
                gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
                p: 0.4,
                borderRadius: "14px",
                bgcolor: tokens.surfaceSubtle,
                gap: 0.35,
              }}
            >
              {(
                [
                  { id: "dup", label: `洗版 (${dupCount})` },
                  { id: "missing", label: `缺损 (${missingCount})` },
                  { id: "orphan", label: `残留 (${orphanCount})` },
                ] as const
              ).map((t) => {
                const active = tab === t.id;
                return (
                  <Button
                    key={t.id}
                    size="small"
                    variant={active ? "contained" : "text"}
                    onClick={() => setTab(t.id)}
                    sx={{
                      py: 0.65,
                      borderRadius: "10px",
                      fontSize: "0.74rem",
                      fontWeight: 700,
                      bgcolor: active ? tokens.accent : "transparent",
                      color: active ? "#ffffff" : "text.secondary",
                      "&:hover": {
                        bgcolor: active ? tokens.accent : tokens.hover,
                        color: active ? "#ffffff" : tokens.accent,
                      },
                    }}
                  >
                    {t.label}
                  </Button>
                );
              })}
            </Box>

            {/* Tab 1: Duplicate Wash-Edition Groups */}
            {tab === "dup" && (
              dupCount === 0 ? (
                <Box sx={{ py: 6, textAlign: "center" }}>
                  <Typography variant="body2" sx={{ fontWeight: 700 }}>
                    未发现重复番号影片
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    当前整理库非常整洁，没有重复存储的同番号副本
                  </Typography>
                </Box>
              ) : (
                <Box sx={{ display: "flex", flexDirection: "column", gap: 1.25 }}>
                  {report.duplicate_groups.map((grp) => (
                    <Box
                      key={grp.number}
                      sx={{
                        p: 1.5,
                        borderRadius: "16px",
                        border: `1px solid ${tokens.border}`,
                        bgcolor: tokens.surfaceSubtle,
                        display: "flex",
                        flexDirection: "column",
                        gap: 0.9,
                      }}
                    >
                      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                        <Typography variant="subtitle2" className="mono" sx={{ fontWeight: 800 }}>
                          {grp.number}（{grp.count} 份）
                        </Typography>
                        <Chip
                          size="small"
                          className="mono"
                          label={`删旧可省 ${formatMb(grp.reclaimable_mb)}`}
                          sx={{
                            height: 22,
                            fontSize: "0.68rem",
                            fontWeight: 700,
                            bgcolor: "rgba(5, 150, 105, 0.12)",
                            color: tokens.ok,
                          }}
                        />
                      </Box>

                      {grp.copies.map((copy) => {
                        const markedDel = selectedDupDelete.has(copy.path);
                        return (
                          <Box
                            key={copy.path}
                            sx={{
                              p: 1.15,
                              borderRadius: "12px",
                              border: copy.recommended_keep
                                ? `1.5px solid ${tokens.ok}`
                                : markedDel
                                  ? `1.5px solid ${tokens.err}`
                                  : `1px solid ${tokens.border}`,
                              bgcolor: tokens.surface,
                              display: "flex",
                              alignItems: "flex-start",
                              gap: 0.75,
                            }}
                          >
                            <Checkbox
                              size="small"
                              color="error"
                              checked={markedDel}
                              onChange={() => toggleInSet(setSelectedDupDelete, copy.path)}
                              sx={{ p: 0.25, mt: 0.1 }}
                            />
                            <Box sx={{ minWidth: 0, flex: 1 }}>
                              <Typography variant="caption" className="mono" sx={{ fontWeight: 700, wordBreak: "break-all", display: "block" }}>
                                {copy.name}
                              </Typography>
                              <Typography variant="caption" className="mono" color="text.disabled" sx={{ fontSize: "0.67rem", wordBreak: "break-all", display: "block" }}>
                                {copy.rel_dir}
                              </Typography>
                              <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.5, mt: 0.5 }}>
                                {copy.recommended_keep && (
                                  <Chip
                                    size="small"
                                    label="推荐保留"
                                    sx={{ height: 19, fontSize: "0.64rem", fontWeight: 700, bgcolor: "rgba(5,150,105,0.14)", color: tokens.ok }}
                                  />
                                )}
                                <Chip size="small" className="mono" label={formatMb(copy.size_mb)} sx={{ height: 19, fontSize: "0.64rem", bgcolor: tokens.surfaceSubtle }} />
                                {copy.resolution_hint && (
                                  <Chip size="small" label={copy.resolution_hint} sx={{ height: 19, fontSize: "0.64rem", fontWeight: 700, bgcolor: tokens.active, color: tokens.accent }} />
                                )}
                                {copy.has_sub && (
                                  <Chip size="small" label="中字" sx={{ height: 19, fontSize: "0.64rem", fontWeight: 700, bgcolor: "rgba(5,150,105,0.12)", color: tokens.ok }} />
                                )}
                                {copy.mosaic_hint && (
                                  <Chip size="small" label={copy.mosaic_hint} sx={{ height: 19, fontSize: "0.64rem", bgcolor: "rgba(217,119,6,0.14)", color: tokens.warn }} />
                                )}
                              </Box>
                            </Box>
                            <IconButton
                              size="small"
                              color="error"
                              disabled={deleteMut.isPending}
                              onClick={() => handleDeleteDuplicates([copy.path])}
                            >
                              <TrashIcon sx={{ fontSize: 14 }} />
                            </IconButton>
                          </Box>
                        );
                      })}
                    </Box>
                  ))}
                </Box>
              )
            )}

            {/* Tab 2: Missing NFO / Poster */}
            {tab === "missing" && (
              missingCount === 0 ? (
                <Box sx={{ py: 6, textAlign: "center" }}>
                  <Typography variant="body2" sx={{ fontWeight: 700 }}>
                    所有影片元数据与封面均完整
                  </Typography>
                </Box>
              ) : (
                <Box sx={{ display: "flex", flexDirection: "column", gap: 0.9 }}>
                  <Box sx={{ display: "flex", justifyContent: "flex-end", gap: 0.75 }}>
                    <Button
                      size="small"
                      variant="text"
                      onClick={() => setSelectedMissing(new Set(report.missing_items.map((m) => m.path)))}
                    >
                      全选
                    </Button>
                    <Button size="small" variant="text" onClick={() => setSelectedMissing(new Set())}>
                      全不选
                    </Button>
                  </Box>
                  {report.missing_items.map((item) => {
                    const checked = selectedMissing.has(item.path);
                    return (
                      <Box
                        key={item.path}
                        onClick={() => toggleInSet(setSelectedMissing, item.path)}
                        sx={{
                          p: 1.25,
                          borderRadius: "14px",
                          cursor: "pointer",
                          border: checked ? `1.5px solid ${tokens.accent}` : `1px solid ${tokens.border}`,
                          bgcolor: checked ? tokens.active : tokens.surfaceSubtle,
                          display: "flex",
                          alignItems: "flex-start",
                          gap: 0.75,
                        }}
                      >
                        <Checkbox size="small" checked={checked} sx={{ p: 0.25, mt: 0.1 }} />
                        <Box sx={{ minWidth: 0, flex: 1 }}>
                          <Typography variant="body2" className="mono" sx={{ fontWeight: 700, fontSize: "0.8rem", wordBreak: "break-all" }}>
                            {item.number || item.name}
                          </Typography>
                          <Typography variant="caption" className="mono" color="text.disabled" noWrap sx={{ display: "block", fontSize: "0.68rem" }}>
                            {item.rel_dir}/{item.name}
                          </Typography>
                          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.5, mt: 0.45 }}>
                            {item.issues.map((iss) => (
                              <Chip
                                key={iss}
                                size="small"
                                label={iss}
                                sx={{ height: 19, fontSize: "0.65rem", fontWeight: 700, bgcolor: "rgba(217,119,6,0.14)", color: tokens.warn }}
                              />
                            ))}
                          </Box>
                        </Box>
                      </Box>
                    );
                  })}
                </Box>
              )
            )}

            {/* Tab 3: Orphan Sidecars & Empty Dirs */}
            {tab === "orphan" && (
              orphanCount === 0 ? (
                <Box sx={{ py: 6, textAlign: "center" }}>
                  <Typography variant="body2" sx={{ fontWeight: 700 }}>
                    未发现孤儿残留或空目录
                  </Typography>
                </Box>
              ) : (
                <Box sx={{ display: "flex", flexDirection: "column", gap: 0.85 }}>
                  <Box sx={{ display: "flex", justifyContent: "flex-end", gap: 0.75 }}>
                    <Button
                      size="small"
                      variant="text"
                      onClick={() => setSelectedOrphans(new Set(report.orphan_items.map((o) => o.path)))}
                    >
                      全选
                    </Button>
                    <Button size="small" variant="text" onClick={() => setSelectedOrphans(new Set())}>
                      全不选
                    </Button>
                  </Box>
                  {report.orphan_items.map((item) => {
                    const checked = selectedOrphans.has(item.path);
                    return (
                      <Box
                        key={item.path}
                        onClick={() => toggleInSet(setSelectedOrphans, item.path)}
                        sx={{
                          p: 1.2,
                          borderRadius: "14px",
                          cursor: "pointer",
                          border: checked ? `1.5px solid ${tokens.err}` : `1px solid ${tokens.border}`,
                          bgcolor: checked ? "rgba(225, 29, 72, 0.06)" : tokens.surfaceSubtle,
                          display: "flex",
                          alignItems: "flex-start",
                          gap: 0.75,
                        }}
                      >
                        <Checkbox size="small" color="error" checked={checked} sx={{ p: 0.25, mt: 0.1 }} />
                        <Box sx={{ minWidth: 0, flex: 1 }}>
                          <Typography variant="body2" className="mono" sx={{ fontWeight: 700, fontSize: "0.78rem", wordBreak: "break-all" }}>
                            {item.name}
                          </Typography>
                          <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
                            {item.kind === "empty_dir" ? "空目录" : `${formatMb(item.size_mb)}`} · {item.reason}
                          </Typography>
                        </Box>
                      </Box>
                    );
                  })}
                </Box>
              )
            )}
          </>
        ) : null}
      </DialogContent>

      <DialogActions
        sx={{ px: 2.25, py: 1.5, borderTop: `1px solid ${tokens.border}`, justifyContent: "space-between" }}
      >
        <Button size="small" variant="outlined" onClick={onClose} sx={{ borderRadius: 999 }}>
          关闭
        </Button>

        {tab === "dup" && selectedDupDelete.size > 0 && (
          <Button
            size="small"
            variant="contained"
            color="error"
            disabled={deleteMut.isPending}
            startIcon={<TrashIcon sx={{ fontSize: 13 }} />}
            onClick={() => handleDeleteDuplicates(Array.from(selectedDupDelete))}
            sx={{ borderRadius: 999, px: 2 }}
          >
            {deleteMut.isPending ? "清理中..." : `清理选中旧版 (${selectedDupDelete.size})`}
          </Button>
        )}

        {tab === "missing" && selectedMissing.size > 0 && (
          <Button
            size="small"
            variant="contained"
            disabled={rescrapeMut.isPending}
            startIcon={<PlayIcon sx={{ fontSize: 12 }} />}
            onClick={handleBatchRescrape}
            sx={{ borderRadius: 999, px: 2 }}
          >
            {rescrapeMut.isPending ? "启动中..." : `补刮选中影片 (${selectedMissing.size})`}
          </Button>
        )}

        {tab === "orphan" && selectedOrphans.size > 0 && (
          <Button
            size="small"
            variant="contained"
            color="error"
            disabled={deleteMut.isPending}
            startIcon={<TrashIcon sx={{ fontSize: 13 }} />}
            onClick={handleDeleteOrphans}
            sx={{ borderRadius: 999, px: 2 }}
          >
            {deleteMut.isPending ? "清理中..." : `清理选中残留 (${selectedOrphans.size})`}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
