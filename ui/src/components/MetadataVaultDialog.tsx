import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogContent,
  DialogTitle,
  Divider,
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
  type ArchiveNumbersResponse,
  apiArchiveNumbersToVault,
  apiBindVideosToVault,
  apiDeleteVaultItems,
  apiFlattenVaultVideos,
  apiGetVaultConfig,
  apiListVaultItems,
  apiMigrateLegacyToVault,
  apiRewriteVaultStrmPrefix,
  apiUpdateVaultConfig,
  type BindVideosResponse,
  type FlattenVideosResponse,
  type MigrateLegacyResponse,
  type RewritePrefixResponse,
  type VaultConfigData,
  type VaultItemInfo,
  type VaultItemsResponse,
} from "@/api/studioApi";
import { FileBrowser } from "@/components/FileBrowser";
import {
  CheckIcon,
  CloseIcon,
  EditIcon,
  FolderIcon,
  LinkIcon,
  RefreshIcon,
  SearchIcon,
  SparklesIcon,
  TrashIcon,
} from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";
import type { ScrapeQueueItem } from "@/store/scrapeStore";

interface MetadataVaultDialogProps {
  open: boolean;
  onClose: () => void;
  onInspectItem?: (item: ScrapeQueueItem) => void;
}

type VaultTab = "browse" | "archive" | "bind" | "setup";
type ItemStatusFilter = "all" | "linked" | "metadata_only" | "broken" | "placeholder";
type PickerKind = "vaultDir" | "videoOutDir" | "addVideoDir" | "legacySrc" | "flattenTarget" | null;

const DEFAULT_VAULT_CFG: VaultConfigData = {
  vault_dir: "",
  video_dirs: [],
  path_mappings: [],
  generate_offline_strm: false,
  placeholder_target: "",
  sync_subtitles: true,
  organize_by_actor: true,
  split_scrape_enabled: false,
  video_output_dir: "",
  rename_flat_video: true,
};

function vaultItemToQueueItem(v: VaultItemInfo): ScrapeQueueItem {
  return {
    id: `vault-${v.nfo_path}`,
    code: v.number,
    title: v.title || v.number,
    originalTitle: v.originaltitle || "",
    actor: v.actor || "—",
    release: v.release || "—",
    website: "VAULT",
    status: "done",
    definition: v.status === "linked" ? ".STRM" : "ARCHIVE",
    runtime: "—",
    studio: v.studio || "—",
    series: v.series || "—",
    filePath: v.nfo_path,
    outputPath: v.folder_path,
    posterPath: v.poster_path,
    thumbPath: v.thumb_path,
    posterUrl: "",
    thumbUrl: "",
    posterSize: "",
    outline: v.outline || "",
    tags: v.tag ? v.tag.split(/[,，]/).map((s) => s.trim()).filter(Boolean) : [],
    timestamp: v.release || "",
  };
}

