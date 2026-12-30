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
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { apiFetchLocalImageUrl, apiReadNfo, apiSaveNfo, apiScrapeSingle, type NfoData } from "@/api/studioApi";
import { MultiSourcePickerPanel } from "@/components/MultiSourcePicker";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  EditIcon,
  EyeIcon,
  EyeOffIcon,
  RefreshIcon,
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
}

type DrawerTab = "meta" | "nfo" | "multisource" | "rescrape";

export function InspectorDrawer({ item, open, onClose }: InspectorDrawerProps) {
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
      {item && <InspectorBody key={`${item.id}-${open}-${privacyNonce}`} item={item} onClose={onClose} />}
    </Drawer>
  );
}

function InspectorBody({ item, onClose }: { item: ScrapeQueueItem; onClose: () => void }) {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const muiTheme = useMuiTheme();
  const navigate = useNavigate();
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

  // Single rescrape state
  const [rescrapeNumber, setRescrapeNumber] = useState(item.code);
  const [rescrapeUrl, setRescrapeUrl] = useState("");

  const saveNfoMut = useMutation({ mutationFn: apiSaveNfo });
  const rescrapeMut = useMutation({ mutationFn: apiScrapeSingle });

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

  const handleTabChange = (nextTab: DrawerTab) => {
    setTab(nextTab);
    if (nextTab === "nfo" && !nfoDraft && !nfoLoading) {
      loadNfo();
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
              { id: "multisource", label: "多源挑片" },
              { id: "rescrape", label: "单条重刮" },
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
            <Box sx={{ display: "flex", gap: 1 }}>
              <Button
                variant="outlined"
                size="small"
                fullWidth
                startIcon={<EditIcon sx={{ fontSize: 14 }} />}
                onClick={() => handleTabChange("nfo")}
              >
                编辑 NFO
              </Button>
              <Button
                variant="outlined"
                size="small"
                fullWidth
                startIcon={<CopyIcon sx={{ fontSize: 14 }} />}
                onClick={() => handleCopy(item.code, "番号")}
              >
                复制番号
              </Button>
              <Button
                variant="outlined"
                size="small"
                fullWidth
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
