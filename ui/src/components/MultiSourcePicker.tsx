import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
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
import { useEffect, useMemo, useState } from "react";
import {
  type ApplySourceFields,
  apiApplyMultiSource,
  apiFetchProxyImageUrl,
  apiSearchMultiSources,
  type CoverCandidate,
  type MultiSourceCandidate,
  type MultiSourceSearchResponse,
} from "@/api/studioApi";
import { FileBrowser } from "@/components/FileBrowser";
import {
  CheckIcon,
  CloseIcon,
  EyeIcon,
  EyeOffIcon,
  FolderIcon,
  SearchIcon,
  SparklesIcon,
} from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";
import { useScrapeStore } from "@/store/scrapeStore";

const PRESET_SITES = [
  { id: "javdb", label: "JavDB" },
  { id: "javbus", label: "JavBus" },
  { id: "dmm", label: "DMM" },
  { id: "mgstage", label: "MGStage" },
  { id: "jav321", label: "Jav321" },
  { id: "airav_cc", label: "Airav" },
  { id: "javlibrary", label: "JavLib" },
  { id: "fc2", label: "FC2" },
  { id: "fc2club", label: "FC2Club" },
  { id: "prestige", label: "Prestige" },
  { id: "theporndb", label: "TPDB" },
];

type SubView = "meta" | "covers";

interface ProxyCoverCardProps {
  cover: CoverCandidate;
  unlocked: boolean;
  isPoster: boolean;
  isThumb: boolean;
  onSelectPoster: () => void;
  onSelectThumb: () => void;
}

function ProxyCoverCard({
  cover,
  unlocked,
  isPoster,
  isThumb,
  onSelectPoster,
  onSelectThumb,
}: ProxyCoverCardProps) {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const [peeking, setPeeking] = useState(false);
  const [blobUrl, setBlobUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const visible = unlocked || peeking;

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    let created = "";
    setLoading(true);
    setFailed(false);
    apiFetchProxyImageUrl(cover.url)
      .then((u) => {
        if (alive) {
          created = u;
          setBlobUrl(u);
        } else {
          URL.revokeObjectURL(u);
        }
      })
      .catch(() => {
        if (alive) {
          setBlobUrl("");
          setFailed(true);
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [visible, cover.url]);

  const highlighted = isPoster || isThumb;

  return (
    <Box
      sx={{
        p: 1.25,
        borderRadius: "14px",
        bgcolor: highlighted ? tokens.active : tokens.surfaceSubtle,
        border: `1.5px solid ${highlighted ? tokens.accent : tokens.border}`,
        display: "flex",
        flexDirection: "column",
        gap: 1,
      }}
    >
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 0.75 }}>
        <Typography variant="caption" className="mono" noWrap sx={{ fontWeight: 700, fontSize: "0.72rem" }}>
          {cover.label}
        </Typography>
        <Box sx={{ display: "flex", gap: 0.4, flexShrink: 0 }}>
          {isPoster && (
            <Chip
              size="small"
              label="已选海报"
              sx={{ height: 18, fontSize: "0.62rem", fontWeight: 700, bgcolor: tokens.accent, color: "#fff" }}
            />
          )}
          {isThumb && (
            <Chip
              size="small"
              label="已选背景"
              sx={{ height: 18, fontSize: "0.62rem", fontWeight: 700, bgcolor: tokens.ok, color: "#fff" }}
            />
          )}
        </Box>
      </Box>

      {/* Preview Box: strictly privacy-locked unless explicitly unlocked or held */}
      <Box
        sx={{
          height: 126,
          borderRadius: "10px",
          bgcolor: tokens.surface,
          border: `1px dashed ${tokens.borderStrong}`,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
          position: "relative",
        }}
      >
        {!visible ? (
          <Box sx={{ textAlign: "center", px: 1 }}>
            <EyeOffIcon sx={{ fontSize: 20, color: "text.disabled", mb: 0.5 }} />
            <Typography variant="caption" sx={{ display: "block", color: "text.disabled", fontSize: "0.68rem" }}>
              隐私保护已遮蔽
            </Typography>
          </Box>
        ) : loading ? (
          <CircularProgress size={20} />
        ) : blobUrl && !failed ? (
          <Box
            component="img"
            src={blobUrl}
            alt={cover.label}
            onError={() => setFailed(true)}
            sx={{ width: "100%", height: "100%", objectFit: "contain" }}
          />
        ) : (
          <Typography variant="caption" sx={{ color: "text.disabled", fontSize: "0.68rem", px: 1, textAlign: "center" }}>
            代理拉取失败（站点防盗链或超时）
          </Typography>
        )}
      </Box>

      <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.5 }}>
        {!unlocked && (
          <Button
            size="small"
            variant="outlined"
            onMouseDown={() => setPeeking(true)}
            onMouseUp={() => setPeeking(false)}
            onMouseLeave={() => setPeeking(false)}
            onTouchStart={() => setPeeking(true)}
            onTouchEnd={() => setPeeking(false)}
            sx={{ px: 1, py: 0.2, minWidth: "auto", fontSize: "0.68rem", borderRadius: 999, userSelect: "none" }}
          >
            按住偷看
          </Button>
        )}
        <Button
          size="small"
          variant={isPoster ? "contained" : "outlined"}
          onClick={onSelectPoster}
          sx={{
            px: 1,
            py: 0.2,
            minWidth: "auto",
            fontSize: "0.68rem",
            borderRadius: 999,
            ...(isPoster ? { color: "#fff", "&:hover": { color: "#fff" } } : {}),
          }}
        >
          {isPoster ? "✓ 海报" : "设为海报"}
        </Button>
        <Button
          size="small"
          variant={isThumb ? "contained" : "outlined"}
          onClick={onSelectThumb}
          sx={{
            px: 1,
            py: 0.2,
            minWidth: "auto",
            fontSize: "0.68rem",
            borderRadius: 999,
            ...(isThumb ? { bgcolor: tokens.ok, color: "#fff", "&:hover": { bgcolor: tokens.ok, color: "#fff" } } : {}),
          }}
        >
          {isThumb ? "✓ 背景" : "设为背景"}
        </Button>
      </Box>
    </Box>
  );
}

