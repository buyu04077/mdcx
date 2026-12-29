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
} from "@mui/material";
import { useMemo, useState } from "react";
import { FileBrowser } from "@/components/FileBrowser";
import { CloseIcon, CloudIcon, FolderIcon, PlusIcon, ServerIcon, TrashIcon } from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useTheme } from "@/hooks/useTheme";

export type DrainLeftoverActionValue = "move_to_failed" | "delete";

interface DirectoryWorkflowCardProps {
  mediaPaths: string[];
  successOutputFolder: string;
  drainSourceDir: boolean;
  onChange: (patch: {
    media_paths?: string[];
    media_path?: string;
    success_output_folder?: string;
    drain_source_dir?: boolean;
  }) => void;
}

type PickerMode = null | "media_add" | "success";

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
  onChange,
}: DirectoryWorkflowCardProps) {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];

  const [pickerMode, setPickerMode] = useState<PickerMode>(null);

  // 自动推断浏览初始目录：优先定位到同一 WebDAV 源或首个已选目录
  const defaultBrowsePath = useMemo(() => {
    if (
      pickerMode === "success" &&
      successOutputFolder &&
      (successOutputFolder.startsWith("webdav://") ||
        successOutputFolder.startsWith("/") ||
        /^[a-zA-Z]:/.test(successOutputFolder))
    ) {
      return successOutputFolder;
    }
    if (mediaPaths.length > 0) {
      const pid = extractWebDavProfile(mediaPaths[0]);
      if (pid) return `webdav://${pid}/`;
      return mediaPaths[0];
    }
    return ".";
  }, [pickerMode, mediaPaths, successOutputFolder]);

  // 实时防呆校验提示
  const validationWarning = useMemo(() => {
    const succKey = normKey(successOutputFolder);
    const wdProfiles = new Set<string>();
    for (const mp of mediaPaths) {
      const mk = normKey(mp);
      if (succKey && mk === succKey) return `待刮削目录与整理成功目录重复: ${mp}`;
      const pid = extractWebDavProfile(mp);
      if (pid) wdProfiles.add(pid);
    }
    if (wdProfiles.size > 1) {
      return "多个 WebDAV 待刮削目录需位于同一个 NAS 存储源下，才能统一通过服务端零流量 MOVE 整理。";
    }
    if (wdProfiles.size === 1) {
      const srcPid = Array.from(wdProfiles)[0];
      const succPid = extractWebDavProfile(successOutputFolder);
      if (succPid && succPid !== srcPid) return "整理成功目录与待刮削目录不在同一个 WebDAV 存储源下。";
    }
    return null;
  }, [mediaPaths, successOutputFolder]);

  const handleRemoveMediaPath = (target: string) => {
    const next = mediaPaths.filter((p) => p !== target);
    onChange({
      media_paths: next,
      media_path: next[0] || "",
    });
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
      onChange({ success_output_folder: clean[0] });
    }
    setPickerMode(null);
  };

  return (
    <Box
      sx={{
        p: 2,
        mb: 2,
        borderRadius: "20px",
        border: `1px solid ${tokens.border}`,
        bgcolor: tokens.surface,
        boxShadow: tokens.cardShadow,
        display: "flex",
        flexDirection: "column",
        gap: 1.75,
      }}
    >
      {/* Header */}
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 1 }}>
        <Box>
          <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
            刮削与整理目录工作流（支持 WebDAV 多目录）
          </Typography>
          <Typography variant="caption" color="text.secondary">
            多选待刮削目录，单选整理成功目录；刮削失败的视频以单独文件保留在原待刮削目录根部，其余全部自动清理
          </Typography>
        </Box>
        <Chip
          size="small"
          label={`已选 ${mediaPaths.length} 个待刮削目录`}
          variant="outlined"
          className="mono"
          sx={{ fontSize: "0.72rem", height: 24 }}
        />
      </Box>

      {validationWarning && <Alert severity="warning">{validationWarning}</Alert>}

      {/* 1. Multi-select Scrape Directories */}
      <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <Typography variant="body2" sx={{ fontWeight: 600, fontSize: "0.82rem" }}>
            1. 待刮削目录（多选）
          </Typography>
          <Button
            size="small"
            variant="outlined"
            startIcon={<PlusIcon sx={{ fontSize: 13 }} />}
            onClick={() => setPickerMode("media_add")}
          >
            添加刮削目录
          </Button>
        </Box>

        {mediaPaths.length === 0 ? (
          <Box
            sx={{
              p: 2,
              borderRadius: 1.5,
              border: `1px dashed ${tokens.borderStrong}`,
              textAlign: "center",
            }}
          >
            <Typography variant="caption" color="text.disabled">
              尚未添加待刮削目录，点击右上角「添加刮削目录」可多选 NAS WebDAV 或本地目录
            </Typography>
          </Box>
        ) : (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 0.75 }}>
            {mediaPaths.map((dirPath) => {
              const isWd = dirPath.startsWith("webdav://");
              return (
                <Box
                  key={dirPath}
                  sx={{
                    px: 1.25,
                    py: 0.75,
                    borderRadius: 1.5,
                    border: `1px solid ${tokens.border}`,
                    bgcolor: tokens.surface,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 1,
                  }}
                >
                  <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
                    <Chip
                      size="small"
                      icon={isWd ? <CloudIcon sx={{ fontSize: 12 }} /> : <ServerIcon sx={{ fontSize: 12 }} />}
                      label={isWd ? "WebDAV" : "本地"}
                      color={isWd ? "primary" : "default"}
                      variant={isWd ? "filled" : "outlined"}
                      sx={{ height: 20, fontSize: "0.68rem", flexShrink: 0 }}
                    />
                    <Typography variant="body2" className="mono" noWrap sx={{ fontSize: "0.78rem" }}>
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

      {/* 2. Single-select Success Output Directory */}
      <Box sx={{ display: "flex", flexDirection: "column", gap: 0.75 }}>
        <Typography variant="body2" sx={{ fontWeight: 600, fontSize: "0.82rem" }}>
          2. 整理成功目录（单选）
        </Typography>
        <Box sx={{ display: "flex", gap: 0.75 }}>
          <TextField
            size="small"
            fullWidth
            value={successOutputFolder}
            onChange={(e) => onChange({ success_output_folder: e.target.value })}
            placeholder="webdav://<源ID>/整理成功 或本地路径"
            slotProps={{ input: { className: "mono", sx: { fontSize: "0.78rem" } } }}
          />
          <Button
            size="small"
            variant="outlined"
            startIcon={<FolderIcon sx={{ fontSize: 14 }} />}
            onClick={() => setPickerMode("success")}
            sx={{ flexShrink: 0 }}
          >
            选择
          </Button>
        </Box>
      </Box>

      <Divider />

      {/* 3. Drain Source Directory Policy */}
      <Box>
        <FormControlLabel
          control={
            <Switch
              size="small"
              checked={drainSourceDir}
              onChange={(_, checked) => onChange({ drain_source_dir: checked })}
            />
          }
          label={
            <Typography variant="body2" sx={{ fontWeight: 600, fontSize: "0.82rem" }}>
              刮削完成后清理源目录（仅保留失败视频，其余全部删除）
            </Typography>
          }
        />
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", pl: 4.5 }}>
          成功视频移入整理成功目录；失败视频作为单独文件平铺留在原待刮削目录根部（不建子目录）；其余广告小视频、宣传图、文本与所有空子目录全部自动删除。
        </Typography>
      </Box>

      {/* Directory Picker Modal */}
      <Dialog open={pickerMode !== null} onClose={() => setPickerMode(null)} maxWidth="md" fullWidth>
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
            {pickerMode === "media_add" ? "选择待刮削目录（支持多选勾选或跨层级添加）" : "选择整理成功目录（单选）"}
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
    </Box>
  );
}
