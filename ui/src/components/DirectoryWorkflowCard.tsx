import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogContent,
  DialogTitle,
  Divider,
  FormControlLabel,
  IconButton,
  Switch,
  TextField,
  Tooltip,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { useTheme as useMuiTheme } from "@mui/material/styles";
import { lazy, Suspense, useMemo, useState } from "react";
import type { VaultConfigData, VaultPathMapping } from "@/api/studioApi";
import { FileBrowser } from "@/components/FileBrowser";
import {
  ChevronRightIcon,
  CloseIcon,
  CloudIcon,
  FolderIcon,
  PlusIcon,
  ServerIcon,
  SparklesIcon,
  TrashIcon,
} from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useTheme } from "@/hooks/useTheme";

const MetadataVaultDialog = lazy(() =>
  import("@/components/MetadataVaultDialog").then((m) => ({ default: m.MetadataVaultDialog })),
);

export type DrainLeftoverActionValue = "move_to_failed" | "delete";

const DEFAULT_VAULT: VaultConfigData = {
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

interface DirectoryWorkflowCardProps {
  mediaPaths: string[];
  successOutputFolder: string;
  drainSourceDir: boolean;
  vault?: Partial<VaultConfigData> | null;
  onChange: (patch: {
    media_paths?: string[];
    media_path?: string;
    success_output_folder?: string;
    drain_source_dir?: boolean;
    vault?: VaultConfigData;
  }) => void;
}

type PickerMode = null | "media_add" | "success" | "vault";

function extractWebDavProfile(path: string): string | null {
  if (!path.startsWith("webdav://")) return null;
  const rest = path.slice("webdav://".length);
  const idx = rest.indexOf("/");
  return idx === -1 ? rest : rest.slice(0, idx);
}

function normKey(path: string): string {
  return path.trim().replace(/\\/g, "/").replace(/\/+$/, "");
}

export function DirectoryWorkflowCard({
  mediaPaths,
  successOutputFolder,
  drainSourceDir,
  vault,
  onChange,
}: DirectoryWorkflowCardProps) {
  const { resolvedMode } = useTheme();
  const muiTheme = useMuiTheme();
  const isMobile = useMediaQuery(muiTheme.breakpoints.down("sm"), { noSsr: true });
  const tokens = OBSIDIAN_TOKENS[resolvedMode];

  const [pickerMode, setPickerMode] = useState<PickerMode>(null);
  const [vaultDialogOpen, setVaultDialogOpen] = useState(false);

  const normalizedVault: VaultConfigData = useMemo(
    () => ({
      ...DEFAULT_VAULT,
      ...(vault || {}),
      video_dirs: Array.isArray(vault?.video_dirs) ? vault.video_dirs : [],
      path_mappings: Array.isArray(vault?.path_mappings) ? vault.path_mappings : [],
    }),
    [vault],
  );

  const effectiveDirB = normalizedVault.video_output_dir.trim() || successOutputFolder;
  const splitEnabled = Boolean(normalizedVault.split_scrape_enabled);

  const patchVault = (partial: Partial<VaultConfigData>) => {
    onChange({
      vault: {
        ...normalizedVault,
        ...partial,
      },
    });
  };

  // 自动推断浏览初始目录
  const defaultBrowsePath = useMemo(() => {
    if (pickerMode === "vault" && normalizedVault.vault_dir.trim()) {
      return normalizedVault.vault_dir.trim();
    }
    if (
      pickerMode === "success" &&
      effectiveDirB &&
      (effectiveDirB.startsWith("webdav://") || effectiveDirB.startsWith("/") || /^[a-zA-Z]:/.test(effectiveDirB))
    ) {
      return effectiveDirB;
    }
    if (mediaPaths.length > 0) {
      const pid = extractWebDavProfile(mediaPaths[0]);
      if (pid) return `webdav://${pid}/`;
      return mediaPaths[0];
    }
    return ".";
  }, [pickerMode, mediaPaths, effectiveDirB, normalizedVault.vault_dir]);

  // 实时防呆校验提示
  const validationWarning = useMemo(() => {
    const dirBKey = normKey(effectiveDirB);
    const dirCKey = normKey(normalizedVault.vault_dir);
    const wdProfiles = new Set<string>();
    for (const mp of mediaPaths) {
      const mk = normKey(mp);
      if (dirBKey && mk === dirBKey) return `目录 A（待刮削）与目录 B（已整理）重复: ${mp}`;
      if (dirCKey && mk === dirCKey) return `目录 A（待刮削）与目录 C（元数据仓库）重复: ${mp}`;
      const pid = extractWebDavProfile(mp);
      if (pid) wdProfiles.add(pid);
    }
    if (dirBKey && dirCKey && dirBKey === dirCKey) {
      return "目录 B（纯视频目录）与目录 C（独立元数据仓库）不能相同，否则视频与 .strm 会互相混杂。";
    }
    if (wdProfiles.size > 1) {
      return "多个 WebDAV 待刮削目录需位于同一个 NAS 存储源下，才能统一通过服务端零流量 MOVE 整理。";
    }
    if (wdProfiles.size === 1) {
      const srcPid = Array.from(wdProfiles)[0];
      const succPid = extractWebDavProfile(effectiveDirB);
      if (succPid && succPid !== srcPid) return "整理成功目录与待刮削目录不在同一个 WebDAV 存储源下。";
    }
    if (splitEnabled && !dirCKey) {
      return "已开启三目录分离刮削：目录 C 留空时将默认使用 <媒体根目录>/MDCx_Vault，建议显式选择独立目录 C。";
    }
    return null;
  }, [mediaPaths, effectiveDirB, normalizedVault.vault_dir, splitEnabled]);

  const handleRemoveMediaPath = (target: string) => {
    const next = mediaPaths.filter((p) => p !== target);
    onChange({
      media_paths: next,
      media_path: next[0] || "",
    });
  };

  const handleDirBChange = (nextVal: string) => {
    // 统一维护目录 B：同步写入 success_output_folder，并清空冗余 video_output_dir 避免两处口径不一
    if (normalizedVault.video_output_dir.trim()) {
      onChange({
        success_output_folder: nextVal,
        vault: { ...normalizedVault, video_output_dir: "" },
      });
    } else {
      onChange({ success_output_folder: nextVal });
    }
  };

  const handlePickerSelect = (selected: string[]) => {
    const clean = selected.map((s) => s.trim()).filter(Boolean);
    if (pickerMode === "media_add") {
      const merged = Array.from(new Set([...mediaPaths, ...clean]));
      onChange({
        media_paths: merged,
        media_path: merged[0] || "",
      });
    } else if (pickerMode === "success" && clean[0]) {
      handleDirBChange(clean[0]);
    } else if (pickerMode === "vault" && clean[0]) {
      patchVault({ vault_dir: clean[0] });
    }
    setPickerMode(null);
  };

  const handleMappingChange = (idx: number, field: keyof VaultPathMapping, val: string) => {
    const next = normalizedVault.path_mappings.map((m, i) => (i === idx ? { ...m, [field]: val } : m));
    patchVault({ path_mappings: next });
  };

  const handleAddMapping = () => {
    const defaultSrc = effectiveDirB.startsWith("/") ? effectiveDirB : "/vol5/1000/...";
    patchVault({
      path_mappings: [...normalizedVault.path_mappings, { source_prefix: defaultSrc, target_prefix: "" }],
    });
  };

  const handleRemoveMapping = (idx: number) => {
    patchVault({
      path_mappings: normalizedVault.path_mappings.filter((_, i) => i !== idx),
    });
  };

  return (
    <Box
      sx={{
        p: 2,
        borderRadius: "20px",
        border: `1px solid ${tokens.border}`,
        bgcolor: tokens.surface,
        boxShadow: tokens.cardShadow,
        display: "flex",
        flexDirection: "column",
        gap: 1.75,
      }}
    >
      {/* Header + Live Architecture Pill */}
      <Box sx={{ display: "flex", flexDirection: "column", gap: 0.75 }}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 0.75 }}>
          <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
            A / B / C 三目录工作流
          </Typography>
          <Chip
            size="small"
            label={splitEnabled ? "三目录分离刮削 · 已开启" : "传统双目录模式"}
            sx={{
              height: 22,
              fontSize: "0.7rem",
              fontWeight: 700,
              bgcolor: splitEnabled ? "rgba(5, 150, 105, 0.12)" : tokens.surfaceSubtle,
              color: splitEnabled ? tokens.ok : "text.secondary",
            }}
          />
        </Box>
        <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.5 }}>
          {splitEnabled
            ? "目录 A（待刮削）→ 纯视频按番号平铺进目录 B；NFO、海报、字幕与 .strm 全部落盘进目录 C（Emby 扫目录 C）。"
            : "目录 A（待刮削）→ 视频与 NFO/封面统一移入目录 B。开启下方「三目录分离刮削」即可将视频与资料彻底解耦。"}
        </Typography>
      </Box>

      {validationWarning && <Alert severity="warning">{validationWarning}</Alert>}

      {/* 1. Directory A: Unsorted / To-Scrape (Multi-select) */}
      <Box sx={{ display: "flex", flexDirection: "column", gap: 0.9 }}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
            <Chip
              size="small"
              label="目录 A"
              sx={{ height: 20, fontSize: "0.66rem", fontWeight: 800, bgcolor: tokens.active, color: tokens.accent }}
            />
            <Typography variant="body2" sx={{ fontWeight: 700, fontSize: "0.82rem" }}>
              待刮削目录（未整理视频，支持多选）
            </Typography>
          </Box>
          <Button
            size="small"
            variant="outlined"
            startIcon={<PlusIcon sx={{ fontSize: 13 }} />}
            onClick={() => setPickerMode("media_add")}
            sx={{ borderRadius: 999, flexShrink: 0 }}
          >
            添加
          </Button>
        </Box>

        {mediaPaths.length === 0 ? (
          <Box
            sx={{
              p: 1.75,
              borderRadius: "14px",
              border: `1px dashed ${tokens.borderStrong}`,
              textAlign: "center",
            }}
          >
            <Typography variant="caption" color="text.disabled">
              尚未添加目录 A，点击右上角「添加」选择飞牛授权本地目录或 NAS WebDAV 目录
            </Typography>
          </Box>
        ) : (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 0.65 }}>
            {mediaPaths.map((dirPath) => {
              const isWd = dirPath.startsWith("webdav://");
              return (
                <Box
                  key={dirPath}
                  sx={{
                    px: 1.25,
                    py: 0.7,
                    borderRadius: "12px",
                    border: `1px solid ${tokens.border}`,
                    bgcolor: tokens.surfaceSubtle,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 1,
                  }}
                >
                  <Box sx={{ display: "flex", alignItems: "center", gap: 0.85, minWidth: 0 }}>
                    <Chip
                      size="small"
                      icon={isWd ? <CloudIcon sx={{ fontSize: 11 }} /> : <ServerIcon sx={{ fontSize: 11 }} />}
                      label={isWd ? "WebDAV" : "本地"}
                      color={isWd ? "primary" : "default"}
                      variant={isWd ? "filled" : "outlined"}
                      sx={{ height: 20, fontSize: "0.66rem", flexShrink: 0 }}
                    />
                    <Typography variant="body2" className="mono" noWrap sx={{ fontSize: "0.76rem" }}>
                      {dirPath}
                    </Typography>
                  </Box>
                  <Tooltip title="从待刮削列表移除">
                    <IconButton size="small" color="error" onClick={() => handleRemoveMediaPath(dirPath)}>
                      <TrashIcon sx={{ fontSize: 14 }} />
                    </IconButton>
                  </Tooltip>
                </Box>
              );
            })}
          </Box>
        )}
      </Box>

      <Divider />

      {/* 2. Directory B: Organized / Flat Pure Videos (Single-select) */}
      <Box sx={{ display: "flex", flexDirection: "column", gap: 0.75 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
          <Chip
            size="small"
            label="目录 B"
            sx={{
              height: 20,
              fontSize: "0.66rem",
              fontWeight: 800,
              bgcolor: "rgba(5, 150, 105, 0.12)",
              color: tokens.ok,
            }}
          />
          <Typography variant="body2" sx={{ fontWeight: 700, fontSize: "0.82rem" }}>
            {splitEnabled ? "纯视频平铺目录（整理成功视频存放处）" : "整理成功目录（单选）"}
          </Typography>
        </Box>
        <Box sx={{ display: "flex", gap: 0.75 }}>
          <TextField
            size="small"
            fullWidth
            value={effectiveDirB}
            onChange={(e) => handleDirBChange(e.target.value)}
            placeholder="例如 /vol5/1000/影视资源/已整理"
            slotProps={{ input: { className: "mono", sx: { fontSize: "0.78rem" } } }}
          />
          <Button
            size="small"
            variant="outlined"
            startIcon={<FolderIcon sx={{ fontSize: 14 }} />}
            onClick={() => setPickerMode("success")}
            sx={{ flexShrink: 0, borderRadius: 999 }}
          >
            选择
          </Button>
        </Box>
      </Box>

      <Divider />

      {/* 3. Directory C: Independent Metadata Vault + Split Scrape Mode */}
      <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 0.75 }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
            <Chip
              size="small"
              label="目录 C"
              sx={{
                height: 20,
                fontSize: "0.66rem",
                fontWeight: 800,
                bgcolor: "rgba(124, 58, 237, 0.13)",
                color: "#7c3aed",
              }}
            />
            <Typography variant="body2" sx={{ fontWeight: 700, fontSize: "0.82rem" }}>
              独立元数据仓库（.nfo / 封面 / .strm）
            </Typography>
          </Box>
        </Box>

        <Box sx={{ display: "flex", gap: 0.75 }}>
          <TextField
            size="small"
            fullWidth
            value={normalizedVault.vault_dir}
            onChange={(e) => patchVault({ vault_dir: e.target.value })}
            placeholder="留空默认 <媒体根目录>/MDCx_Vault"
            slotProps={{ input: { className: "mono", sx: { fontSize: "0.78rem" } } }}
          />
          <Button
            size="small"
            variant="outlined"
            startIcon={<FolderIcon sx={{ fontSize: 14 }} />}
            onClick={() => setPickerMode("vault")}
            sx={{ flexShrink: 0, borderRadius: 999 }}
          >
            选择
          </Button>
        </Box>

        {/* Split Scrape Master Toggle Card */}
        <Box
          sx={{
            p: 1.4,
            borderRadius: "14px",
            bgcolor: splitEnabled ? "rgba(37, 99, 235, 0.06)" : tokens.surfaceSubtle,
            border: `1px solid ${splitEnabled ? "rgba(37, 99, 235, 0.28)" : tokens.border}`,
            display: "flex",
            flexDirection: "column",
            gap: 1,
          }}
        >
          <FormControlLabel
            sx={{ m: 0 }}
            control={
              <Switch
                size="small"
                checked={splitEnabled}
                onChange={(_, checked) => patchVault({ split_scrape_enabled: checked })}
              />
            }
            label={
              <Typography variant="body2" sx={{ fontWeight: 700, fontSize: "0.82rem" }}>
                启用三目录分离刮削（A → B 纯视频平铺 + C 元数据/.strm）
              </Typography>
            }
          />

          {splitEnabled && (
            <Box sx={{ pl: 0.5, display: "flex", flexDirection: "column", gap: 0.6 }}>
              <FormControlLabel
                sx={{ m: 0 }}
                control={
                  <Switch
                    size="small"
                    checked={normalizedVault.rename_flat_video !== false}
                    onChange={(_, checked) => patchVault({ rename_flat_video: checked })}
                  />
                }
                label={
                  <Typography variant="caption" color="text.secondary">
                    移入目录 B 时按番号规范重命名（如 SSIS-001-C.mkv，自动防重名）
                  </Typography>
                }
              />
              <FormControlLabel
                sx={{ m: 0 }}
                control={
                  <Switch
                    size="small"
                    checked={normalizedVault.organize_by_actor !== false}
                    onChange={(_, checked) => patchVault({ organize_by_actor: checked })}
                  />
                }
                label={
                  <Typography variant="caption" color="text.secondary">
                    目录 C 按「演员/番号」分层组织（关闭则按「番号」单层存放）
                  </Typography>
                }
              />
              <FormControlLabel
                sx={{ m: 0 }}
                control={
                  <Switch
                    size="small"
                    checked={normalizedVault.sync_subtitles !== false}
                    onChange={(_, checked) => patchVault({ sync_subtitles: checked })}
                  />
                }
                label={
                  <Typography variant="caption" color="text.secondary">
                    同步复制外挂字幕至目录 C（确保 Emby 通过 .strm 播放正常挂字幕）
                  </Typography>
                }
              />

              {/* .strm Emby Path Mapping */}
              <Box sx={{ mt: 0.75, pt: 1, borderTop: `1px dashed ${tokens.borderStrong}` }}>
                <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 0.75 }}>
                  <Typography variant="caption" sx={{ fontWeight: 700, color: "text.secondary" }}>
                    Emby 容器 `.strm` 路径前缀映射（容器挂载路径不一致时填写）
                  </Typography>
                  <Button
                    size="small"
                    variant="text"
                    startIcon={<PlusIcon sx={{ fontSize: 12 }} />}
                    onClick={handleAddMapping}
                    sx={{ py: 0.2, minHeight: 24, fontSize: "0.72rem" }}
                  >
                    添加映射
                  </Button>
                </Box>

                {normalizedVault.path_mappings.length === 0 ? (
                  <Typography variant="caption" color="text.disabled" sx={{ display: "block" }}>
                    未配置映射：`.strm` 将直接写入 MDCx 看到的目录 B 绝对路径（如 Emby 路径一致无需配置）
                  </Typography>
                ) : (
                  <Box sx={{ display: "flex", flexDirection: "column", gap: 0.75 }}>
                    {normalizedVault.path_mappings.map((m, idx) => (
                      <Box
                        key={`${idx}-${m.source_prefix}`}
                        sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 0.65 }}
                      >
                        <TextField
                          size="small"
                          label="MDCx 前缀"
                          value={m.source_prefix}
                          onChange={(e) => handleMappingChange(idx, "source_prefix", e.target.value)}
                          placeholder="/vol5/1000/视频"
                          sx={{ flex: "1 1 135px" }}
                          slotProps={{ input: { className: "mono", sx: { fontSize: "0.74rem" } } }}
                        />
                        <TextField
                          size="small"
                          label="Emby 前缀"
                          value={m.target_prefix}
                          onChange={(e) => handleMappingChange(idx, "target_prefix", e.target.value)}
                          placeholder="/media/视频"
                          sx={{ flex: "1 1 135px" }}
                          slotProps={{ input: { className: "mono", sx: { fontSize: "0.74rem" } } }}
                        />
                        <IconButton size="small" color="error" onClick={() => handleRemoveMapping(idx)}>
                          <TrashIcon sx={{ fontSize: 14 }} />
                        </IconButton>
                      </Box>
                    ))}
                  </Box>
                )}
              </Box>
            </Box>
          )}
        </Box>

        {/* Quick Link to Legacy Migration & Flatten Wizard */}
        <Box
          onClick={() => setVaultDialogOpen(true)}
          sx={{
            px: 1.4,
            py: 1.1,
            borderRadius: "13px",
            bgcolor: tokens.surfaceSubtle,
            border: `1px solid ${tokens.border}`,
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1,
            "&:hover": { borderColor: tokens.accent },
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
            <SparklesIcon sx={{ fontSize: 16, color: tokens.accent, flexShrink: 0 }} />
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="caption" sx={{ fontWeight: 700, display: "block" }}>
                老库分家迁移 & 目录 B 一键平铺清理
              </Typography>
              <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block", fontSize: "0.68rem" }}>
                把旧目录 B 里的 NFO/封面无损迁到目录 C，并把视频平铺回目录 B
              </Typography>
            </Box>
          </Box>
          <ChevronRightIcon sx={{ fontSize: 15, color: "text.disabled", flexShrink: 0 }} />
        </Box>
      </Box>

      <Divider />

      {/* 4. Drain Source Directory Policy */}
      <Box>
        <FormControlLabel
          sx={{ m: 0 }}
          control={
            <Switch
              size="small"
              checked={drainSourceDir}
              onChange={(_, checked) => onChange({ drain_source_dir: checked })}
            />
          }
          label={
            <Typography variant="body2" sx={{ fontWeight: 600, fontSize: "0.82rem" }}>
              刮削完成后清理目录 A（仅保留失败视频，其余全部删除）
            </Typography>
          }
        />
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", pl: 4.5, mt: 0.25 }}>
          成功视频移入目录 B；失败视频作为单独文件平铺留在原目录 A 根部；其余广告小视频、宣传图、文本与所有空子目录自动删除。
        </Typography>
      </Box>

      {/* Directory Picker Modal */}
      <Dialog
        open={pickerMode !== null}
        onClose={() => setPickerMode(null)}
        maxWidth="md"
        fullWidth
        fullScreen={isMobile}
      >
        <DialogTitle
          sx={{
            px: 2.25,
            py: 1.4,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderBottom: `1px solid ${tokens.border}`,
          }}
        >
          <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
            {pickerMode === "media_add"
              ? "选择目录 A · 待刮削目录（可多选）"
              : pickerMode === "vault"
                ? "选择目录 C · 独立元数据仓库（单选）"
                : "选择目录 B · 整理成功 / 纯视频目录（单选）"}
          </Typography>
          <IconButton size="small" onClick={() => setPickerMode(null)}>
            <CloseIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ p: 2 }}>
          <FileBrowser
            initialPath={defaultBrowsePath}
            selectionType="directory"
            allowMultiple={pickerMode === "media_add"}
            onSelect={handlePickerSelect}
          />
        </DialogContent>
      </Dialog>

      {vaultDialogOpen && (
        <Suspense fallback={null}>
          <MetadataVaultDialog open={vaultDialogOpen} onClose={() => setVaultDialogOpen(false)} />
        </Suspense>
      )}
    </Box>
  );
}
