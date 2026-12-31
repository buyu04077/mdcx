import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Collapse,
  Dialog,
  DialogContent,
  DialogTitle,
  Divider,
  FormControlLabel,
  IconButton,
  Switch,
  TextField,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { useTheme as useMuiTheme } from "@mui/material/styles";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import {
  type ActorAliasGroupDto,
  type ActorAliasScanResponse,
  type AiQualityAuditResponse,
  type AiSearchItemDto,
  apiApplyActorAliases,
  apiApplyAiPolish,
  apiApplyAiThemeCollections,
  apiAuditAiNfoQuality,
  apiBuildAiTasteRadar,
  apiGetAiStatus,
  apiListAiSnapshots,
  apiPreviewAiPolish,
  apiProposeAiThemeCollections,
  apiRollbackAiSnapshot,
  apiScanActorAliases,
  apiTestAiLlm,
  apiUpdateAiLlmConfig,
  type AuditIssueCode,
  type PolishPreviewResponse,
  type TasteMetricItem,
  type TasteRadarResponse,
  type ThemeCollectionsResponse,
} from "@/api/aiApi";
import { getCurrentConfigQueryKey } from "@/client/@tanstack/react-query.gen";
import {
  CheckIcon,
  ChevronRightIcon,
  CloseIcon,
  HistoryIcon,
  LayersIcon,
  RefreshIcon,
  SparklesIcon,
  UsersIcon,
  ZapIcon,
} from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";
import type { ScrapeQueueItem } from "@/store/scrapeStore";

export type AiBrainTab = "polish" | "actors" | "themes" | "radar";

interface AiCurationDialogProps {
  open: boolean;
  onClose: () => void;
  initialTab?: AiBrainTab;
  onInspectItem?: (item: ScrapeQueueItem) => void;
}

const ISSUE_META: Record<AuditIssueCode, { label: string; color: string; bg: string }> = {
  english_pollution: { label: "英文污染", color: "#dc2626", bg: "rgba(220, 38, 38, 0.12)" },
  japanese_residual: { label: "日文残留", color: "#d97706", bg: "rgba(217, 119, 6, 0.14)" },
  junk_or_missing: { label: "内容缺陷", color: "#be123c", bg: "rgba(190, 18, 60, 0.12)" },
  suspected_mismatch: { label: "疑似串台", color: "#9333ea", bg: "rgba(147, 51, 234, 0.12)" },
  tag_bloat: { label: "标签待洗", color: "#2563eb", bg: "rgba(37, 99, 235, 0.12)" },
};

const FIELD_LABELS: Record<string, string> = {
  title: "标题",
  tagline: "一句话短评",
  series: "系列",
  tag: "标签",
  outline: "简介",
};

export function aiSearchItemToQueueItem(it: AiSearchItemDto): ScrapeQueueItem {
  return {
    id: `ai-${it.nfo_path}`,
    code: it.number,
    title: it.title || it.number,
    originalTitle: it.originaltitle || "",
    actor: it.actor || "—",
    release: it.release || "—",
    website: it.source === "vault" ? "VAULT" : "LOCAL",
    status: "done",
    definition: it.has_sub ? "中字" : it.source === "vault" ? "VAULT" : "LOCAL",
    runtime: "—",
    studio: it.studio || "—",
    series: it.series || "—",
    filePath: it.nfo_path,
    outputPath: it.folder_path,
    posterPath: it.poster_path,
    thumbPath: it.thumb_path,
    posterUrl: "",
    thumbUrl: "",
    posterSize: "",
    outline: it.outline || "",
    tags: it.tag
      ? it.tag
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [],
    timestamp: it.release || "",
  };
}

function MetricBarGroup({
  title,
  items,
  accent,
  subtleBg,
}: {
  title: string;
  items: TasteMetricItem[];
  accent: string;
  subtleBg: string;
}) {
  const maxVal = items.length > 0 ? Math.max(...items.map((x) => x.weight), 1) : 1;
  return (
    <Box sx={{ p: 1.5, borderRadius: "14px", bgcolor: subtleBg }}>
      <Typography variant="caption" sx={{ fontWeight: 700, color: "text.secondary", display: "block", mb: 1 }}>
        {title}
      </Typography>
      {items.length === 0 ? (
        <Typography variant="caption" color="text.disabled">
          暂无足够样本
        </Typography>
      ) : (
        <Box sx={{ display: "flex", flexDirection: "column", gap: 0.75 }}>
          {items.slice(0, 6).map((item) => {
            const pct = Math.max(8, Math.round((item.weight / maxVal) * 100));
            return (
              <Box key={item.name} sx={{ display: "flex", flexDirection: "column", gap: 0.25 }}>
                <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 1 }}>
                  <Typography variant="caption" noWrap sx={{ fontWeight: 600 }}>
                    {item.name}
                  </Typography>
                  <Typography variant="caption" className="mono" color="text.disabled" sx={{ fontSize: "0.66rem" }}>
                    {item.weight}
                  </Typography>
                </Box>
                <Box sx={{ height: 5, borderRadius: 99, bgcolor: "rgba(148, 163, 184, 0.22)", overflow: "hidden" }}>
                  <Box sx={{ width: `${pct}%`, height: "100%", borderRadius: 99, bgcolor: accent }} />
                </Box>
              </Box>
            );
          })}
        </Box>
      )}
    </Box>
  );
}

