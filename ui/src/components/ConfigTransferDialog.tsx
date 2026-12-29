import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  Switch,
  TextField,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { useTheme as useMuiTheme } from "@mui/material/styles";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AxiosError } from "axios";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import {
  apiExportConfig,
  apiImportConfig,
  apiListConfigBackups,
  type ConfigImportResponse,
} from "@/api/studioApi";
import { FileBrowser } from "@/components/FileBrowser";
import {
  CloseIcon,
  CopyIcon,
  DownloadIcon,
  FolderIcon,
  ServerIcon,
  UploadIcon,
} from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";

interface ConfigTransferDialogProps {
  open: boolean;
  initialTab: "import" | "export";
  currentProfile: string;
  onClose: () => void;
  onImported: (result: ConfigImportResponse) => void;
}

type DetectedKind =
  | { kind: "empty" }
  | { kind: "nas_path"; path: string }
  | { kind: "host_path"; path: string }
  | { kind: "bundle"; webdavCount: number; hasVpn: boolean; profileName?: string }
  | { kind: "config_json"; keyCount: number }
  | { kind: "config_ini" }
  | { kind: "invalid"; reason: string };

const SINGLE_LINE_PATH_RE = /^(?:webdav:\/\/|\/|[A-Za-z]:[\\/]).+\.(?:json|ini|txt)$/i;

function inspectImportInput(raw: string, filename: string, selectedNasPath: string): DetectedKind {
  if (selectedNasPath.trim()) {
    return { kind: "nas_path", path: selectedNasPath.trim() };
  }
  const text = raw.replace(/^\uFEFF/, "").trim();
  if (!text) return { kind: "empty" };

  if (!text.includes("\n") && !text.includes("\r") && SINGLE_LINE_PATH_RE.test(text)) {
    if (text.startsWith("webdav://") || text.startsWith("/media/") || text.startsWith("/data/")) {
      return { kind: "nas_path", path: text };
    }
    return { kind: "host_path", path: text };
  }

  try {
    const obj = JSON.parse(text) as unknown;
    if (obj && typeof obj === "object" && !Array.isArray(obj)) {
      const rec = obj as Record<string, unknown>;
      if (rec.mdcx_export === true && rec.config && typeof rec.config === "object") {
        const wd = Array.isArray(rec.webdav_profiles) ? rec.webdav_profiles.length : 0;
        const hasVpn = Boolean(rec.vpn && typeof rec.vpn === "object");
        return {
          kind: "bundle",
          webdavCount: wd,
          hasVpn,
          profileName: typeof rec.profile_name === "string" ? rec.profile_name : undefined,
        };
      }
      return { kind: "config_json", keyCount: Object.keys(rec).length };
    }
    return { kind: "invalid", reason: "JSON 根节点必须是对象（{}）" };
  } catch {
    if (filename.toLowerCase().endsWith(".ini") || (text.includes("[") && text.includes("="))) {
      return { kind: "config_ini" };
    }
    return { kind: "invalid", reason: "既非有效 JSON，也不像旧版 config.ini 格式" };
  }
}

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 非 HTTPS 内网环境回退到 textarea 选中复制
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function getErrDetail(err: unknown): string {
  if (err instanceof AxiosError) {
    return (err.response?.data as { detail?: string } | undefined)?.detail || err.message;
  }
  return String(err);
}

