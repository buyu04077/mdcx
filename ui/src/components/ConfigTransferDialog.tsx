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
import { useMutation } from "@tanstack/react-query";
import { AxiosError } from "axios";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { apiExportConfig, apiImportConfig, type ConfigImportResponse } from "@/api/studioApi";
import { CloseIcon, CopyIcon, DownloadIcon, UploadIcon } from "@/components/ObsidianIcons";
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
  | { kind: "bundle"; webdavCount: number; hasVpn: boolean; profileName?: string }
  | { kind: "config_json"; keyCount: number }
  | { kind: "config_ini" }
  | { kind: "invalid"; reason: string };

function inspectImportText(raw: string, filename: string): DetectedKind {
  const text = raw.replace(/^\uFEFF/, "").trim();
  if (!text) return { kind: "empty" };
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
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [tab, setTab] = useState<"import" | "export">(initialTab);

  // Import state
  const [rawContent, setRawContent] = useState("");
  const [fileName, setFileName] = useState("");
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

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setImportWarnings([]);
    }
  }, [open, initialTab]);

  const detected = useMemo(() => inspectImportText(rawContent, fileName), [rawContent, fileName]);

  const importMut = useMutation({ mutationFn: apiImportConfig });
  const exportMut = useMutation({ mutationFn: apiExportConfig });

  const handleFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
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

  const handleConfirmImport = async () => {
    if (!rawContent.trim()) {
      showError("请先选择配置文件或粘贴配置文本");
      return;
    }
    try {
      const res = await importMut.mutateAsync({
        content: rawContent,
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
        onClose();
      }
    } catch (err) {
      showError(`导入失败：${getErrDetail(err)}`);
    }
  };

  const handleExport = async (action: "download" | "copy") => {
    try {
      const res = await exportMut.mutateAsync({
        mode: exportMode,
        include_webdav: exportMode === "bundle" ? includeWebDav : false,
        include_vpn: exportMode === "bundle" ? includeVpn : false,
      });
      if (action === "copy") {
        const ok = await copyTextSafe(res.content_text);
        if (ok) {
          showSuccess(`已复制${exportMode === "bundle" ? "完整迁移包" : " config.json"}到剪贴板`);
        } else {
          showError("当前环境限制剪贴板写入，请改用「下载配置文件」");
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
      showSuccess(`已导出 ${res.filename}`);
    } catch (err) {
      showError(`导出失败：${getErrDetail(err)}`);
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
            配置导入与导出
          </Typography>
          <Typography variant="caption" color="text.secondary">
            支持从旧 Docker 迁入 config.json / config.ini，或导出完整迁移包一键备份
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
            {/* File Picker + Paste Box */}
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
              <input ref={fileInputRef} type="file" accept=".json,.ini,.txt" hidden onChange={handleFilePicked} />
              <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 1 }}>
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="body2" sx={{ fontWeight: 700 }}>
                    1. 选择配置文件或直接粘贴内容
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    自动识别旧 Docker <code>config.json</code>、旧版 <code>config.ini</code> 与完整迁移包
                  </Typography>
                </Box>
                <Button
                  size="small"
                  variant="contained"
                  startIcon={<UploadIcon sx={{ fontSize: 14 }} />}
                  onClick={() => fileInputRef.current?.click()}
                  sx={{ borderRadius: 999, flexShrink: 0 }}
                >
                  选择文件
                </Button>
              </Box>

              {fileName && (
                <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, flexWrap: "wrap" }}>
                  <Chip
                    size="small"
                    className="mono"
                    label={`已选文件：${fileName}`}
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
                placeholder="也可直接把旧 Docker 的 config.json 或 config.ini 全文粘贴到这里..."
                value={rawContent}
                onChange={(e) => {
                  setRawContent(e.target.value);
                  setImportWarnings([]);
                }}
                slotProps={{ input: { className: "mono", sx: { fontSize: "0.74rem", bgcolor: tokens.surface } } }}
              />

              {/* Live Format Detection Pill */}
              {detected.kind !== "empty" && (
                <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75, alignItems: "center" }}>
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
              {detected.kind === "bundle" && (
                <>
                  {detected.webdavCount > 0 && (
                    <FormControlLabel
                      control={
                        <Switch size="small" checked={importWebDav} onChange={(_, v) => setImportWebDav(v)} />
                      }
                      label={
                        <Typography variant="body2" sx={{ fontSize: "0.8rem", fontWeight: 600 }}>
                          同步导入 {detected.webdavCount} 个 WebDAV 存储源
                        </Typography>
                      }
                    />
                  )}
                  {detected.hasVpn && (
                    <FormControlLabel
                      control={<Switch size="small" checked={importVpn} onChange={(_, v) => setImportVpn(v)} />}
                      label={
                        <Typography variant="body2" sx={{ fontSize: "0.8rem", fontWeight: 600 }}>
                          同步恢复内置 VPN 订阅与节点配置
                        </Typography>
                      }
                    />
                  )}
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
                    <DownloadIcon sx={{ fontSize: 15 }} />
                  )
                }
                onClick={() => handleExport("download")}
                sx={{ py: 1.1, borderRadius: "14px", fontWeight: 700 }}
              >
                {exportMut.isPending ? "正在打包..." : "下载配置文件 (.json)"}
              </Button>
              <Button
                variant="outlined"
                fullWidth
                disabled={exportMut.isPending}
                startIcon={<CopyIcon sx={{ fontSize: 15 }} />}
                onClick={() => handleExport("copy")}
                sx={{ py: 1, borderRadius: "14px", fontWeight: 600 }}
              >
                一键复制配置 JSON（手机 App 无法下载时用）
              </Button>
            </Box>
          </>
        )}
      </DialogContent>

      <DialogActions sx={{ px: 2.25, py: 1.5, borderTop: `1px solid ${tokens.border}`, justifyContent: "space-between" }}>
        <Button size="small" variant="outlined" onClick={onClose} sx={{ borderRadius: 999 }}>
          关闭
        </Button>
        {tab === "import" && (
          <Button
            size="small"
            variant="contained"
            disabled={importMut.isPending || !rawContent.trim() || detected.kind === "invalid"}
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
  );
}