export function AiCurationDialog({ open, onClose, initialTab = "polish", onInspectItem }: AiCurationDialogProps) {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const muiTheme = useMuiTheme();
  const isMobile = useMediaQuery(muiTheme.breakpoints.down("sm"), { noSsr: true });
  const queryClient = useQueryClient();
  const { showSuccess, showError, showInfo } = useToast();

  const [tab, setTab] = useState<AiBrainTab>(initialTab);
  const [snapshotsOpen, setSnapshotsOpen] = useState(false);
  const [llmConfigOpen, setLlmConfigOpen] = useState(false);
  const [llmUrlDraft, setLlmUrlDraft] = useState("");
  const [llmModelDraft, setLlmModelDraft] = useState("");
  const [llmKeyDraft, setLlmKeyDraft] = useState("");
  const [llmTestBanner, setLlmTestBanner] = useState<{ ok: boolean; message: string } | null>(null);

  // Status & Snapshots queries
  const statusQ = useQuery({
    queryKey: ["aiBrainStatus"],
    queryFn: apiGetAiStatus,
    enabled: open,
    refetchOnMount: "always",
  });
  const snapshotsQ = useQuery({
    queryKey: ["aiRollbackSnapshots"],
    queryFn: apiListAiSnapshots,
    enabled: open,
  });

  useEffect(() => {
    if (statusQ.data) {
      setLlmUrlDraft(statusQ.data.llm_url || "");
      setLlmModelDraft(statusQ.data.llm_model || "");
      setLlmKeyDraft("");
    }
  }, [statusQ.data]);

  const testLlmMut = useMutation({
    mutationFn: (body?: { llm_url?: string; llm_model?: string; llm_key?: string }) => apiTestAiLlm(body),
  });
  const updateLlmMut = useMutation({ mutationFn: apiUpdateAiLlmConfig });
  const rollbackMut = useMutation({
    mutationFn: (batchId: string) => apiRollbackAiSnapshot(batchId, true),
  });

  // ── Tab 1: Polish state ──
  const [titleStyle, setTitleStyle] = useState<"concise" | "faithful">("concise");
  const [tagMode, setTagMode] = useState<"standardize" | "dedup_only">("standardize");
  const [issueFilter, setIssueFilter] = useState<"all" | AuditIssueCode>("all");
  const [auditData, setAuditData] = useState<AiQualityAuditResponse | null>(null);
  const [selectedAuditPaths, setSelectedAuditPaths] = useState<Set<string>>(new Set());
  const [polishPreview, setPolishPreview] = useState<PolishPreviewResponse | null>(null);
  const [selectedDiffPaths, setSelectedDiffPaths] = useState<Set<string>>(new Set());
  const [refreshEmbyPolish, setRefreshEmbyPolish] = useState(true);

  const auditMut = useMutation({ mutationFn: apiAuditAiNfoQuality });
  const polishPreviewMut = useMutation({ mutationFn: apiPreviewAiPolish });
  const polishApplyMut = useMutation({ mutationFn: apiApplyAiPolish });

  // ── Tab 2: Actor Alias state ──
  const [useAiActors, setUseAiActors] = useState(false);
  const [actorScanData, setActorScanData] = useState<ActorAliasScanResponse | null>(null);
  const [actorGroups, setActorGroups] = useState<ActorAliasGroupDto[]>([]);
  const [selectedActorGroupIds, setSelectedActorGroupIds] = useState<Set<string>>(new Set());
  const [refreshEmbyActors, setRefreshEmbyActors] = useState(true);

  const actorScanMut = useMutation({ mutationFn: (ai: boolean) => apiScanActorAliases(ai) });
  const actorApplyMut = useMutation({
    mutationFn: (payload: { groups: { target_name: string; aliases: string[] }[]; refresh: boolean }) =>
      apiApplyActorAliases(payload.groups, payload.refresh),
  });

  // ── Tab 3: Theme Collections state ──
  const [useAiThemes, setUseAiThemes] = useState(true);
  const [themeData, setThemeData] = useState<ThemeCollectionsResponse | null>(null);
  const [selectedThemeIds, setSelectedThemeIds] = useState<Set<string>>(new Set());
  const [expandedThemeIds, setExpandedThemeIds] = useState<Set<string>>(new Set());

  const themeProposeMut = useMutation({
    mutationFn: (ai: boolean) => apiProposeAiThemeCollections({ min_items: 2, use_ai: ai }),
  });
  const themeApplyMut = useMutation({
    mutationFn: (themes: { name: string; items: ThemeCollectionsResponse["themes"][number]["items"] }[]) =>
      apiApplyAiThemeCollections(themes, true),
  });

  // ── Tab 4: Taste Radar state ──
  const [useAiRadar, setUseAiRadar] = useState(true);
  const [radarData, setRadarData] = useState<TasteRadarResponse | null>(null);

  const radarMut = useMutation({ mutationFn: (ai: boolean) => apiBuildAiTasteRadar(ai) });

  const llmConfigured = statusQ.data?.llm_configured ?? false;

  const filteredAuditItems = useMemo(() => {
    if (!auditData) return [];
    if (issueFilter === "all") return auditData.items;
    return auditData.items.filter((it) => it.issues.includes(issueFilter));
  }, [auditData, issueFilter]);

  const invalidateAfterMutation = () => {
    queryClient.invalidateQueries({ queryKey: ["aiRollbackSnapshots"] });
    queryClient.invalidateQueries({ queryKey: ["aiBrainStatus"] });
    queryClient.invalidateQueries({ queryKey: ["unifiedLibraryPreview"] });
  };

  // ── Handlers ──
  const handleTestLlm = async (useDraft = false) => {
    setLlmTestBanner(null);
    try {
      const payload = useDraft
        ? {
            llm_url: llmUrlDraft.trim() || undefined,
            llm_model: llmModelDraft.trim() || undefined,
            llm_key: llmKeyDraft.trim() || undefined,
          }
        : undefined;
      const res = await testLlmMut.mutateAsync(payload);
      setLlmTestBanner({ ok: res.ok, message: res.message });
      if (res.ok) {
        showSuccess(res.message);
      } else {
        showError(res.message);
      }
    } catch (e) {
      const msg = `测试模型请求异常: ${e}`;
      setLlmTestBanner({ ok: false, message: msg });
      showError(msg);
    }
  };

  const handleSaveLlmConfig = async () => {
    const cleanUrl = llmUrlDraft.trim();
    const cleanModel = llmModelDraft.trim();
    if (!cleanUrl || !cleanModel) {
      showError("请填写 LLM API Host 与模型 ID");
      return;
    }
    try {
      const updated = await updateLlmMut.mutateAsync({
        llm_url: cleanUrl,
        llm_model: cleanModel,
        llm_key: llmKeyDraft.trim() || undefined,
      });
      queryClient.setQueryData(["aiBrainStatus"], updated);
      queryClient.invalidateQueries({ queryKey: getCurrentConfigQueryKey() });
      setLlmKeyDraft("");
      setLlmConfigOpen(false);
      showSuccess(`已保存 LLM 配置（${updated.llm_model}），与翻译 LLM 自动同步生效`);
    } catch (e) {
      showError(`保存 LLM 配置失败: ${e}`);
    }
  };

  const handleRollback = async (batchId: string) => {
    try {
      const res = await rollbackMut.mutateAsync(batchId);
      showSuccess(res.message);
      invalidateAfterMutation();
    } catch (e) {
      showError(`撤回快照失败: ${e}`);
    }
  };

  const handleRunAudit = async () => {
    setPolishPreview(null);
    try {
      const res = await auditMut.mutateAsync();
      setAuditData(res);
      setSelectedAuditPaths(new Set(res.items.slice(0, 5).map((x) => x.nfo_path)));
      queryClient.invalidateQueries({ queryKey: ["aiBrainStatus"] });
      if (res.problem_count === 0) {
        showSuccess(`全库 ${res.total_scanned} 部作品 NFO 质量均健康！`);
      } else {
        showInfo(`共扫描 ${res.total_scanned} 部，检出 ${res.problem_count} 部建议精修`);
      }
    } catch (e) {
      showError(`片库质检失败: ${e}`);
    }
  };

  const handleRunPolishPreview = async () => {
    const paths = Array.from(selectedAuditPaths).slice(0, 15);
    if (paths.length === 0) {
      showError("请先勾选至少 1 部待精修作品");
      return;
    }
    try {
      const res = await polishPreviewMut.mutateAsync({
        nfo_paths: paths,
        title_style: titleStyle,
        tag_mode: tagMode,
      });
      setPolishPreview(res);
      setSelectedDiffPaths(new Set(res.items.filter((x) => x.ok && x.changed_fields.length > 0).map((x) => x.nfo_path)));
      if (res.warning) {
        showInfo(res.warning);
      } else {
        showSuccess(`精修提案生成完成（成功 ${res.succeeded} / ${res.total}）`);
      }
    } catch (e) {
      showError(`AI 精修生成失败: ${e}`);
    }
  };

  const handleApplyPolish = async () => {
    if (!polishPreview) return;
    const chosen = polishPreview.items.filter((it) => it.ok && selectedDiffPaths.has(it.nfo_path));
    if (chosen.length === 0) {
      showError("请先勾选至少 1 部确认落盘的作品");
      return;
    }
    try {
      const res = await polishApplyMut.mutateAsync({
        items: chosen.map((it) => ({
          nfo_path: it.nfo_path,
          title: it.after.title,
          outline: it.after.outline,
          tag: it.after.tag,
          series: it.after.series,
          tagline: it.after.tagline,
        })),
        refresh_emby: refreshEmbyPolish,
      });
      showSuccess(res.message);
      setPolishPreview(null);
      setSelectedAuditPaths(new Set());
      invalidateAfterMutation();
      // Refresh audit list quietly so applied entries disappear
      auditMut.mutateAsync().then((fresh) => setAuditData(fresh)).catch(() => {});
    } catch (e) {
      showError(`写入 NFO 失败: ${e}`);
    }
  };

  const handleScanActors = async () => {
    try {
      const res = await actorScanMut.mutateAsync(useAiActors && llmConfigured);
      setActorScanData(res);
      setActorGroups(res.groups);
      setSelectedActorGroupIds(new Set(res.groups.map((g) => g.group_id)));
      if (res.split_groups_count === 0) {
        showSuccess("未发现分裂演员名，片库演员表非常整齐！");
      } else {
        showInfo(`检出 ${res.split_groups_count} 组疑似分裂演员名`);
      }
    } catch (e) {
      showError(`演员扫描失败: ${e}`);
    }
  };

  const handleApplyActors = async () => {
    const chosen = actorGroups.filter((g) => selectedActorGroupIds.has(g.group_id) && g.target_name.trim());
    if (chosen.length === 0) {
      showError("请勾选至少 1 组待合并演员");
      return;
    }
    try {
      const res = await actorApplyMut.mutateAsync({
        groups: chosen.map((g) => ({
          target_name: g.target_name.trim(),
          aliases: g.variants.map((v) => v.name).filter((n) => n !== g.target_name.trim()),
        })),
        refresh: refreshEmbyActors,
      });
      showSuccess(res.message);
      invalidateAfterMutation();
      // Refresh scan
      actorScanMut
        .mutateAsync(false)
        .then((fresh) => {
          setActorScanData(fresh);
          setActorGroups(fresh.groups);
          setSelectedActorGroupIds(new Set(fresh.groups.map((g) => g.group_id)));
        })
        .catch(() => {});
    } catch (e) {
      showError(`演员合并失败: ${e}`);
    }
  };

  const handleProposeThemes = async () => {
    try {
      const res = await themeProposeMut.mutateAsync(useAiThemes && llmConfigured);
      setThemeData(res);
      setSelectedThemeIds(new Set(res.themes.filter((t) => t.emby_matched_count >= 1).map((t) => t.theme_id)));
      if (res.themes.length === 0) {
        showInfo("片库样本偏少，暂未生成满足门槛的主题合集");
      } else {
        showSuccess(`生成 ${res.themes.length} 个主题合集提案`);
      }
    } catch (e) {
      showError(`主题策展生成失败: ${e}`);
    }
  };

  const handleApplyThemes = async () => {
    if (!themeData) return;
    const chosen = themeData.themes.filter((t) => selectedThemeIds.has(t.theme_id));
    if (chosen.length === 0) {
      showError("请先勾选至少 1 个主题合集");
      return;
    }
    try {
      const res = await themeApplyMut.mutateAsync(chosen.map((t) => ({ name: t.name, items: t.items })));
      showSuccess(res.message);
    } catch (e) {
      showError(`同步 Emby 主题合集失败: ${e}`);
    }
  };

  const handleBuildRadar = async () => {
    try {
      const res = await radarMut.mutateAsync(useAiRadar && llmConfigured);
      setRadarData(res);
      showSuccess("个人品味画像分析完成");
    } catch (e) {
      showError(`品味雷达分析失败: ${e}`);
    }
  };

  const tabs: { id: AiBrainTab; label: string; icon: React.ReactNode }[] = [
    { id: "polish", label: "质检精修", icon: <SparklesIcon sx={{ fontSize: 14 }} /> },
    { id: "actors", label: "演员归一", icon: <UsersIcon sx={{ fontSize: 14 }} /> },
    { id: "themes", label: "主题策展", icon: <LayersIcon sx={{ fontSize: 14 }} /> },
    { id: "radar", label: "口味雷达", icon: <ZapIcon sx={{ fontSize: 14 }} /> },
  ];

  const snapshots = snapshotsQ.data ?? [];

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
            borderRadius: isMobile ? 0 : "22px",
            bgcolor: tokens.bg,
            maxHeight: isMobile ? "100dvh" : "90dvh",
          },
        },
      }}
    >
      {/* Header */}
      <DialogTitle
        sx={{
          px: 2.25,
          py: 1.5,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1,
          borderBottom: `1px solid ${tokens.border}`,
          bgcolor: tokens.surface,
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
          <Box
            sx={{
              width: 32,
              height: 32,
              borderRadius: "10px",
              background: "linear-gradient(135deg, #2563eb 0%, #7c3aed 100%)",
              color: "#fff",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <SparklesIcon sx={{ fontSize: 17 }} />
          </Box>
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 800, lineHeight: 1.2 }}>
              AI 私人片库大脑
            </Typography>
            <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block" }}>
              质检精修 · 演员归一 · 主题策展 · 口味雷达（全手动按需触发）
            </Typography>
          </Box>
        </Box>
        <IconButton size="small" onClick={onClose} aria-label="关闭">
          <CloseIcon sx={{ fontSize: 18 }} />
        </IconButton>
      </DialogTitle>

      <DialogContent sx={{ p: { xs: 1.5, sm: 2.25 }, display: "flex", flexDirection: "column", gap: 1.5 }}>
        {/* LLM Status & Rollback Strip */}
        <Box
          sx={{
            p: 1.25,
            borderRadius: "16px",
            bgcolor: tokens.surface,
            border: `1px solid ${tokens.border}`,
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1,
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 0.75, minWidth: 0 }}>
            {statusQ.isPending ? (
              <Chip
                size="small"
                icon={<CircularProgress size={11} color="inherit" />}
                label="读取模型状态..."
                sx={{ height: 24, fontSize: "0.7rem", fontWeight: 600, bgcolor: tokens.surfaceSubtle }}
              />
            ) : statusQ.isError ? (
              <Chip
                size="small"
                label="状态获取失败（点击重试）"
                onClick={() => statusQ.refetch()}
                sx={{
                  height: 24,
                  fontSize: "0.7rem",
                  fontWeight: 700,
                  bgcolor: "rgba(225, 29, 72, 0.12)",
                  color: tokens.err,
                  cursor: "pointer",
                }}
              />
            ) : (
              <Chip
                size="small"
                label={
                  llmConfigured
                    ? `LLM 已接入 · ${statusQ.data?.llm_model || "已配置"}`
                    : "未配 LLM（0-Token 扫描仍可用）"
                }
                onClick={() => setLlmConfigOpen((v) => !v)}
                sx={{
                  height: 24,
                  fontSize: "0.7rem",
                  fontWeight: 700,
                  cursor: "pointer",
                  bgcolor: llmConfigured ? "rgba(5, 150, 105, 0.12)" : "rgba(217, 119, 6, 0.14)",
                  color: llmConfigured ? tokens.ok : tokens.warn,
                }}
              />
            )}
            {statusQ.data && statusQ.data.total_library_nfos >= 0 && (
              <Typography variant="caption" className="mono" color="text.secondary">
                片库 {statusQ.data.total_library_nfos} 部
              </Typography>
            )}
          </Box>

          <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 0.65 }}>
            <Button
              size="small"
              variant="outlined"
              disabled={testLlmMut.isPending}
              onClick={() => handleTestLlm(false)}
              sx={{ borderRadius: 999, fontSize: "0.72rem", py: 0.25 }}
            >
              {testLlmMut.isPending ? "测试中..." : "测试模型"}
            </Button>
            <Button
              size="small"
              variant={llmConfigOpen ? "contained" : "outlined"}
              onClick={() => {
                setLlmConfigOpen((v) => !v);
                setSnapshotsOpen(false);
              }}
              sx={{
                borderRadius: 999,
                fontSize: "0.72rem",
                py: 0.25,
                ...(llmConfigOpen ? { color: "#ffffff", "&:hover": { color: "#ffffff" } } : {}),
              }}
            >
              配置 LLM
            </Button>
            <Button
              size="small"
              variant={snapshotsOpen ? "contained" : "outlined"}
              startIcon={<HistoryIcon sx={{ fontSize: 13 }} />}
              onClick={() => {
                setSnapshotsOpen((v) => !v);
                setLlmConfigOpen(false);
              }}
              sx={{
                borderRadius: 999,
                fontSize: "0.72rem",
                py: 0.25,
                ...(snapshotsOpen ? { color: "#ffffff", "&:hover": { color: "#ffffff" } } : {}),
              }}
            >
              回滚快照 ({snapshots.length})
            </Button>
          </Box>
        </Box>

        {/* Persistent LLM Test Result Banner */}
        {llmTestBanner && (
          <Alert
            severity={llmTestBanner.ok ? "success" : "error"}
            onClose={() => setLlmTestBanner(null)}
            sx={{ borderRadius: "14px", py: 0.35, wordBreak: "break-word" }}
          >
            <Typography variant="caption" sx={{ fontWeight: 600 }}>
              {llmTestBanner.message}
            </Typography>
          </Alert>
        )}

        {/* Collapsible Inline LLM Quick-Config Panel */}
        <Collapse in={llmConfigOpen}>
          <Box
            sx={{
              p: 1.5,
              borderRadius: "16px",
              bgcolor: tokens.surface,
              border: `1px solid ${tokens.accent}`,
              display: "flex",
              flexDirection: "column",
              gap: 1.15,
            }}
          >
            <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 0.75 }}>
              <Typography variant="caption" sx={{ fontWeight: 800 }}>
                AI 模型快捷配置（与「设置 → 翻译 LLM」自动共用）
              </Typography>
              {statusQ.data?.llm_key_set && (
                <Chip
                  size="small"
                  label={`已存 Key: ${statusQ.data.llm_key_masked || "****"}`}
                  sx={{ height: 20, fontSize: "0.64rem", bgcolor: "rgba(5,150,105,0.12)", color: tokens.ok, fontWeight: 700 }}
                />
              )}
            </Box>

            {/* 1-Click Presets */}
            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.55 }}>
              {(
                [
                  { label: "DeepSeek Flash", url: "https://api.deepseek.com/v1", model: "deepseek-flash" },
                  { label: "DeepSeek V3", url: "https://api.deepseek.com/v1", model: "deepseek-chat" },
                  { label: "DeepSeek R1", url: "https://api.deepseek.com/v1", model: "deepseek-reasoner" },
                  {
                    label: "Gemini 兼容",
                    url: "https://generativelanguage.googleapis.com/v1beta/openai/",
                    model: "gemini-2.5-flash",
                  },
                  { label: "OpenAI", url: "https://api.openai.com/v1", model: "gpt-4o-mini" },
                  { label: "本机 Ollama", url: "http://host.docker.internal:11434/v1", model: "qwen2.5:7b" },
                ] as const
              ).map((preset) => (
                <Chip
                  key={preset.label}
                  size="small"
                  label={preset.label}
                  onClick={() => {
                    setLlmUrlDraft(preset.url);
                    setLlmModelDraft(preset.model);
                  }}
                  sx={{
                    height: 23,
                    fontSize: "0.67rem",
                    fontWeight: 600,
                    bgcolor: tokens.surfaceSubtle,
                    "&:hover": { bgcolor: tokens.active, color: tokens.accent },
                  }}
                />
              ))}
            </Box>

            <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1.35fr 1fr 1.15fr" }, gap: 1 }}>
              <TextField
                size="small"
                label="LLM API Host"
                placeholder="https://api.deepseek.com/v1"
                value={llmUrlDraft}
                onChange={(e) => setLlmUrlDraft(e.target.value)}
                slotProps={{ input: { className: "mono" } }}
              />
              <TextField
                size="small"
                label="模型 ID"
                placeholder="deepseek-chat / gpt-4o-mini"
                value={llmModelDraft}
                onChange={(e) => setLlmModelDraft(e.target.value)}
                slotProps={{ input: { className: "mono" } }}
              />
              <TextField
                size="small"
                type="password"
                label="LLM API Key"
                placeholder={statusQ.data?.llm_key_set ? "留空保持当前已保存密钥" : "sk-...（本机 Ollama 可留空）"}
                value={llmKeyDraft}
                onChange={(e) => setLlmKeyDraft(e.target.value)}
                slotProps={{ input: { className: "mono" } }}
              />
            </Box>

            <Box sx={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 0.75 }}>
              <Button
                size="small"
                variant="outlined"
                disabled={testLlmMut.isPending}
                onClick={() => handleTestLlm(true)}
                sx={{ borderRadius: 999, fontSize: "0.72rem" }}
              >
                {testLlmMut.isPending ? "测通中..." : "测试当前填写"}
              </Button>
              <Button
                size="small"
                variant="contained"
                disabled={updateLlmMut.isPending}
                onClick={handleSaveLlmConfig}
                sx={{
                  borderRadius: 999,
                  fontSize: "0.72rem",
                  fontWeight: 700,
                  color: "#ffffff",
                  "&:hover": { color: "#ffffff" },
                }}
              >
                {updateLlmMut.isPending ? "保存中..." : "保存并立即生效"}
              </Button>
            </Box>
          </Box>
        </Collapse>

        {/* Collapsible Rollback Snapshots Drawer */}
        <Collapse in={snapshotsOpen}>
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
            <Typography variant="caption" sx={{ fontWeight: 700, color: "text.secondary" }}>
              历史 NFO 修改快照（每次批量精修或合并演员前自动生成，支持 1 秒无损还原）
            </Typography>
            {snapshots.length === 0 ? (
              <Typography variant="caption" color="text.disabled">
                暂无历史快照。执行 AI 精修或演员合并后会自动记录在此。
              </Typography>
            ) : (
              snapshots.slice(0, 8).map((snap) => (
                <Box
                  key={snap.batch_id}
                  sx={{
                    p: 1,
                    borderRadius: "12px",
                    bgcolor: tokens.surfaceSubtle,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 1,
                  }}
                >
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="caption" sx={{ fontWeight: 700, display: "block" }}>
                      {snap.label}（{snap.count} 个文件）
                    </Typography>
                    <Typography variant="caption" className="mono" color="text.disabled" sx={{ fontSize: "0.66rem" }}>
                      {snap.created_at} · {snap.batch_id}
                    </Typography>
                  </Box>
                  <Button
                    size="small"
                    variant="outlined"
                    color="warning"
                    disabled={rollbackMut.isPending}
                    onClick={() => handleRollback(snap.batch_id)}
                    sx={{ borderRadius: 999, fontSize: "0.7rem", flexShrink: 0 }}
                  >
                    一键撤回
                  </Button>
                </Box>
              ))
            )}
          </Box>
        </Collapse>

        {/* 4-Tab Segmented Switch */}
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
            p: 0.45,
            borderRadius: "16px",
            bgcolor: tokens.surfaceSubtle,
            border: `1px solid ${tokens.border}`,
            gap: 0.45,
          }}
        >
          {tabs.map((t) => {
            const active = tab === t.id;
            return (
              <Button
                key={t.id}
                size="small"
                variant={active ? "contained" : "text"}
                onClick={() => setTab(t.id)}
                sx={{
                  borderRadius: "12px",
                  py: 0.75,
                  px: 0.5,
                  minWidth: 0,
                  fontSize: { xs: "0.72rem", sm: "0.78rem" },
                  fontWeight: active ? 700 : 600,
                  boxShadow: "none",
                  gap: 0.45,
                  bgcolor: active ? tokens.accent : "transparent",
                  color: active ? "#ffffff" : "text.secondary",
                  "&:hover": {
                    bgcolor: active ? tokens.accent : tokens.hover,
                    color: active ? "#ffffff" : "text.primary",
                  },
                }}
              >
                {!isMobile && t.icon}
                <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {t.label}
                </Box>
              </Button>
            );
          })}
        </Box>

        {/* ═══════════════════════ TAB 1: 质检精修 ═══════════════════════ */}
        {tab === "polish" && (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
            {/* Control Card */}
            <Box
              sx={{
                p: 1.75,
                borderRadius: "18px",
                bgcolor: tokens.surface,
                border: `1px solid ${tokens.border}`,
                display: "flex",
                flexDirection: "column",
                gap: 1.25,
              }}
            >
              <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                <Box>
                  <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>
                    0-Token 全库质检 & AI 批量精修
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    先零费用找出英文污染、日文残留、广告乱码、疑似串台与标签爆炸作品，再按需挑片让 AI 润色预览
                  </Typography>
                </Box>
                <Button
                  variant="contained"
                  size="small"
                  startIcon={auditMut.isPending ? <CircularProgress size={13} color="inherit" /> : <RefreshIcon sx={{ fontSize: 14 }} />}
                  disabled={auditMut.isPending}
                  onClick={handleRunAudit}
                  sx={{
                    borderRadius: 999,
                    px: 2,
                    fontWeight: 700,
                    color: "#ffffff",
                    "&:hover": { color: "#ffffff" },
                  }}
                >
                  {auditMut.isPending ? "扫描中..." : "开始 0-Token 质检"}
                </Button>
              </Box>

              {/* Style Options */}
              <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1, alignItems: "center" }}>
                <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
                  精修风格:
                </Typography>
                {(
                  [
                    { id: "concise", label: "自然精炼中文（推荐）" },
                    { id: "faithful", label: "忠实原意直译" },
                  ] as const
                ).map((s) => {
                  const active = titleStyle === s.id;
                  return (
                    <Chip
                      key={s.id}
                      size="small"
                      label={s.label}
                      onClick={() => setTitleStyle(s.id)}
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
                <Divider orientation="vertical" flexItem sx={{ mx: 0.25 }} />
                {(
                  [
                    { id: "standardize", label: "精简标准标签 5~8（推荐）" },
                    { id: "dedup_only", label: "温和去重" },
                  ] as const
                ).map((m) => {
                  const active = tagMode === m.id;
                  return (
                    <Chip
                      key={m.id}
                      size="small"
                      label={m.label}
                      onClick={() => setTagMode(m.id)}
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

            {/* Diff Review View (when preview is active) */}
            {polishPreview ? (
              <Box sx={{ display: "flex", flexDirection: "column", gap: 1.25 }}>
                <Box
                  sx={{
                    p: 1.5,
                    borderRadius: "16px",
                    bgcolor: "rgba(37, 99, 235, 0.08)",
                    border: `1px solid ${tokens.accent}`,
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 1,
                  }}
                >
                  <Box>
                    <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>
                      AI 精修 Diff 审阅（成功 {polishPreview.succeeded} / {polishPreview.total}）
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      确认前尚未改动任何本地文件；落盘前将自动生成字节级回滚快照
                    </Typography>
                  </Box>
                  <Button
                    size="small"
                    variant="outlined"
                    onClick={() => setPolishPreview(null)}
                    sx={{ borderRadius: 999 }}
                  >
                    返回质检列表
                  </Button>
                </Box>

                {polishPreview.warning && (
                  <Alert severity="warning" sx={{ borderRadius: "14px" }}>
                    {polishPreview.warning}
                  </Alert>
                )}

                {polishPreview.items.map((diff) => {
                  const checked = selectedDiffPaths.has(diff.nfo_path);
                  return (
                    <Box
                      key={diff.nfo_path}
                      sx={{
                        p: 1.5,
                        borderRadius: "16px",
                        bgcolor: tokens.surface,
                        border: `1px solid ${checked ? tokens.accent : tokens.border}`,
                        display: "flex",
                        flexDirection: "column",
                        gap: 1,
                      }}
                    >
                      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                        <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
                          <Checkbox
                            size="small"
                            checked={checked}
                            disabled={!diff.ok}
                            onChange={(e) => {
                              const next = new Set(selectedDiffPaths);
                              if (e.target.checked) next.add(diff.nfo_path);
                              else next.delete(diff.nfo_path);
                              setSelectedDiffPaths(next);
                            }}
                            sx={{ p: 0.35 }}
                          />
                          <Typography variant="subtitle2" className="mono" sx={{ fontWeight: 800 }}>
                            {diff.number}
                          </Typography>
                          {diff.actor && (
                            <Typography variant="caption" color="text.secondary" noWrap>
                              {diff.actor}
                            </Typography>
                          )}
                        </Box>
                        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.5 }}>
                          {diff.ok ? (
                            diff.changed_fields.map((f) => (
                              <Chip
                                key={f}
                                size="small"
                                label={`改 ${FIELD_LABELS[f] || f}`}
                                sx={{
                                  height: 20,
                                  fontSize: "0.64rem",
                                  fontWeight: 700,
                                  bgcolor: "rgba(5, 150, 105, 0.12)",
                                  color: tokens.ok,
                                }}
                              />
                            ))
                          ) : (
                            <Chip
                              size="small"
                              label="生成失败"
                              sx={{ height: 20, fontSize: "0.64rem", bgcolor: "rgba(225, 29, 72, 0.12)", color: tokens.err }}
                            />
                          )}
                        </Box>
                      </Box>

                      {!diff.ok ? (
                        <Typography variant="caption" sx={{ color: tokens.err }}>
                          {diff.error}
                        </Typography>
                      ) : diff.changed_fields.length === 0 ? (
                        <Typography variant="caption" color="text.secondary">
                          AI 判定本片原字段已较规范，无须修改。
                        </Typography>
                      ) : (
                        <Box sx={{ display: "flex", flexDirection: "column", gap: 0.85 }}>
                          {diff.changed_fields.map((fieldKey) => {
                            const key = fieldKey as keyof typeof diff.before;
                            return (
                              <Box
                                key={fieldKey}
                                sx={{
                                  p: 1,
                                  borderRadius: "12px",
                                  bgcolor: tokens.surfaceSubtle,
                                  display: "flex",
                                  flexDirection: "column",
                                  gap: 0.45,
                                }}
                              >
                                <Typography variant="caption" sx={{ fontWeight: 700, color: "text.secondary" }}>
                                  {FIELD_LABELS[fieldKey] || fieldKey}
                                </Typography>
                                {diff.before[key] && (
                                  <Box
                                    sx={{
                                      px: 1,
                                      py: 0.5,
                                      borderRadius: "8px",
                                      bgcolor: "rgba(225, 29, 72, 0.08)",
                                      color: "text.secondary",
                                      fontSize: "0.75rem",
                                      lineHeight: 1.45,
                                      wordBreak: "break-word",
                                    }}
                                  >
                                    <Box component="span" sx={{ fontWeight: 700, color: tokens.err, mr: 0.75 }}>
                                      改前
                                    </Box>
                                    {diff.before[key]}
                                  </Box>
                                )}
                                <Box
                                  sx={{
                                    px: 1,
                                    py: 0.5,
                                    borderRadius: "8px",
                                    bgcolor: "rgba(5, 150, 105, 0.1)",
                                    color: "text.primary",
                                    fontSize: "0.76rem",
                                    fontWeight: 600,
                                    lineHeight: 1.45,
                                    wordBreak: "break-word",
                                  }}
                                >
                                  <Box component="span" sx={{ fontWeight: 700, color: tokens.ok, mr: 0.75 }}>
                                    改后
                                  </Box>
                                  {diff.after[key]}
                                </Box>
                              </Box>
                            );
                          })}
                        </Box>
                      )}
                    </Box>
                  );
                })}

                {/* Apply Bar */}
                <Box
                  sx={{
                    p: 1.5,
                    borderRadius: "16px",
                    bgcolor: tokens.surface,
                    border: `1px solid ${tokens.border}`,
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 1,
                  }}
                >
                  <FormControlLabel
                    control={
                      <Switch
                        size="small"
                        checked={refreshEmbyPolish}
                        onChange={(e) => setRefreshEmbyPolish(e.target.checked)}
                      />
                    }
                    label={<Typography variant="caption">落盘后通知 Emby 刷新</Typography>}
                    sx={{ m: 0 }}
                  />
                  <Button
                    variant="contained"
                    size="small"
                    startIcon={polishApplyMut.isPending ? <CircularProgress size={13} color="inherit" /> : <CheckIcon sx={{ fontSize: 14 }} />}
                    disabled={selectedDiffPaths.size === 0 || polishApplyMut.isPending}
                    onClick={handleApplyPolish}
                    sx={{
                      borderRadius: 999,
                      px: 2,
                      fontWeight: 700,
                      color: "#ffffff",
                      "&:hover": { color: "#ffffff" },
                    }}
                  >
                    {polishApplyMut.isPending ? "写入中..." : `确认写入 NFO（${selectedDiffPaths.size} 部）`}
                  </Button>
                </Box>
              </Box>
            ) : auditData ? (
              <Box sx={{ display: "flex", flexDirection: "column", gap: 1.25 }}>
                {/* KPI + Filter Bar */}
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
                  <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                    <Typography variant="caption" className="mono" sx={{ fontWeight: 700 }}>
                      已扫描 {auditData.total_scanned} 部 · 健康 {auditData.healthy_count} 部 · 待修 {auditData.problem_count} 部
                    </Typography>
                    <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.6 }}>
                      <Button
                        size="small"
                        variant="outlined"
                        onClick={() => setSelectedAuditPaths(new Set(filteredAuditItems.slice(0, 5).map((x) => x.nfo_path)))}
                        sx={{ borderRadius: 999, fontSize: "0.7rem", py: 0.2 }}
                      >
                        选前 5 部
                      </Button>
                      <Button
                        size="small"
                        variant="outlined"
                        onClick={() => setSelectedAuditPaths(new Set(filteredAuditItems.slice(0, 15).map((x) => x.nfo_path)))}
                        sx={{ borderRadius: 999, fontSize: "0.7rem", py: 0.2 }}
                      >
                        选前 15 部
                      </Button>
                      <Button
                        size="small"
                        variant="outlined"
                        onClick={() => setSelectedAuditPaths(new Set())}
                        sx={{ borderRadius: 999, fontSize: "0.7rem", py: 0.2 }}
                      >
                        清空
                      </Button>
                      <Button
                        size="small"
                        variant="contained"
                        startIcon={
                          polishPreviewMut.isPending ? (
                            <CircularProgress size={13} color="inherit" />
                          ) : (
                            <SparklesIcon sx={{ fontSize: 13 }} />
                          )
                        }
                        disabled={!llmConfigured || selectedAuditPaths.size === 0 || polishPreviewMut.isPending}
                        onClick={handleRunPolishPreview}
                        sx={{
                          borderRadius: 999,
                          fontSize: "0.72rem",
                          fontWeight: 700,
                          color: "#ffffff",
                          "&:hover": { color: "#ffffff" },
                        }}
                      >
                        {polishPreviewMut.isPending
                          ? "AI 精修中..."
                          : `AI 精修已选 (${Math.min(selectedAuditPaths.size, 15)})`}
                      </Button>
                    </Box>
                  </Box>

                  {!llmConfigured && auditData.problem_count > 0 && (
                    <Alert severity="info" sx={{ borderRadius: "12px", py: 0.25 }}>
                      尚未配置 LLM API（支持 DeepSeek / Gemini / OpenAI / 本地 Ollama）。请先到「设置 → 命名模板、翻译与刮削风格」填写 LLM 地址与密钥即可一键 AI 精修。
                    </Alert>
                  )}

                  {/* Issue Filter Chips */}
                  <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.55 }}>
                    <Chip
                      size="small"
                      label={`全部待修 (${auditData.problem_count})`}
                      onClick={() => setIssueFilter("all")}
                      sx={{
                        height: 24,
                        fontSize: "0.7rem",
                        fontWeight: issueFilter === "all" ? 700 : 500,
                        bgcolor: issueFilter === "all" ? tokens.accent : tokens.surfaceSubtle,
                        color: issueFilter === "all" ? "#ffffff" : "text.secondary",
                        "&:hover": { bgcolor: issueFilter === "all" ? tokens.accent : tokens.hover },
                      }}
                    />
                    {(Object.keys(ISSUE_META) as AuditIssueCode[]).map((code) => {
                      const cnt = auditData.counts_by_issue[code] ?? 0;
                      if (cnt === 0) return null;
                      const active = issueFilter === code;
                      return (
                        <Chip
                          key={code}
                          size="small"
                          label={`${ISSUE_META[code].label} (${cnt})`}
                          onClick={() => setIssueFilter(code)}
                          sx={{
                            height: 24,
                            fontSize: "0.7rem",
                            fontWeight: active ? 700 : 500,
                            bgcolor: active ? tokens.accent : ISSUE_META[code].bg,
                            color: active ? "#ffffff" : ISSUE_META[code].color,
                            "&:hover": { bgcolor: active ? tokens.accent : ISSUE_META[code].bg },
                          }}
                        />
                      );
                    })}
                  </Box>
                </Box>

                {filteredAuditItems.length === 0 ? (
                  <Alert severity="success" sx={{ borderRadius: "14px" }}>
                    当前筛选分类下没有异常作品，元数据状态良好！
                  </Alert>
                ) : (
                  <Box sx={{ display: "flex", flexDirection: "column", gap: 0.85 }}>
                    {filteredAuditItems.slice(0, 80).map((it) => {
                      const checked = selectedAuditPaths.has(it.nfo_path);
                      return (
                        <Box
                          key={it.nfo_path}
                          onClick={() => {
                            const next = new Set(selectedAuditPaths);
                            if (checked) next.delete(it.nfo_path);
                            else if (next.size < 15) next.add(it.nfo_path);
                            else showInfo("单次 AI 批量精修最多勾选 15 部，建议分批预览确认");
                            setSelectedAuditPaths(next);
                          }}
                          sx={{
                            p: 1.35,
                            borderRadius: "15px",
                            bgcolor: tokens.surface,
                            border: `1px solid ${checked ? tokens.accent : tokens.border}`,
                            cursor: "pointer",
                            display: "flex",
                            alignItems: "flex-start",
                            gap: 1,
                          }}
                        >
                          <Checkbox size="small" checked={checked} sx={{ p: 0.25, mt: 0.1 }} />
                          <Box sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 0.4 }}>
                            <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 0.55 }}>
                              <Typography variant="subtitle2" className="mono" sx={{ fontWeight: 800 }}>
                                {it.number}
                              </Typography>
                              {it.issues.map((code) => (
                                <Chip
                                  key={code}
                                  size="small"
                                  label={ISSUE_META[code]?.label || code}
                                  sx={{
                                    height: 19,
                                    fontSize: "0.62rem",
                                    fontWeight: 700,
                                    bgcolor: ISSUE_META[code]?.bg || tokens.surfaceSubtle,
                                    color: ISSUE_META[code]?.color || "text.secondary",
                                  }}
                                />
                              ))}
                              <Typography variant="caption" className="mono" color="text.disabled" sx={{ ml: "auto" }}>
                                健康度 {it.health_score}
                              </Typography>
                            </Box>
                            <Typography variant="body2" sx={{ fontWeight: 600, lineHeight: 1.35, wordBreak: "break-word" }}>
                              {it.title || "(空标题)"}
                            </Typography>
                            <Typography variant="caption" color="text.secondary">
                              {it.reasons.join(" · ")}
                            </Typography>
                          </Box>
                        </Box>
                      );
                    })}
                  </Box>
                )}
              </Box>
            ) : (
              <Alert severity="info" sx={{ borderRadius: "16px" }}>
                点击上方「开始 0-Token 质检」，零费用扫描整个片库（仓库 C + 整理库 B）的所有 NFO，一键揪出英文标题、日文残留、网址乱码、疑似串台和标签堆砌作品。
              </Alert>
            )}
          </Box>
        )}

        {/* ═══════════════════════ TAB 2: 演员归一 ═══════════════════════ */}
        {tab === "actors" && (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
            <Box
              sx={{
                p: 1.75,
                borderRadius: "18px",
                bgcolor: tokens.surface,
                border: `1px solid ${tokens.border}`,
                display: "flex",
                flexDirection: "column",
                gap: 1.1,
              }}
            >
              <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                <Box>
                  <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>
                    演员别名归一与合并中心
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    自动合并同一位演员的简繁异体、日本新字体、内置别名映射，可选调用 AI 识别英文艺名与旧艺名
                  </Typography>
                </Box>
                <Button
                  variant="contained"
                  size="small"
                  startIcon={actorScanMut.isPending ? <CircularProgress size={13} color="inherit" /> : <UsersIcon sx={{ fontSize: 14 }} />}
                  disabled={actorScanMut.isPending}
                  onClick={handleScanActors}
                  sx={{
                    borderRadius: 999,
                    px: 2,
                    fontWeight: 700,
                    color: "#ffffff",
                    "&:hover": { color: "#ffffff" },
                  }}
                >
                  {actorScanMut.isPending ? "扫描中..." : "扫描分裂演员"}
                </Button>
              </Box>
              <FormControlLabel
                control={
                  <Switch
                    size="small"
                    checked={useAiActors && llmConfigured}
                    disabled={!llmConfigured}
                    onChange={(e) => setUseAiActors(e.target.checked)}
                  />
                }
                label={
                  <Typography variant="caption" color={llmConfigured ? "text.primary" : "text.disabled"}>
                    同时调用 AI 识别英文艺名与历史曾用名（如 Yua Mikami / 鬼頭桃菜 → 三上悠亚）
                  </Typography>
                }
                sx={{ m: 0 }}
              />
            </Box>

            {actorScanData ? (
              <>
                <Box sx={{ px: 0.5, display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                  <Typography variant="caption" className="mono" color="text.secondary">
                    共扫描 {actorScanData.total_movies} 部作品 · {actorScanData.total_unique_actors} 个演员名 · 发现 {actorGroups.length} 组分裂
                  </Typography>
                  {actorScanData.ai_message && (
                    <Typography variant="caption" color="text.secondary">
                      {actorScanData.ai_message}
                    </Typography>
                  )}
                </Box>

                {actorGroups.length === 0 ? (
                  <Alert severity="success" sx={{ borderRadius: "14px" }}>
                    未检测到需要合并的分裂演员名，你的 Emby 演员墙已经非常干净！
                  </Alert>
                ) : (
                  <>
                    <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
                      {actorGroups.map((g) => {
                        const checked = selectedActorGroupIds.has(g.group_id);
                        return (
                          <Box
                            key={g.group_id}
                            sx={{
                              p: 1.5,
                              borderRadius: "16px",
                              bgcolor: tokens.surface,
                              border: `1px solid ${checked ? tokens.accent : tokens.border}`,
                              display: "flex",
                              flexDirection: "column",
                              gap: 1,
                            }}
                          >
                            <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 0.75 }}>
                              <Checkbox
                                size="small"
                                checked={checked}
                                onChange={(e) => {
                                  const next = new Set(selectedActorGroupIds);
                                  if (e.target.checked) next.add(g.group_id);
                                  else next.delete(g.group_id);
                                  setSelectedActorGroupIds(next);
                                }}
                                sx={{ p: 0.25 }}
                              />
                              <TextField
                                size="small"
                                label="统一标准名"
                                value={g.target_name}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setActorGroups((prev) =>
                                    prev.map((x) => (x.group_id === g.group_id ? { ...x, target_name: val } : x)),
                                  );
                                }}
                                sx={{ width: { xs: 165, sm: 210 } }}
                              />
                              <Chip
                                size="small"
                                label={g.source === "ai" ? "AI 识别" : "0-Token 规则"}
                                sx={{
                                  height: 21,
                                  fontSize: "0.65rem",
                                  fontWeight: 700,
                                  bgcolor: g.source === "ai" ? "rgba(124, 58, 237, 0.12)" : tokens.active,
                                  color: g.source === "ai" ? "#7c3aed" : tokens.accent,
                                }}
                              />
                              <Typography variant="caption" className="mono" color="text.secondary" sx={{ ml: "auto" }}>
                                涉及 {g.affected_movies} 部
                              </Typography>
                            </Box>

                            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.6, pl: { xs: 0, sm: 3.5 } }}>
                              {g.variants.map((v) => (
                                <Chip
                                  key={v.name}
                                  size="small"
                                  label={`${v.name} (${v.count})`}
                                  onClick={() =>
                                    setActorGroups((prev) =>
                                      prev.map((x) => (x.group_id === g.group_id ? { ...x, target_name: v.name } : x)),
                                    )
                                  }
                                  sx={{
                                    height: 22,
                                    fontSize: "0.68rem",
                                    bgcolor: v.name === g.target_name ? "rgba(5, 150, 105, 0.14)" : tokens.surfaceSubtle,
                                    color: v.name === g.target_name ? tokens.ok : "text.secondary",
                                    fontWeight: v.name === g.target_name ? 700 : 500,
                                  }}
                                />
                              ))}
                            </Box>
                            {g.reason && (
                              <Typography variant="caption" color="text.disabled" sx={{ pl: { xs: 0, sm: 3.5 } }}>
                                {g.reason}（点击任意别名标签可直接设为目标标准名）
                              </Typography>
                            )}
                          </Box>
                        );
                      })}
                    </Box>

                    <Box
                      sx={{
                        p: 1.5,
                        borderRadius: "16px",
                        bgcolor: tokens.surface,
                        border: `1px solid ${tokens.border}`,
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 1,
                      }}
                    >
                      <FormControlLabel
                        control={
                          <Switch
                            size="small"
                            checked={refreshEmbyActors}
                            onChange={(e) => setRefreshEmbyActors(e.target.checked)}
                          />
                        }
                        label={<Typography variant="caption">合并后刷新 Emby 演员墙</Typography>}
                        sx={{ m: 0 }}
                      />
                      <Button
                        variant="contained"
                        size="small"
                        startIcon={actorApplyMut.isPending ? <CircularProgress size={13} color="inherit" /> : <CheckIcon sx={{ fontSize: 14 }} />}
                        disabled={selectedActorGroupIds.size === 0 || actorApplyMut.isPending}
                        onClick={handleApplyActors}
                        sx={{
                          borderRadius: 999,
                          px: 2,
                          fontWeight: 700,
                          color: "#ffffff",
                          "&:hover": { color: "#ffffff" },
                        }}
                      >
                        {actorApplyMut.isPending ? "合并中..." : `一键合并已选 (${selectedActorGroupIds.size} 组)`}
                      </Button>
                    </Box>
                  </>
                )}
              </>
            ) : (
              <Alert severity="info" sx={{ borderRadius: "16px" }}>
                点击「扫描分裂演员」，快速找出如 `三上悠亜` / `三上悠亞` / `三上悠亚` 等分散在 Emby 演员墙上的重复头像，确认后一键写入 NFO 并支持快照撤回。
              </Alert>
            )}
          </Box>
        )}

        {/* ═══════════════════════ TAB 3: 主题策展 ═══════════════════════ */}
        {tab === "themes" && (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
            <Box
              sx={{
                p: 1.75,
                borderRadius: "18px",
                bgcolor: tokens.surface,
                border: `1px solid ${tokens.border}`,
                display: "flex",
                flexDirection: "column",
                gap: 1.1,
              }}
            >
              <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                <Box>
                  <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>
                    AI 跨系列主题策展合集
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    像豆瓣片单一样按题材/氛围组合跨系列作品，仅在 Emby 创建虚拟合集，不修改原作品 NFO 的系列字段
                  </Typography>
                </Box>
                <Button
                  variant="contained"
                  size="small"
                  startIcon={themeProposeMut.isPending ? <CircularProgress size={13} color="inherit" /> : <LayersIcon sx={{ fontSize: 14 }} />}
                  disabled={themeProposeMut.isPending}
                  onClick={handleProposeThemes}
                  sx={{
                    borderRadius: 999,
                    px: 2,
                    fontWeight: 700,
                    color: "#ffffff",
                    "&:hover": { color: "#ffffff" },
                  }}
                >
                  {themeProposeMut.isPending ? "策展中..." : "生成主题提案"}
                </Button>
              </Box>
              <FormControlLabel
                control={
                  <Switch
                    size="small"
                    checked={useAiThemes && llmConfigured}
                    disabled={!llmConfigured}
                    onChange={(e) => setUseAiThemes(e.target.checked)}
                  />
                }
                label={
                  <Typography variant="caption" color={llmConfigured ? "text.primary" : "text.disabled"}>
                    优先让 AI 通读片库原创策展主题（未配 LLM 时自动切换本地高命中策展规则）
                  </Typography>
                }
                sx={{ m: 0 }}
              />
            </Box>

            {themeData ? (
              <>
                <Box sx={{ px: 0.5, display: "flex", flexWrap: "wrap", gap: 1, alignItems: "center" }}>
                  <Chip
                    size="small"
                    label={themeData.emby_connected ? "Emby 已连通" : "Emby 未连通（仅预览）"}
                    sx={{
                      height: 22,
                      fontSize: "0.68rem",
                      fontWeight: 700,
                      bgcolor: themeData.emby_connected ? "rgba(5, 150, 105, 0.12)" : "rgba(217, 119, 6, 0.14)",
                      color: themeData.emby_connected ? tokens.ok : tokens.warn,
                    }}
                  />
                  <Typography variant="caption" color="text.secondary">
                    {themeData.ai_message || themeData.emby_message}
                  </Typography>
                </Box>

                {themeData.themes.length === 0 ? (
                  <Alert severity="info" sx={{ borderRadius: "14px" }}>
                    暂未匹配到足够数量的主题合集，可先积累更多片库作品或先执行「质检精修」洗净标签后再试。
                  </Alert>
                ) : (
                  <>
                    <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
                      {themeData.themes.map((t) => {
                        const checked = selectedThemeIds.has(t.theme_id);
                        const expanded = expandedThemeIds.has(t.theme_id);
                        const visibleItems = expanded ? t.items : t.items.slice(0, 6);
                        return (
                          <Box
                            key={t.theme_id}
                            sx={{
                              p: 1.5,
                              borderRadius: "16px",
                              bgcolor: tokens.surface,
                              border: `1px solid ${checked ? tokens.accent : tokens.border}`,
                              display: "flex",
                              flexDirection: "column",
                              gap: 0.85,
                            }}
                          >
                            <Box sx={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 1 }}>
                              <Box sx={{ display: "flex", alignItems: "flex-start", gap: 0.75, minWidth: 0 }}>
                                <Checkbox
                                  size="small"
                                  checked={checked}
                                  disabled={!themeData.emby_connected || t.emby_matched_count === 0}
                                  onChange={(e) => {
                                    const next = new Set(selectedThemeIds);
                                    if (e.target.checked) next.add(t.theme_id);
                                    else next.delete(t.theme_id);
                                    setSelectedThemeIds(next);
                                  }}
                                  sx={{ p: 0.25, mt: 0.1 }}
                                />
                                <Box sx={{ minWidth: 0 }}>
                                  <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 0.6 }}>
                                    <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>
                                      {t.name}
                                    </Typography>
                                    <Chip
                                      size="small"
                                      label={t.badge}
                                      sx={{
                                        height: 19,
                                        fontSize: "0.62rem",
                                        fontWeight: 700,
                                        bgcolor: t.source === "ai" ? "rgba(124, 58, 237, 0.12)" : tokens.active,
                                        color: t.source === "ai" ? "#7c3aed" : tokens.accent,
                                      }}
                                    />
                                  </Box>
                                  <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 0.25 }}>
                                    {t.description}
                                  </Typography>
                                </Box>
                              </Box>

                              <Box sx={{ display: "flex", flexDirection: "column", alignItems: "flex-end", flexShrink: 0 }}>
                                <Typography variant="caption" className="mono" sx={{ fontWeight: 700 }}>
                                  库内 {t.total_count} 部
                                </Typography>
                                {themeData.emby_connected && (
                                  <Typography variant="caption" className="mono" sx={{ fontSize: "0.66rem", color: tokens.ok }}>
                                    Emby {t.emby_matched_count} 部
                                  </Typography>
                                )}
                              </Box>
                            </Box>

                            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.55, pl: { xs: 0, sm: 3.5 } }}>
                              {visibleItems.map((m) => (
                                <Chip
                                  key={m.nfo_path}
                                  size="small"
                                  label={`${m.number}${m.actor ? ` · ${m.actor.split(",")[0]}` : ""}`}
                                  sx={{
                                    height: 22,
                                    fontSize: "0.66rem",
                                    bgcolor: m.emby_id ? "rgba(5, 150, 105, 0.1)" : tokens.surfaceSubtle,
                                  }}
                                />
                              ))}
                              {t.items.length > 6 && (
                                <Chip
                                  size="small"
                                  label={expanded ? "收起" : `+${t.items.length - 6} 部`}
                                  onClick={() => {
                                    const next = new Set(expandedThemeIds);
                                    if (expanded) next.delete(t.theme_id);
                                    else next.add(t.theme_id);
                                    setExpandedThemeIds(next);
                                  }}
                                  sx={{ height: 22, fontSize: "0.66rem", bgcolor: tokens.active, color: tokens.accent }}
                                />
                              )}
                            </Box>
                          </Box>
                        );
                      })}
                    </Box>

                    <Box sx={{ display: "flex", justifyContent: "flex-end" }}>
                      <Button
                        variant="contained"
                        size="small"
                        startIcon={themeApplyMut.isPending ? <CircularProgress size={13} color="inherit" /> : <CheckIcon sx={{ fontSize: 14 }} />}
                        disabled={!themeData.emby_connected || selectedThemeIds.size === 0 || themeApplyMut.isPending}
                        onClick={handleApplyThemes}
                        sx={{
                          borderRadius: 999,
                          px: 2.25,
                          fontWeight: 700,
                          color: "#ffffff",
                          "&:hover": { color: "#ffffff" },
                        }}
                      >
                        {themeApplyMut.isPending ? "同步中..." : `一键同步至 Emby 合集 (${selectedThemeIds.size} 个)`}
                      </Button>
                    </Box>
                  </>
                )}
              </>
            ) : (
              <Alert severity="info" sx={{ borderRadius: "16px" }}>
                点击「生成主题提案」，根据你片库里的标签、标题、字幕与年代自动策展跨系列精选主题（如「高能剧情中字精选」「经典怀旧殿堂」等），一键同步进 Emby 合集墙。
              </Alert>
            )}
          </Box>
        )}

        {/* ═══════════════════════ TAB 4: 口味雷达 ═══════════════════════ */}
        {tab === "radar" && (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
            <Box
              sx={{
                p: 1.75,
                borderRadius: "18px",
                bgcolor: tokens.surface,
                border: `1px solid ${tokens.border}`,
                display: "flex",
                flexDirection: "column",
                gap: 1.1,
              }}
            >
              <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                <Box>
                  <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>
                    Emby 私人品味雷达 & 硬盘未看遗珠
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    读取你在 Emby 中的红心收藏与播放记录，反推偏好权重，从硬盘未看库存里挖掘最合胃口的遗珠
                  </Typography>
                </Box>
                <Button
                  variant="contained"
                  size="small"
                  startIcon={radarMut.isPending ? <CircularProgress size={13} color="inherit" /> : <ZapIcon sx={{ fontSize: 14 }} />}
                  disabled={radarMut.isPending}
                  onClick={handleBuildRadar}
                  sx={{
                    borderRadius: 999,
                    px: 2,
                    fontWeight: 700,
                    color: "#ffffff",
                    "&:hover": { color: "#ffffff" },
                  }}
                >
                  {radarMut.isPending ? "分析中..." : "生成品味画像"}
                </Button>
              </Box>
              <FormControlLabel
                control={
                  <Switch
                    size="small"
                    checked={useAiRadar && llmConfigured}
                    disabled={!llmConfigured}
                    onChange={(e) => setUseAiRadar(e.target.checked)}
                  />
                }
                label={
                  <Typography variant="caption" color={llmConfigured ? "text.primary" : "text.disabled"}>
                    让 AI 撰写专属品味称号、口味总结与每部遗珠的个性化推荐语
                  </Typography>
                }
                sx={{ m: 0 }}
              />
            </Box>

            {radarData ? (
              <>
                {/* Persona Hero Card */}
                <Box
                  sx={{
                    p: 2,
                    borderRadius: "20px",
                    background:
                      resolvedMode === "dark"
                        ? "linear-gradient(135deg, rgba(37,99,235,0.22) 0%, rgba(124,58,237,0.22) 100%)"
                        : "linear-gradient(135deg, rgba(37,99,235,0.10) 0%, rgba(124,58,237,0.10) 100%)",
                    border: `1px solid ${tokens.borderStrong}`,
                    display: "flex",
                    flexDirection: "column",
                    gap: 1.25,
                  }}
                >
                  <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 0.75 }}>
                    <Chip
                      size="small"
                      label={radarData.signal_mode === "emby_behavior" ? "Emby 红心与播放驱动" : "片库收藏结构驱动"}
                      sx={{
                        height: 22,
                        fontSize: "0.68rem",
                        fontWeight: 700,
                        bgcolor: tokens.accent,
                        color: "#ffffff",
                      }}
                    />
                    {radarData.ai_used && (
                      <Chip
                        size="small"
                        label="AI 画像点评"
                        sx={{ height: 22, fontSize: "0.68rem", fontWeight: 700, bgcolor: "rgba(124,58,237,0.15)", color: "#7c3aed" }}
                      />
                    )}
                  </Box>

                  <Box>
                    <Typography variant="h6" sx={{ fontWeight: 800, lineHeight: 1.25 }}>
                      {radarData.persona_title}
                    </Typography>
                    <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, lineHeight: 1.55 }}>
                      {radarData.persona_summary}
                    </Typography>
                  </Box>

                  {/* Stat Pills */}
                  <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(96px, 1fr))", gap: 0.85 }}>
                    {[
                      { label: "片库总数", val: `${radarData.total_library}` },
                      { label: "红心收藏", val: `${radarData.favorite_count}` },
                      { label: "已播放", val: `${radarData.played_count}` },
                      { label: "未看库存", val: `${radarData.unwatched_count}` },
                      { label: "中字偏好", val: `${radarData.sub_preference_pct}%` },
                    ].map((s) => (
                      <Box
                        key={s.label}
                        sx={{
                          p: 1,
                          borderRadius: "12px",
                          bgcolor: tokens.surface,
                          border: `1px solid ${tokens.border}`,
                        }}
                      >
                        <Typography variant="caption" color="text.disabled" sx={{ display: "block", fontSize: "0.66rem" }}>
                          {s.label}
                        </Typography>
                        <Typography variant="subtitle2" className="mono" sx={{ fontWeight: 800 }}>
                          {s.val}
                        </Typography>
                      </Box>
                    ))}
                  </Box>
                </Box>

                {/* Top Preference Bars */}
                <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "repeat(3, minmax(0, 1fr))" }, gap: 1 }}>
                  <MetricBarGroup title="偏爱演员" items={radarData.top_actors} accent={tokens.accent} subtleBg={tokens.surface} />
                  <MetricBarGroup title="核心标签" items={radarData.top_tags} accent="#7c3aed" subtleBg={tokens.surface} />
                  <MetricBarGroup title="高频片商" items={radarData.top_studios} accent={tokens.ok} subtleBg={tokens.surface} />
                </Box>

                {/* Unwatched Gems */}
                <Box sx={{ display: "flex", flexDirection: "column", gap: 0.9 }}>
                  <Typography variant="subtitle2" sx={{ fontWeight: 800, px: 0.5 }}>
                    硬盘未看遗珠推荐（Top {radarData.unwatched_gems.length}）
                  </Typography>
                  {radarData.unwatched_gems.length === 0 ? (
                    <Alert severity="info" sx={{ borderRadius: "14px" }}>
                      暂无未看遗珠，或所有片库影片都已播放完毕！
                    </Alert>
                  ) : (
                    radarData.unwatched_gems.map((gem) => (
                      <Box
                        key={gem.nfo_path}
                        onClick={() => onInspectItem?.(aiSearchItemToQueueItem(gem))}
                        sx={{
                          p: 1.4,
                          borderRadius: "15px",
                          bgcolor: tokens.surface,
                          border: `1px solid ${tokens.border}`,
                          cursor: onInspectItem ? "pointer" : "default",
                          display: "flex",
                          alignItems: "center",
                          gap: 1.25,
                          "&:hover": onInspectItem ? { borderColor: tokens.accent } : undefined,
                        }}
                      >
                        <Box sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 0.35 }}>
                          <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 0.6 }}>
                            <Typography variant="subtitle2" className="mono" sx={{ fontWeight: 800 }}>
                              {gem.number}
                            </Typography>
                            <Chip
                              size="small"
                              label={`契合 ${Math.round(gem.match_score)}%`}
                              sx={{
                                height: 19,
                                fontSize: "0.62rem",
                                fontWeight: 700,
                                bgcolor: "rgba(5, 150, 105, 0.12)",
                                color: tokens.ok,
                              }}
                            />
                            {gem.has_sub && (
                              <Chip
                                size="small"
                                label="中字"
                                sx={{ height: 19, fontSize: "0.62rem", fontWeight: 700, bgcolor: "rgba(217,119,6,0.14)", color: tokens.warn }}
                              />
                            )}
                          </Box>
                          <Typography variant="body2" sx={{ fontWeight: 600, lineHeight: 1.35 }}>
                            {gem.title}
                          </Typography>
                          <Typography variant="caption" color="text.secondary">
                            {gem.match_reason}
                          </Typography>
                          <Typography variant="caption" className="mono" color="text.disabled">
                            {[gem.actor, gem.release, gem.studio].filter(Boolean).join(" · ")}
                          </Typography>
                        </Box>
                        {onInspectItem && <ChevronRightIcon sx={{ fontSize: 16, color: "text.disabled", flexShrink: 0 }} />}
                      </Box>
                    ))
                  )}
                </Box>
              </>
            ) : (
              <Alert severity="info" sx={{ borderRadius: "16px" }}>
                点击「生成品味画像」，一键分析你的 Emby 红心收藏与播放历史（若未连 Emby 则自动分析本地片库），精准挑出硬盘里躺着还没看的高契合作品。
              </Alert>
            )}
          </Box>
        )}
      </DialogContent>
    </Dialog>
  );
}
