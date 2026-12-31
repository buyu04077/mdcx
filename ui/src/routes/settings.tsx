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
  FormControl,
  IconButton,
  MenuItem,
  Paper,
  Select,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AxiosError } from "axios";
import { lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import { apiGetAuthPolicy, apiListConfigs, type VaultConfigData } from "@/api/studioApi";
import { apiGetVpnStatus } from "@/api/vpnApi";
import {
  createConfigMutation,
  deleteConfigMutation,
  getCurrentConfigOptions,
  getCurrentConfigQueryKey,
  resetConfigMutation,
  switchConfigMutation,
  updateConfigMutation,
} from "@/client/@tanstack/react-query.gen";
import type { Config } from "@/client/types.gen";
import {
  ChevronRightIcon,
  CloseIcon,
  DownloadIcon,
  FolderIcon,
  GlobeIcon,
  InfoCircleIcon,
  KeyIcon,
  MonitorIcon,
  MoonIcon,
  PlusIcon,
  RefreshIcon,
  ServerIcon,
  ShieldIcon,
  SlidersIcon,
  SparklesIcon,
  SunIcon,
  TrashIcon,
  UploadIcon,
  ZapIcon,
} from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";

const SimpleSettingsView = lazy(() =>
  import("@/components/SimpleSettingsView").then((m) => ({ default: m.SimpleSettingsView })),
);
const ExpertSettingsPanel = lazy(() =>
  import("@/components/ExpertSettingsPanel").then((m) => ({ default: m.ExpertSettingsPanel })),
);
const ConfigTransferDialog = lazy(() =>
  import("@/components/ConfigTransferDialog").then((m) => ({ default: m.ConfigTransferDialog })),
);
const SchedulerCard = lazy(() =>
  import("@/components/SchedulerCard").then((m) => ({ default: m.SchedulerCard })),
);
const SecuritySettingsCard = lazy(() =>
  import("@/components/SecuritySettingsCard").then((m) => ({ default: m.SecuritySettingsCard })),
);

export const Route = createFileRoute("/settings")({
  component: SettingsComponent,
});

type SettingsSubPage = null | "dirs" | "emby" | "rules" | "automation" | "expert" | "security";

const SUB_PAGE_META: Record<Exclude<SettingsSubPage, null>, { title: string; subtitle: string }> = {
  dirs: {
    title: "A / B / C 三目录与分离刮削",
    subtitle: "统一配置待刮削目录 A、纯视频目录 B、元数据仓库 C 与 .strm 映射",
  },
  emby: {
    title: "Emby / Jellyfin 与站点凭据",
    subtitle: "媒体服务器直连地址、演员头像联动与 JavDB/JavBus Cookie 检测",
  },
  rules: {
    title: "命名模板、翻译与刮削风格",
    subtitle: "预设模板、文件命名预览、角标水印与 LLM/DeepL 翻译配置",
  },
  automation: {
    title: "定时巡检与运行参数",
    subtitle: "后台定时巡检计划、并发线程数、最小过滤大小与超时重试",
  },
  expert: {
    title: "全部 140+ 专家参数",
    subtitle: "按分类检索并微调底层全部 JSON Schema 参数",
  },
  security: {
    title: "访问安全（内外网密钥）",
    subtitle: "内网与飞牛客户端自动免密，外网访问自动启用密钥保护",
  },
};

function SettingRow({
  icon,
  iconBg,
  iconColor,
  title,
  subtitle,
  rightText,
  rightAccent,
  onClick,
  isLast = false,
}: {
  icon: ReactNode;
  iconBg: string;
  iconColor: string;
  title: string;
  subtitle: string;
  rightText?: string;
  rightAccent?: string;
  onClick: () => void;
  isLast?: boolean;
}) {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];

  return (
    <Box
      onClick={onClick}
      sx={{
        px: 1.75,
        py: 1.45,
        cursor: "pointer",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 1.25,
        borderBottom: isLast ? "none" : `1px solid ${tokens.border}`,
        "&:hover": { bgcolor: tokens.hover },
      }}
    >
      <Box sx={{ display: "flex", alignItems: "center", gap: 1.25, minWidth: 0, flex: 1 }}>
        <Box
          sx={{
            width: 34,
            height: 34,
            borderRadius: "11px",
            bgcolor: iconBg,
            color: iconColor,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          {icon}
        </Box>
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Typography variant="body2" sx={{ fontWeight: 700, lineHeight: 1.3 }}>
            {title}
          </Typography>
          <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block", mt: 0.15 }}>
            {subtitle}
          </Typography>
        </Box>
      </Box>

      <Box sx={{ display: "flex", alignItems: "center", gap: 0.65, flexShrink: 0, maxWidth: "42%" }}>
        {rightText && (
          <Typography
            variant="caption"
            noWrap
            sx={{
              fontWeight: 600,
              fontSize: "0.72rem",
              color: rightAccent || "text.secondary",
            }}
          >
            {rightText}
          </Typography>
        )}
        <ChevronRightIcon sx={{ fontSize: 15, color: "text.disabled", flexShrink: 0 }} />
      </Box>
    </Box>
  );
}

function SettingsComponent() {
  const { mode, resolvedMode, setMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const navigate = useNavigate();
  const { showSuccess, showError } = useToast();
  const queryClient = useQueryClient();

  const configQ = useQuery(getCurrentConfigOptions());
  const configListQ = useQuery({
    queryKey: ["configList"],
    queryFn: apiListConfigs,
    retry: false,
  });
  const vpnQ = useQuery({
    queryKey: ["vpnStatus"],
    queryFn: apiGetVpnStatus,
    retry: false,
  });
  const authPolicyQ = useQuery({
    queryKey: ["authPolicy"],
    queryFn: apiGetAuthPolicy,
    retry: false,
  });

  const updateConfig = useMutation(updateConfigMutation());
  const resetConfig = useMutation(resetConfigMutation());
  const switchConfigMut = useMutation(switchConfigMutation());
  const createConfigMut = useMutation(createConfigMutation());
  const deleteConfigMut = useMutation(deleteConfigMutation());

  const [subPage, setSubPage] = useState<SettingsSubPage>(null);
  const [draftData, setDraftData] = useState<Record<string, unknown> | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [newProfileOpen, setNewProfileOpen] = useState(false);
  const [newProfileName, setNewProfileName] = useState("");
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferTab, setTransferTab] = useState<"import" | "export">("import");

  useEffect(() => {
    if (configQ.data) {
      setDraftData(configQ.data as Record<string, unknown>);
      setIsDirty(false);
    }
  }, [configQ.data]);

  const handleFormChange = (changedSlice: Record<string, unknown>) => {
    setDraftData((prev) => {
      const next = { ...(prev || {}), ...changedSlice };
      if (configQ.data) {
        const baseline = configQ.data as Record<string, unknown>;
        const actuallyChanged = Object.keys(changedSlice).some(
          (k) => JSON.stringify(changedSlice[k]) !== JSON.stringify(baseline[k]),
        );
        if (actuallyChanged) {
          setIsDirty(true);
        }
      }
      return next;
    });
  };

  const handleSave = async () => {
    if (!draftData) return;
    try {
      await updateConfig.mutateAsync({ body: draftData as Config });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getCurrentConfigQueryKey() }),
        queryClient.invalidateQueries({ queryKey: ["storageRoots"] }),
        queryClient.invalidateQueries({ queryKey: ["vaultConfig"] }),
        queryClient.invalidateQueries({ queryKey: ["unifiedLibraryPreview"] }),
        queryClient.invalidateQueries({ queryKey: ["aiBrainStatus"] }),
      ]);
      setIsDirty(false);
      showSuccess("配置已保存");
    } catch (error) {
      const detail =
        error instanceof AxiosError
          ? (error.response?.data as { detail?: string } | undefined)?.detail || error.message
          : String(error);
      showError(`保存配置失败: ${detail}`);
    }
  };

  const handleReset = async () => {
    try {
      const fresh = await resetConfig.mutateAsync({});
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getCurrentConfigQueryKey() }),
        queryClient.invalidateQueries({ queryKey: ["aiBrainStatus"] }),
      ]);
      if (fresh && typeof fresh === "object") {
        setDraftData(fresh as Record<string, unknown>);
      }
      setIsDirty(false);
      showSuccess("已恢复默认配置");
    } catch (error) {
      showError(`重置配置失败: ${error}`);
    }
  };

  const handleSwitchProfile = async (name: string) => {
    try {
      await switchConfigMut.mutateAsync({ query: { name } });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getCurrentConfigQueryKey() }),
        queryClient.invalidateQueries({ queryKey: ["aiBrainStatus"] }),
      ]);
      await configListQ.refetch();
      setIsDirty(false);
      showSuccess(`已切换至配置方案: ${name}.json`);
    } catch (error) {
      showError(`切换配置方案失败: ${error}`);
    }
  };

  const handleCreateProfile = async () => {
    const clean = newProfileName.trim().replace(/\.json$/i, "");
    if (!clean) return;
    try {
      await createConfigMut.mutateAsync({ query: { name: clean } });
      await configListQ.refetch();
      setNewProfileName("");
      setNewProfileOpen(false);
      showSuccess(`已创建配置方案: ${clean}.json`);
    } catch (error) {
      showError(`创建配置方案失败: ${error}`);
    }
  };

  const handleDeleteProfile = async (name: string) => {
    try {
      await deleteConfigMut.mutateAsync({ query: { name } });
      await configListQ.refetch();
      showSuccess(`已删除配置方案: ${name}.json`);
    } catch (error) {
      showError(`删除配置方案失败: ${error}`);
    }
  };

  const cycleThemeMode = () => {
    const next = mode === "light" ? "dark" : mode === "dark" ? "system" : "light";
    setMode(next);
  };

  if (configQ.isLoading || !draftData) {
    return (
      <Box sx={{ py: 12, display: "flex", justifyContent: "center" }}>
        <CircularProgress size={24} />
      </Box>
    );
  }

  if (configQ.isError) {
    return <Alert severity="error">加载配置失败，请确认 MDCx 服务端运行正常且 API Key 有效。</Alert>;
  }

  const currentProfile = configListQ.data?.current ?? "config";
  const allProfiles = configListQ.data?.configs ?? [currentProfile];
  const deletableProfiles = allProfiles.filter((n) => n !== currentProfile);

  // Live Summaries for Level-1 Group Rows
  const mediaPathsCount = (() => {
    const arr = Array.isArray(draftData.media_paths) ? (draftData.media_paths as string[]).filter(Boolean) : [];
    if (arr.length > 0) return arr.length;
    return typeof draftData.media_path === "string" && draftData.media_path.trim() ? 1 : 0;
  })();
  const vaultCfg = (draftData.vault as Partial<VaultConfigData> | undefined) ?? {};
  const splitEnabled = Boolean(vaultCfg.split_scrape_enabled);
  const embyUrl = String(draftData.emby_url ?? "").trim();
  const translateCfg = (draftData.translate_config as Record<string, unknown> | undefined) ?? {};
  const translateBy = Array.isArray(translateCfg.translate_by) ? (translateCfg.translate_by as string[]) : [];
  const translatorSummary = translateBy[0] ? translateBy[0].toUpperCase() : "未启用翻译";
  const vpnRunning = Boolean(vpnQ.data?.running);
  const themeLabel = mode === "light" ? "浅色" : mode === "dark" ? "深色" : "跟随系统";
  const authPolicySummary = (() => {
    const p = authPolicyQ.data;
    if (!p) return "智能分流";
    if (p.mode === "none") return "已关闭密钥";
    if (p.mode === "always") return "内外网全加密";
    return p.has_api_key ? "内网免密 · 外网验密" : "内网免密（未设外网密钥）";
  })();

  // ==================== Level-2 Sub-Page View ====================
  if (subPage !== null) {
    const meta = SUB_PAGE_META[subPage];
    return (
      <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
        <Paper
          sx={{
            p: 1.75,
            borderRadius: "20px",
            display: "flex",
            flexDirection: "column",
            gap: 0.75,
            position: "sticky",
            top: 8,
            zIndex: 10,
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
              <Button
                size="small"
                variant="outlined"
                onClick={() => setSubPage(null)}
                sx={{ borderRadius: 999, minWidth: "auto", px: 1.25, flexShrink: 0 }}
              >
                ‹ 设置
              </Button>
              <Typography variant="subtitle2" noWrap sx={{ fontWeight: 800 }}>
                {meta.title}
              </Typography>
              {isDirty && (
                <Chip
                  size="small"
                  label="未保存"
                  sx={{
                    height: 20,
                    fontSize: "0.66rem",
                    fontWeight: 700,
                    bgcolor: "rgba(217, 119, 6, 0.14)",
                    color: tokens.warn,
                    flexShrink: 0,
                  }}
                />
              )}
            </Box>

            {subPage !== "security" && (
              <Box sx={{ display: "flex", alignItems: "center", gap: 0.65, flexShrink: 0 }}>
                {subPage === "expert" && (
                  <Tooltip title="恢复出厂默认配置">
                    <IconButton size="small" onClick={handleReset} disabled={resetConfig.isPending}>
                      <RefreshIcon sx={{ fontSize: 15 }} />
                    </IconButton>
                  </Tooltip>
                )}
                <Button
                  variant="contained"
                  size="small"
                  onClick={handleSave}
                  disabled={updateConfig.isPending || !isDirty}
                  sx={{
                    borderRadius: 999,
                    px: 1.75,
                    color: "#ffffff",
                    "&:hover": { color: "#ffffff" },
                  }}
                >
                  {updateConfig.isPending ? "保存中..." : "保存配置"}
                </Button>
              </Box>
            )}
          </Box>
          <Typography variant="caption" color="text.secondary">
            {meta.subtitle}
          </Typography>
        </Paper>

        <Suspense
          fallback={
            <Box sx={{ py: 8, display: "flex", justifyContent: "center" }}>
              <CircularProgress size={22} />
            </Box>
          }
        >
          {subPage === "security" ? (
            <SecuritySettingsCard />
          ) : subPage === "expert" ? (
            <ExpertSettingsPanel draftData={draftData} onChange={handleFormChange} onSubmit={handleSave} />
          ) : (
            <SimpleSettingsView
              section={subPage}
              draftData={draftData}
              onPatch={handleFormChange}
              schedulerSlot={
                subPage === "automation" ? (
                  <Suspense fallback={null}>
                    <SchedulerCard />
                  </Suspense>
                ) : undefined
              }
            />
          )}
        </Suspense>
      </Box>
    );
  }

  // ==================== Level-1 Clean fnOS Grouped List ====================
  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
      {/* Top Compact Header & Config Profile Bar */}
      <Paper sx={{ p: 2, borderRadius: "20px", display: "flex", flexDirection: "column", gap: 1.25 }}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <Typography variant="h6" sx={{ fontWeight: 800, lineHeight: 1.2 }}>
              设置
            </Typography>
            {isDirty && (
              <Chip
                size="small"
                label="有未保存更改"
                sx={{
                  height: 22,
                  fontSize: "0.7rem",
                  fontWeight: 700,
                  bgcolor: "rgba(217, 119, 6, 0.14)",
                  color: tokens.warn,
                }}
              />
            )}
          </Box>

          <Box sx={{ display: "flex", alignItems: "center", gap: 0.65 }}>
            {isDirty && (
              <Button
                variant="contained"
                size="small"
                onClick={handleSave}
                disabled={updateConfig.isPending}
                sx={{ borderRadius: 999, px: 1.75, color: "#fff", "&:hover": { color: "#fff" } }}
              >
                {updateConfig.isPending ? "保存中..." : "保存配置"}
              </Button>
            )}
            <Button
              variant="outlined"
              size="small"
              startIcon={<UploadIcon sx={{ fontSize: 13 }} />}
              onClick={() => {
                setTransferTab("import");
                setTransferOpen(true);
              }}
              sx={{ borderRadius: 999, px: 1.25 }}
            >
              导入
            </Button>
            <Button
              variant="outlined"
              size="small"
              startIcon={<DownloadIcon sx={{ fontSize: 13 }} />}
              onClick={() => {
                setTransferTab("export");
                setTransferOpen(true);
              }}
              sx={{ borderRadius: 999, px: 1.25 }}
            >
              导出
            </Button>
          </Box>
        </Box>

        {/* Compact Profile Selector */}
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, flexWrap: "wrap" }}>
          <FormControl size="small" sx={{ flex: "1 1 150px" }}>
            <Select
              value={currentProfile}
              onChange={(e) => handleSwitchProfile(e.target.value)}
              disabled={switchConfigMut.isPending}
              className="mono"
              sx={{ fontSize: "0.78rem" }}
            >
              {allProfiles.map((name) => (
                <MenuItem key={name} value={name} className="mono" sx={{ fontSize: "0.78rem" }}>
                  方案：{name}.json
                </MenuItem>
              ))}
            </Select>
          </FormControl>
          <Button
            variant="outlined"
            size="small"
            startIcon={<PlusIcon sx={{ fontSize: 13 }} />}
            onClick={() => setNewProfileOpen(true)}
            sx={{ borderRadius: 999 }}
          >
            新建
          </Button>
          {deletableProfiles.length > 0 && (
            <Tooltip title={`删除非激活方案: ${deletableProfiles[0]}.json`}>
              <IconButton
                size="small"
                color="error"
                onClick={() => handleDeleteProfile(deletableProfiles[0])}
                disabled={deleteConfigMut.isPending}
              >
                <TrashIcon sx={{ fontSize: 15 }} />
              </IconButton>
            </Tooltip>
          )}
        </Box>
      </Paper>

      {/* Group 1: Core Directories, VPN & Media Server */}
      <Paper sx={{ borderRadius: "20px", overflow: "hidden" }}>
        <SettingRow
          icon={<FolderIcon sx={{ fontSize: 17 }} />}
          iconBg={tokens.active}
          iconColor={tokens.accent}
          title="A / B / C 三目录与分离刮削"
          subtitle="待刮削目录 A · 纯视频目录 B · 元数据仓库 C 与 .strm"
          rightText={splitEnabled ? `三目录分离 · A(${mediaPathsCount})` : `传统双目录 · A(${mediaPathsCount})`}
          rightAccent={splitEnabled ? tokens.ok : undefined}
          onClick={() => setSubPage("dirs")}
        />
        <SettingRow
          icon={<ShieldIcon sx={{ fontSize: 17 }} />}
          iconBg={vpnRunning ? "rgba(5, 150, 105, 0.12)" : tokens.surfaceSubtle}
          iconColor={vpnRunning ? tokens.ok : "text.secondary"}
          title="内置私有代理与智能分流"
          subtitle="机场一键订阅导入 · 仅本应用转发 · 日/港双通道"
          rightText={vpnRunning ? vpnQ.data?.selected_node || "已连接" : "未开启"}
          rightAccent={vpnRunning ? tokens.ok : undefined}
          onClick={() => navigate({ to: "/network" })}
        />
        <SettingRow
          icon={<ServerIcon sx={{ fontSize: 17 }} />}
          iconBg="rgba(124, 58, 237, 0.12)"
          iconColor="#7c3aed"
          title="Emby / Jellyfin 与站点凭据"
          subtitle="媒体服务器联动、演员头像库与 Cookie 测通"
          rightText={embyUrl ? "已配置" : "未配置"}
          rightAccent={embyUrl ? tokens.ok : undefined}
          onClick={() => setSubPage("emby")}
          isLast
        />
      </Paper>

      {/* Group 2: Rules, Automation & Expert */}
      <Paper sx={{ borderRadius: "20px", overflow: "hidden" }}>
        <SettingRow
          icon={<SparklesIcon sx={{ fontSize: 17 }} />}
          iconBg="rgba(217, 119, 6, 0.13)"
          iconColor={tokens.warn}
          title="命名模板、翻译与刮削风格"
          subtitle="Emby/Kodi 一键预设、角标水印与 LLM/DeepL 翻译"
          rightText={translatorSummary}
          onClick={() => setSubPage("rules")}
        />
        <SettingRow
          icon={<ZapIcon sx={{ fontSize: 17 }} />}
          iconBg={tokens.surfaceSubtle}
          iconColor="text.secondary"
          title="定时巡检与运行参数"
          subtitle="后台巡检计划、并发线程、过滤阈值与超时重试"
          rightText={`${Number(draftData.thread_number ?? 10)} 线程`}
          onClick={() => setSubPage("automation")}
        />
        <SettingRow
          icon={<SlidersIcon sx={{ fontSize: 17 }} />}
          iconBg={tokens.surfaceSubtle}
          iconColor="text.secondary"
          title="全部 140+ 专家参数"
          subtitle="按需懒加载底层完整配置项，支持关键词检索"
          rightText="专家模式"
          onClick={() => setSubPage("expert")}
          isLast
        />
      </Paper>

      {/* Group 3: Security, Files, Theme & About */}
      <Paper sx={{ borderRadius: "20px", overflow: "hidden" }}>
        <SettingRow
          icon={<KeyIcon sx={{ fontSize: 17 }} />}
          iconBg="rgba(5, 150, 105, 0.12)"
          iconColor={tokens.ok}
          title="访问安全（内外网密钥）"
          subtitle="内网与飞牛客户端免密，外网直连/反代保留密钥"
          rightText={authPolicySummary}
          rightAccent={authPolicyQ.data?.mode === "lan_bypass" && authPolicyQ.data?.has_api_key ? tokens.ok : undefined}
          onClick={() => setSubPage("security")}
        />
        <SettingRow
          icon={<GlobeIcon sx={{ fontSize: 17 }} />}
          iconBg={tokens.surfaceSubtle}
          iconColor="text.secondary"
          title="原始文件与 WebDAV 管理"
          subtitle="浏览飞牛授权目录、管理外部 WebDAV 存储源"
          onClick={() => navigate({ to: "/files" })}
        />
        <SettingRow
          icon={
            mode === "light" ? (
              <SunIcon sx={{ fontSize: 17 }} />
            ) : mode === "dark" ? (
              <MoonIcon sx={{ fontSize: 17 }} />
            ) : (
              <MonitorIcon sx={{ fontSize: 17 }} />
            )
          }
          iconBg={tokens.surfaceSubtle}
          iconColor={tokens.accent}
          title="外观主题"
          subtitle="点击切换浅色 / 深色 / 跟随系统"
          rightText={themeLabel}
          onClick={cycleThemeMode}
        />
        <SettingRow
          icon={<InfoCircleIcon sx={{ fontSize: 17 }} />}
          iconBg={tokens.surfaceSubtle}
          iconColor="text.secondary"
          title="关于 MDCx"
          subtitle="飞牛原生浅色 Bento · 版本说明与开源许可"
          rightText="v2.13.1"
          onClick={() => navigate({ to: "/about" })}
          isLast
        />
      </Paper>

      {/* New Profile Dialog */}
      <Dialog open={newProfileOpen} onClose={() => setNewProfileOpen(false)} maxWidth="xs" fullWidth>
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
          <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
            新建配置方案
          </Typography>
          <IconButton size="small" onClick={() => setNewProfileOpen(false)}>
            <CloseIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ p: 2.5 }}>
          <TextField
            autoFocus
            fullWidth
            size="small"
            label="方案名称（不含 .json）"
            placeholder="例如：nas_softlink"
            value={newProfileName}
            onChange={(e) => setNewProfileName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleCreateProfile();
            }}
            slotProps={{ input: { className: "mono" } }}
          />
        </DialogContent>
        <DialogActions sx={{ px: 2.5, py: 1.5, borderTop: `1px solid ${tokens.border}` }}>
          <Button variant="outlined" size="small" onClick={() => setNewProfileOpen(false)}>
            取消
          </Button>
          <Button
            variant="contained"
            size="small"
            onClick={handleCreateProfile}
            disabled={!newProfileName.trim() || createConfigMut.isPending}
          >
            {createConfigMut.isPending ? "创建中..." : "创建"}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Lazy Import / Export Config Transfer Dialog */}
      {transferOpen && (
        <Suspense fallback={null}>
          <ConfigTransferDialog
            open={transferOpen}
            initialTab={transferTab}
            currentProfile={currentProfile}
            onClose={() => setTransferOpen(false)}
            onImported={async () => {
              setIsDirty(false);
              await Promise.all([
                queryClient.invalidateQueries({ queryKey: getCurrentConfigQueryKey() }),
                queryClient.invalidateQueries({ queryKey: ["configList"] }),
                queryClient.invalidateQueries({ queryKey: ["storageRoots"] }),
                queryClient.invalidateQueries({ queryKey: ["schedulerStatus"] }),
                queryClient.invalidateQueries({ queryKey: ["vpnStatus"] }),
                queryClient.invalidateQueries({ queryKey: ["vaultConfig"] }),
                queryClient.invalidateQueries({ queryKey: ["unifiedLibraryPreview"] }),
                queryClient.invalidateQueries({ queryKey: ["aiBrainStatus"] }),
              ]);
            }}
          />
        </Suspense>
      )}
    </Box>
  );
}