export interface MultiSourcePickerPanelProps {
  initialNumber?: string;
  targetVideoPath?: string;
  allowPickTargetPath?: boolean;
  onApplied?: () => void;
}

export function MultiSourcePickerPanel({
  initialNumber = "",
  targetVideoPath = "",
  allowPickTargetPath = false,
  onApplied,
}: MultiSourcePickerPanelProps) {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const { showSuccess, showError, showInfo } = useToast();
  const privacyNonce = useScrapeStore((s) => s.privacyNonce);

  const [numberInput, setNumberInput] = useState(initialNumber);
  const [selectedSites, setSelectedSites] = useState<string[]>([
    "javdb",
    "javbus",
    "dmm",
    "mgstage",
    "jav321",
    "airav_cc",
  ]);
  const [subView, setSubView] = useState<SubView>("meta");
  const [result, setResult] = useState<MultiSourceSearchResponse | null>(null);
  const [boundPath, setBoundPath] = useState(targetVideoPath);
  const [pickerOpen, setPickerOpen] = useState(false);

  // Privacy lock state — ALWAYS locked by default and auto-relocks whenever global privacyNonce changes
  const [unlockedAtNonce, setUnlockedAtNonce] = useState<number | null>(null);
  const unlockCovers = unlockedAtNonce === privacyNonce;
  const setUnlockCovers = (next: boolean | ((prev: boolean) => boolean)) => {
    setUnlockedAtNonce((curr) => {
      const wasUnlocked = curr === privacyNonce;
      const target = typeof next === "function" ? next(wasUnlocked) : next;
      return target ? privacyNonce : null;
    });
  };

  useEffect(() => {
    if (initialNumber) setNumberInput(initialNumber);
  }, [initialNumber]);

  useEffect(() => {
    if (targetVideoPath) setBoundPath(targetVideoPath);
  }, [targetVideoPath]);

  // Cherry-picked metadata & cover draft
  const [fieldDraft, setFieldDraft] = useState<ApplySourceFields>({});
  const [fieldOrigin, setFieldOrigin] = useState<string>("");
  const [chosenPosterUrl, setChosenPosterUrl] = useState("");
  const [chosenThumbUrl, setChosenThumbUrl] = useState("");
  const [syncFanart, setSyncFanart] = useState(true);
  const [refreshEmby, setRefreshEmby] = useState(true);

  const searchMut = useMutation({ mutationFn: apiSearchMultiSources });
  const applyMut = useMutation({ mutationFn: apiApplyMultiSource });

  const toggleSite = (siteId: string) => {
    setSelectedSites((prev) =>
      prev.includes(siteId) ? (prev.length > 1 ? prev.filter((s) => s !== siteId) : prev) : [...prev, siteId],
    );
  };

  const handleSearch = async () => {
    const cleanNum = numberInput.trim();
    if (!cleanNum) {
      showError("请先输入要查询的番号");
      return;
    }
    setUnlockCovers(false);
    setFieldDraft({});
    setFieldOrigin("");
    setChosenPosterUrl("");
    setChosenThumbUrl("");
    showInfo(`正在并发查询 ${selectedSites.length} 个数据源...`);
    try {
      const resp = await searchMut.mutateAsync({
        number: cleanNum,
        sites: selectedSites,
        timeout_sec: 15,
      });
      setResult(resp);
      if (resp.succeeded_count > 0) {
        showSuccess(`多源检索完成：${resp.succeeded_count}/${resp.queried_sites.length} 个站点命中`);
      } else {
        showError("所有选中站点均未返回有效数据，可切换代理节点或勾选其他站点重试");
      }
    } catch (e) {
      showError(`多源检索失败：${e}`);
    }
  };

  const adoptAllFields = (c: MultiSourceCandidate) => {
    const patch: ApplySourceFields = {};
    if (c.number) patch.number = c.number;
    if (c.title) patch.title = c.title;
    if (c.originaltitle) patch.originaltitle = c.originaltitle;
    if (c.actor) patch.actor = c.actor;
    if (c.release) patch.release = c.release;
    if (c.year) patch.year = c.year;
    if (c.runtime) patch.runtime = c.runtime;
    if (c.studio) patch.studio = c.studio;
    if (c.series) patch.series = c.series;
    if (c.tag) patch.tag = c.tag;
    if (c.outline) patch.outline = c.outline;
    if (c.originalplot) patch.originalplot = c.originalplot;
    setFieldDraft(patch);
    setFieldOrigin(c.site.toUpperCase());
    showSuccess(`已将 ${c.site.toUpperCase()} 全部文字元数据加入待应用栏`);
  };

  const adoptSingleField = (c: MultiSourceCandidate, key: keyof ApplySourceFields, label: string, val: string) => {
    if (!val.trim()) return;
    setFieldDraft((prev) => ({ ...prev, [key]: val }));
    setFieldOrigin((prev) => (prev ? `${prev} + ${c.site.toUpperCase()}` : c.site.toUpperCase()));
    showSuccess(`已选用 ${c.site.toUpperCase()} 的${label}`);
  };

  const pendingFieldCount = useMemo(
    () => Object.values(fieldDraft).filter((v) => typeof v === "string" && v.trim().length > 0).length,
    [fieldDraft],
  );

  const hasPendingChanges = pendingFieldCount > 0 || Boolean(chosenPosterUrl) || Boolean(chosenThumbUrl);

  const handleApply = async () => {
    const cleanPath = boundPath.trim();
    if (!cleanPath || cleanPath === "—") {
      showError("请先绑定目标视频或 .nfo 文件路径");
      return;
    }
    if (!hasPendingChanges) {
      showError("请先挑选至少一项元数据或候选封面");
      return;
    }
    try {
      const resp = await applyMut.mutateAsync({
        video_path: cleanPath,
        fields: pendingFieldCount > 0 ? fieldDraft : undefined,
        poster_url: chosenPosterUrl,
        thumb_url: chosenThumbUrl,
        sync_fanart_from_thumb: syncFanart,
        refresh_emby: refreshEmby,
      });
      showSuccess(resp.message);
      onApplied?.();
    } catch (e) {
      showError(`应用失败：${e}`);
    }
  };

  const succeededCandidates = (result?.candidates ?? []).filter((c) => c.ok);
  const failedCandidates = (result?.candidates ?? []).filter((c) => !c.ok);

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
      {/* Number + Site Picker */}
      <Box
        sx={{
          p: 1.5,
          borderRadius: "16px",
          bgcolor: tokens.surfaceSubtle,
          border: `1px solid ${tokens.border}`,
          display: "flex",
          flexDirection: "column",
          gap: 1.25,
        }}
      >
        <Box sx={{ display: "flex", gap: 1, alignItems: "center" }}>
          <TextField
            size="small"
            fullWidth
            label="检索番号"
            placeholder="例如 SSIS-001 / FC2-PPV-1234567"
            value={numberInput}
            onChange={(e) => setNumberInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleSearch();
            }}
            slotProps={{ input: { className: "mono" } }}
          />
          <Button
            variant="contained"
            size="small"
            startIcon={searchMut.isPending ? <CircularProgress size={13} color="inherit" /> : <SearchIcon sx={{ fontSize: 14 }} />}
            onClick={handleSearch}
            disabled={searchMut.isPending}
            sx={{
              flexShrink: 0,
              px: 1.75,
              py: 1,
              borderRadius: "12px",
              fontWeight: 700,
              color: "#fff",
              "&:hover": { color: "#fff" },
            }}
          >
            {searchMut.isPending ? "查询中" : "并发搜源"}
          </Button>
        </Box>

        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.6 }}>
          {PRESET_SITES.map((s) => {
            const active = selectedSites.includes(s.id);
            return (
              <Chip
                key={s.id}
                size="small"
                label={s.label}
                onClick={() => toggleSite(s.id)}
                sx={{
                  height: 24,
                  fontSize: "0.7rem",
                  fontWeight: active ? 700 : 500,
                  bgcolor: active ? tokens.accent : tokens.surface,
                  color: active ? "#ffffff" : "text.secondary",
                  border: `1px solid ${active ? tokens.accent : tokens.border}`,
                  "&:hover": { bgcolor: active ? tokens.accent : tokens.hover },
                }}
              />
            );
          })}
        </Box>

        {allowPickTargetPath && (
          <Box sx={{ display: "flex", gap: 0.75, alignItems: "center" }}>
            <TextField
              size="small"
              fullWidth
              label="目标视频或 NFO 路径（应用落盘位置）"
              placeholder="选择本地或 WebDAV 中的影片/NFO"
              value={boundPath}
              onChange={(e) => setBoundPath(e.target.value)}
              slotProps={{ input: { className: "mono", sx: { fontSize: "0.75rem" } } }}
            />
            <Button
              size="small"
              variant="outlined"
              startIcon={<FolderIcon sx={{ fontSize: 14 }} />}
              onClick={() => setPickerOpen(true)}
              sx={{ flexShrink: 0, borderRadius: "10px", py: 0.9 }}
            >
              浏览
            </Button>
          </Box>
        )}
      </Box>

      {/* Sub-view Switcher once results exist */}
      {result && (
        <>
          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: 0.75,
              p: 0.45,
              borderRadius: "12px",
              bgcolor: tokens.surfaceSubtle,
              border: `1px solid ${tokens.border}`,
            }}
          >
            {(
              [
                { id: "meta" as const, label: `文字元数据 (${succeededCandidates.length})` },
                { id: "covers" as const, label: `候选封面 (${result.cover_candidates.length})` },
              ] as const
            ).map((t) => {
              const active = subView === t.id;
              return (
                <Button
                  key={t.id}
                  size="small"
                  variant={active ? "contained" : "text"}
                  onClick={() => setSubView(t.id)}
                  sx={{
                    borderRadius: "9px",
                    fontSize: "0.75rem",
                    fontWeight: active ? 700 : 500,
                    bgcolor: active ? tokens.accent : "transparent",
                    color: active ? "#ffffff" : "text.secondary",
                    boxShadow: "none",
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

          {subView === "meta" && (
            <Box sx={{ display: "flex", flexDirection: "column", gap: 1.25 }}>
              {succeededCandidates.length === 0 && (
                <Alert severity="warning" sx={{ borderRadius: "14px" }}>
                  所选站点均未命中该番号，可尝试勾选其他站点或前往「代理」页切换分流节点。
                </Alert>
              )}

              {succeededCandidates.map((c) => (
                <Box
                  key={c.site}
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
                  <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                    <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
                      <Chip
                        size="small"
                        className="mono"
                        label={c.site.toUpperCase()}
                        sx={{ height: 22, fontSize: "0.68rem", fontWeight: 700, bgcolor: tokens.active, color: tokens.accent }}
                      />
                      <Typography variant="caption" className="mono" sx={{ color: "text.disabled", fontSize: "0.68rem" }}>
                        {c.elapsed_ms}ms
                      </Typography>
                    </Box>
                    <Button
                      size="small"
                      variant="contained"
                      startIcon={<SparklesIcon sx={{ fontSize: 12 }} />}
                      onClick={() => adoptAllFields(c)}
                      sx={{
                        borderRadius: 999,
                        px: 1.25,
                        py: 0.25,
                        fontSize: "0.7rem",
                        fontWeight: 700,
                        color: "#fff",
                        "&:hover": { color: "#fff" },
                      }}
                    >
                      采纳全部文字
                    </Button>
                  </Box>

                  {c.title && (
                    <Typography variant="body2" sx={{ fontWeight: 700, lineHeight: 1.4 }}>
                      {c.title}
                    </Typography>
                  )}

                  <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.6 }}>
                    {c.actor && (
                      <Chip size="small" label={`演员：${c.actor}`} sx={{ height: 22, fontSize: "0.68rem", bgcolor: tokens.surfaceSubtle }} />
                    )}
                    {c.release && (
                      <Chip size="small" className="mono" label={c.release} sx={{ height: 22, fontSize: "0.68rem", bgcolor: tokens.surfaceSubtle }} />
                    )}
                    {c.studio && (
                      <Chip size="small" label={c.studio} sx={{ height: 22, fontSize: "0.68rem", bgcolor: tokens.surfaceSubtle }} />
                    )}
                    {c.runtime && (
                      <Chip size="small" className="mono" label={`${c.runtime}m`} sx={{ height: 22, fontSize: "0.68rem", bgcolor: tokens.surfaceSubtle }} />
                    )}
                  </Box>

                  {c.outline && (
                    <Typography
                      variant="caption"
                      sx={{
                        color: "text.secondary",
                        display: "-webkit-box",
                        WebkitLineClamp: 3,
                        WebkitBoxOrient: "vertical",
                        overflow: "hidden",
                        lineHeight: 1.5,
                      }}
                    >
                      {c.outline}
                    </Typography>
                  )}

                  {/* Per-field cherry-pick chips */}
                  <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.5, pt: 0.25 }}>
                    {c.title && (
                      <Chip
                        size="small"
                        variant="outlined"
                        label="+ 仅用此标题"
                        onClick={() => adoptSingleField(c, "title", "标题", c.title)}
                        sx={{ height: 22, fontSize: "0.66rem" }}
                      />
                    )}
                    {c.actor && (
                      <Chip
                        size="small"
                        variant="outlined"
                        label="+ 仅用此演员"
                        onClick={() => adoptSingleField(c, "actor", "演员", c.actor)}
                        sx={{ height: 22, fontSize: "0.66rem" }}
                      />
                    )}
                    {c.outline && (
                      <Chip
                        size="small"
                        variant="outlined"
                        label="+ 仅用此简介"
                        onClick={() => adoptSingleField(c, "outline", "简介", c.outline)}
                        sx={{ height: 22, fontSize: "0.66rem" }}
                      />
                    )}
                    {c.tag && (
                      <Chip
                        size="small"
                        variant="outlined"
                        label="+ 仅用此标签"
                        onClick={() => adoptSingleField(c, "tag", "标签", c.tag)}
                        sx={{ height: 22, fontSize: "0.66rem" }}
                      />
                    )}
                  </Box>
                </Box>
              ))}

              {failedCandidates.length > 0 && (
                <Box
                  sx={{
                    p: 1.25,
                    borderRadius: "12px",
                    bgcolor: tokens.surfaceSubtle,
                    border: `1px solid ${tokens.border}`,
                    display: "flex",
                    flexDirection: "column",
                    gap: 0.4,
                  }}
                >
                  <Typography variant="caption" sx={{ color: "text.disabled", fontWeight: 600 }}>
                    未命中站点（{failedCandidates.length}）
                  </Typography>
                  {failedCandidates.map((c) => (
                    <Typography key={c.site} variant="caption" className="mono" sx={{ color: "text.disabled", fontSize: "0.68rem" }}>
                      · {c.site}: {c.error || "无数据"} ({c.elapsed_ms}ms)
                    </Typography>
                  ))}
                </Box>
              )}
            </Box>
          )}

          {subView === "covers" && (
            <Box sx={{ display: "flex", flexDirection: "column", gap: 1.25 }}>
              {/* Privacy Lock Header */}
              <Box
                sx={{
                  px: 1.5,
                  py: 1,
                  borderRadius: "14px",
                  bgcolor: tokens.surfaceSubtle,
                  border: `1px solid ${tokens.border}`,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 1,
                }}
              >
                <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
                  {unlockCovers ? (
                    <EyeIcon sx={{ fontSize: 15, color: tokens.accent }} />
                  ) : (
                    <EyeOffIcon sx={{ fontSize: 15, color: "text.disabled" }} />
                  )}
                  <Typography variant="caption" sx={{ fontWeight: 600 }}>
                    {unlockCovers ? "预览已解锁（经由内置代理加载）" : "候选图默认隐私隐藏（按 H 随时一键隐藏）"}
                  </Typography>
                </Box>
                <Button
                  size="small"
                  variant={unlockCovers ? "outlined" : "contained"}
                  onClick={() => setUnlockCovers((v) => !v)}
                  sx={{
                    borderRadius: 999,
                    px: 1.5,
                    fontSize: "0.7rem",
                    fontWeight: 700,
                    ...(!unlockCovers ? { color: "#fff", "&:hover": { color: "#fff" } } : {}),
                  }}
                >
                  {unlockCovers ? "重新遮蔽" : "解锁预览候选图"}
                </Button>
              </Box>

              {result.cover_candidates.length === 0 ? (
                <Alert severity="info" sx={{ borderRadius: "14px" }}>
                  本次命中的站点未提供候选封面图 URL。
                </Alert>
              ) : (
                <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1 }}>
                  {result.cover_candidates.map((cover) => (
                    <ProxyCoverCard
                      key={cover.url}
                      cover={cover}
                      unlocked={unlockCovers}
                      isPoster={chosenPosterUrl === cover.url}
                      isThumb={chosenThumbUrl === cover.url}
                      onSelectPoster={() =>
                        setChosenPosterUrl((prev) => (prev === cover.url ? "" : cover.url))
                      }
                      onSelectThumb={() =>
                        setChosenThumbUrl((prev) => (prev === cover.url ? "" : cover.url))
                      }
                    />
                  ))}
                </Box>
              )}
            </Box>
          )}
        </>
      )}

      {/* Sticky Selection & Apply Panel */}
      {hasPendingChanges && (
        <Box
          sx={{
            p: 1.5,
            borderRadius: "16px",
            bgcolor: tokens.active,
            border: `1.5px solid ${tokens.accent}`,
            display: "flex",
            flexDirection: "column",
            gap: 1,
          }}
        >
          <Typography variant="caption" sx={{ fontWeight: 700, color: tokens.accent }}>
            待应用清单（仅写入你手动挑选的项）
          </Typography>
          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.6 }}>
            {pendingFieldCount > 0 && (
              <Chip
                size="small"
                label={`文字字段 ${pendingFieldCount} 项（${fieldOrigin || "多源"}）`}
                onDelete={() => {
                  setFieldDraft({});
                  setFieldOrigin("");
                }}
                sx={{ height: 24, fontSize: "0.7rem", bgcolor: tokens.surface }}
              />
            )}
            {chosenPosterUrl && (
              <Chip
                size="small"
                label="新竖版海报 poster.jpg"
                onDelete={() => setChosenPosterUrl("")}
                sx={{ height: 24, fontSize: "0.7rem", bgcolor: tokens.surface }}
              />
            )}
            {chosenThumbUrl && (
              <Chip
                size="small"
                label={syncFanart ? "新横版封面 thumb + fanart" : "新横版封面 thumb.jpg"}
                onDelete={() => setChosenThumbUrl("")}
                sx={{ height: 24, fontSize: "0.7rem", bgcolor: tokens.surface }}
              />
            )}
          </Box>

          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1.25 }}>
            {chosenThumbUrl && (
              <FormControlLabel
                control={<Switch size="small" checked={syncFanart} onChange={(e) => setSyncFanart(e.target.checked)} />}
                label={<Typography variant="caption">同步更新 fanart.jpg</Typography>}
                sx={{ m: 0 }}
              />
            )}
            <FormControlLabel
              control={<Switch size="small" checked={refreshEmby} onChange={(e) => setRefreshEmby(e.target.checked)} />}
              label={<Typography variant="caption">应用后刷新 Emby/Jellyfin</Typography>}
              sx={{ m: 0 }}
            />
          </Box>

          <Button
            variant="contained"
            size="small"
            fullWidth
            startIcon={applyMut.isPending ? <CircularProgress size={13} color="inherit" /> : <CheckIcon sx={{ fontSize: 14 }} />}
            onClick={handleApply}
            disabled={applyMut.isPending || !boundPath.trim() || boundPath.trim() === "—"}
            sx={{
              borderRadius: "12px",
              py: 0.9,
              fontWeight: 700,
              color: "#fff",
              "&:hover": { color: "#fff" },
            }}
          >
            {applyMut.isPending
              ? "正在写入磁盘与封面..."
              : !boundPath.trim() || boundPath.trim() === "—"
                ? "请先选择目标视频/NFO 文件路径"
                : "确认写入 NFO 与替换封面"}
          </Button>
        </Box>
      )}

      {/* Standalone Target Video File Picker */}
      <Dialog open={pickerOpen} onClose={() => setPickerOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", py: 1.5 }}>
          <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
            选择目标影片或 .nfo 文件
          </Typography>
          <IconButton size="small" onClick={() => setPickerOpen(false)}>
            <CloseIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ p: 0, height: 420 }}>
          <FileBrowser
            selectionType="file"
            allowMultiple={false}
            onSelect={(paths) => {
              if (paths[0]) setBoundPath(paths[0]);
              setPickerOpen(false);
            }}
          />
        </DialogContent>
      </Dialog>
    </Box>
  );
}

