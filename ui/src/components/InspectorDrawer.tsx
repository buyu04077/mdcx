import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  Drawer,
  IconButton,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { useTheme as useMuiTheme } from "@mui/material/styles";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import {
  type AiSearchItemDto,
  type AiSimilarResponse,
  apiAiFindSimilarWorks,
  apiApplyAiPolish,
  apiPreviewAiPolish,
  type PolishDiffItemDto,
} from "@/api/aiApi";
import { apiFetchLocalImageUrl, apiReadNfo, apiSaveNfo, apiScrapeSingle, type NfoData } from "@/api/studioApi";
import { MultiSourcePickerPanel } from "@/components/MultiSourcePicker";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  EditIcon,
  EyeIcon,
  EyeOffIcon,
  RefreshIcon,
  SparklesIcon,
  TerminalIcon,
} from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";
import { type ScrapeQueueItem, useScrapeStore } from "@/store/scrapeStore";

interface InspectorDrawerProps {
  item: ScrapeQueueItem | null;
  open: boolean;
  onClose: () => void;
  onSelectItem?: (item: ScrapeQueueItem) => void;
}

type DrawerTab = "meta" | "nfo" | "similar" | "multisource" | "rescrape";

function similarToQueueItem(it: AiSearchItemDto): ScrapeQueueItem {
  return {
    id: `sim-${it.nfo_path}`,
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
    tags: it.tag ? it.tag.split(/[,，]/).map((s) => s.trim()).filter(Boolean) : [],
    timestamp: it.release || "",
  };
}

export function InspectorDrawer({ item, open, onClose, onSelectItem }: InspectorDrawerProps) {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const privacyNonce = useScrapeStore((s) => s.privacyNonce);

  return (
    <Drawer
      anchor="right"
      open={open && Boolean(item)}
      onClose={onClose}
      slotProps={{
        paper: {
          sx: {
            width: { xs: "100%", sm: 460 },
            bgcolor: tokens.bg,
            borderLeft: `1px solid ${tokens.borderStrong}`,
            borderRight: "none",
            display: "flex",
            flexDirection: "column",
          },
        },
      }}
    >
      {item && (
        <InspectorBody
          key={`${item.id}-${open}-${privacyNonce}`}
          item={item}
          onClose={onClose}
          onSelectItem={onSelectItem}
        />
      )}
    </Drawer>
  );
}

