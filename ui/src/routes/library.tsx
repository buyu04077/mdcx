import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  IconButton,
  InputAdornment,
  Paper,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { lazy, memo, Suspense, useDeferredValue, useEffect, useRef, useState } from "react";
import {
  type AiSearchItemDto,
  type AiSemanticSearchResponse,
  apiAiSemanticSearch,
} from "@/api/aiApi";
import {
  apiFetchLocalImageUrl,
  apiGetUnifiedLibraryPreview,
  type LibraryPreviewItem,
} from "@/api/studioApi";
import {
  ChevronRightIcon,
  CloseIcon,
  EyeIcon,
  EyeOffIcon,
  FolderIcon,
  RefreshIcon,
  SearchIcon,
  SparklesIcon,
} from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";
import { type ScrapeQueueItem, useScrapeStore } from "@/store/scrapeStore";

const InspectorDrawer = lazy(() =>
  import("@/components/InspectorDrawer").then((m) => ({ default: m.InspectorDrawer })),
);
const MetadataVaultDialog = lazy(() =>
  import("@/components/MetadataVaultDialog").then((m) => ({ default: m.MetadataVaultDialog })),
);

export const Route = createFileRoute("/library")({
  component: LibraryPage,
});

type LibFilter = "all" | "linked" | "metadata_only" | "legacy" | "broken";
const PAGE_SIZE = 40;

function toQueueItem(v: LibraryPreviewItem): ScrapeQueueItem {
  return {
    id: `lib-${v.nfo_path}`,
    code: v.number,
    title: v.title || v.number,
    originalTitle: v.originaltitle || "",
    actor: v.actor || "—",
    release: v.release || "—",
    website: v.source === "vault" ? "VAULT" : "LOCAL",
    status: "done",
    definition: v.library_status === "linked" ? ".STRM" : v.library_status === "metadata_only" ? "ARCHIVE" : "LOCAL",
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

/** 仅在用户显式解锁缩略图且卡片滚入可视区时懒加载本地封面，卸载自动释放 Blob URL */
const LazyThumb = memo(function LazyThumb({ path, alt }: { path: string; alt: string }) {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(false);
  const [blobUrl, setBlobUrl] = useState("");

  useEffect(() => {
    const el = hostRef.current;
    if (!el || inView) return;
    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          io.disconnect();
        }
      },
      { rootMargin: "120px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [inView]);

  useEffect(() => {
    if (!inView || !path) return;
    let alive = true;
    let created = "";
    apiFetchLocalImageUrl(path)
      .then((u) => {
        if (alive) {
          created = u;
          setBlobUrl(u);
        } else {
          URL.revokeObjectURL(u);
        }
      })
      .catch(() => {
        if (alive) setBlobUrl("");
      });
    return () => {
      alive = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [inView, path]);

  return (
    <Box
      ref={hostRef}
      sx={{
        width: 58,
        height: 82,
        borderRadius: "10px",
        overflow: "hidden",
        bgcolor: tokens.surfaceSubtle,
        border: `1px solid ${tokens.border}`,
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {blobUrl ? (
        <Box component="img" src={blobUrl} alt={alt} sx={{ width: "100%", height: "100%", objectFit: "cover" }} />
      ) : (
        <Typography variant="caption" className="mono" sx={{ fontSize: "0.6rem", color: "text.disabled" }}>
          IMG
        </Typography>
      )}
    </Box>
  );
});

const LibraryCard = memo(function LibraryCard({
  item,
  showThumb,
  onSelect,
}: {
  item: LibraryPreviewItem;
  showThumb: boolean;
  onSelect: (it: LibraryPreviewItem) => void;
}) {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];

  const badge =
    item.library_status === "linked"
      ? { label: "已绑视频", bg: "rgba(5, 150, 105, 0.12)", color: tokens.ok }
      : item.library_status === "metadata_only"
        ? { label: "纯资料", bg: tokens.active, color: tokens.accent }
        : item.library_status === "broken"
          ? { label: "断链", bg: "rgba(225, 29, 72, 0.12)", color: tokens.err }
          : item.library_status === "placeholder"
            ? { label: "离线占位", bg: "rgba(217, 119, 6, 0.14)", color: tokens.warn }
            : { label: "整理库", bg: tokens.surfaceSubtle, color: "text.secondary" };

  const imgPath = item.poster_path || item.thumb_path;

  return (
    <Box
      onClick={() => onSelect(item)}
      sx={{
        p: 1.5,
        borderRadius: "16px",
        bgcolor: tokens.surface,
        border: `1px solid ${tokens.border}`,
        cursor: "pointer",
        display: "flex",
        alignItems: "center",
        gap: 1.25,
        contentVisibility: "auto",
        containIntrinsicSize: "92px",
        "&:active": { bgcolor: tokens.hover },
      }}
    >
      {showThumb && imgPath && <LazyThumb path={imgPath} alt={item.number} />}

      <Box sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 0.45 }}>
        <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 0.6 }}>
          <Typography variant="subtitle2" className="mono" sx={{ fontWeight: 800 }}>
            {item.number}
          </Typography>
          <Chip
            size="small"
            label={badge.label}
            sx={{ height: 19, fontSize: "0.62rem", fontWeight: 700, bgcolor: badge.bg, color: badge.color }}
          />
          {item.has_sub && (
            <Chip
              size="small"
              label="中字"
              sx={{ height: 19, fontSize: "0.62rem", fontWeight: 700, bgcolor: "rgba(217, 119, 6, 0.14)", color: tokens.warn }}
            />
          )}
          {item.series && (
            <Chip
              size="small"
              label={item.series}
              sx={{ height: 19, fontSize: "0.62rem", maxWidth: 160, bgcolor: tokens.surfaceSubtle }}
            />
          )}
        </Box>

        <Typography
          variant="body2"
          sx={{
            fontWeight: 600,
            lineHeight: 1.38,
            display: "-webkit-box",
            WebkitLineClamp: 2,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
          }}
        >
          {item.title}
        </Typography>

        <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 0.85 }}>
          {item.actor && (
            <Typography variant="caption" color="text.secondary" noWrap sx={{ maxWidth: 220 }}>
              {item.actor}
            </Typography>
          )}
          {item.release && (
            <Typography variant="caption" className="mono" color="text.disabled">
              {item.release}
            </Typography>
          )}
        </Box>
      </Box>

      <ChevronRightIcon sx={{ fontSize: 16, color: "text.disabled", flexShrink: 0 }} />
    </Box>
  );
});

