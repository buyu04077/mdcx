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
  FormControlLabel,
  IconButton,
  InputAdornment,
  Switch,
  TextField,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { useTheme as useMuiTheme } from "@mui/material/styles";
import { useMutation } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  apiApplyEmbyCollections,
  apiScanEmbyCollections,
  type CollectionCandidateGroup,
  type CollectionScanResponse,
} from "@/api/studioApi";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  EditIcon,
  RefreshIcon,
  SearchIcon,
  SparklesIcon,
} from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";

interface EmbyCollectionsDialogProps {
  open: boolean;
  onClose: () => void;
}

type StatusFilter = "all" | "actionable" | "discovered" | "synced";

export function EmbyCollectionsDialog({ open, onClose }: EmbyCollectionsDialogProps) {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const muiTheme = useMuiTheme();
  const isMobile = useMediaQuery(muiTheme.breakpoints.down("sm"), { noSsr: true });
  const { showSuccess, showError, showInfo } = useToast();

  // Scan options
  const [minItems, setMinItems] = useState<number>(2);
  const [includeNfoSeries, setIncludeNfoSeries] = useState(true);
  const [includeNumberPrefix, setIncludeNumberPrefix] = useState(true);
  const [includeTitleCluster, setIncludeTitleCluster] = useState(true);
  const [useAiCluster, setUseAiCluster] = useState(false);

  // Scan results & editable local working copy (supports rename, merge, exclude single item)
  const [scanMeta, setScanMeta] = useState<Omit<CollectionScanResponse, "candidate_groups"> | null>(null);
  const [groups, setGroups] = useState<CollectionCandidateGroup[]>([]);
  const [selectedGroupIds, setSelectedGroupIds] = useState<Set<string>>(new Set());
  const [excludedMovieKeys, setExcludedMovieKeys] = useState<Set<string>>(new Set());
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);

  // View filters
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [keyword, setKeyword] = useState("");

  // Apply options (default double-insurance: Emby API + NFO writeback)
  const [syncEmby, setSyncEmby] = useState(true);
  const [writeNfo, setWriteNfo] = useState(true);

  const { mutateAsync: runScanApi, isPending: isScanning } = useMutation({
    mutationFn: apiScanEmbyCollections,
  });
  const { mutateAsync: runApplyApi, isPending: isApplying } = useMutation({
    mutationFn: apiApplyEmbyCollections,
  });

  const executeScan = useCallback(async () => {
    try {
      const resp = await runScanApi({
        min_items: minItems,
        include_nfo_series: includeNfoSeries,
        include_number_prefix: includeNumberPrefix,
        include_title_cluster: includeTitleCluster,
        use_ai_cluster: useAiCluster,
      });
      const { candidate_groups, ...rest } = resp;
      setScanMeta(rest);
      setGroups(candidate_groups);
      setExcludedMovieKeys(new Set());
      setExpandedIds(new Set());
      setEditingGroupId(null);
      // 默认自动勾选「待新建 / 待补充」的合集，方便一键确认
      const defaultChecked = new Set(
        candidate_groups
          .filter((g) => g.status === "need_create" || g.status === "need_update")
          .map((g) => g.id),
      );
      setSelectedGroupIds(defaultChecked);
    } catch (e) {
      showError(`扫描媒体库系列失败：${e}`);
    }
  }, [
    runScanApi,
    minItems,
    includeNfoSeries,
    includeNumberPrefix,
    includeTitleCluster,
    useAiCluster,
    showError,
  ]);

  useEffect(() => {
    if (open) {
      executeScan();
    }
  }, [open, executeScan]);

  const filteredGroups = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return groups.filter((g) => {
      if (statusFilter === "actionable" && g.status !== "need_create" && g.status !== "need_update") return false;
      if (statusFilter === "discovered" && g.source === "nfo_series") return false;
      if (statusFilter === "synced" && g.status !== "synced") return false;
      if (!kw) return true;
      return (
        g.name.toLowerCase().includes(kw) ||
        g.merged_variants.some((v) => v.toLowerCase().includes(kw)) ||
        g.items.some((m) => m.number.toLowerCase().includes(kw) || m.title.toLowerCase().includes(kw))
      );
    });
  }, [groups, statusFilter, keyword]);

  const toggleGroupSelection = (id: string) => {
    setSelectedGroupIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleMovieExcluded = (groupId: string, movieKey: string) => {
    const composite = `${groupId}::${movieKey}`;
    setExcludedMovieKeys((prev) => {
      const next = new Set(prev);
      if (next.has(composite)) next.delete(composite);
      else next.add(composite);
      return next;
    });
  };

  const handleRenameGroup = (groupId: string, nextName: string) => {
    setGroups((prev) => prev.map((g) => (g.id === groupId ? { ...g, name: nextName } : g)));
  };

  const handleSelectActionable = () => {
    setSelectedGroupIds(
      new Set(
        groups
          .filter((g) => g.status === "need_create" || g.status === "need_update")
          .map((g) => g.id),
      ),
    );
  };

  const handleMergeSelectedGroups = () => {
    const picked = groups.filter((g) => selectedGroupIds.has(g.id));
    if (picked.length < 2) {
      showError("请至少勾选 2 个合集后再合并");
      return;
    }
    const primary = picked[0];
    const mergedItemMap = new Map(primary.items.map((it) => [it.key, it]));
    const variantsSet = new Set<string>([primary.name, ...primary.merged_variants]);
    for (const other of picked.slice(1)) {
      variantsSet.add(other.name);
      for (const v of other.merged_variants) variantsSet.add(v);
      for (const it of other.items) {
        if (!mergedItemMap.has(it.key)) {
          mergedItemMap.set(it.key, it);
        }
      }
    }
    const mergedItems = Array.from(mergedItemMap.values());
    const embyMatched = mergedItems.filter((i) => Boolean(i.emby_id)).length;
    const alreadyIn = mergedItems.filter((i) => i.in_emby_collection).length;
    const missingIn = Math.max(0, embyMatched - alreadyIn);
    const localNfo = mergedItems.filter((i) => Boolean(i.nfo_path)).length;

    const mergedGroup: CollectionCandidateGroup = {
      ...primary,
      merged_variants: Array.from(variantsSet),
      items: mergedItems,
      total_count: mergedItems.length,
      emby_matched_count: embyMatched,
      already_in_emby_count: alreadyIn,
      missing_in_emby_count: missingIn,
      local_nfo_count: localNfo,
      status:
        !scanMeta?.emby_connected || embyMatched === 0
          ? "local_only"
          : primary.existing_emby_id
            ? missingIn > 0
              ? "need_update"
              : "synced"
            : "need_create",
    };

    const removeIds = new Set(picked.slice(1).map((g) => g.id));
    setGroups((prev) =>
      prev.filter((g) => !removeIds.has(g.id)).map((g) => (g.id === primary.id ? mergedGroup : g)),
    );
    setSelectedGroupIds(new Set([primary.id]));
    showSuccess(`已将 ${picked.length} 个合集合并为「${primary.name}」（共 ${mergedItems.length} 部）`);
  };

  const selectedPayloadGroups = useMemo(() => {
    return groups
      .filter((g) => selectedGroupIds.has(g.id))
      .map((g) => {
        const activeItems = g.items.filter((m) => !excludedMovieKeys.has(`${g.id}::${m.key}`));
        return {
          name: g.name.trim(),
          existing_emby_id: g.existing_emby_id,
          items: activeItems.map((m) => ({
            number: m.number,
            emby_id: m.emby_id,
            nfo_path: m.nfo_path,
          })),
        };
      })
      .filter((g) => g.name.length > 0 && g.items.length > 0);
  }, [groups, selectedGroupIds, excludedMovieKeys]);

  const totalSelectedMovies = useMemo(
    () => selectedPayloadGroups.reduce((acc, g) => acc + g.items.length, 0),
    [selectedPayloadGroups],
  );

  const handleApply = async () => {
    if (selectedPayloadGroups.length === 0) {
      showError("请先勾选至少一个待同步合集");
      return;
    }
    if (!syncEmby && !writeNfo) {
      showError("请至少开启「写入 Emby 合集」或「回写本地 .nfo」其中一项");
      return;
    }
    showInfo(`正在同步 ${selectedPayloadGroups.length} 个合集...`);
    try {
      const resp = await runApplyApi({
        collections: selectedPayloadGroups,
        sync_emby: syncEmby,
        write_nfo: writeNfo,
        refresh_emby: false,
      });
      if (resp.errors.length > 0) {
        showError(`${resp.message}（另有 ${resp.errors.length} 项警告：${resp.errors[0]}）`);
      } else {
        showSuccess(resp.message);
      }
      await executeScan();
    } catch (e) {
      showError(`应用合集失败：${e}`);
    }
  };

  const actionableCount = useMemo(
    () => groups.filter((g) => g.status === "need_create" || g.status === "need_update").length,
    [groups],
  );
  const discoveredCount = useMemo(() => groups.filter((g) => g.source !== "nfo_series").length, [groups]);
  const syncedCount = useMemo(() => groups.filter((g) => g.status === "synced").length, [groups]);

  const statusBadge = (g: CollectionCandidateGroup) => {
    if (g.status === "need_create") {
      return { label: `待新建 (${g.emby_matched_count})`, bg: tokens.active, color: tokens.accent };
    }
    if (g.status === "need_update") {
      return { label: `待补 +${g.missing_in_emby_count} 部`, bg: "rgba(217, 119, 6, 0.14)", color: tokens.warn };
    }
    if (g.status === "synced") {
      return { label: "Emby 已同步", bg: "rgba(5, 150, 105, 0.12)", color: tokens.ok };
    }
    return { label: "仅本地 NFO", bg: tokens.surfaceSubtle, color: "text.secondary" };
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      fullScreen={isMobile}
      maxWidth="md"
      fullWidth
      slotProps={{
        paper: {
          sx: {
            borderRadius: isMobile ? 0 : "24px",
            bgcolor: tokens.bg,
          },
        },
      }}
    >
      <DialogTitle
        sx={{
          px: 2.25,
          py: 1.5,
          borderBottom: `1px solid ${tokens.border}`,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1,
          bgcolor: tokens.surface,
        }}
      >
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="subtitle1" noWrap sx={{ fontWeight: 800 }}>
            Emby / Jellyfin 智能合集引擎
          </Typography>
          <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block" }}>
            清洗已有系列、挖掘漏标系列，直调 Emby API 建集并同步回写 .nfo（双保险）
          </Typography>
        </Box>
        <IconButton size="small" onClick={onClose} aria-label="关闭">
          <CloseIcon sx={{ fontSize: 18 }} />
        </IconButton>
      </DialogTitle>

      <DialogContent sx={{ p: 2, display: "flex", flexDirection: "column", gap: 1.5 }}>
        {/* 1. Scan Control & Connection Summary Card */}
        <Box
          sx={{
            p: 1.5,
            borderRadius: "16px",
            bgcolor: tokens.surface,
            border: `1px solid ${tokens.border}`,
            display: "flex",
            flexDirection: "column",
            gap: 1.15,
          }}
        >
          <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
            <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 0.65 }}>
              <Chip
                size="small"
                label={scanMeta?.emby_connected ? "Emby/Jellyfin 已联动" : "本地 NFO 预览模式"}
                sx={{
                  height: 24,
                  fontSize: "0.7rem",
                  fontWeight: 700,
                  bgcolor: scanMeta?.emby_connected ? "rgba(5, 150, 105, 0.12)" : tokens.active,
                  color: scanMeta?.emby_connected ? tokens.ok : tokens.accent,
                }}
              />
              {scanMeta && (
                <>
                  <Chip
                    size="small"
                    className="mono"
                    label={`NFO ${scanMeta.scanned_local_nfos}`}
                    sx={{ height: 24, fontSize: "0.7rem", bgcolor: tokens.surfaceSubtle }}
                  />
                  <Chip
                    size="small"
                    className="mono"
                    label={`Emby 影片 ${scanMeta.scanned_emby_movies}`}
                    sx={{ height: 24, fontSize: "0.7rem", bgcolor: tokens.surfaceSubtle }}
                  />
                  <Chip
                    size="small"
                    className="mono"
                    label={`现有合集 ${scanMeta.existing_emby_collections}`}
                    sx={{ height: 24, fontSize: "0.7rem", bgcolor: tokens.surfaceSubtle }}
                  />
                </>
              )}
            </Box>

            <Button
              size="small"
              variant="contained"
              startIcon={isScanning ? <CircularProgress size={13} color="inherit" /> : <RefreshIcon sx={{ fontSize: 13 }} />}
              onClick={executeScan}
              disabled={isScanning}
              sx={{
                borderRadius: 999,
                px: 1.5,
                fontWeight: 700,
                color: "#fff",
                "&:hover": { color: "#fff" },
              }}
            >
              {isScanning ? "扫描中..." : "重新扫描"}
            </Button>
          </Box>

          {/* Strategy & Threshold Chips */}
          <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 0.6 }}>
            {(
              [
                { label: "已有系列归并", active: includeNfoSeries, toggle: () => setIncludeNfoSeries((v) => !v) },
                { label: "番号前缀挖掘", active: includeNumberPrefix, toggle: () => setIncludeNumberPrefix((v) => !v) },
                { label: "标题特征挖掘", active: includeTitleCluster, toggle: () => setIncludeTitleCluster((v) => !v) },
                {
                  label: "AI 跨语归并/挖掘",
                  active: useAiCluster,
                  toggle: () => setUseAiCluster((v) => !v),
                },
              ] as const
            ).map((opt) => (
              <Chip
                key={opt.label}
                size="small"
                label={opt.label}
                onClick={opt.toggle}
                sx={{
                  height: 25,
                  fontSize: "0.7rem",
                  fontWeight: opt.active ? 700 : 500,
                  bgcolor: opt.active ? tokens.accent : tokens.surfaceSubtle,
                  color: opt.active ? "#ffffff" : "text.secondary",
                  "&:hover": { bgcolor: opt.active ? tokens.accent : tokens.hover },
                }}
              />
            ))}

            <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.4, ml: "auto" }}>
              <Typography variant="caption" color="text.disabled" sx={{ fontSize: "0.7rem" }}>
                成集门槛:
              </Typography>
              {[2, 3, 5].map((n) => {
                const active = minItems === n;
                return (
                  <Chip
                    key={n}
                    size="small"
                    className="mono"
                    label={`≥${n}部`}
                    onClick={() => setMinItems(n)}
                    sx={{
                      height: 23,
                      fontSize: "0.68rem",
                      fontWeight: active ? 700 : 500,
                      bgcolor: active ? tokens.active : tokens.surfaceSubtle,
                      color: active ? tokens.accent : "text.secondary",
                      border: `1px solid ${active ? tokens.accent : "transparent"}`,
                    }}
                  />
                );
              })}
            </Box>
          </Box>

          {scanMeta?.emby_message && (
            <Typography variant="caption" color="text.secondary" sx={{ fontSize: "0.72rem" }}>
              {scanMeta.emby_message}
              {scanMeta.ai_message ? ` · ${scanMeta.ai_message}` : ""}
            </Typography>
          )}
        </Box>

        {/* 2. Filter Strip + Merge / Select Helpers */}
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
          <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 0.75 }}>
            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.55 }}>
              {(
                [
                  { id: "all" as const, label: `全部 (${groups.length})` },
                  { id: "actionable" as const, label: `待建/待补 (${actionableCount})` },
                  { id: "discovered" as const, label: `隐性挖掘 (${discoveredCount})` },
                  { id: "synced" as const, label: `已同步 (${syncedCount})` },
                ] as const
              ).map((t) => {
                const active = statusFilter === t.id;
                return (
                  <Button
                    key={t.id}
                    size="small"
                    variant={active ? "contained" : "outlined"}
                    onClick={() => setStatusFilter(t.id)}
                    sx={{
                      borderRadius: 999,
                      px: 1.2,
                      py: 0.25,
                      minWidth: "auto",
                      fontSize: "0.72rem",
                      fontWeight: active ? 700 : 500,
                      boxShadow: "none",
                      ...(active
                        ? { bgcolor: tokens.accent, color: "#fff", "&:hover": { bgcolor: tokens.accent, color: "#fff" } }
                        : {}),
                    }}
                  >
                    {t.label}
                  </Button>
                );
              })}
            </Box>

            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.6 }}>
              <Button size="small" variant="outlined" onClick={handleSelectActionable} sx={{ borderRadius: 999, fontSize: "0.7rem" }}>
                全选待同步
              </Button>
              {selectedGroupIds.size >= 2 && (
                <Button
                  size="small"
                  variant="contained"
                  startIcon={<SparklesIcon sx={{ fontSize: 12 }} />}
                  onClick={handleMergeSelectedGroups}
                  sx={{
                    borderRadius: 999,
                    fontSize: "0.7rem",
                    fontWeight: 700,
                    bgcolor: tokens.warn,
                    color: "#fff",
                    "&:hover": { bgcolor: tokens.warn, color: "#fff" },
                  }}
                >
                  合并已选 {selectedGroupIds.size} 组
                </Button>
              )}
            </Box>
          </Box>

          <TextField
            size="small"
            fullWidth
            placeholder="筛选合集名、异名、番号或影片标题..."
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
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

        {/* 3. Candidate Groups List */}
        {isScanning && groups.length === 0 ? (
          <Box sx={{ py: 7, display: "flex", flexDirection: "column", alignItems: "center", gap: 1.25 }}>
            <CircularProgress size={26} />
            <Typography variant="body2" sx={{ fontWeight: 600 }}>
              正在扫描本地 NFO 并比对 Emby 现有合集...
            </Typography>
          </Box>
        ) : filteredGroups.length === 0 ? (
          <Alert severity="info" sx={{ borderRadius: "14px" }}>
            当前筛选条件下暂无候选合集。可尝试调低「成集门槛」或勾选更多隐性挖掘渠道后点「重新扫描」。
          </Alert>
        ) : (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
            {filteredGroups.map((g) => {
              const checked = selectedGroupIds.has(g.id);
              const expanded = expandedIds.has(g.id);
              const isEditing = editingGroupId === g.id;
              const badge = statusBadge(g);
              const activeMemberCount = g.items.filter((m) => !excludedMovieKeys.has(`${g.id}::${m.key}`)).length;

              return (
                <Box
                  key={g.id}
                  sx={{
                    borderRadius: "16px",
                    bgcolor: tokens.surface,
                    border: `1.5px solid ${checked ? tokens.accent : tokens.border}`,
                    overflow: "hidden",
                  }}
                >
                  <Box sx={{ p: 1.35, display: "flex", alignItems: "flex-start", gap: 0.75 }}>
                    <Checkbox
                      size="small"
                      checked={checked}
                      onChange={() => toggleGroupSelection(g.id)}
                      sx={{ p: 0.4, mt: 0.1 }}
                    />

                    <Box sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 0.6 }}>
                      <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 0.6 }}>
                        {isEditing ? (
                          <TextField
                            size="small"
                            value={g.name}
                            autoFocus
                            onChange={(e) => handleRenameGroup(g.id, e.target.value)}
                            onBlur={() => setEditingGroupId(null)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") setEditingGroupId(null);
                            }}
                            sx={{ minWidth: 180, maxWidth: 320 }}
                          />
                        ) : (
                          <Typography variant="subtitle2" sx={{ fontWeight: 800, wordBreak: "break-word" }}>
                            {g.name}
                          </Typography>
                        )}
                        <IconButton
                          size="small"
                          onClick={() => setEditingGroupId(isEditing ? null : g.id)}
                          aria-label="修改合集名称"
                          sx={{ p: 0.35, color: "text.disabled" }}
                        >
                          <EditIcon sx={{ fontSize: 13 }} />
                        </IconButton>

                        <Chip
                          size="small"
                          label={badge.label}
                          sx={{ height: 21, fontSize: "0.66rem", fontWeight: 700, bgcolor: badge.bg, color: badge.color }}
                        />
                        <Chip
                          size="small"
                          label={g.source_label}
                          sx={{ height: 21, fontSize: "0.64rem", bgcolor: tokens.surfaceSubtle, color: "text.secondary" }}
                        />
                      </Box>

                      <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 0.85 }}>
                        <Typography variant="caption" className="mono" color="text.secondary" sx={{ fontSize: "0.7rem" }}>
                          入选 {activeMemberCount}/{g.total_count} 部 · Emby 命中 {g.emby_matched_count} · 本地 NFO {g.local_nfo_count}
                        </Typography>
                        {g.merged_variants.length > 1 && (
                          <Typography variant="caption" sx={{ color: tokens.accent, fontSize: "0.68rem", fontWeight: 600 }}>
                            已自动归并 {g.merged_variants.length} 种异名：{g.merged_variants.slice(0, 3).join(" / ")}
                          </Typography>
                        )}
                      </Box>
                    </Box>

                    <IconButton size="small" onClick={() => toggleExpand(g.id)} aria-label="展开成员影片">
                      {expanded ? <ChevronDownIcon sx={{ fontSize: 16 }} /> : <ChevronRightIcon sx={{ fontSize: 16 }} />}
                    </IconButton>
                  </Box>

                  {/* Expanded Member Movies */}
                  {expanded && (
                    <Box
                      sx={{
                        px: 1.5,
                        pb: 1.25,
                        pt: 0.75,
                        borderTop: `1px solid ${tokens.border}`,
                        bgcolor: tokens.surfaceSubtle,
                        display: "flex",
                        flexDirection: "column",
                        gap: 0.55,
                      }}
                    >
                      {g.items.map((m) => {
                        const isExcluded = excludedMovieKeys.has(`${g.id}::${m.key}`);
                        return (
                          <Box
                            key={m.key}
                            sx={{
                              px: 1,
                              py: 0.6,
                              borderRadius: "10px",
                              bgcolor: tokens.surface,
                              border: `1px solid ${tokens.border}`,
                              opacity: isExcluded ? 0.45 : 1,
                              display: "flex",
                              alignItems: "center",
                              gap: 0.75,
                            }}
                          >
                            <Checkbox
                              size="small"
                              checked={!isExcluded}
                              onChange={() => toggleMovieExcluded(g.id, m.key)}
                              sx={{ p: 0.25 }}
                            />
                            <Box sx={{ flex: 1, minWidth: 0 }}>
                              <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 0.5 }}>
                                <Typography variant="caption" className="mono" sx={{ fontWeight: 700 }}>
                                  {m.number}
                                </Typography>
                                {m.release && (
                                  <Typography variant="caption" className="mono" sx={{ color: "text.disabled", fontSize: "0.66rem" }}>
                                    {m.release}
                                  </Typography>
                                )}
                                {m.in_emby_collection ? (
                                  <Chip
                                    size="small"
                                    label="已在合集"
                                    sx={{ height: 17, fontSize: "0.6rem", bgcolor: "rgba(5, 150, 105, 0.12)", color: tokens.ok }}
                                  />
                                ) : m.emby_id ? (
                                  <Chip
                                    size="small"
                                    label="待加入 Emby"
                                    sx={{ height: 17, fontSize: "0.6rem", bgcolor: tokens.active, color: tokens.accent }}
                                  />
                                ) : (
                                  <Chip
                                    size="small"
                                    label="仅本地 NFO"
                                    sx={{ height: 17, fontSize: "0.6rem", bgcolor: tokens.surfaceSubtle, color: "text.disabled" }}
                                  />
                                )}
                              </Box>
                              <Typography variant="caption" noWrap sx={{ display: "block", color: "text.secondary", fontSize: "0.7rem" }}>
                                {m.title}
                              </Typography>
                            </Box>
                          </Box>
                        );
                      })}
                    </Box>
                  )}
                </Box>
              );
            })}
          </Box>
        )}
      </DialogContent>

      {/* Bottom Sticky Dual-Insurance Apply Footer */}
      <DialogActions
        sx={{
          px: 2.25,
          py: 1.35,
          borderTop: `1px solid ${tokens.border}`,
          bgcolor: tokens.surface,
          flexWrap: "wrap",
          justifyContent: "space-between",
          gap: 1,
        }}
      >
        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1.25 }}>
          <FormControlLabel
            control={<Switch size="small" checked={syncEmby} onChange={(e) => setSyncEmby(e.target.checked)} />}
            label={<Typography variant="caption" sx={{ fontWeight: 600 }}>写入 Emby 合集</Typography>}
            sx={{ m: 0 }}
          />
          <FormControlLabel
            control={<Switch size="small" checked={writeNfo} onChange={(e) => setWriteNfo(e.target.checked)} />}
            label={<Typography variant="caption" sx={{ fontWeight: 600 }}>同步回写 .nfo</Typography>}
            sx={{ m: 0 }}
          />
        </Box>

        <Button
          variant="contained"
          size="small"
          startIcon={isApplying ? <CircularProgress size={13} color="inherit" /> : <CheckIcon sx={{ fontSize: 14 }} />}
          onClick={handleApply}
          disabled={isApplying || selectedPayloadGroups.length === 0}
          sx={{
            borderRadius: "12px",
            px: 2,
            py: 0.85,
            fontWeight: 700,
            color: "#fff",
            "&:hover": { color: "#fff" },
          }}
        >
          {isApplying
            ? "正在同步合集..."
            : `应用已选 ${selectedPayloadGroups.length} 个合集（${totalSelectedMovies} 部）`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