function InspectorBody({
  item,
  onClose,
  onSelectItem,
}: {
  item: ScrapeQueueItem;
  onClose: () => void;
  onSelectItem?: (item: ScrapeQueueItem) => void;
}) {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const muiTheme = useMuiTheme();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showSuccess, showError, showInfo } = useToast();

  const [tab, setTab] = useState<DrawerTab>("meta");

  // Privacy: ALWAYS hidden by default (auto-resets via key on item change / reopen / global H key)
  const [showPreview, setShowPreview] = useState(false);
  const [peeking, setPeeking] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  const [localBlobUrl, setLocalBlobUrl] = useState<string>("");

  // NFO editor state
  const [nfoDraft, setNfoDraft] = useState<NfoData | null>(null);
  const [nfoLoading, setNfoLoading] = useState(false);
  const [nfoError, setNfoError] = useState<string | null>(null);
  const [aiPolishDiff, setAiPolishDiff] = useState<PolishDiffItemDto | null>(null);

  // Similar works state
  const [similarData, setSimilarData] = useState<AiSimilarResponse | null>(null);
  const [similarLoading, setSimilarLoading] = useState(false);

  // Single rescrape state
  const [rescrapeNumber, setRescrapeNumber] = useState(item.code);
  const [rescrapeUrl, setRescrapeUrl] = useState("");

  const saveNfoMut = useMutation({ mutationFn: apiSaveNfo });
  const rescrapeMut = useMutation({ mutationFn: apiScrapeSingle });
  const aiPolishPreviewMut = useMutation({ mutationFn: apiPreviewAiPolish });
  const aiPolishApplyMut = useMutation({ mutationFn: apiApplyAiPolish });

  const previewVisible = showPreview || peeking;
  const localImgPath = item.thumbPath || item.posterPath;

  // Lazy load local image via authenticated /api/v1/files/image ONLY when preview is explicitly revealed
  useEffect(() => {
    if (!previewVisible || !localImgPath) return;
    let active = true;
    let createdUrl = "";
    apiFetchLocalImageUrl(localImgPath)
      .then((blobUrl) => {
        if (active) {
          createdUrl = blobUrl;
          setLocalBlobUrl(blobUrl);
          setImgFailed(false);
        } else {
          URL.revokeObjectURL(blobUrl);
        }
      })
      .catch(() => {
        if (active) setLocalBlobUrl("");
      });
    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [previewVisible, localImgPath]);

  const previewSrc = localBlobUrl || item.thumbUrl || item.posterUrl || "";

  const loadNfo = async () => {
    const primaryPath = item.filePath && item.filePath !== "—" ? item.filePath : "";
    const fallbackPath = item.outputPath && item.outputPath !== "—" ? item.outputPath : "";
    if (!primaryPath && !fallbackPath) {
      setNfoError("当前条目缺少有效本地文件路径，无法定位 NFO。");
      return;
    }
    setNfoLoading(true);
    setNfoError(null);
    try {
      if (primaryPath) {
        try {
          const data = await apiReadNfo(primaryPath);
          setNfoDraft(data);
          return;
        } catch (primaryErr) {
          if (fallbackPath && fallbackPath !== primaryPath) {
            const data = await apiReadNfo(fallbackPath);
            setNfoDraft(data);
            return;
          }
          throw primaryErr;
        }
      }
      const data = await apiReadNfo(fallbackPath);
      setNfoDraft(data);
    } catch (e) {
      setNfoDraft(null);
      setNfoError(`未能读取 NFO 文件（可能尚未生成或路径不在允许范围内）：${e}`);
    } finally {
      setNfoLoading(false);
    }
  };

  const loadSimilar = async () => {
    setSimilarLoading(true);
    try {
      const res = await apiAiFindSimilarWorks({
        nfo_path: item.filePath?.toLowerCase().endsWith(".nfo") ? item.filePath : "",
        number: item.code,
        limit: 10,
      });
      setSimilarData(res);
    } catch (e) {
      showError(`查找相似作品失败: ${e}`);
    } finally {
      setSimilarLoading(false);
    }
  };

  const handleTabChange = (nextTab: DrawerTab) => {
    setTab(nextTab);
    if (nextTab === "nfo" && !nfoDraft && !nfoLoading) {
      loadNfo();
    }
    if (nextTab === "similar" && !similarData && !similarLoading) {
      loadSimilar();
    }
  };

  const handleAiPolishSingle = async () => {
    if (!nfoDraft?.nfo_path) return;
    try {
      const res = await aiPolishPreviewMut.mutateAsync({
        nfo_paths: [nfoDraft.nfo_path],
        title_style: "concise",
        tag_mode: "standardize",
      });
      if (res.warning) {
        showError(res.warning);
        return;
      }
      const first = res.items[0];
      if (!first || !first.ok) {
        showError(first?.error || "AI 精修未能返回有效结果");
        return;
      }
      setAiPolishDiff(first);
      showSuccess("已生成本片 AI 精修提案，确认后可一键写盘并建回滚快照");
    } catch (e) {
      showError(`AI 精修失败: ${e}`);
    }
  };

  const handleApplyAiPolishSingle = async () => {
    if (!aiPolishDiff) return;
    try {
      const res = await aiPolishApplyMut.mutateAsync({
        items: [
          {
            nfo_path: aiPolishDiff.nfo_path,
            title: aiPolishDiff.after.title,
            outline: aiPolishDiff.after.outline,
            tag: aiPolishDiff.after.tag,
            series: aiPolishDiff.after.series,
            tagline: aiPolishDiff.after.tagline,
          },
        ],
        refresh_emby: true,
      });
      showSuccess(res.message);
      setAiPolishDiff(null);
      queryClient.invalidateQueries({ queryKey: ["unifiedLibraryPreview"] });
      queryClient.invalidateQueries({ queryKey: ["aiRollbackSnapshots"] });
      loadNfo();
    } catch (e) {
      showError(`写入 AI 精修失败: ${e}`);
    }
  };

  const handleSaveNfo = async () => {
    if (!nfoDraft) return;
    try {
      await saveNfoMut.mutateAsync(nfoDraft);
      showSuccess("NFO 元数据已保存");
    } catch (e) {
      showError(`保存 NFO 失败: ${e}`);
    }
  };

  const handleRescrape = async () => {
    if (!item.filePath || item.filePath === "—") {
      showError("缺少源文件路径，无法重刮");
      return;
    }
    if (!rescrapeNumber.trim() && !rescrapeUrl.trim()) {
      showError("请填写指定番号或目标详情页 URL");
      return;
    }
    showInfo("正在提交单条重新刮削任务...");
    try {
      await rescrapeMut.mutateAsync({
        path: item.filePath,
        number: rescrapeNumber.trim(),
        url: rescrapeUrl.trim(),
      });
      showSuccess("单条重刮任务已启动，可在实时日志查看进度");
    } catch (e) {
      showError(`启动重刮失败: ${e}`);
    }
  };

  const handleCopy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showSuccess(`已复制${label}`);
    } catch {
      showSuccess(`${label}: ${text}`);
    }
  };

  const statusMeta =
    item.status === "done"
      ? { label: "刮削成功", color: tokens.ok }
      : item.status === "failed"
        ? { label: "匹配失败", color: tokens.err }
        : { label: "处理中", color: tokens.warn };

  return (
    <>
      {/* Drawer Header */}
      <Box
        sx={{
          px: 2.5,
          height: 52,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          borderBottom: `1px solid ${tokens.border}`,
          flexShrink: 0,
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
          <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
            作品检视器
          </Typography>
          <Typography variant="caption" className="mono" sx={{ color: "text.disabled" }}>
            / {item.code}
          </Typography>
        </Box>
        <IconButton size="small" onClick={onClose} aria-label="关闭检视器">
          <CloseIcon sx={{ fontSize: 16 }} />
        </IconButton>
      </Box>

      {/* Mode Switch Pills */}
      <Box sx={{ px: 2.5, py: 1.25, borderBottom: `1px solid ${tokens.border}`, flexShrink: 0 }}>
        <Box
          sx={{
            display: "flex",
            flexWrap: "wrap",
            p: 0.35,
            borderRadius: 1.75,
            bgcolor: tokens.surfaceSubtle,
            border: `1px solid ${tokens.border}`,
            gap: 0.35,
          }}
        >
          {(
            [
              { id: "meta", label: "元数据" },
              { id: "nfo", label: "编辑 NFO" },
              { id: "similar", label: "相似" },
              { id: "multisource", label: "多源挑片" },
              { id: "rescrape", label: "重刮" },
            ] as const
          ).map((t) => {
            const active = tab === t.id;
            return (
              <Button
                key={t.id}
                size="small"
                variant={active ? "contained" : "text"}
                onClick={() => handleTabChange(t.id)}
                sx={{
                  px: 1.25,
                  py: 0.35,
                  minWidth: "auto",
                  borderRadius: 1.25,
                  fontSize: "0.75rem",
                  boxShadow: "none",
                  bgcolor: active ? tokens.accent : "transparent",
                  color: active ? "#ffffff" : "text.secondary",
                  fontWeight: active ? 700 : 500,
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
      </Box>

      {/* Tab Body */}
      <Box sx={{ p: 2.5, flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: 2.25 }}>
        {tab === "meta" && (
          <>
            {/* Code & Title */}
            <Box>
              <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1, mb: 0.75 }}>
                <Typography variant="subtitle1" className="mono" sx={{ fontWeight: 600, letterSpacing: "-0.01em" }}>
                  {item.code}
                </Typography>
                <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.75 }}>
                  <Box
                    component="span"
                    className={item.status === "running" ? "obsidian-pulse" : undefined}
                    sx={{ width: 6, height: 6, borderRadius: "50%", bgcolor: statusMeta.color }}
                  />
                  <Typography variant="caption" sx={{ color: statusMeta.color, fontWeight: 500 }}>
                    {statusMeta.label}
                  </Typography>
                </Box>
              </Box>
              <Typography variant="body1" sx={{ fontWeight: 600, lineHeight: 1.45 }}>
                {item.title}
              </Typography>
              {item.originalTitle && item.originalTitle !== item.title && (
                <Typography variant="caption" sx={{ color: "text.disabled", display: "block", mt: 0.5 }}>
                  {item.originalTitle}
                </Typography>
              )}
            </Box>

            {item.tags.length > 0 && (
              <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75 }}>
                {item.tags.map((tag) => (
                  <Chip key={tag} label={tag} variant="outlined" size="small" />
                ))}
              </Box>
            )}

            {/* Metadata Grid */}
            <Box sx={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 1 }}>
              {[
                { label: "演员", value: item.actor },
                { label: "发行日期", value: item.release, mono: true },
                { label: "数据源", value: item.website, mono: true },
                { label: "清晰度 / 时长", value: `${item.definition} · ${item.runtime}`, mono: true },
                { label: "片商", value: item.studio },
                { label: "系列", value: item.series },
              ].map((field) => (
                <Box
                  key={field.label}
                  sx={{
                    p: 1.25,
                    borderRadius: 1.5,
                    bgcolor: tokens.surfaceSubtle,
                    border: `1px solid ${tokens.border}`,
                  }}
                >
                  <Typography variant="caption" sx={{ color: "text.disabled", display: "block", mb: 0.25 }}>
                    {field.label}
                  </Typography>
                  <Typography
                    variant="caption"
                    className={field.mono ? "mono tabular-nums" : undefined}
                    sx={{
                      color: "text.primary",
                      fontWeight: 500,
                      display: "block",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {field.value}
                  </Typography>
                </Box>
              ))}
            </Box>

            {/* Paths */}
            <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
              {[
                { tag: "SOURCE", label: "源文件路径", val: item.filePath },
                { tag: "OUTPUT", label: "输出目录", val: item.outputPath },
              ].map((p) => (
                <Box
                  key={p.tag}
                  sx={{
                    p: 1.25,
                    borderRadius: 1.5,
                    bgcolor: tokens.surfaceSubtle,
                    border: `1px solid ${tokens.border}`,
                  }}
                >
                  <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 0.5 }}>
                    <Typography variant="caption" sx={{ color: "text.disabled" }}>
                      {p.label}
                    </Typography>
                    <Tooltip title={`复制${p.label}`}>
                      <IconButton
                        size="small"
                        onClick={() => handleCopy(p.val, p.label)}
                        sx={{ p: 0.25, color: "text.disabled" }}
                      >
                        <CopyIcon sx={{ fontSize: 13 }} />
                      </IconButton>
                    </Tooltip>
                  </Box>
                  <Typography
                    variant="caption"
                    className="mono"
                    sx={{ color: "text.secondary", wordBreak: "break-all", display: "block" }}
                  >
                    {p.val}
                  </Typography>
                </Box>
              ))}
            </Box>

            {item.outline && (
              <Box
                sx={{
                  p: 1.5,
                  borderRadius: 1.5,
                  bgcolor: tokens.surfaceSubtle,
                  border: `1px solid ${tokens.border}`,
                }}
              >
                <Typography variant="caption" sx={{ color: "text.disabled", display: "block", mb: 0.5 }}>
                  简介
                </Typography>
                <Typography variant="caption" sx={{ color: "text.secondary", lineHeight: 1.6, display: "block" }}>
                  {item.outline}
                </Typography>
              </Box>
            )}

            {/* Quick Actions */}
            <Box sx={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 0.9 }}>
              <Button
                variant="outlined"
                size="small"
                startIcon={<SparklesIcon sx={{ fontSize: 14 }} />}
                onClick={() => handleTabChange("nfo")}
              >
                编辑 / AI 精修
              </Button>
              <Button
                variant="outlined"
                size="small"
                startIcon={<SparklesIcon sx={{ fontSize: 14 }} />}
                onClick={() => handleTabChange("similar")}
              >
                找库内相似
              </Button>
              <Button
                variant="outlined"
                size="small"
                startIcon={<CopyIcon sx={{ fontSize: 14 }} />}
                onClick={() => handleCopy(item.code, "番号")}
              >
                复制番号
              </Button>
              <Button
                variant="outlined"
                size="small"
                startIcon={<TerminalIcon sx={{ fontSize: 14 }} />}
                onClick={() => {
                  onClose();
                  navigate({ to: "/logs" });
                }}
              >
                查看日志
              </Button>
            </Box>

            <Divider />

            {/* Default-Hidden Media Preview Strip (Supports Local + Remote Images) */}
            <Box sx={{ display: "flex", flexDirection: "column", gap: 1.25 }}>
              <Box
                sx={{
                  px: 1.5,
                  py: 1,
                  borderRadius: 1.5,
                  bgcolor: tokens.surfaceSubtle,
                  border: `1px solid ${tokens.border}`,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 1,
                }}
              >
                <Box
                  component="button"
                  type="button"
                  onClick={() => setShowPreview((v) => !v)}
                  sx={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 1,
                    background: "none",
                    border: "none",
                    p: 0,
                    cursor: "pointer",
                    color: "text.primary",
                    fontSize: "0.75rem",
                    fontWeight: 500,
                    minWidth: 0,
                  }}
                >
                  {previewVisible ? (
                    <ChevronDownIcon sx={{ fontSize: 14, color: "text.disabled" }} />
                  ) : (
                    <ChevronRightIcon sx={{ fontSize: 14, color: "text.disabled" }} />
                  )}
                  {previewVisible ? (
                    <EyeIcon sx={{ fontSize: 14, color: "text.secondary" }} />
                  ) : (
                    <EyeOffIcon sx={{ fontSize: 14, color: "text.disabled" }} />
                  )}
                  <span>{previewVisible ? "封面预览（已展开）" : "封面与剧照（默认隐藏）"}</span>
                </Box>

                <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, flexShrink: 0 }}>
                  {!showPreview && (
                    <Button
                      variant="outlined"
                      size="small"
                      onMouseDown={() => setPeeking(true)}
                      onMouseUp={() => setPeeking(false)}
                      onMouseLeave={() => setPeeking(false)}
                      onTouchStart={() => setPeeking(true)}
                      onTouchEnd={() => setPeeking(false)}
                      sx={{ px: 1, py: 0.25, minWidth: "auto", userSelect: "none" }}
                    >
                      按住偷看
                    </Button>
                  )}
                  <Button
                    variant="outlined"
                    size="small"
                    onClick={() => setShowPreview((v) => !v)}
                    sx={{ px: 1, py: 0.25, minWidth: "auto" }}
                  >
                    {showPreview ? "隐藏" : "展开"}
                  </Button>
                </Box>
              </Box>

              {previewVisible && (
                <Box
                  sx={{
                    p: 1.5,
                    borderRadius: 1.5,
                    border: `1px solid ${tokens.borderStrong}`,
                    bgcolor: tokens.surface,
                    display: "flex",
                    flexDirection: "column",
                    gap: 1,
                  }}
                >
                  <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <Typography variant="caption" className="mono" sx={{ color: "text.secondary" }}>
                      {localBlobUrl ? "LOCAL CACHE" : item.posterSize || "PREVIEW"}
                    </Typography>
                    <Typography variant="caption" sx={{ color: muiTheme.palette.text.disabled }}>
                      {peeking ? "松开即自动隐藏" : "按 H 键可全局隐藏"}
                    </Typography>
                  </Box>

                  {previewSrc && !imgFailed ? (
                    <Box
                      component="img"
                      src={previewSrc}
                      alt={item.code}
                      onError={() => setImgFailed(true)}
                      sx={{
                        width: "100%",
                        borderRadius: 1,
                        border: `1px solid ${tokens.border}`,
                        objectFit: "cover",
                        maxHeight: 260,
                      }}
                    />
                  ) : (
                    <Box
                      sx={{
                        py: 4,
                        px: 2,
                        borderRadius: 1,
                        border: `1px dashed ${tokens.borderStrong}`,
                        textAlign: "center",
                      }}
                    >
                      <Typography variant="caption" className="mono" sx={{ color: "text.disabled", display: "block" }}>
                        {localImgPath || "暂无可预览的封面文件"}
                      </Typography>
                    </Box>
                  )}
                </Box>
              )}
            </Box>
          </>
        )}

        {tab === "nfo" && (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1.75 }}>
            {nfoLoading && (
              <Box sx={{ py: 6, display: "flex", justifyContent: "center" }}>
                <CircularProgress size={22} />
              </Box>
            )}
            {nfoError && (
              <Alert
                severity="warning"
                action={
                  <Button size="small" color="inherit" onClick={loadNfo}>
                    重试
                  </Button>
                }
              >
                {nfoError}
              </Alert>
            )}
            {nfoDraft && (
              <>
                <Box
                  sx={{
                    p: 1.25,
                    borderRadius: "14px",
                    bgcolor: tokens.surfaceSubtle,
                    border: `1px solid ${tokens.border}`,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 1,
                  }}
                >
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="caption" sx={{ fontWeight: 700, display: "block" }}>
                      AI 一键精修本片
                    </Typography>
                    <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
                      润色中文标题/简介 + 清洗标准标签（预览确认后落盘并自动建快照）
                    </Typography>
                  </Box>
                  <Button
                    size="small"
                    variant="contained"
                    startIcon={
                      aiPolishPreviewMut.isPending ? (
                        <CircularProgress size={13} color="inherit" />
                      ) : (
                        <SparklesIcon sx={{ fontSize: 13 }} />
                      )
                    }
                    disabled={aiPolishPreviewMut.isPending}
                    onClick={handleAiPolishSingle}
                    sx={{
                      borderRadius: 999,
                      flexShrink: 0,
                      fontSize: "0.72rem",
                      fontWeight: 700,
                      color: "#ffffff",
                      "&:hover": { color: "#ffffff" },
                    }}
                  >
                    {aiPolishPreviewMut.isPending ? "精修中..." : "AI 精修"}
                  </Button>
                </Box>

                {aiPolishDiff && (
                  <Box
                    sx={{
                      p: 1.35,
                      borderRadius: "14px",
                      bgcolor: tokens.surface,
                      border: `1px solid ${tokens.accent}`,
                      display: "flex",
                      flexDirection: "column",
                      gap: 0.9,
                    }}
                  >
                    <Typography variant="caption" sx={{ fontWeight: 800, color: tokens.accent }}>
                      AI 精修建议预览（共改动 {aiPolishDiff.changed_fields.length} 项）
                    </Typography>
                    {(["title", "tagline", "series", "tag", "outline"] as const)
                      .filter((k) => aiPolishDiff.changed_fields.includes(k))
                      .map((k) => (
                        <Box key={k} sx={{ display: "flex", flexDirection: "column", gap: 0.35 }}>
                          <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 700 }}>
                            {k === "title"
                              ? "标题"
                              : k === "tagline"
                                ? "一句话短评"
                                : k === "series"
                                  ? "系列"
                                  : k === "tag"
                                    ? "标签"
                                    : "简介"}
                          </Typography>
                          {aiPolishDiff.before[k] && (
                            <Typography
                              variant="caption"
                              sx={{
                                px: 0.85,
                                py: 0.4,
                                borderRadius: "6px",
                                bgcolor: "rgba(225, 29, 72, 0.08)",
                                color: "text.secondary",
                                wordBreak: "break-word",
                              }}
                            >
                              改前：{aiPolishDiff.before[k]}
                            </Typography>
                          )}
                          <Typography
                            variant="caption"
                            sx={{
                              px: 0.85,
                              py: 0.4,
                              borderRadius: "6px",
                              bgcolor: "rgba(5, 150, 105, 0.1)",
                              color: "text.primary",
                              fontWeight: 600,
                              wordBreak: "break-word",
                            }}
                          >
                            改后：{aiPolishDiff.after[k]}
                          </Typography>
                        </Box>
                      ))}

                    <Box sx={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 0.75, pt: 0.5 }}>
                      <Button size="small" variant="outlined" onClick={() => setAiPolishDiff(null)}>
                        放弃
                      </Button>
                      <Button
                        size="small"
                        variant="outlined"
                        startIcon={<EditIcon sx={{ fontSize: 13 }} />}
                        onClick={() => {
                          setNfoDraft({
                            ...nfoDraft,
                            title: aiPolishDiff.after.title || nfoDraft.title,
                            outline: aiPolishDiff.after.outline || nfoDraft.outline,
                            tag: aiPolishDiff.after.tag || nfoDraft.tag,
                            series: aiPolishDiff.after.series || nfoDraft.series,
                          });
                          setAiPolishDiff(null);
                          showInfo("已填入下方表单，可继续微调后保存");
                        }}
                      >
                        填入表单
                      </Button>
                      <Button
                        size="small"
                        variant="contained"
                        startIcon={
                          aiPolishApplyMut.isPending ? (
                            <CircularProgress size={13} color="inherit" />
                          ) : (
                            <CheckIcon sx={{ fontSize: 13 }} />
                          )
                        }
                        disabled={aiPolishApplyMut.isPending}
                        onClick={handleApplyAiPolishSingle}
                        sx={{ color: "#ffffff", "&:hover": { color: "#ffffff" } }}
                      >
                        {aiPolishApplyMut.isPending ? "写入中..." : "直接落盘并刷新"}
                      </Button>
                    </Box>
                  </Box>
                )}

                <Typography variant="caption" className="mono" sx={{ color: "text.disabled", wordBreak: "break-all" }}>
                  {nfoDraft.nfo_path}
                </Typography>
                <TextField
                  size="small"
                  label="标题"
                  fullWidth
                  value={nfoDraft.title}
                  onChange={(e) => setNfoDraft({ ...nfoDraft, title: e.target.value })}
                />
                <TextField
                  size="small"
                  label="原标题"
                  fullWidth
                  value={nfoDraft.originaltitle}
                  onChange={(e) => setNfoDraft({ ...nfoDraft, originaltitle: e.target.value })}
                />
                <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1.25 }}>
                  <TextField
                    size="small"
                    label="番号"
                    value={nfoDraft.number}
                    onChange={(e) => setNfoDraft({ ...nfoDraft, number: e.target.value })}
                    slotProps={{ input: { className: "mono" } }}
                  />
                  <TextField
                    size="small"
                    label="年份"
                    value={nfoDraft.year}
                    onChange={(e) => setNfoDraft({ ...nfoDraft, year: e.target.value })}
                    slotProps={{ input: { className: "mono" } }}
                  />
                  <TextField
                    size="small"
                    label="发行日期"
                    value={nfoDraft.release}
                    onChange={(e) => setNfoDraft({ ...nfoDraft, release: e.target.value })}
                    slotProps={{ input: { className: "mono" } }}
                  />
                  <TextField
                    size="small"
                    label="时长 (分钟)"
                    value={nfoDraft.runtime}
                    onChange={(e) => setNfoDraft({ ...nfoDraft, runtime: e.target.value })}
                    slotProps={{ input: { className: "mono" } }}
                  />
                </Box>
                <TextField
                  size="small"
                  label="演员（逗号分隔）"
                  fullWidth
                  value={nfoDraft.actor}
                  onChange={(e) => setNfoDraft({ ...nfoDraft, actor: e.target.value })}
                />
                <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1.25 }}>
                  <TextField
                    size="small"
                    label="片商"
                    value={nfoDraft.studio}
                    onChange={(e) => setNfoDraft({ ...nfoDraft, studio: e.target.value })}
                  />
                  <TextField
                    size="small"
                    label="系列"
                    value={nfoDraft.series}
                    onChange={(e) => setNfoDraft({ ...nfoDraft, series: e.target.value })}
                  />
                </Box>
                <TextField
                  size="small"
                  label="标签（逗号分隔）"
                  fullWidth
                  value={nfoDraft.tag}
                  onChange={(e) => setNfoDraft({ ...nfoDraft, tag: e.target.value })}
                />
                <TextField
                  size="small"
                  label="剧情简介"
                  multiline
                  minRows={3}
                  fullWidth
                  value={nfoDraft.outline}
                  onChange={(e) => setNfoDraft({ ...nfoDraft, outline: e.target.value })}
                />
                <TextField
                  size="small"
                  label="原版简介"
                  multiline
                  minRows={2}
                  fullWidth
                  value={nfoDraft.originalplot}
                  onChange={(e) => setNfoDraft({ ...nfoDraft, originalplot: e.target.value })}
                />
                <Box sx={{ display: "flex", justifyContent: "flex-end", gap: 1, pt: 1 }}>
                  <Button variant="outlined" size="small" onClick={loadNfo}>
                    重新加载
                  </Button>
                  <Button variant="contained" size="small" onClick={handleSaveNfo} disabled={saveNfoMut.isPending}>
                    {saveNfoMut.isPending ? "保存中..." : "保存至 .nfo"}
                  </Button>
                </Box>
              </>
            )}
          </Box>
        )}

        {tab === "similar" && (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1.25 }}>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
              <Box>
                <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                  库内相似作品推荐
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  综合系列、主演、标签稀有度与标题语义，在你自己的片库中发掘同类作品
                </Typography>
              </Box>
              <IconButton size="small" onClick={loadSimilar} disabled={similarLoading}>
                {similarLoading ? <CircularProgress size={15} /> : <RefreshIcon sx={{ fontSize: 16 }} />}
              </IconButton>
            </Box>

            {similarLoading && !similarData ? (
              <Box sx={{ py: 6, display: "flex", justifyContent: "center" }}>
                <CircularProgress size={22} />
              </Box>
            ) : !similarData || similarData.items.length === 0 ? (
              <Alert severity="info" sx={{ borderRadius: "14px" }}>
                片库中暂未匹配到高相似度的其他作品。
              </Alert>
            ) : (
              similarData.items.map((sim) => (
                <Box
                  key={sim.nfo_path}
                  onClick={() => {
                    if (onSelectItem) {
                      onSelectItem(similarToQueueItem(sim));
                    } else {
                      handleCopy(sim.number, "番号");
                    }
                  }}
                  sx={{
                    p: 1.35,
                    borderRadius: "14px",
                    bgcolor: tokens.surface,
                    border: `1px solid ${tokens.border}`,
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    gap: 1,
                    "&:hover": { borderColor: tokens.accent },
                  }}
                >
                  <Box sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 0.35 }}>
                    <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 0.55 }}>
                      <Typography variant="subtitle2" className="mono" sx={{ fontWeight: 800 }}>
                        {sim.number}
                      </Typography>
                      <Chip
                        size="small"
                        label={`相似 ${Math.round(sim.match_score)}%`}
                        sx={{
                          height: 19,
                          fontSize: "0.62rem",
                          fontWeight: 700,
                          bgcolor: "rgba(5, 150, 105, 0.12)",
                          color: tokens.ok,
                        }}
                      />
                      {sim.has_sub && (
                        <Chip
                          size="small"
                          label="中字"
                          sx={{ height: 19, fontSize: "0.62rem", fontWeight: 700, bgcolor: "rgba(217,119,6,0.14)", color: tokens.warn }}
                        />
                      )}
                    </Box>
                    <Typography variant="body2" sx={{ fontWeight: 600, lineHeight: 1.35 }}>
                      {sim.title}
                    </Typography>
                    <Typography variant="caption" sx={{ color: tokens.accent }}>
                      {sim.match_reason}
                    </Typography>
                    <Typography variant="caption" className="mono" color="text.disabled">
                      {[sim.actor, sim.release].filter(Boolean).join(" · ")}
                    </Typography>
                  </Box>
                  <ChevronRightIcon sx={{ fontSize: 15, color: "text.disabled", flexShrink: 0 }} />
                </Box>
              ))
            )}
          </Box>
        )}

        {tab === "multisource" && (
          <MultiSourcePickerPanel
            initialNumber={item.code}
            targetVideoPath={item.filePath && item.filePath !== "—" ? item.filePath : item.outputPath}
            onApplied={() => {
              setNfoDraft(null);
            }}
          />
        )}

        {tab === "rescrape" && (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <Box
              sx={{
                p: 1.5,
                borderRadius: 1.5,
                bgcolor: tokens.surfaceSubtle,
                border: `1px solid ${tokens.border}`,
              }}
            >
              <Typography variant="caption" sx={{ color: "text.disabled", display: "block", mb: 0.5 }}>
                目标文件
              </Typography>
              <Typography variant="caption" className="mono" sx={{ wordBreak: "break-all" }}>
                {item.filePath}
              </Typography>
            </Box>

            <TextField
              size="small"
              label="指定番号（留空则按网址识别）"
              value={rescrapeNumber}
              onChange={(e) => setRescrapeNumber(e.target.value)}
              slotProps={{ input: { className: "mono" } }}
            />
            <TextField
              size="small"
              label="指定详情页 URL（可选）"
              placeholder="https://javdb.com/v/..."
              value={rescrapeUrl}
              onChange={(e) => setRescrapeUrl(e.target.value)}
              slotProps={{ input: { className: "mono" } }}
            />
            <Button
              variant="contained"
              size="small"
              startIcon={<RefreshIcon sx={{ fontSize: 14 }} />}
              onClick={handleRescrape}
              disabled={rescrapeMut.isPending}
            >
              {rescrapeMut.isPending ? "正在提交..." : "立即重新刮削此文件"}
            </Button>
          </Box>
        )}
      </Box>
    </>
  );
}