export function MetadataVaultDialog({ open, onClose, onInspectItem }: MetadataVaultDialogProps) {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const muiTheme = useMuiTheme();
  const isMobile = useMediaQuery(muiTheme.breakpoints.down("sm"), { noSsr: true });
  const { showSuccess, showError, showInfo } = useToast();

  const [tab, setTab] = useState<VaultTab>("browse");
  const [vaultData, setVaultData] = useState<VaultItemsResponse | null>(null);
  const [cfgDraft, setCfgDraft] = useState<VaultConfigData>(DEFAULT_VAULT_CFG);
  const [effectiveDir, setEffectiveDir] = useState("");
  const [pickerKind, setPickerKind] = useState<PickerKind>(null);

  // Tab 1: Browse filters
  const [statusFilter, setStatusFilter] = useState<ItemStatusFilter>("all");
  const [keyword, setKeyword] = useState("");

  // Tab 2: Headless Archive by Numbers
  const [numbersText, setNumbersText] = useState("");
  const [dlImages, setDlImages] = useState(true);
  const [overwriteArchive, setOverwriteArchive] = useState(false);
  const [genPlaceholder, setGenPlaceholder] = useState(false);
  const [archiveRes, setArchiveRes] = useState<ArchiveNumbersResponse | null>(null);

  // Tab 3: Bind videos & prefix rewrite
  const [bindPreview, setBindPreview] = useState<BindVideosResponse | null>(null);
  const [autoArchiveUnmatched, setAutoArchiveUnmatched] = useState(false);
  const [bindRefreshEmby, setBindRefreshEmby] = useState(true);
  const [oldPrefix, setOldPrefix] = useState("");
  const [newPrefix, setNewPrefix] = useState("");
  const [rewriteRes, setRewriteRes] = useState<RewritePrefixResponse | null>(null);

  // Tab 4: Legacy split migration & Directory B flatten helper
  const [legacySrcDir, setLegacySrcDir] = useState("");
  const [legacyOverwrite, setLegacyOverwrite] = useState(false);
  const [migrateRes, setMigrateRes] = useState<MigrateLegacyResponse | null>(null);
  const [flattenDir, setFlattenDir] = useState("");
  const [flattenRename, setFlattenRename] = useState(true);
  const [flattenCleanSidecars, setFlattenCleanSidecars] = useState(true);
  const [flattenRebind, setFlattenRebind] = useState(true);
  const [flattenRes, setFlattenRes] = useState<FlattenVideosResponse | null>(null);

  const { mutateAsync: fetchConfig } = useMutation({ mutationFn: apiGetVaultConfig });
  const { mutateAsync: saveConfigApi, isPending: savingCfg } = useMutation({ mutationFn: apiUpdateVaultConfig });
  const { mutateAsync: fetchItems, isPending: loadingItems } = useMutation({ mutationFn: apiListVaultItems });
  const { mutateAsync: archiveApi, isPending: archiving } = useMutation({ mutationFn: apiArchiveNumbersToVault });
  const { mutateAsync: bindApi, isPending: binding } = useMutation({ mutationFn: apiBindVideosToVault });
  const { mutateAsync: rewriteApi, isPending: rewriting } = useMutation({ mutationFn: apiRewriteVaultStrmPrefix });
  const { mutateAsync: migrateApi, isPending: migrating } = useMutation({ mutationFn: apiMigrateLegacyToVault });
  const { mutateAsync: flattenApi, isPending: flattening } = useMutation({ mutationFn: apiFlattenVaultVideos });
  const { mutateAsync: deleteApi, isPending: deleting } = useMutation({ mutationFn: apiDeleteVaultItems });

  const refreshAll = useCallback(async () => {
    try {
      const [cfgResp, itemsResp] = await Promise.all([fetchConfig(), fetchItems()]);
      setCfgDraft(cfgResp.config);
      setEffectiveDir(cfgResp.effective_vault_dir);
      setGenPlaceholder(cfgResp.config.generate_offline_strm);
      setVaultData(itemsResp);
    } catch (e) {
      showError(`加载元数据仓库失败：${e}`);
    }
  }, [fetchConfig, fetchItems, showError]);

  useEffect(() => {
    if (open) {
      refreshAll();
    }
  }, [open, refreshAll]);

  const filteredItems = useMemo(() => {
    const list = vaultData?.items ?? [];
    const kw = keyword.trim().toLowerCase();
    return list.filter((it) => {
      if (statusFilter !== "all" && it.status !== statusFilter) return false;
      if (!kw) return true;
      return (
        it.number.toLowerCase().includes(kw) ||
        it.title.toLowerCase().includes(kw) ||
        it.actor.toLowerCase().includes(kw) ||
        it.series.toLowerCase().includes(kw)
      );
    });
  }, [vaultData, statusFilter, keyword]);

  const handleSaveConfig = async () => {
    try {
      const cleanedMappings = cfgDraft.path_mappings.filter(
        (m) => m.source_prefix.trim() && m.target_prefix.trim(),
      );
      const resp = await saveConfigApi({ ...cfgDraft, path_mappings: cleanedMappings });
      setCfgDraft(resp.config);
      setEffectiveDir(resp.effective_vault_dir);
      showSuccess(`元数据仓库配置已保存（有效路径：${resp.effective_vault_dir}）`);
      await refreshAll();
    } catch (e) {
      showError(`保存配置失败：${e}`);
    }
  };

  const handleArchiveNumbers = async () => {
    const parsed = numbersText
      .split(/[\r\n,，;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parsed.length === 0) {
      showError("请输入至少一个番号（支持每行一个或逗号分隔）");
      return;
    }
    showInfo(`正在无视频刮削 ${parsed.length} 个番号入仓...`);
    try {
      const resp = await archiveApi({
        numbers: parsed,
        download_images: dlImages,
        overwrite: overwriteArchive,
        generate_placeholder_strm: genPlaceholder,
        refresh_emby: genPlaceholder,
      });
      setArchiveRes(resp);
      if (resp.created > 0) showSuccess(resp.message);
      else showInfo(resp.message);
      await refreshAll();
    } catch (e) {
      showError(`建档失败：${e}`);
    }
  };

  const handleBindVideos = async (dryRun: boolean) => {
    showInfo(dryRun ? "正在只读扫描视频目录预演匹配..." : "正在写入 .strm 与同步字幕...");
    try {
      const resp = await bindApi({
        dry_run: dryRun,
        auto_archive_unmatched: !dryRun && autoArchiveUnmatched,
        refresh_emby: !dryRun && bindRefreshEmby,
      });
      setBindPreview(resp);
      if (resp.errors.length > 0) {
        showError(`${resp.message}（含 ${resp.errors.length} 项警告）`);
      } else {
        showSuccess(resp.message);
      }
      if (!dryRun) await refreshAll();
    } catch (e) {
      showError(`扫描绑定失败：${e}`);
    }
  };

  const handleRewritePrefix = async (dryRun: boolean) => {
    if (!oldPrefix.trim() || !newPrefix.trim()) {
      showError("请填写旧前缀与新前缀");
      return;
    }
    try {
      const resp = await rewriteApi({
        old_prefix: oldPrefix.trim(),
        new_prefix: newPrefix.trim(),
        dry_run: dryRun,
      });
      setRewriteRes(resp);
      showSuccess(resp.message);
      if (!dryRun) await refreshAll();
    } catch (e) {
      showError(`替换前缀失败：${e}`);
    }
  };

  const handleMigrateLegacy = async (dryRun: boolean) => {
    showInfo(dryRun ? "正在预演扫描旧媒体库..." : "正在安全复制轻量素材进仓并生成 .strm...");
    try {
      const resp = await migrateApi({
        source_dir: legacySrcDir.trim(),
        dry_run: dryRun,
        overwrite: legacyOverwrite,
        refresh_emby: !dryRun,
      });
      setMigrateRes(resp);
      showSuccess(resp.message);
      if (!dryRun) await refreshAll();
    } catch (e) {
      showError(`分家迁移失败：${e}`);
    }
  };

  const handleFlattenVideos = async (dryRun: boolean) => {
    showInfo(dryRun ? "正在预演目录 B 平铺与旧旁车清理计划..." : "正在平铺目录 B 纯视频并自动重绑 .strm...");
    try {
      const resp = await flattenApi({
        target_dir: flattenDir.trim(),
        dry_run: dryRun,
        rename_by_number: flattenRename,
        clean_legacy_sidecars: flattenCleanSidecars,
        rebind_vault_strms: flattenRebind,
        refresh_emby: !dryRun,
      });
      setFlattenRes(resp);
      if (resp.errors.length > 0) showError(`${resp.message}（含 ${resp.errors.length} 项警告）`);
      else showSuccess(resp.message);
      if (!dryRun) await refreshAll();
    } catch (e) {
      showError(`目录 B 平铺失败：${e}`);
    }
  };

  const handleDeleteVaultEntry = async (item: VaultItemInfo) => {
    try {
      const resp = await deleteApi([item.folder_path]);
      showSuccess(resp.message);
      await refreshAll();
    } catch (e) {
      showError(`移除档案失败：${e}`);
    }
  };

  const statusPill = (status: VaultItemInfo["status"]) => {
    if (status === "linked") return { label: "已绑视频 · 可播", bg: "rgba(5, 150, 105, 0.12)", color: tokens.ok };
    if (status === "metadata_only") return { label: "纯资料 · 无视频", bg: tokens.active, color: tokens.accent };
    if (status === "placeholder") return { label: "离线占位墙", bg: "rgba(217, 119, 6, 0.14)", color: tokens.warn };
    return { label: "断链 / 视频离线", bg: "rgba(225, 29, 72, 0.12)", color: tokens.err };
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
            独立元数据仓库（.strm 影子库）
          </Typography>
          <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block" }}>
            NFO/封面/字幕与大视频彻底分离：无视频也能纯建档管理，绑定 .strm 后 Emby 即刻识别播放
          </Typography>
        </Box>
        <IconButton size="small" onClick={onClose} aria-label="关闭">
          <CloseIcon sx={{ fontSize: 18 }} />
        </IconButton>
      </DialogTitle>

      {/* Top Segmented Tabs */}
      <Box
        sx={{
          px: 2,
          py: 1.15,
          borderBottom: `1px solid ${tokens.border}`,
          bgcolor: tokens.surface,
          display: "flex",
          flexWrap: "wrap",
          gap: 0.6,
        }}
      >
        {(
          [
            { id: "browse" as const, label: `档案库 (${vaultData?.total ?? 0})` },
            { id: "archive" as const, label: "无视频建档" },
            { id: "bind" as const, label: "绑定视频 (.strm)" },
            { id: "setup" as const, label: "设置与老库迁移" },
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
                borderRadius: 999,
                px: 1.4,
                py: 0.4,
                minWidth: "auto",
                fontSize: "0.75rem",
                fontWeight: active ? 700 : 500,
                boxShadow: "none",
                bgcolor: active ? tokens.accent : tokens.surfaceSubtle,
                color: active ? "#ffffff" : "text.secondary",
                "&:hover": {
                  bgcolor: active ? tokens.accent : tokens.hover,
                  color: active ? "#ffffff" : "text.primary",
                },
              }}
            >
              {t.label}
            </Button>
          );
        })}
      </Box>

      <DialogContent sx={{ p: 2, display: "flex", flexDirection: "column", gap: 1.5 }}>
        {/* ==================== TAB 1: 档案库浏览 ==================== */}
        {tab === "browse" && (
          <>
            <Box
              sx={{
                p: 1.5,
                borderRadius: "16px",
                bgcolor: tokens.surface,
                border: `1px solid ${tokens.border}`,
                display: "flex",
                flexDirection: "column",
                gap: 1,
              }}
            >
              <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 1 }}>
                <Typography variant="caption" className="mono" sx={{ color: "text.secondary", wordBreak: "break-all" }}>
                  仓库路径：{effectiveDir || "—"} · 体积 {vaultData?.vault_size_mb ?? 0} MB
                </Typography>
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={loadingItems ? <CircularProgress size={12} /> : <RefreshIcon sx={{ fontSize: 13 }} />}
                  onClick={refreshAll}
                  disabled={loadingItems}
                  sx={{ borderRadius: 999 }}
                >
                  刷新
                </Button>
              </Box>

              <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.6 }}>
                {(
                  [
                    { id: "all" as const, label: `全部 (${vaultData?.total ?? 0})` },
                    { id: "linked" as const, label: `已绑视频 (${vaultData?.linked_count ?? 0})` },
                    { id: "metadata_only" as const, label: `纯资料无视频 (${vaultData?.metadata_only_count ?? 0})` },
                    { id: "broken" as const, label: `断链 (${vaultData?.broken_count ?? 0})` },
                    ...(vaultData?.placeholder_count
                      ? [{ id: "placeholder" as const, label: `占位 (${vaultData.placeholder_count})` }]
                      : []),
                  ] as const
                ).map((f) => {
                  const active = statusFilter === f.id;
                  return (
                    <Chip
                      key={f.id}
                      size="small"
                      label={f.label}
                      onClick={() => setStatusFilter(f.id)}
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
            </Box>

            <TextField
              size="small"
              fullWidth
              placeholder="筛选番号、标题、演员或系列..."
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

            {filteredItems.length === 0 ? (
              <Alert severity="info" sx={{ borderRadius: "14px" }}>
                当前元数据仓库暂无匹配档案。你可以切到「无视频建档」输入番号直接入仓，或到「设置与老库迁移」把旧媒体库一键安全分家进来。
              </Alert>
            ) : (
              <Box sx={{ display: "flex", flexDirection: "column", gap: 0.9 }}>
                {filteredItems.map((item) => {
                  const pill = statusPill(item.status);
                  return (
                    <Box
                      key={item.nfo_path}
                      sx={{
                        p: 1.4,
                        borderRadius: "16px",
                        bgcolor: tokens.surface,
                        border: `1px solid ${tokens.border}`,
                        display: "flex",
                        flexDirection: "column",
                        gap: 0.7,
                      }}
                    >
                      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 0.75 }}>
                        <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 0.6 }}>
                          <Typography variant="subtitle2" className="mono" sx={{ fontWeight: 800 }}>
                            {item.number}
                          </Typography>
                          <Chip
                            size="small"
                            label={pill.label}
                            sx={{ height: 20, fontSize: "0.64rem", fontWeight: 700, bgcolor: pill.bg, color: pill.color }}
                          />
                          {item.has_sub && (
                            <Chip
                              size="small"
                              label="外挂字幕"
                              sx={{ height: 20, fontSize: "0.62rem", bgcolor: "rgba(217, 119, 6, 0.12)", color: tokens.warn }}
                            />
                          )}
                          {item.series && (
                            <Chip
                              size="small"
                              label={item.series}
                              sx={{ height: 20, fontSize: "0.62rem", bgcolor: tokens.surfaceSubtle }}
                            />
                          )}
                        </Box>

                        <Box sx={{ display: "flex", gap: 0.5 }}>
                          {onInspectItem && (
                            <Button
                              size="small"
                              variant="outlined"
                              startIcon={<EditIcon sx={{ fontSize: 12 }} />}
                              onClick={() => onInspectItem(vaultItemToQueueItem(item))}
                              sx={{ borderRadius: 999, px: 1.15, py: 0.2, fontSize: "0.68rem" }}
                            >
                              检视 / 换封面
                            </Button>
                          )}
                          <IconButton
                            size="small"
                            color="error"
                            disabled={deleting}
                            onClick={() => handleDeleteVaultEntry(item)}
                            aria-label="移出仓库"
                          >
                            <TrashIcon sx={{ fontSize: 14 }} />
                          </IconButton>
                        </Box>
                      </Box>

                      <Typography variant="body2" sx={{ fontWeight: 600, lineHeight: 1.4 }}>
                        {item.title}
                      </Typography>

                      <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75 }}>
                        {item.actor && (
                          <Typography variant="caption" color="text.secondary">
                            演员：{item.actor}
                          </Typography>
                        )}
                        {item.release && (
                          <Typography variant="caption" className="mono" color="text.disabled">
                            {item.release}
                          </Typography>
                        )}
                      </Box>

                      {item.strm_target && (
                        <Typography
                          variant="caption"
                          className="mono"
                          sx={{
                            color: item.status === "broken" ? tokens.err : "text.disabled",
                            fontSize: "0.68rem",
                            wordBreak: "break-all",
                          }}
                        >
                          .strm → {item.strm_target}
                        </Typography>
                      )}
                    </Box>
                  );
                })}
              </Box>
            )}
          </>
        )}

        {/* ==================== TAB 2: 无视频建档 ==================== */}
        {tab === "archive" && (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
            <Box
              sx={{
                p: 1.75,
                borderRadius: "16px",
                bgcolor: tokens.surface,
                border: `1px solid ${tokens.border}`,
                display: "flex",
                flexDirection: "column",
                gap: 1.25,
              }}
            >
              <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                输入番号列表，无需任何视频文件直接刮削入仓
              </Typography>
              <Typography variant="caption" color="text.secondary">
                自动经由内置 VPN 智能分流拉取元数据与海报，落盘至 <span className="mono">{effectiveDir}</span>。单次最多 30 个番号。
              </Typography>

              <TextField
                multiline
                minRows={4}
                fullWidth
                placeholder={"每行一个或逗号分隔，例如：\nSSIS-001\nSONE-123\nIPX-888"}
                value={numbersText}
                onChange={(e) => setNumbersText(e.target.value)}
                slotProps={{ input: { className: "mono" } }}
              />

              <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1.5 }}>
                <FormControlLabel
                  control={<Switch size="small" checked={dlImages} onChange={(e) => setDlImages(e.target.checked)} />}
                  label={<Typography variant="caption">同时下载海报/封面/背景图</Typography>}
                  sx={{ m: 0 }}
                />
                <FormControlLabel
                  control={<Switch size="small" checked={overwriteArchive} onChange={(e) => setOverwriteArchive(e.target.checked)} />}
                  label={<Typography variant="caption">覆盖仓库已有同番号</Typography>}
                  sx={{ m: 0 }}
                />
                <FormControlLabel
                  control={<Switch size="small" checked={genPlaceholder} onChange={(e) => setGenPlaceholder(e.target.checked)} />}
                  label={<Typography variant="caption">生成离线占位 .strm（需在设置填写占位目标）</Typography>}
                  sx={{ m: 0 }}
                />
              </Box>

              <Button
                variant="contained"
                size="small"
                startIcon={archiving ? <CircularProgress size={13} color="inherit" /> : <SparklesIcon sx={{ fontSize: 14 }} />}
                onClick={handleArchiveNumbers}
                disabled={archiving}
                sx={{
                  alignSelf: "flex-start",
                  borderRadius: "12px",
                  px: 2,
                  py: 0.9,
                  fontWeight: 700,
                  color: "#fff",
                  "&:hover": { color: "#fff" },
                }}
              >
                {archiving ? "正在联网刮削建档..." : "立即无视频建档入仓"}
              </Button>
            </Box>

            {archiveRes && (
              <Box
                sx={{
                  p: 1.5,
                  borderRadius: "16px",
                  bgcolor: tokens.surface,
                  border: `1px solid ${tokens.border}`,
                  display: "flex",
                  flexDirection: "column",
                  gap: 0.75,
                }}
              >
                <Typography variant="caption" sx={{ fontWeight: 700 }}>
                  {archiveRes.message}
                </Typography>
                {archiveRes.results.map((r) => (
                  <Box
                    key={r.number}
                    sx={{
                      px: 1.1,
                      py: 0.65,
                      borderRadius: "10px",
                      bgcolor: tokens.surfaceSubtle,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 1,
                    }}
                  >
                    <Box sx={{ minWidth: 0 }}>
                      <Typography variant="caption" className="mono" sx={{ fontWeight: 700 }}>
                        {r.number}
                      </Typography>
                      <Typography variant="caption" noWrap sx={{ display: "block", color: "text.secondary" }}>
                        {r.ok ? r.title || "已跳过" : r.error}
                      </Typography>
                    </Box>
                    <Chip
                      size="small"
                      label={r.status === "created" ? "已入仓" : r.status === "skipped" ? "已存在" : "失败"}
                      sx={{
                        height: 20,
                        fontSize: "0.64rem",
                        fontWeight: 700,
                        bgcolor:
                          r.status === "created"
                            ? "rgba(5, 150, 105, 0.12)"
                            : r.status === "skipped"
                              ? tokens.active
                              : "rgba(225, 29, 72, 0.12)",
                        color: r.status === "created" ? tokens.ok : r.status === "skipped" ? tokens.accent : tokens.err,
                      }}
                    />
                  </Box>
                ))}
              </Box>
            )}
          </Box>
        )}

        {/* ==================== TAB 3: 绑定视频 (.strm) 与换盘改前缀 ==================== */}
        {tab === "bind" && (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
            <Box
              sx={{
                p: 1.75,
                borderRadius: "16px",
                bgcolor: tokens.surface,
                border: `1px solid ${tokens.border}`,
                display: "flex",
                flexDirection: "column",
                gap: 1.15,
              }}
            >
              <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                扫描大视频盘 → 按番号自动写入 .strm 影子指针（原视频零移动）
              </Typography>
              <Typography variant="caption" color="text.secondary">
                扫描目录：{cfgDraft.video_dirs.length > 0 ? cfgDraft.video_dirs.join(" , ") : "当前未单独指定，将只读扫描默认待刮削目录（可在「设置」指定纯视频盘）"}
              </Typography>

              <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1.25 }}>
                <FormControlLabel
                  control={
                    <Switch
                      size="small"
                      checked={autoArchiveUnmatched}
                      onChange={(e) => setAutoArchiveUnmatched(e.target.checked)}
                    />
                  }
                  label={<Typography variant="caption">仓库未建档的新视频一并分离刮削入仓（原视频不动）</Typography>}
                  sx={{ m: 0 }}
                />
                <FormControlLabel
                  control={
                    <Switch
                      size="small"
                      checked={bindRefreshEmby}
                      onChange={(e) => setBindRefreshEmby(e.target.checked)}
                    />
                  }
                  label={<Typography variant="caption">完成后通知 Emby 刷新</Typography>}
                  sx={{ m: 0 }}
                />
              </Box>

              <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={binding ? <CircularProgress size={12} /> : <SearchIcon sx={{ fontSize: 13 }} />}
                  onClick={() => handleBindVideos(true)}
                  disabled={binding}
                  sx={{ borderRadius: 999 }}
                >
                  第一步：只读预演扫描
                </Button>
                <Button
                  size="small"
                  variant="contained"
                  startIcon={binding ? <CircularProgress size={12} color="inherit" /> : <LinkIcon sx={{ fontSize: 13 }} />}
                  onClick={() => handleBindVideos(false)}
                  disabled={binding}
                  sx={{ borderRadius: 999, fontWeight: 700, color: "#fff", "&:hover": { color: "#fff" } }}
                >
                  第二步：确认写入 .strm 与同步字幕
                </Button>
              </Box>

              {bindPreview && (
                <Box sx={{ display: "flex", flexDirection: "column", gap: 0.75, pt: 0.5 }}>
                  <Alert severity={bindPreview.errors.length > 0 ? "warning" : "success"} sx={{ borderRadius: "12px" }}>
                    {bindPreview.message}
                  </Alert>
                  {bindPreview.items.slice(0, 25).map((it) => (
                    <Box
                      key={`${it.number}-${it.video_path}`}
                      sx={{
                        px: 1.1,
                        py: 0.65,
                        borderRadius: "10px",
                        bgcolor: tokens.surfaceSubtle,
                        display: "flex",
                        flexDirection: "column",
                        gap: 0.25,
                      }}
                    >
                      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                        <Typography variant="caption" className="mono" sx={{ fontWeight: 700 }}>
                          {it.number} ({it.size_mb} MB)
                        </Typography>
                        <Chip
                          size="small"
                          label={
                            it.action === "bind_new"
                              ? "新绑定"
                              : it.action === "update_target"
                                ? "更新路径"
                                : it.action === "already_linked"
                                  ? "已绑定"
                                  : "尚未建档"
                          }
                          sx={{ height: 19, fontSize: "0.62rem", bgcolor: tokens.surface }}
                        />
                      </Box>
                      <Typography variant="caption" className="mono" sx={{ color: "text.disabled", fontSize: "0.66rem", wordBreak: "break-all" }}>
                        .strm → {it.strm_target}
                      </Typography>
                    </Box>
                  ))}
                </Box>
              )}
            </Box>

            {/* Batch Prefix Rewrite Card */}
            <Box
              sx={{
                p: 1.75,
                borderRadius: "16px",
                bgcolor: tokens.surface,
                border: `1px solid ${tokens.border}`,
                display: "flex",
                flexDirection: "column",
                gap: 1.1,
              }}
            >
              <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                换硬盘 / 换挂载急救：批量替换 .strm 路径前缀
              </Typography>
              <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1 }}>
                <TextField
                  size="small"
                  label="旧前缀"
                  placeholder="例如 /videos/hdd1"
                  value={oldPrefix}
                  onChange={(e) => setOldPrefix(e.target.value)}
                  slotProps={{ input: { className: "mono" } }}
                />
                <TextField
                  size="small"
                  label="新前缀"
                  placeholder="例如 /videos/hdd2"
                  value={newPrefix}
                  onChange={(e) => setNewPrefix(e.target.value)}
                  slotProps={{ input: { className: "mono" } }}
                />
              </Box>
              <Box sx={{ display: "flex", gap: 1 }}>
                <Button size="small" variant="outlined" onClick={() => handleRewritePrefix(true)} disabled={rewriting} sx={{ borderRadius: 999 }}>
                  预演影响范围
                </Button>
                <Button
                  size="small"
                  variant="contained"
                  onClick={() => handleRewritePrefix(false)}
                  disabled={rewriting}
                  sx={{ borderRadius: 999, color: "#fff", "&:hover": { color: "#fff" } }}
                >
                  执行批量替换
                </Button>
              </Box>
              {rewriteRes && (
                <Typography variant="caption" color="text.secondary">
                  {rewriteRes.message}
                </Typography>
              )}
            </Box>
          </Box>
        )}

        {/* ==================== TAB 4: 设置与老库分家迁移 ==================== */}
        {tab === "setup" && (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
            <Box
              sx={{
                p: 1.75,
                borderRadius: "16px",
                bgcolor: tokens.surface,
                border: `1px solid ${tokens.border}`,
                display: "flex",
                flexDirection: "column",
                gap: 1.25,
              }}
            >
              <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                元数据仓库位置与三目录分离刮削（A → B平铺 + C数据）
              </Typography>

              <Box
                sx={{
                  p: 1.25,
                  borderRadius: "12px",
                  bgcolor: cfgDraft.split_scrape_enabled ? tokens.active : tokens.surfaceSubtle,
                  border: `1px solid ${cfgDraft.split_scrape_enabled ? tokens.accent : tokens.border}`,
                  display: "flex",
                  flexDirection: "column",
                  gap: 0.75,
                }}
              >
                <FormControlLabel
                  control={
                    <Switch
                      size="small"
                      checked={cfgDraft.split_scrape_enabled}
                      onChange={(e) => setCfgDraft({ ...cfgDraft, split_scrape_enabled: e.target.checked })}
                    />
                  }
                  label={
                    <Typography variant="caption" sx={{ fontWeight: 700, color: cfgDraft.split_scrape_enabled ? tokens.accent : "text.primary" }}>
                      启用三目录分离刮削（工作台刮削目录 A 时：纯视频平铺进目录 B，资料与 .strm 进目录 C）
                    </Typography>
                  }
                  sx={{ m: 0 }}
                />
                {cfgDraft.split_scrape_enabled && (
                  <>
                    <Box sx={{ display: "flex", gap: 0.75, alignItems: "center" }}>
                      <TextField
                        size="small"
                        fullWidth
                        label="纯视频平铺目录 B（留空默认复用整理成功目录）"
                        placeholder="留空即自动使用整理成功目录 (JAV_output)"
                        value={cfgDraft.video_output_dir}
                        onChange={(e) => setCfgDraft({ ...cfgDraft, video_output_dir: e.target.value })}
                        slotProps={{ input: { className: "mono" } }}
                      />
                      <Button
                        size="small"
                        variant="outlined"
                        startIcon={<FolderIcon sx={{ fontSize: 14 }} />}
                        onClick={() => setPickerKind("videoOutDir")}
                        sx={{ flexShrink: 0, py: 0.9 }}
                      >
                        选择
                      </Button>
                    </Box>
                    <FormControlLabel
                      control={
                        <Switch
                          size="small"
                          checked={cfgDraft.rename_flat_video}
                          onChange={(e) => setCfgDraft({ ...cfgDraft, rename_flat_video: e.target.checked })}
                        />
                      }
                      label={<Typography variant="caption">平铺进目录 B 时按番号规范重命名（如 SSIS-001-C.mkv，自动防重名）</Typography>}
                      sx={{ m: 0 }}
                    />
                  </>
                )}
              </Box>

              <Box sx={{ display: "flex", gap: 0.75, alignItems: "center" }}>
                <TextField
                  size="small"
                  fullWidth
                  label="独立元数据仓库目录（留空默认 /media/MDCx_Vault）"
                  placeholder={effectiveDir}
                  value={cfgDraft.vault_dir}
                  onChange={(e) => setCfgDraft({ ...cfgDraft, vault_dir: e.target.value })}
                  slotProps={{ input: { className: "mono" } }}
                />
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<FolderIcon sx={{ fontSize: 14 }} />}
                  onClick={() => setPickerKind("vaultDir")}
                  sx={{ flexShrink: 0, py: 0.9 }}
                >
                  选择
                </Button>
              </Box>

              {/* Video Dirs */}
              <Box sx={{ display: "flex", flexDirection: "column", gap: 0.6 }}>
                <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <Typography variant="caption" sx={{ fontWeight: 600 }}>
                    大视频目录列表（只读扫描，绝不移动原视频）
                  </Typography>
                  <Button size="small" variant="outlined" onClick={() => setPickerKind("addVideoDir")} sx={{ borderRadius: 999, fontSize: "0.7rem" }}>
                    + 添加视频目录
                  </Button>
                </Box>
                <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.6 }}>
                  {cfgDraft.video_dirs.length === 0 ? (
                    <Typography variant="caption" color="text.disabled">
                      暂未添加，绑定时默认扫描待刮削目录
                    </Typography>
                  ) : (
                    cfgDraft.video_dirs.map((d) => (
                      <Chip
                        key={d}
                        size="small"
                        className="mono"
                        label={d}
                        onDelete={() =>
                          setCfgDraft({ ...cfgDraft, video_dirs: cfgDraft.video_dirs.filter((x) => x !== d) })
                        }
                        sx={{ bgcolor: tokens.surfaceSubtle }}
                      />
                    ))
                  )}
                </Box>
              </Box>

              {/* Path Prefix Mappings */}
              <Box sx={{ display: "flex", flexDirection: "column", gap: 0.75 }}>
                <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <Typography variant="caption" sx={{ fontWeight: 600 }}>
                    .strm 路径映射（MDCx 容器路径 → Emby 容器路径）
                  </Typography>
                  <Button
                    size="small"
                    variant="outlined"
                    onClick={() =>
                      setCfgDraft({
                        ...cfgDraft,
                        path_mappings: [...cfgDraft.path_mappings, { source_prefix: "/media", target_prefix: "/videos" }],
                      })
                    }
                    sx={{ borderRadius: 999, fontSize: "0.7rem" }}
                  >
                    + 添加映射
                  </Button>
                </Box>
                {cfgDraft.path_mappings.map((m, idx) => (
                  <Box key={`${idx}-${m.source_prefix}`} sx={{ display: "flex", gap: 0.75, alignItems: "center" }}>
                    <TextField
                      size="small"
                      label="MDCx 前缀"
                      value={m.source_prefix}
                      onChange={(e) => {
                        const next = [...cfgDraft.path_mappings];
                        next[idx] = { ...next[idx], source_prefix: e.target.value };
                        setCfgDraft({ ...cfgDraft, path_mappings: next });
                      }}
                      sx={{ flex: 1 }}
                      slotProps={{ input: { className: "mono" } }}
                    />
                    <Typography variant="caption" color="text.disabled">
                      →
                    </Typography>
                    <TextField
                      size="small"
                      label="Emby 前缀"
                      value={m.target_prefix}
                      onChange={(e) => {
                        const next = [...cfgDraft.path_mappings];
                        next[idx] = { ...next[idx], target_prefix: e.target.value };
                        setCfgDraft({ ...cfgDraft, path_mappings: next });
                      }}
                      sx={{ flex: 1 }}
                      slotProps={{ input: { className: "mono" } }}
                    />
                    <IconButton
                      size="small"
                      onClick={() =>
                        setCfgDraft({
                          ...cfgDraft,
                          path_mappings: cfgDraft.path_mappings.filter((_, i) => i !== idx),
                        })
                      }
                    >
                      <CloseIcon sx={{ fontSize: 14 }} />
                    </IconButton>
                  </Box>
                ))}
              </Box>

              <Divider />

              <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5 }}>
                <FormControlLabel
                  control={
                    <Switch
                      size="small"
                      checked={cfgDraft.organize_by_actor}
                      onChange={(e) => setCfgDraft({ ...cfgDraft, organize_by_actor: e.target.checked })}
                    />
                  }
                  label={<Typography variant="caption">仓库按「演员 / 番号」分层建目录</Typography>}
                />
                <FormControlLabel
                  control={
                    <Switch
                      size="small"
                      checked={cfgDraft.sync_subtitles}
                      onChange={(e) => setCfgDraft({ ...cfgDraft, sync_subtitles: e.target.checked })}
                    />
                  }
                  label={<Typography variant="caption">绑定视频时自动复制旁车字幕 (.srt/.ass) 至仓库</Typography>}
                />
                <FormControlLabel
                  control={
                    <Switch
                      size="small"
                      checked={cfgDraft.generate_offline_strm}
                      onChange={(e) => setCfgDraft({ ...cfgDraft, generate_offline_strm: e.target.checked })}
                    />
                  }
                  label={<Typography variant="caption">无视频纯档案也默认生成占位 .strm（在 Emby 展示离线档案墙）</Typography>}
                />
                {cfgDraft.generate_offline_strm && (
                  <TextField
                    size="small"
                    fullWidth
                    label="占位 .strm 指向路径（如 1 秒离线提示视频路径）"
                    placeholder="/videos/_offline_placeholder.mp4"
                    value={cfgDraft.placeholder_target}
                    onChange={(e) => setCfgDraft({ ...cfgDraft, placeholder_target: e.target.value })}
                    slotProps={{ input: { className: "mono" } }}
                  />
                )}
              </Box>

              <Button
                variant="contained"
                size="small"
                startIcon={savingCfg ? <CircularProgress size={13} color="inherit" /> : <CheckIcon sx={{ fontSize: 14 }} />}
                onClick={handleSaveConfig}
                disabled={savingCfg}
                sx={{ alignSelf: "flex-start", borderRadius: "12px", px: 2, color: "#fff", "&:hover": { color: "#fff" } }}
              >
                {savingCfg ? "保存中..." : "保存仓库配置"}
              </Button>
            </Box>

            {/* Legacy Split Migration Card */}
            <Box
              sx={{
                p: 1.75,
                borderRadius: "16px",
                bgcolor: tokens.surface,
                border: `1px solid ${tokens.border}`,
                display: "flex",
                flexDirection: "column",
                gap: 1.1,
              }}
            >
              <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                老媒体库一键「视频与素材分家」安全迁移
              </Typography>
              <Typography variant="caption" color="text.secondary">
                将旧目录中的 .nfo、封面、剧照与字幕安全复制到独立元数据仓并生成指向原视频的 .strm。绝不移动大视频、绝不删除原目录任何文件！
              </Typography>

              <Box sx={{ display: "flex", gap: 0.75, alignItems: "center" }}>
                <TextField
                  size="small"
                  fullWidth
                  label="旧媒体库目录（留空默认整理成功目录）"
                  placeholder="例如 /media/JAV_output"
                  value={legacySrcDir}
                  onChange={(e) => setLegacySrcDir(e.target.value)}
                  slotProps={{ input: { className: "mono" } }}
                />
                <Button size="small" variant="outlined" onClick={() => setPickerKind("legacySrc")} sx={{ flexShrink: 0, py: 0.9 }}>
                  选择
                </Button>
              </Box>

              <FormControlLabel
                control={<Switch size="small" checked={legacyOverwrite} onChange={(e) => setLegacyOverwrite(e.target.checked)} />}
                label={<Typography variant="caption">覆盖仓库中已存在的同番号素材</Typography>}
                sx={{ m: 0 }}
              />

              <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
                <Button size="small" variant="outlined" onClick={() => handleMigrateLegacy(true)} disabled={migrating} sx={{ borderRadius: 999 }}>
                  预演评估体积
                </Button>
                <Button
                  size="small"
                  variant="contained"
                  onClick={() => handleMigrateLegacy(false)}
                  disabled={migrating}
                  sx={{ borderRadius: 999, fontWeight: 700, color: "#fff", "&:hover": { color: "#fff" } }}
                >
                  确认安全复制进仓并生成 .strm
                </Button>
              </Box>

              {migrateRes && (
                <Alert severity={migrateRes.errors.length > 0 ? "warning" : "success"} sx={{ borderRadius: "12px" }}>
                  {migrateRes.message}
                </Alert>
              )}
            </Box>

            {/* Step 2: Directory B Safe Flatten & Cleanup Helper */}
            <Box
              sx={{
                p: 1.75,
                borderRadius: "16px",
                bgcolor: tokens.surface,
                border: `1px solid ${tokens.border}`,
                display: "flex",
                flexDirection: "column",
                gap: 1.1,
              }}
            >
              <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                第二步：目录 B 一键平铺纯视频 & 安全清理旧旁车
              </Typography>
              <Typography variant="caption" color="text.secondary">
                确认上方老库已迁入目录 C 且 Emby 识别无误后，可将目录 B 嵌套子目录里的视频平铺到目录 B 根部、清理已确认迁入目录 C 的旧 .nfo/封面与空目录（未迁入目录 C 的旧资料自动跳过保护），并一键重绑全部 .strm。
              </Typography>

              <Box sx={{ display: "flex", gap: 0.75, alignItems: "center" }}>
                <TextField
                  size="small"
                  fullWidth
                  label="待平铺的目录 B（留空默认整理成功目录）"
                  placeholder="例如 /media/JAV_output"
                  value={flattenDir}
                  onChange={(e) => setFlattenDir(e.target.value)}
                  slotProps={{ input: { className: "mono" } }}
                />
                <Button size="small" variant="outlined" onClick={() => setPickerKind("flattenTarget")} sx={{ flexShrink: 0, py: 0.9 }}>
                  选择
                </Button>
              </Box>

              <Box sx={{ display: "flex", flexDirection: "column", gap: 0.35 }}>
                <FormControlLabel
                  control={<Switch size="small" checked={flattenRename} onChange={(e) => setFlattenRename(e.target.checked)} />}
                  label={<Typography variant="caption">平铺时按番号规范重命名（如 SSIS-001.mp4 / SSIS-001-C.mkv）</Typography>}
                  sx={{ m: 0 }}
                />
                <FormControlLabel
                  control={
                    <Switch
                      size="small"
                      checked={flattenCleanSidecars}
                      onChange={(e) => setFlattenCleanSidecars(e.target.checked)}
                    />
                  }
                  label={<Typography variant="caption">清理目录 B 中已迁入目录 C 的旧 .nfo / 封面 / 剧照与空子目录</Typography>}
                  sx={{ m: 0 }}
                />
                <FormControlLabel
                  control={<Switch size="small" checked={flattenRebind} onChange={(e) => setFlattenRebind(e.target.checked)} />}
                  label={<Typography variant="caption">平铺完成后自动重绑目录 C 的 .strm 指向并刷新 Emby</Typography>}
                  sx={{ m: 0 }}
                />
              </Box>

              <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
                <Button size="small" variant="outlined" onClick={() => handleFlattenVideos(true)} disabled={flattening} sx={{ borderRadius: 999 }}>
                  预演平铺计划
                </Button>
                <Button
                  size="small"
                  variant="contained"
                  onClick={() => handleFlattenVideos(false)}
                  disabled={flattening}
                  sx={{ borderRadius: 999, fontWeight: 700, color: "#fff", "&:hover": { color: "#fff" } }}
                >
                  {flattening ? "执行中..." : "确认平铺目录 B 并重绑 .strm"}
                </Button>
              </Box>

              {flattenRes && (
                <Box sx={{ display: "flex", flexDirection: "column", gap: 0.75 }}>
                  <Alert
                    severity={flattenRes.errors.length > 0 || flattenRes.skipped_unmigrated_dirs.length > 0 ? "warning" : "success"}
                    sx={{ borderRadius: "12px" }}
                  >
                    {flattenRes.message}
                  </Alert>
                  {flattenRes.samples.slice(0, 12).map((s) => (
                    <Box
                      key={`${s.source_path}-${s.dest_path}`}
                      sx={{ px: 1, py: 0.55, borderRadius: "8px", bgcolor: tokens.surfaceSubtle }}
                    >
                      <Typography variant="caption" className="mono" sx={{ display: "block", fontSize: "0.66rem", color: "text.disabled", wordBreak: "break-all" }}>
                        {s.source_path}
                      </Typography>
                      <Typography variant="caption" className="mono" sx={{ display: "block", fontSize: "0.68rem", fontWeight: 700, color: s.will_move_or_rename ? tokens.accent : tokens.ok, wordBreak: "break-all" }}>
                        → {s.dest_path}
                      </Typography>
                    </Box>
                  ))}
                </Box>
              )}
            </Box>
          </Box>
        )}
      </DialogContent>

      {/* Shared Directory Picker */}
      <Dialog open={pickerKind !== null} onClose={() => setPickerKind(null)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", py: 1.5 }}>
          <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
            选择目录
          </Typography>
          <IconButton size="small" onClick={() => setPickerKind(null)}>
            <CloseIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ p: 0, height: 420 }}>
          <FileBrowser
            selectionType="directory"
            allowMultiple={false}
            onSelect={(paths) => {
              const picked = paths[0];
              if (picked) {
                if (pickerKind === "vaultDir") setCfgDraft((p) => ({ ...p, vault_dir: picked }));
                if (pickerKind === "videoOutDir") setCfgDraft((p) => ({ ...p, video_output_dir: picked }));
                if (pickerKind === "addVideoDir") {
                  setCfgDraft((p) => ({
                    ...p,
                    video_dirs: p.video_dirs.includes(picked) ? p.video_dirs : [...p.video_dirs, picked],
                  }));
                }
                if (pickerKind === "legacySrc") setLegacySrcDir(picked);
                if (pickerKind === "flattenTarget") setFlattenDir(picked);
              }
              setPickerKind(null);
            }}
          />
        </DialogContent>
      </Dialog>
    </Dialog>
  );
}
