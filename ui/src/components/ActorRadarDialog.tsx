import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  InputAdornment,
  LinearProgress,
  TextField,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { useTheme as useMuiTheme } from "@mui/material/styles";
import { useMutation } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type ActorFilmItem,
  type ActorMissingRadarResponse,
  type ActorRadarActorsResponse,
  type ActorRadarSummaryItem,
  apiArchiveNumbersToVault,
  apiGetActorRadarActors,
  apiQueryActorMissingRadar,
} from "@/api/studioApi";
import { CloseIcon, CopyIcon, RefreshIcon, SearchIcon, UsersIcon } from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";

interface ActorRadarDialogProps {
  open: boolean;
  onClose: () => void;
  initialActor?: string;
}

type ActorFilter = "all" | "top3" | "no_photo";
type FilmFilter = "missing" | "sub" | "magnet" | "owned";

async function copyTextReliable(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 局域网非 HTTPS 环境下回退 textarea 复制
  }
  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.style.position = "fixed";
    el.style.left = "-9999px";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

export function ActorRadarDialog({ open, onClose, initialActor = "" }: ActorRadarDialogProps) {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const muiTheme = useMuiTheme();
  const isMobile = useMediaQuery(muiTheme.breakpoints.down("sm"), { noSsr: true });
  const { showSuccess, showError } = useToast();

  // View 1: Actor library overview
  const [actorsData, setActorsData] = useState<ActorRadarActorsResponse | null>(null);
  const [searchQuery, setSearchQuery] = useState(initialActor);
  const [actorFilter, setActorFilter] = useState<ActorFilter>("all");

  // View 2: Selected actor missing-number radar detail
  const [selectedActor, setSelectedActor] = useState<ActorRadarSummaryItem | null>(null);
  const [radarData, setRadarData] = useState<ActorMissingRadarResponse | null>(null);
  const [filmFilter, setFilmFilter] = useState<FilmFilter>("missing");
  const [filmSearch, setFilmSearch] = useState("");
  const [maxPages, setMaxPages] = useState<number>(6);

  const { mutateAsync: fetchActors, isPending: loadingActors } = useMutation({
    mutationFn: apiGetActorRadarActors,
  });
  const { mutateAsync: queryMissing, isPending: loadingRadar } = useMutation({
    mutationFn: apiQueryActorMissingRadar,
  });
  const { mutateAsync: archiveToVault } = useMutation({
    mutationFn: apiArchiveNumbersToVault,
  });
  const [archivingNum, setArchivingNum] = useState<string>("");

  const loadActorOverview = useCallback(async () => {
    try {
      const resp = await fetchActors();
      setActorsData(resp);
    } catch (e) {
      showError(`加载演员库失败：${e}`);
    }
  }, [fetchActors, showError]);

  useEffect(() => {
    if (open) {
      setSelectedActor(null);
      setRadarData(null);
      setFilmFilter("missing");
      setFilmSearch("");
      if (initialActor) setSearchQuery(initialActor);
      loadActorOverview();
    }
  }, [open, initialActor, loadActorOverview]);

  const openActorDetail = async (actor: ActorRadarSummaryItem, pages = maxPages) => {
    setSelectedActor(actor);
    setRadarData(null);
    setFilmFilter("missing");
    setFilmSearch("");
    try {
      const resp = await queryMissing({
        actor_name: actor.javdb_url || actor.name,
        emby_id: actor.emby_id,
        max_pages: pages,
      });
      setRadarData(resp);
    } catch (e) {
      showError(`查询 [${actor.name}] 缺失清单失败：${e}`);
    }
  };

  const handleDirectLookup = () => {
    const q = searchQuery.trim();
    if (!q) return;
    openActorDetail({
      name: q,
      emby_id: "",
      has_photo: false,
      owned_count: 0,
      sample_numbers: [],
      javdb_url: q.startsWith("http") ? q : "",
      source: "local",
    });
  };

  const filteredActors = useMemo(() => {
    const list = actorsData?.actors ?? [];
    const kw = searchQuery.trim().toLowerCase();
    return list.filter((a) => {
      if (actorFilter === "top3" && a.owned_count < 3) return false;
      if (actorFilter === "no_photo" && a.has_photo) return false;
      if (!kw) return true;
      return (
        a.name.toLowerCase().includes(kw) || a.sample_numbers.some((num) => num.toLowerCase().includes(kw))
      );
    });
  }, [actorsData, searchQuery, actorFilter]);

  const displayedFilms: ActorFilmItem[] = useMemo(() => {
    if (!radarData) return [];
    let base: ActorFilmItem[] = [];
    if (filmFilter === "owned") {
      base = radarData.owned_items;
    } else if (filmFilter === "sub") {
      base = radarData.missing_items.filter((i) => i.has_sub);
    } else if (filmFilter === "magnet") {
      base = radarData.missing_items.filter((i) => i.has_magnet);
    } else {
      base = radarData.missing_items;
    }
    const kw = filmSearch.trim().toLowerCase();
    if (!kw) return base;
    return base.filter(
      (f) => f.number.toLowerCase().includes(kw) || f.title.toLowerCase().includes(kw) || f.release.includes(kw),
    );
  }, [radarData, filmFilter, filmSearch]);

  const handleCopyOne = async (num: string) => {
    const ok = await copyTextReliable(num);
    if (ok) showSuccess(`已复制番号 ${num}`);
    else showError(`复制失败，请手动复制：${num}`);
  };

  const handleQuickArchive = async (num: string) => {
    setArchivingNum(num);
    try {
      const resp = await archiveToVault({ numbers: [num], download_images: true, overwrite: false });
      const first = resp.results[0];
      if (first?.status === "created") showSuccess(`已将 ${num} 无视频建档至元数据仓库`);
      else if (first?.status === "skipped") showSuccess(`${num} 已存在于元数据仓库中`);
      else showError(`建档失败：${first?.error || resp.message}`);
    } catch (e) {
      showError(`建档失败：${e}`);
    } finally {
      setArchivingNum("");
    }
  };

  const handleCopyAllVisible = async () => {
    if (displayedFilms.length === 0) return;
    const text = displayedFilms.map((f) => f.number).join("\n");
    const ok = await copyTextReliable(text);
    if (ok) showSuccess(`已复制当前筛选的 ${displayedFilms.length} 个番号`);
    else showError("浏览器限制了剪贴板写入，请逐条点击或手动复制");
  };

  const completionPct =
    radarData && radarData.total_known > 0
      ? Math.min(100, Math.round((radarData.owned_count / radarData.total_known) * 100))
      : 0;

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
          gap: 1,
          bgcolor: tokens.surface,
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
          {selectedActor && (
            <Button
              size="small"
              variant="outlined"
              onClick={() => {
                setSelectedActor(null);
                setRadarData(null);
              }}
              sx={{ borderRadius: 999, minWidth: "auto", px: 1.25 }}
            >
              ‹ 演员库
            </Button>
          )}
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="subtitle1" noWrap sx={{ fontWeight: 800 }}>
              {selectedActor ? `${selectedActor.name} · 收藏雷达` : "Emby / 本地演员收藏雷达"}
            </Typography>
            <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block" }}>
              {selectedActor
                ? "联网比对 JavDB 作品清单与库内已收藏番号（纯手动查缺与复制，零下载器）"
                : "查看每位演员的已收藏数量，点选即可比对缺失番号并一键复制"}
            </Typography>
          </Box>
        </Box>
        <IconButton size="small" onClick={onClose} aria-label="关闭">
          <CloseIcon sx={{ fontSize: 18 }} />
        </IconButton>
      </DialogTitle>

      <DialogContent sx={{ p: 2, display: "flex", flexDirection: "column", gap: 1.5 }}>
        {/* VIEW 1: Actor Overview */}
        {!selectedActor && (
          <>
            {/* Connection & Stats Strip */}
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
              <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 0.75 }}>
                <Chip
                  size="small"
                  label={actorsData?.emby_connected ? "Emby/Jellyfin 已联动" : "本地 NFO 统计模式"}
                  sx={{
                    height: 24,
                    fontSize: "0.7rem",
                    fontWeight: 700,
                    bgcolor: actorsData?.emby_connected ? "rgba(5, 150, 105, 0.12)" : tokens.active,
                    color: actorsData?.emby_connected ? tokens.ok : tokens.accent,
                  }}
                />
                {actorsData && (
                  <>
                    <Chip
                      size="small"
                      className="mono"
                      label={`演员 ${actorsData.total_actors}`}
                      sx={{ height: 24, fontSize: "0.7rem", bgcolor: tokens.surfaceSubtle }}
                    />
                    <Chip
                      size="small"
                      className="mono"
                      label={`已索引 NFO ${actorsData.scanned_local_movies}`}
                      sx={{ height: 24, fontSize: "0.7rem", bgcolor: tokens.surfaceSubtle }}
                    />
                  </>
                )}
              </Box>
              <Button
                size="small"
                variant="outlined"
                startIcon={loadingActors ? <CircularProgress size={13} /> : <RefreshIcon sx={{ fontSize: 13 }} />}
                onClick={loadActorOverview}
                disabled={loadingActors}
                sx={{ borderRadius: 999 }}
              >
                刷新
              </Button>
              {actorsData?.emby_message && (
                <Typography variant="caption" color="text.secondary" sx={{ width: "100%", fontSize: "0.72rem" }}>
                  {actorsData.emby_message}
                </Typography>
              )}
            </Box>

            {/* Search or Direct Query Any Actor */}
            <Box sx={{ display: "flex", gap: 1, alignItems: "center" }}>
              <TextField
                size="small"
                fullWidth
                placeholder="筛选演员名 / 番号，或直接输入任意演员名 / JavDB 链接查缺..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && searchQuery.trim()) handleDirectLookup();
                }}
                slotProps={{
                  input: {
                    startAdornment: (
                      <InputAdornment position="start">
                        <SearchIcon sx={{ fontSize: 15, color: "text.disabled" }} />
                      </InputAdornment>
                    ),
                  },
                }}
              />
              <Button
                size="small"
                variant="contained"
                onClick={handleDirectLookup}
                disabled={!searchQuery.trim()}
                sx={{
                  flexShrink: 0,
                  borderRadius: "12px",
                  px: 1.5,
                  py: 0.9,
                  fontWeight: 700,
                  color: "#fff",
                  "&:hover": { color: "#fff" },
                }}
              >
                直接查缺
              </Button>
            </Box>

            {/* Filter Chips */}
            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75 }}>
              {(
                [
                  { id: "all" as const, label: `全部演员 (${actorsData?.actors.length ?? 0})` },
                  {
                    id: "top3" as const,
                    label: `常收 ≥ 3 部 (${(actorsData?.actors ?? []).filter((a) => a.owned_count >= 3).length})`,
                  },
                  ...(actorsData?.emby_connected
                    ? [
                        {
                          id: "no_photo" as const,
                          label: `Emby 缺头像 (${(actorsData?.actors ?? []).filter((a) => !a.has_photo).length})`,
                        },
                      ]
                    : []),
                ] as const
              ).map((f) => {
                const active = actorFilter === f.id;
                return (
                  <Chip
                    key={f.id}
                    size="small"
                    label={f.label}
                    onClick={() => setActorFilter(f.id)}
                    sx={{
                      height: 26,
                      fontSize: "0.72rem",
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

            {/* Actor Cards Grid */}
            {loadingActors && !actorsData ? (
              <Box sx={{ py: 6, display: "flex", flexDirection: "column", alignItems: "center", gap: 1.25 }}>
                <CircularProgress size={24} />
                <Typography variant="caption" color="text.secondary">
                  正在汇总 Emby 与本地媒体库演员...
                </Typography>
              </Box>
            ) : filteredActors.length === 0 ? (
              <Alert severity="info" sx={{ borderRadius: "14px" }}>
                当前筛选下暂无演员。你也可以直接在上方输入框键入任意演员姓名或 JavDB 演员链接，点「直接查缺」发起雷达比对。
              </Alert>
            ) : (
              <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1 }}>
                {filteredActors.map((actor) => (
                  <Box
                    key={`${actor.name}-${actor.emby_id}`}
                    onClick={() => openActorDetail(actor)}
                    sx={{
                      p: 1.5,
                      borderRadius: "16px",
                      bgcolor: tokens.surface,
                      border: `1px solid ${tokens.border}`,
                      cursor: "pointer",
                      display: "flex",
                      flexDirection: "column",
                      gap: 0.75,
                      transition: "border-color 0.15s ease",
                      "&:hover": { borderColor: tokens.accent },
                    }}
                  >
                    <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
                        <UsersIcon sx={{ fontSize: 15, color: tokens.accent, flexShrink: 0 }} />
                        <Typography variant="subtitle2" noWrap sx={{ fontWeight: 700 }}>
                          {actor.name}
                        </Typography>
                      </Box>
                      <Chip
                        size="small"
                        className="mono"
                        label={`已收 ${actor.owned_count} 部`}
                        sx={{
                          height: 22,
                          fontSize: "0.68rem",
                          fontWeight: 700,
                          bgcolor: actor.owned_count > 0 ? tokens.active : tokens.surfaceSubtle,
                          color: actor.owned_count > 0 ? tokens.accent : "text.disabled",
                          flexShrink: 0,
                        }}
                      />
                    </Box>

                    <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 0.5 }}>
                      {actor.source !== "local" && (
                        <Chip
                          size="small"
                          label={actor.has_photo ? "Emby 有头像" : "Emby 缺头像"}
                          sx={{
                            height: 20,
                            fontSize: "0.64rem",
                            bgcolor: actor.has_photo ? "rgba(5, 150, 105, 0.1)" : "rgba(217, 119, 6, 0.12)",
                            color: actor.has_photo ? tokens.ok : tokens.warn,
                          }}
                        />
                      )}
                      {actor.sample_numbers.slice(0, 3).map((num) => (
                        <Typography key={num} variant="caption" className="mono" sx={{ color: "text.disabled", fontSize: "0.68rem" }}>
                          {num}
                        </Typography>
                      ))}
                    </Box>
                  </Box>
                ))}
              </Box>
            )}
          </>
        )}

        {/* VIEW 2: Actor Missing Radar Detail */}
        {selectedActor &&
          (loadingRadar ? (
              <Box sx={{ py: 7, display: "flex", flexDirection: "column", alignItems: "center", gap: 1.5 }}>
                <CircularProgress size={26} />
                <Typography variant="body2" sx={{ fontWeight: 600 }}>
                  正在经由内置智能分流拉取 [{selectedActor.name}] 的作品清单...
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  当前扫描上限 {maxPages} 页（约 {maxPages * 40} 部），正与本地库及 Emby 已收藏番号实时比对
                </Typography>
              </Box>
            ) : radarData ? (
              <>
                {radarData.warning && (
                  <Alert severity="warning" sx={{ borderRadius: "14px" }}>
                    {radarData.warning}
                  </Alert>
                )}

                {/* Completion Bento Card */}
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
                  <Box sx={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 1 }}>
                    {[
                      { label: "已检索作品", val: radarData.total_known, color: "text.primary" },
                      { label: "库内已收藏", val: radarData.owned_count, color: tokens.ok },
                      { label: "缺失待补", val: radarData.missing_count, color: tokens.accent },
                    ].map((stat) => (
                      <Box
                        key={stat.label}
                        sx={{
                          p: 1.1,
                          borderRadius: "12px",
                          bgcolor: tokens.surfaceSubtle,
                          textAlign: "center",
                        }}
                      >
                        <Typography variant="caption" color="text.disabled" sx={{ display: "block", fontSize: "0.68rem" }}>
                          {stat.label}
                        </Typography>
                        <Typography variant="h6" className="mono" sx={{ fontWeight: 800, color: stat.color }}>
                          {stat.val}
                        </Typography>
                      </Box>
                    ))}
                  </Box>

                  <Box>
                    <Box sx={{ display: "flex", justifyContent: "space-between", mb: 0.5 }}>
                      <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
                        收藏完成度（已拉取 {radarData.pages_fetched} 页{radarData.truncated ? " · 仍有更多" : ""}）
                      </Typography>
                      <Typography variant="caption" className="mono" sx={{ fontWeight: 700, color: tokens.accent }}>
                        {completionPct}%
                      </Typography>
                    </Box>
                    <LinearProgress
                      variant="determinate"
                      value={completionPct}
                      sx={{
                        height: 7,
                        borderRadius: 999,
                        bgcolor: tokens.surfaceSubtle,
                        "& .MuiLinearProgress-bar": { borderRadius: 999, bgcolor: tokens.accent },
                      }}
                    />
                  </Box>

                  {radarData.truncated && maxPages < 20 && (
                    <Box sx={{ display: "flex", justifyContent: "flex-end" }}>
                      <Button
                        size="small"
                        variant="outlined"
                        onClick={() => {
                          const nextPages = Math.min(20, maxPages + 6);
                          setMaxPages(nextPages);
                          openActorDetail(selectedActor, nextPages);
                        }}
                        sx={{ borderRadius: 999, fontSize: "0.72rem" }}
                      >
                        加深拉取至 {Math.min(20, maxPages + 6)} 页
                      </Button>
                    </Box>
                  )}
                </Box>

                {/* Filter Segmented Bar + Copy All */}
                <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                  <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.6 }}>
                    {(
                      [
                        { id: "missing" as const, label: `全部缺失 (${radarData.missing_count})` },
                        {
                          id: "sub" as const,
                          label: `有中字 (${radarData.missing_items.filter((i) => i.has_sub).length})`,
                        },
                        {
                          id: "magnet" as const,
                          label: `有磁力 (${radarData.missing_items.filter((i) => i.has_magnet).length})`,
                        },
                        { id: "owned" as const, label: `已收藏 (${radarData.owned_count})` },
                      ] as const
                    ).map((t) => {
                      const active = filmFilter === t.id;
                      return (
                        <Button
                          key={t.id}
                          size="small"
                          variant={active ? "contained" : "outlined"}
                          onClick={() => setFilmFilter(t.id)}
                          sx={{
                            borderRadius: 999,
                            px: 1.25,
                            py: 0.3,
                            minWidth: "auto",
                            fontSize: "0.72rem",
                            fontWeight: active ? 700 : 500,
                            boxShadow: "none",
                            ...(active
                              ? { bgcolor: tokens.accent, color: "#fff", "&:hover": { bgcolor: tokens.accent, color: "#fff" } }
                              : {}),
                          }}
                        >
                          {t.label}
                        </Button>
                      );
                    })}
                  </Box>

                  <Button
                    size="small"
                    variant="contained"
                    startIcon={<CopyIcon sx={{ fontSize: 13 }} />}
                    onClick={handleCopyAllVisible}
                    disabled={displayedFilms.length === 0}
                    sx={{
                      borderRadius: 999,
                      px: 1.5,
                      fontSize: "0.72rem",
                      fontWeight: 700,
                      color: "#fff",
                      "&:hover": { color: "#fff" },
                    }}
                  >
                    复制全部 ({displayedFilms.length})
                  </Button>
                </Box>

                <TextField
                  size="small"
                  fullWidth
                  placeholder="在结果中筛选番号、标题或发行年份..."
                  value={filmSearch}
                  onChange={(e) => setFilmSearch(e.target.value)}
                />

                {/* Film List Cards */}
                {displayedFilms.length === 0 ? (
                  <Alert severity="success" sx={{ borderRadius: "14px" }}>
                    {filmFilter === "owned" ? "该演员在当前检索页内尚未匹配到库内已收藏作品。" : "当前筛选下没有缺失作品！"}
                  </Alert>
                ) : (
                  <Box sx={{ display: "flex", flexDirection: "column", gap: 0.85 }}>
                    {displayedFilms.map((film) => (
                      <Box
                        key={`${film.number}-${film.release}`}
                        sx={{
                          p: 1.35,
                          borderRadius: "14px",
                          bgcolor: tokens.surface,
                          border: `1px solid ${film.owned ? "rgba(5, 150, 105, 0.35)" : tokens.border}`,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 1.25,
                        }}
                      >
                        <Box sx={{ minWidth: 0, flex: 1 }}>
                          <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 0.6, mb: 0.35 }}>
                            <Typography variant="subtitle2" className="mono" sx={{ fontWeight: 800 }}>
                              {film.number}
                            </Typography>
                            {film.release && (
                              <Typography variant="caption" className="mono" sx={{ color: "text.disabled", fontSize: "0.7rem" }}>
                                {film.release}
                              </Typography>
                            )}
                            {film.owned && (
                              <Chip
                                size="small"
                                label="已收藏"
                                sx={{ height: 18, fontSize: "0.62rem", fontWeight: 700, bgcolor: "rgba(5, 150, 105, 0.12)", color: tokens.ok }}
                              />
                            )}
                            {film.has_sub && (
                              <Chip
                                size="small"
                                label="中字"
                                sx={{ height: 18, fontSize: "0.62rem", fontWeight: 700, bgcolor: "rgba(217, 119, 6, 0.14)", color: tokens.warn }}
                              />
                            )}
                            {film.has_magnet && (
                              <Chip
                                size="small"
                                label="有源"
                                sx={{ height: 18, fontSize: "0.62rem", fontWeight: 700, bgcolor: tokens.active, color: tokens.accent }}
                              />
                            )}
                          </Box>
                          {film.title && (
                            <Typography
                              variant="caption"
                              sx={{
                                color: "text.secondary",
                                display: "-webkit-box",
                                WebkitLineClamp: 2,
                                WebkitBoxOrient: "vertical",
                                overflow: "hidden",
                                lineHeight: 1.45,
                              }}
                            >
                              {film.title}
                            </Typography>
                          )}
                        </Box>

                        <Box sx={{ display: "flex", gap: 0.5, flexShrink: 0 }}>
                          {!film.owned && (
                            <Button
                              size="small"
                              variant="outlined"
                              disabled={archivingNum === film.number}
                              onClick={() => handleQuickArchive(film.number)}
                              sx={{ borderRadius: 999, px: 1.1, fontSize: "0.7rem" }}
                            >
                              {archivingNum === film.number ? "建档中" : "建档"}
                            </Button>
                          )}
                          <Button
                            size="small"
                            variant="outlined"
                            startIcon={<CopyIcon sx={{ fontSize: 12 }} />}
                            onClick={() => handleCopyOne(film.number)}
                            sx={{ borderRadius: 999, px: 1.25, fontSize: "0.72rem" }}
                          >
                            复制
                          </Button>
                        </Box>
                      </Box>
                    ))}
                  </Box>
                )}
              </>
            ) : null)}
      </DialogContent>
    </Dialog>
  );
}