interface MultiSourcePickerDialogProps {
  open: boolean;
  onClose: () => void;
  initialNumber?: string;
  targetVideoPath?: string;
}

export function MultiSourcePickerDialog({
  open,
  onClose,
  initialNumber = "",
  targetVideoPath = "",
}: MultiSourcePickerDialogProps) {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const muiTheme = useMuiTheme();
  const isMobile = useMediaQuery(muiTheme.breakpoints.down("sm"), { noSsr: true });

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
          bgcolor: tokens.surface,
        }}
      >
        <Box>
          <Typography variant="subtitle1" sx={{ fontWeight: 800 }}>
            多源聚合挑片 & 手动换封面
          </Typography>
          <Typography variant="caption" color="text.secondary">
            并发比对 DMM / JavDB / JavBus / MGStage，按字段采纳并换海报
          </Typography>
        </Box>
        <IconButton size="small" onClick={onClose} aria-label="关闭">
          <CloseIcon sx={{ fontSize: 18 }} />
        </IconButton>
      </DialogTitle>
      <DialogContent sx={{ p: 2 }}>
        <MultiSourcePickerPanel
          initialNumber={initialNumber}
          targetVideoPath={targetVideoPath}
          allowPickTargetPath
        />
      </DialogContent>
    </Dialog>
  );
}