function aiItemToQueueItem(v: AiSearchItemDto): ScrapeQueueItem {
  return {
    id: `ai-lib-${v.nfo_path}`,
    code: v.number,
    title: v.title || v.number,
    originalTitle: v.originaltitle || "",
    actor: v.actor || "—",
    release: v.release || "—",
    website: v.source === "vault" ? "VAULT" : "LOCAL",
    status: "done",
    definition: v.has_sub ? "中字" : v.source === "vault" ? "VAULT" : "LOCAL",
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

function LibraryPage() {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showError } = useToast();
  const privacyNonce = useScrapeStore((s) => s.privacyNonce);

  const [filter, setFilter] = useState<LibFilter>("all");
  const [searchInput, setSearchInput] = useState("");
  const deferredSearch = useDeferredValue(searchInput);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [refreshTick, setRefreshTick] = useState(0);

  // AI 大白话语义搜片模式
  const [aiSearchMode, setAiSearchMode] = useState(false);
  const [aiSearchRes, setAiSearchRes] = useState<AiSemanticSearchResponse | null>(null);
  const aiSearchMut = useMutation({ mutationFn: apiAiSemanticSearch });

  // 缩略图隐私锁：默认关闭（零图请求），联动全局 privacyNonce（按 H 或隐私锁一键复锁）
  const [unlockedAtNonce, setUnlockedAtNonce] = useState<number | null>(null);
  const showThumbs = unlockedAtNonce === privacyNonce;

  const [selectedItem, setSelectedItem] = useState<ScrapeQueueItem | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [vaultOpen, setVaultOpen] = useState(false);

  const libraryQ = useQuery({
    queryKey: ["unifiedLibraryPreview", aiSearchMode ? "" : deferredSearch, filter, limit, refreshTick],
    queryFn: () =>
      apiGetUnifiedLibraryPreview({
        q: aiSearchMode ? "" : deferredSearch,
        status: filter,
        offset: 0,
        limit,
        refresh: refreshTick > 0,
      }),
    placeholderData: (prev) => prev,
  });

  const data = libraryQ.data;
  const items = data?.items ?? [];

  const handleManualRefresh = () => {
    setRefreshTick((t) => t + 1);
  };

  const handleRunAiSearch = async () => {
    const q = searchInput.trim();
    if (!q) return;
    try {
      const res = await aiSearchMut.mutateAsync({ query: q, limit: 25, use_ai: true });
      setAiSearchRes(res);
    } catch (e) {
      showError(`AI 搜片失败: ${e}`);
    }
  };

  const handleOpenItem = (it: LibraryPreviewItem) => {
    setSelectedItem(toQueueItem(it));
    setDrawerOpen(true);
  };

  const handleOpenAiItem = (it: AiSearchItemDto) => {
    setSelectedItem(aiItemToQueueItem(it));
    setDrawerOpen(true);
  };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
      {/* Top Minimal Header Card */}
      <Paper sx={{ p: 2, borderRadius: "20px", display: "flex", flexDirection: "column", gap: 1.25 }}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 800, lineHeight: 1.2 }}>
              片库数据
            </Typography>
            <Typography variant="caption" className="mono" color="text.secondary">
              共 {data?.total ?? 0} 部 · 仓库 C {data?.vault_count ?? 0} · 整理库 B {data?.legacy_count ?? 0}
            </Typography>
          </Box>

          <Box sx={{ display: "flex", alignItems: "center", gap: 0.65, flexShrink: 0 }}>
            <Button
              size="small"
              variant="contained"
              startIcon={<SparklesIcon sx={{ fontSize: 13 }} />}
              onClick={() => setVaultOpen(true)}
              sx={{
                borderRadius: 999,
                px: 1.35,
                fontSize: "0.73rem",
                fontWeight: 700,
                color: "#fff",
                "&:hover": { color: "#fff" },
              }}
            >
              仓库管理
            </Button>
            <Button
              size="small"
              variant="outlined"
              startIcon={<FolderIcon sx={{ fontSize: 13 }} />}
              onClick={() => navigate({ to: "/files" })}
              sx={{ borderRadius: 999, px: 1.25, fontSize: "0.73rem" }}
            >
              文件
            </Button>
          </Box>
        </Box>

        {/* Search + AI Search Toggle + Privacy Thumb Toggle + Refresh */}
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.65 }}>
          <TextField
            size="small"
            fullWidth
            placeholder={
              aiSearchMode
                ? "大白话搜片：如「类似 SSIS-001 的中字剧情」或「2024 悬疑」"
                : "搜索番号、标题、演员、系列..."
            }
            value={searchInput}
            onChange={(e) => {
              setSearchInput(e.target.value);
              if (!aiSearchMode) setLimit(PAGE_SIZE);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && aiSearchMode) {
                handleRunAiSearch();
              }
            }}
            slotProps={{
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    {aiSearchMode ? (
                      <SparklesIcon sx={{ fontSize: 15, color: tokens.accent }} />
                    ) : (
                      <SearchIcon sx={{ fontSize: 15, color: "text.disabled" }} />
                    )}
                  </InputAdornment>
                ),
              },
            }}
          />
          {aiSearchMode ? (
            <Button
              size="small"
              variant="contained"
              disabled={!searchInput.trim() || aiSearchMut.isPending}
              onClick={handleRunAiSearch}
              sx={{
                borderRadius: "10px",
                px: 1.5,
                py: 0.85,
                minWidth: 62,
                fontSize: "0.74rem",
                fontWeight: 700,
                flexShrink: 0,
                color: "#ffffff",
                "&:hover": { color: "#ffffff" },
              }}
            >
              {aiSearchMut.isPending ? <CircularProgress size={14} color="inherit" /> : "AI 搜"}
            </Button>
          ) : null}
          <Tooltip title={aiSearchMode ? "切换回普通搜索" : "开启 AI 大白话语义搜片"}>
            <Button
              size="small"
              variant={aiSearchMode ? "outlined" : "outlined"}
              onClick={() => {
                setAiSearchMode((prev) => {
                  const next = !prev;
                  if (!next) setAiSearchRes(null);
                  return next;
                });
              }}
              sx={{
                borderRadius: "10px",
                px: 1.1,
                py: 0.78,
                minWidth: "auto",
                flexShrink: 0,
                fontSize: "0.72rem",
                fontWeight: 700,
                borderColor: aiSearchMode ? tokens.accent : tokens.border,
                bgcolor: aiSearchMode ? tokens.active : tokens.surfaceSubtle,
                color: aiSearchMode ? tokens.accent : "text.secondary",
              }}
            >
              {aiSearchMode ? <CloseIcon sx={{ fontSize: 15 }} /> : "AI"}
            </Button>
          </Tooltip>
          <Tooltip title={showThumbs ? "点击重新隐藏缩略图" : "解锁本地封面缩略图预览"}>
            <IconButton
              size="small"
              onClick={() => setUnlockedAtNonce((curr) => (curr === privacyNonce ? null : privacyNonce))}
              sx={{
                border: `1px solid ${showThumbs ? tokens.accent : tokens.border}`,
                bgcolor: showThumbs ? tokens.active : tokens.surfaceSubtle,
                color: showThumbs ? tokens.accent : "text.secondary",
                borderRadius: "10px",
                p: 0.85,
              }}
            >
              {showThumbs ? <EyeIcon sx={{ fontSize: 16 }} /> : <EyeOffIcon sx={{ fontSize: 16 }} />}
            </IconButton>
          </Tooltip>
          <Tooltip title="重新扫描磁盘">
            <IconButton
              size="small"
              onClick={handleManualRefresh}
              disabled={libraryQ.isFetching}
              sx={{
                border: `1px solid ${tokens.border}`,
                bgcolor: tokens.surfaceSubtle,
                borderRadius: "10px",
                p: 0.85,
              }}
            >
              {libraryQ.isFetching ? <CircularProgress size={15} /> : <RefreshIcon sx={{ fontSize: 16 }} />}
            </IconButton>
          </Tooltip>
        </Box>

        {/* AI Search Helper Strip OR Standard Filter Chips */}
        {aiSearchMode ? (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 0.65 }}>
            <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 0.55 }}>
              <Chip
                size="small"
                icon={<SparklesIcon sx={{ fontSize: 12 }} />}
                label="AI 语义搜片已开启"
                sx={{ height: 23, fontSize: "0.68rem", fontWeight: 700, bgcolor: tokens.active, color: tokens.accent }}
              />
              {aiSearchRes?.expanded_keywords.map((kw) => (
                <Chip
                  key={kw}
                  size="small"
                  label={kw}
                  sx={{ height: 22, fontSize: "0.66rem", bgcolor: tokens.surfaceSubtle }}
                />
              ))}
            </Box>
            {aiSearchRes?.note && (
              <Typography variant="caption" color="text.secondary">
                {aiSearchRes.note}
              </Typography>
            )}
          </Box>
        ) : (
          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.6 }}>
            {(
              [
                { id: "all" as const, label: `全部 (${data?.total ?? 0})` },
                { id: "linked" as const, label: `已绑视频 (${data?.linked_count ?? 0})` },
                { id: "metadata_only" as const, label: `纯资料 (${data?.metadata_only_count ?? 0})` },
                { id: "legacy" as const, label: `整理库 (${data?.legacy_count ?? 0})` },
                ...((data?.broken_count ?? 0) > 0
                  ? [{ id: "broken" as const, label: `断链 (${data?.broken_count ?? 0})` }]
                  : []),
              ] as const
            ).map((f) => {
              const active = filter === f.id;
              return (
                <Chip
                  key={f.id}
                  size="small"
                  label={f.label}
                  onClick={() => {
                    setFilter(f.id);
                    setLimit(PAGE_SIZE);
                  }}
                  sx={{
                    height: 25,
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
        )}
      </Paper>

      {/* AI Semantic Search Results OR Standard Library Cards List */}
      {aiSearchMode ? (
        aiSearchMut.isPending ? (
          <Box sx={{ py: 7, display: "flex", flexDirection: "column", alignItems: "center", gap: 1 }}>
            <CircularProgress size={24} />
            <Typography variant="caption" color="text.secondary">
              正在理解语义并在片库中检索匹配作品...
            </Typography>
          </Box>
        ) : !aiSearchRes ? (
          <Alert severity="info" sx={{ borderRadius: "16px" }}>
            输入大白话后按回车或点击「AI 搜」：支持直接说年份、是否中字、题材氛围，甚至「类似 SSIS-001 的作品」。
          </Alert>
        ) : aiSearchRes.items.length === 0 ? (
          <Alert severity="warning" sx={{ borderRadius: "16px" }}>
            没有在本地片库里找到与「{aiSearchRes.query}」高契合的作品，可以换几个更宽泛的描述词再试。
          </Alert>
        ) : (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 0.9 }}>
            {aiSearchRes.items.map((it) => {
              const imgPath = it.poster_path || it.thumb_path;
              return (
                <Box
                  key={it.nfo_path}
                  onClick={() => handleOpenAiItem(it)}
                  sx={{
                    p: 1.5,
                    borderRadius: "16px",
                    bgcolor: tokens.surface,
                    border: `1px solid ${tokens.border}`,
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    gap: 1.25,
                    "&:hover": { borderColor: tokens.accent },
                  }}
                >
                  {showThumbs && imgPath && <LazyThumb path={imgPath} alt={it.number} />}
                  <Box sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 0.4 }}>
                    <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 0.6 }}>
                      <Typography variant="subtitle2" className="mono" sx={{ fontWeight: 800 }}>
                        {it.number}
                      </Typography>
                      <Chip
                        size="small"
                        label={`匹配 ${Math.round(it.match_score)}%`}
                        sx={{
                          height: 19,
                          fontSize: "0.62rem",
                          fontWeight: 700,
                          bgcolor: "rgba(5, 150, 105, 0.12)",
                          color: tokens.ok,
                        }}
                      />
                      {it.has_sub && (
                        <Chip
                          size="small"
                          label="中字"
                          sx={{ height: 19, fontSize: "0.62rem", fontWeight: 700, bgcolor: "rgba(217, 119, 6, 0.14)", color: tokens.warn }}
                        />
                      )}
                      {it.series && (
                        <Chip size="small" label={it.series} sx={{ height: 19, fontSize: "0.62rem", bgcolor: tokens.surfaceSubtle }} />
                      )}
                    </Box>
                    <Typography variant="body2" sx={{ fontWeight: 600, lineHeight: 1.38 }}>
                      {it.title}
                    </Typography>
                    {it.match_reason && (
                      <Typography variant="caption" sx={{ color: tokens.accent, fontWeight: 500 }}>
                        {it.match_reason}
                      </Typography>
                    )}
                    <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 0.85 }}>
                      {it.actor && (
                        <Typography variant="caption" color="text.secondary" noWrap sx={{ maxWidth: 220 }}>
                          {it.actor}
                        </Typography>
                      )}
                      {it.release && (
                        <Typography variant="caption" className="mono" color="text.disabled">
                          {it.release}
                        </Typography>
                      )}
                    </Box>
                  </Box>
                  <ChevronRightIcon sx={{ fontSize: 16, color: "text.disabled", flexShrink: 0 }} />
                </Box>
              );
            })}
          </Box>
        )
      ) : libraryQ.isLoading && items.length === 0 ? (
        <Box sx={{ py: 7, display: "flex", justifyContent: "center" }}>
          <CircularProgress size={24} />
        </Box>
      ) : items.length === 0 ? (
        <Alert severity="info" sx={{ borderRadius: "16px" }}>
          当前片库暂无已刮削作品。可点上方「仓库管理」无视频建档或老库分家，或去「刮削」页整理新影片。
        </Alert>
      ) : (
        <Box sx={{ display: "flex", flexDirection: "column", gap: 0.9 }}>
          {items.map((item) => (
            <LibraryCard key={item.nfo_path} item={item} showThumb={showThumbs} onSelect={handleOpenItem} />
          ))}

          {data?.has_more && (
            <Button
              variant="outlined"
              fullWidth
              onClick={() => setLimit((prev) => prev + PAGE_SIZE)}
              sx={{ borderRadius: "14px", py: 1, fontWeight: 600 }}
            >
              加载更多（已显示 {items.length} / {data.filtered_total}）
            </Button>
          )}
        </Box>
      )}

      {/* Lazy Drawers & Modals */}
      {drawerOpen && (
        <Suspense fallback={null}>
          <InspectorDrawer
            item={selectedItem}
            open={drawerOpen}
            onClose={() => setDrawerOpen(false)}
            onSelectItem={(next) => setSelectedItem(next)}
          />
        </Suspense>
      )}

      {vaultOpen && (
        <Suspense fallback={null}>
          <MetadataVaultDialog
            open={vaultOpen}
            onClose={() => {
              setVaultOpen(false);
              queryClient.invalidateQueries({ queryKey: ["unifiedLibraryPreview"] });
            }}
            onInspectItem={(item) => {
              setSelectedItem(item);
              setDrawerOpen(true);
            }}
          />
        </Suspense>
      )}
    </Box>
  );
}