export function ConfigTransferDialog({
  open,
  initialTab,
  currentProfile,
  onClose,
  onImported,
}: ConfigTransferDialogProps) {
  const { resolvedMode } = useTheme();
  const muiTheme = useMuiTheme();
  const isMobile = useMediaQuery(muiTheme.breakpoints.down("sm"), { noSsr: true });
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const { showSuccess, showError } = useToast();

  const [tab, setTab] = useState<"import" | "export">(initialTab);

  // Import state
  const [rawContent, setRawContent] = useState("");
  const [fileName, setFileName] = useState("");
  const [selectedNasPath, setSelectedNasPath] = useState("");
  const [nasBrowserOpen, setNasBrowserOpen] = useState(false);
  const [targetMode, setTargetMode] = useState<"overwrite" | "new_profile">("overwrite");
  const [newProfileName, setNewProfileName] = useState("");
  const [keepLocalPaths, setKeepLocalPaths] = useState(true);
  const [clearExternalProxy, setClearExternalProxy] = useState(true);
  const [importWebDav, setImportWebDav] = useState(true);
  const [importVpn, setImportVpn] = useState(true);
  const [importWarnings, setImportWarnings] = useState<string[]>([]);

  // Export state
  const [exportMode, setExportMode] = useState<"bundle" | "config">("bundle");
  const [includeWebDav, setIncludeWebDav] = useState(true);
  const [includeVpn, setIncludeVpn] = useState(true);
  const [lastSavedHint, setLastSavedHint] = useState("");

  const backupsQ = useQuery({
    queryKey: ["configBackups"],
    queryFn: apiListConfigBackups,
    enabled: open && tab === "import",
    retry: false,
  });

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setImportWarnings([]);
      setLastSavedHint("");
    }
  }, [open, initialTab]);

  const detected = useMemo(
    () => inspectImportInput(rawContent, fileName, selectedNasPath),
    [rawContent, fileName, selectedNasPath],
  );

  const importMut = useMutation({ mutationFn: apiImportConfig });
  const exportMut = useMutation({ mutationFn: apiExportConfig });

  const handleFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setSelectedNasPath("");
      setRawContent(text);
      setFileName(file.name);
      if (!newProfileName) {
        const stem = file.name.replace(/\.(json|ini)$/i, "");
        if (stem && stem !== "config") setNewProfileName(stem);
      }
      setImportWarnings([]);
    } catch (err) {
      showError(`读取本地文件失败：${err}`);
    } finally {
      e.target.value = "";
    }
  };

  const handleSelectNasFile = (pickedPath: string) => {
    setSelectedNasPath(pickedPath);
    setRawContent("");
    const leaf = pickedPath.split("/").filter(Boolean).pop() || "config.json";
    setFileName(leaf);
    if (!newProfileName) {
      const stem = leaf.replace(/\.(json|ini)$/i, "");
      if (stem && stem !== "config") setNewProfileName(stem);
    }
    setImportWarnings([]);
    setNasBrowserOpen(false);
  };

  const handleConfirmImport = async () => {
    const effectiveSourcePath =
      selectedNasPath.trim() || (detected.kind === "nas_path" ? detected.path : "");

    if (!effectiveSourcePath && !rawContent.trim()) {
      showError("请先浏览 NAS 文件、选择本地文件或粘贴配置文本");
      return;
    }
    try {
      const res = await importMut.mutateAsync({
        content: effectiveSourcePath ? "" : rawContent,
        source_path: effectiveSourcePath,
        filename: fileName,
        target_mode: targetMode,
        profile_name: targetMode === "new_profile" ? newProfileName.trim() : "",
        keep_local_paths: keepLocalPaths,
        clear_external_proxy: clearExternalProxy,
        import_webdav: importWebDav,
        import_vpn: importVpn,
      });
      showSuccess(res.message);
      onImported(res);
      if (res.warnings.length > 0) {
        setImportWarnings(res.warnings);
      } else {
        setRawContent("");
        setFileName("");
        setSelectedNasPath("");
        onClose();
      }
    } catch (err) {
      showError(`导入失败：${getErrDetail(err)}`);
    }
  };

  const handleExport = async (action: "save_nas" | "download" | "copy") => {
    setLastSavedHint("");
    try {
      const res = await exportMut.mutateAsync({
        mode: exportMode,
        include_webdav: exportMode === "bundle" ? includeWebDav : false,
        include_vpn: exportMode === "bundle" ? includeVpn : false,
        save_to_nas: action === "save_nas",
      });

      if (action === "save_nas") {
        setLastSavedHint(res.host_hint || res.saved_path);
        showSuccess(`已直接保存备份到 NAS：${res.filename}`);
        backupsQ.refetch();
        return;
      }

      if (action === "copy") {
        const ok = await copyTextSafe(res.content_text);
        if (ok) {
          showSuccess(`已复制${exportMode === "bundle" ? "完整迁移包" : " config.json"}到剪贴板`);
        } else {
          showError("当前环境限制剪贴板写入，请改用「直接保存到 NAS」");
        }
        return;
      }

      const blob = new Blob([res.content_text], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showSuccess(`已触发下载 ${res.filename}`);
    } catch (err) {
      showError(`导出失败：${getErrDetail(err)}`);
    }
  };

  const nasBackups = backupsQ.data?.items || [];
  const canSubmitImport =
    !importMut.isPending &&
    detected.kind !== "empty" &&
    detected.kind !== "invalid" &&
    detected.kind !== "host_path";

  return (
    <>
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
              配置导入与导出
            </Typography>
            <Typography variant="caption" color="text.secondary">
              支持浏览 NAS / WebDAV 文件、手机/电脑上传文件或直接粘贴 JSON/INI 文本
            </Typography>
          </Box>
          <IconButton size="small" onClick={onClose}>
            <CloseIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </DialogTitle>

        <DialogContent sx={{ p: 2, display: "flex", flexDirection: "column", gap: 1.75 }}>
          {/* 2-Tab Segmented Switch */}
          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              p: 0.45,
              borderRadius: "14px",
              bgcolor: tokens.surfaceSubtle,
              gap: 0.45,
            }}
          >
            {(
              [
                { id: "import", label: "导入配置", icon: <UploadIcon sx={{ fontSize: 14 }} /> },
                { id: "export", label: "导出备份", icon: <DownloadIcon sx={{ fontSize: 14 }} /> },
              ] as const
            ).map((item) => {
              const active = tab === item.id;
              return (
                <Button
                  key={item.id}
                  size="small"
                  variant={active ? "contained" : "text"}
                  startIcon={item.icon}
                  onClick={() => setTab(item.id)}
                  sx={{
                    py: 0.75,
                    borderRadius: "10px",
                    fontWeight: 700,
                    bgcolor: active ? tokens.accent : "transparent",
                    color: active ? "#ffffff" : "text.secondary",
                    "&:hover": {
                      bgcolor: active ? tokens.accent : tokens.hover,
                      color: active ? "#ffffff" : tokens.accent,
                    },
                  }}
                >
                  {item.label}
                </Button>
              );
            })}
          </Box>

          {tab === "import" ? (
            <>
              {/* Source Picker Box */}
              <Box
                sx={{
                  p: 1.75,
                  borderRadius: "16px",
                  border: `1px dashed ${tokens.borderStrong}`,
                  bgcolor: tokens.surfaceSubtle,
                  display: "flex",
                  flexDirection: "column",
                  gap: 1.25,
                }}
              >
                <Box>
                  <Typography variant="body2" sx={{ fontWeight: 700 }}>
                    1. 选择配置文件或粘贴配置正文
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    飞牛 App 内推荐直接点「浏览 NAS 文件」，或把旧 <code>config.json</code> 的文本内容粘贴到下方
                  </Typography>
                </Box>

                {/* Primary Actions: NAS Browser + Mobile-Compatible Native Label File Picker */}
                <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.85 }}>
                  <Button
                    size="small"
                    variant="contained"
                    startIcon={<FolderIcon sx={{ fontSize: 14 }} />}
                    onClick={() => setNasBrowserOpen(true)}
                    sx={{ borderRadius: 999, flex: "1 1 140px" }}
                  >
                    浏览 NAS / WebDAV
                  </Button>

                  <Button
                    component="label"
                    size="small"
                    variant="outlined"
                    startIcon={<UploadIcon sx={{ fontSize: 14 }} />}
                    sx={{
                      borderRadius: 999,
                      flex: "1 1 130px",
                      position: "relative",
                      overflow: "hidden",
                      bgcolor: tokens.surface,
                    }}
                  >
                    从本机选文件
                    <input
                      type="file"
                      onChange={handleFilePicked}
                      style={{
                        position: "absolute",
                        inset: 0,
                        width: "100%",
                        height: "100%",
                        opacity: 0,
                        cursor: "pointer",
                      }}
                    />
                  </Button>
                </Box>

                {/* Quick Chips for /data/backups and /data config files */}
                {nasBackups.length > 0 && (
                  <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5 }}>
                    <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
                      快捷选择 NAS 数据目录中的配置/备份（/data）：
                    </Typography>
                    <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.65 }}>
                      {nasBackups.slice(0, 8).map((item) => {
                        const active = selectedNasPath === item.path;
                        return (
                          <Chip
                            key={item.path}
                            size="small"
                            className="mono"
                            label={item.location === "backups" ? `备份 · ${item.name}` : item.name}
                            onClick={() => handleSelectNasFile(item.path)}
                            sx={{
                              height: 26,
                              fontSize: "0.7rem",
                              fontWeight: active ? 700 : 500,
                              bgcolor: active ? tokens.accent : tokens.surface,
                              color: active ? "#ffffff" : "text.primary",
                              "&:hover": { bgcolor: active ? tokens.accent : tokens.hover },
                            }}
                          />
                        );
                      })}
                    </Box>
                  </Box>
                )}

                {selectedNasPath && (
                  <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, flexWrap: "wrap" }}>
                    <Chip
                      size="small"
                      className="mono"
                      label={`已选 NAS 文件：${selectedNasPath}`}
                      onDelete={() => {
                        setSelectedNasPath("");
                        setFileName("");
                      }}
                      sx={{
                        height: 26,
                        fontSize: "0.72rem",
                        fontWeight: 700,
                        bgcolor: "rgba(5, 150, 105, 0.12)",
                        color: tokens.ok,
                        maxWidth: "100%",
                      }}
                    />
                  </Box>
                )}

                {!selectedNasPath && fileName && (
                  <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, flexWrap: "wrap" }}>
                    <Chip
                      size="small"
                      className="mono"
                      label={`已选本机文件：${fileName}`}
                      onDelete={() => {
                        setFileName("");
                        setRawContent("");
                      }}
                      sx={{ height: 24, fontSize: "0.72rem", bgcolor: tokens.surface }}
                    />
                  </Box>
                )}

                <TextField
                  multiline
                  fullWidth
                  minRows={4}
                  maxRows={8}
                  size="small"
                  placeholder={
                    "粘贴 config.json 或 config.ini 的文件内容（以 { 或 [ 开头）；\n也可输入容器内路径（如 /media/config.json 或 /data/config.json）"
                  }
                  value={rawContent}
                  onChange={(e) => {
                    setSelectedNasPath("");
                    setRawContent(e.target.value);
                    setImportWarnings([]);
                  }}
                  slotProps={{ input: { className: "mono", sx: { fontSize: "0.74rem", bgcolor: tokens.surface } } }}
                />

                {/* Live Format Detection Pill / Smart Host Path Guidance */}
                {detected.kind !== "empty" && (
                  <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75, alignItems: "center" }}>
                    {detected.kind === "nas_path" && (
                      <Chip
                        size="small"
                        label="已识别：NAS / WebDAV 配置文件路径（点击下方导入时自动读取）"
                        sx={{
                          height: 24,
                          fontSize: "0.72rem",
                          fontWeight: 700,
                          bgcolor: "rgba(5, 150, 105, 0.12)",
                          color: tokens.ok,
                        }}
                      />
                    )}
                    {detected.kind === "host_path" && (
                      <Alert severity="info" sx={{ py: 0.4, width: "100%", borderRadius: "12px" }}>
                        <Typography variant="caption" sx={{ display: "block", fontWeight: 700, mb: 0.35 }}>
                          检测到你填写的是飞牛宿主机路径（容器内无法直接读取宿主机 {detected.path}）
                        </Typography>
                        <Typography variant="caption" sx={{ display: "block", lineHeight: 1.55 }}>
                          请任选一种方式：
                          <br />
                          ① 在飞牛「文件管理」点开该 <code>config.json</code>，<strong>全选复制里面的 JSON 文本</strong>粘贴到此框；
                          <br />
                          ② 或将该文件复制到媒体目录（<code>/media</code>）或应用数据目录（
                          <code>/var/apps/mdcx/shares/mdcx/data</code>），再点上方「浏览 NAS / WebDAV」选中导入。
                        </Typography>
                      </Alert>
                    )}
                    {detected.kind === "bundle" && (
                      <Chip
                        size="small"
                        label={`已识别：完整迁移包${detected.webdavCount > 0 ? ` · ${detected.webdavCount} 个 WebDAV` : ""}${detected.hasVpn ? " · 含 VPN 订阅" : ""}`}
                        sx={{
                          height: 24,
                          fontSize: "0.72rem",
                          fontWeight: 700,
                          bgcolor: "rgba(5, 150, 105, 0.12)",
                          color: tokens.ok,
                        }}
                      />
                    )}
                    {detected.kind === "config_json" && (
                      <Chip
                        size="small"
                        label={`已识别：MDCx config.json（${detected.keyCount} 项配置）`}
                        sx={{
                          height: 24,
                          fontSize: "0.72rem",
                          fontWeight: 700,
                          bgcolor: tokens.active,
                          color: tokens.accent,
                        }}
                      />
                    )}
                    {detected.kind === "config_ini" && (
                      <Chip
                        size="small"
                        label="已识别：旧版 config.ini（导入时自动转换为新版格式）"
                        sx={{
                          height: 24,
                          fontSize: "0.72rem",
                          fontWeight: 700,
                          bgcolor: "rgba(217, 119, 6, 0.14)",
                          color: tokens.warn,
                        }}
                      />
                    )}
                    {detected.kind === "invalid" && (
                      <Alert severity="warning" sx={{ py: 0.25, width: "100%", borderRadius: "12px" }}>
                        <Typography variant="caption">{detected.reason}</Typography>
                      </Alert>
                    )}
                  </Box>
                )}
              </Box>

              {/* Target Mode */}
              <Box
                sx={{
                  p: 1.75,
                  borderRadius: "16px",
                  bgcolor: tokens.surfaceSubtle,
                  display: "flex",
                  flexDirection: "column",
                  gap: 1.25,
                }}
              >
                <Typography variant="body2" sx={{ fontWeight: 700 }}>
                  2. 写入方式
                </Typography>
                <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 0.85 }}>
                  <Button
                    size="small"
                    variant={targetMode === "overwrite" ? "contained" : "outlined"}
                    onClick={() => setTargetMode("overwrite")}
                    sx={{ borderRadius: "12px", py: 0.75 }}
                  >
                    覆盖当前 ({currentProfile})
                  </Button>
                  <Button
                    size="small"
                    variant={targetMode === "new_profile" ? "contained" : "outlined"}
                    onClick={() => setTargetMode("new_profile")}
                    sx={{ borderRadius: "12px", py: 0.75 }}
                  >
                    另存为新方案并切换
                  </Button>
                </Box>
                {targetMode === "new_profile" && (
                  <TextField
                    size="small"
                    fullWidth
                    label="新方案名称（不含 .json，留空自动命名）"
                    placeholder="例如：old_docker"
                    value={newProfileName}
                    onChange={(e) => setNewProfileName(e.target.value)}
                    slotProps={{ input: { className: "mono", sx: { bgcolor: tokens.surface } } }}
                  />
                )}
              </Box>

              {/* Migration Safety Guards */}
              <Box
                sx={{
                  p: 1.75,
                  borderRadius: "16px",
                  bgcolor: tokens.surfaceSubtle,
                  display: "flex",
                  flexDirection: "column",
                  gap: 0.75,
                }}
              >
                <Typography variant="body2" sx={{ fontWeight: 700, mb: 0.25 }}>
                  3. 旧 Docker 迁移保护（推荐保持开启）
                </Typography>
                <FormControlLabel
                  control={
                    <Switch size="small" checked={keepLocalPaths} onChange={(_, v) => setKeepLocalPaths(v)} />
                  }
                  label={
                    <Box>
                      <Typography variant="body2" sx={{ fontSize: "0.8rem", fontWeight: 600 }}>
                        保留本机当前媒体目录
                      </Typography>
                      <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
                        仅迁移命名、翻译、Emby、Cookie 与过滤规则，不覆盖飞牛当前的 /media 路径
                      </Typography>
                    </Box>
                  }
                />
                <FormControlLabel
                  control={
                    <Switch size="small" checked={clearExternalProxy} onChange={(_, v) => setClearExternalProxy(v)} />
                  }
                  label={
                    <Box>
                      <Typography variant="body2" sx={{ fontSize: "0.8rem", fontWeight: 600 }}>
                        清空旧外部代理配置
                      </Typography>
                      <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
                        防止旧容器代理地址（如 clash:7890）残留冲突，统一使用内置私有 VPN
                      </Typography>
                    </Box>
                  }
                />
                {(detected.kind === "bundle" || detected.kind === "nas_path") && (
                  <>
                    <FormControlLabel
                      control={<Switch size="small" checked={importWebDav} onChange={(_, v) => setImportWebDav(v)} />}
                      label={
                        <Typography variant="body2" sx={{ fontSize: "0.8rem", fontWeight: 600 }}>
                          若为完整迁移包，同步导入 WebDAV 存储源
                        </Typography>
                      }
                    />
                    <FormControlLabel
                      control={<Switch size="small" checked={importVpn} onChange={(_, v) => setImportVpn(v)} />}
                      label={
                        <Typography variant="body2" sx={{ fontSize: "0.8rem", fontWeight: 600 }}>
                          若为完整迁移包，同步恢复内置 VPN 订阅
                        </Typography>
                      }
                    />
                  </>
                )}
              </Box>

              {importWarnings.length > 0 && (
                <Alert severity="warning" sx={{ borderRadius: "14px" }}>
                  <Typography variant="caption" sx={{ fontWeight: 700, display: "block", mb: 0.5 }}>
                    主配置已导入成功，以下为兼容提示：
                  </Typography>
                  {importWarnings.map((w, idx) => (
                    <Typography key={`${idx}-${w}`} variant="caption" sx={{ display: "block" }}>
                      • {w}
                    </Typography>
                  ))}
                </Alert>
              )}
            </>
          ) : (
            <>
              {/* Export Mode */}
              <Box
                sx={{
                  p: 1.75,
                  borderRadius: "16px",
                  bgcolor: tokens.surfaceSubtle,
                  display: "flex",
                  flexDirection: "column",
                  gap: 1.25,
                }}
              >
                <Typography variant="body2" sx={{ fontWeight: 700 }}>
                  导出格式
                </Typography>
                <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 0.85 }}>
                  <Button
                    size="small"
                    variant={exportMode === "bundle" ? "contained" : "outlined"}
                    onClick={() => setExportMode("bundle")}
                    sx={{ borderRadius: "12px", py: 0.85 }}
                  >
                    完整迁移包（推荐）
                  </Button>
                  <Button
                    size="small"
                    variant={exportMode === "config" ? "contained" : "outlined"}
                    onClick={() => setExportMode("config")}
                    sx={{ borderRadius: "12px", py: 0.85 }}
                  >
                    仅标准 config.json
                  </Button>
                </Box>
                <Typography variant="caption" color="text.secondary">
                  {exportMode === "bundle"
                    ? `打包当前方案「${currentProfile}.json」及下方勾选的附加项，换机或重装飞牛应用时可一键还原。`
                    : `导出纯净的「${currentProfile}.json」，100% 兼容任意 Docker / 桌面版 MDCx。`}
                </Typography>

                {exportMode === "bundle" && (
                  <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5, pt: 0.5 }}>
                    <FormControlLabel
                      control={
                        <Switch size="small" checked={includeWebDav} onChange={(_, v) => setIncludeWebDav(v)} />
                      }
                      label={<Typography variant="caption">包含 WebDAV NAS 存储源配置</Typography>}
                    />
                    <FormControlLabel
                      control={<Switch size="small" checked={includeVpn} onChange={(_, v) => setIncludeVpn(v)} />}
                      label={<Typography variant="caption">包含内置私有 VPN 订阅链接与节点缓存</Typography>}
                    />
                  </Box>
                )}
              </Box>

              {lastSavedHint && (
                <Alert severity="success" sx={{ borderRadius: "14px", py: 0.5 }}>
                  <Typography variant="caption" sx={{ fontWeight: 700, display: "block" }}>
                    已保存到 NAS（飞牛文件管理可直接查看）：
                  </Typography>
                  <Typography variant="caption" className="mono" sx={{ wordBreak: "break-all" }}>
                    {lastSavedHint}
                  </Typography>
                </Alert>
              )}

              <Alert severity="info" sx={{ borderRadius: "14px", py: 0.5 }}>
                <Typography variant="caption">
                  导出文件可能包含 Emby API Key、站点 Cookie、LLM 密钥、WebDAV 密码或 VPN 订阅链接，请妥善保存勿外传。
                </Typography>
              </Alert>

              <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
                <Button
                  variant="contained"
                  fullWidth
                  disabled={exportMut.isPending}
                  startIcon={
                    exportMut.isPending ? (
                      <CircularProgress size={14} color="inherit" />
                    ) : (
                      <ServerIcon sx={{ fontSize: 15 }} />
                    )
                  }
                  onClick={() => handleExport("save_nas")}
                  sx={{ py: 1.1, borderRadius: "14px", fontWeight: 700 }}
                >
                  {exportMut.isPending ? "正在保存..." : "直接保存到 NAS (/data/backups)（飞牛 App 推荐）"}
                </Button>
                <Button
                  variant="outlined"
                  fullWidth
                  disabled={exportMut.isPending}
                  startIcon={<CopyIcon sx={{ fontSize: 15 }} />}
                  onClick={() => handleExport("copy")}
                  sx={{ py: 1, borderRadius: "14px", fontWeight: 600 }}
                >
                  一键复制配置 JSON 到剪贴板
                </Button>
                <Button
                  variant="outlined"
                  fullWidth
                  disabled={exportMut.isPending}
                  startIcon={<DownloadIcon sx={{ fontSize: 15 }} />}
                  onClick={() => handleExport("download")}
                  sx={{ py: 1, borderRadius: "14px", fontWeight: 600 }}
                >
                  下载 .json 文件到当前设备（浏览器用）
                </Button>
              </Box>
            </>
          )}
        </DialogContent>

        <DialogActions
          sx={{ px: 2.25, py: 1.5, borderTop: `1px solid ${tokens.border}`, justifyContent: "space-between" }}
        >
          <Button size="small" variant="outlined" onClick={onClose} sx={{ borderRadius: 999 }}>
            关闭
          </Button>
          {tab === "import" && (
            <Button
              size="small"
              variant="contained"
              disabled={!canSubmitImport}
              onClick={handleConfirmImport}
              startIcon={
                importMut.isPending ? <CircularProgress size={13} color="inherit" /> : <UploadIcon sx={{ fontSize: 14 }} />
              }
              sx={{ borderRadius: 999, px: 2.25 }}
            >
              {importMut.isPending ? "正在导入..." : "确认导入配置"}
            </Button>
          )}
        </DialogActions>
      </Dialog>

      {/* Embedded NAS / WebDAV Config File Picker Modal */}
      <Dialog
        open={nasBrowserOpen}
        onClose={() => setNasBrowserOpen(false)}
        maxWidth="md"
        fullWidth
        fullScreen={isMobile}
      >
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
          <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
            浏览 NAS / WebDAV 选择配置文件（.json / .ini）
          </Typography>
          <IconButton size="small" onClick={() => setNasBrowserOpen(false)}>
            <CloseIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ p: 2 }}>
          <FileBrowser
            selectionType="file"
            onSelect={(paths) => {
              if (paths[0]) handleSelectNasFile(paths[0]);
            }}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
