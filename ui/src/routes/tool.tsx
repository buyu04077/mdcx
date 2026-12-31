import {
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  IconButton,
  InputAdornment,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  TextField,
  Tooltip,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { useTheme as useMuiTheme } from "@mui/material/styles";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useState } from "react";
import {
  apiCheckCookies,
  apiCleanFiles,
  apiCompleteActorInfo,
  apiCompleteActorPhoto,
  apiFindMissingNumbers,
  apiGetActorsList,
  apiKodiActors,
  apiMaintainMediaAssets,
  apiMoveVideos,
  apiRefreshEmbyLibrary,
  apiScrapeSingle,
  apiStartScrape,
  type CookieCheckItem,
} from "@/api/studioApi";
import {
  addSubtitlesMutation,
  completeActorsMutation,
  createSymlinkMutation,
  getCurrentConfigOptions,
  getSiteUrlsOptions,
  setSiteUrlMutation,
} from "@/client/@tanstack/react-query.gen";
import { WebsiteSchema } from "@/client/schemas.gen";
import type { Website } from "@/client/types.gen";
import { FileBrowser } from "@/components/FileBrowser";

const ActorRadarDialog = lazy(() =>
  import("@/components/ActorRadarDialog").then((m) => ({ default: m.ActorRadarDialog })),
);
const EmbyCollectionsDialog = lazy(() =>
  import("@/components/EmbyCollectionsDialog").then((m) => ({ default: m.EmbyCollectionsDialog })),
);
import {
  CloseIcon,
  FileIcon,
  FolderIcon,
  GlobeIcon,
  LinkIcon,
  PlayIcon,
  SearchIcon,
  SparklesIcon,
  SubtitlesIcon,
  TrashIcon,
  UsersIcon,
} from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";

export const Route = createFileRoute("/tool")({
  component: ToolComponent,
});

type PickerTarget = "singleFile" | "sourceDir" | "destDir" | "moveSrc" | "moveDst" | null;

function ToolComponent() {
  const { resolvedMode } = useTheme();
  const muiTheme = useMuiTheme();
  const isMobile = useMediaQuery(muiTheme.breakpoints.down("sm"), { noSsr: true });
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const navigate = useNavigate();
  const { showSuccess, showError, showInfo } = useToast();

  const configQ = useQuery({ ...getCurrentConfigOptions(), retry: false });

  // 01 单文件精准刮削
  const [singleFilePath, setSingleFilePath] = useState("");
  const [singleFileUrl, setSingleFileUrl] = useState("");
  const [singleFileNumber, setSingleFileNumber] = useState("");
  const startScrape = useMutation({ mutationFn: () => apiStartScrape(false) });
  const scrapeSingleFile = useMutation({ mutationFn: apiScrapeSingle });

  // 02 软链接助手
  const [sourceDir, setSourceDir] = useState("");
  const [destDir, setDestDir] = useState("");
  const [copyFiles, setCopyFiles] = useState(false);
  const createSymlink = useMutation(createSymlinkMutation());

  // 03 缺失番号查询
  const [missingActors, setMissingActors] = useState("");
  const [actorRadarOpen, setActorRadarOpen] = useState(false);
  const findMissingMut = useMutation({ mutationFn: apiFindMissingNumbers });
  useEffect(() => {
    if (configQ.data?.actors_name) {
      setMissingActors(configQ.data.actors_name);
    }
  }, [configQ.data?.actors_name]);

  // 04 目录清理 / 视频移动 / 字幕
  const [moveSrc, setMoveSrc] = useState("");
  const [moveDst, setMoveDst] = useState("");
  const cleanFilesMut = useMutation({ mutationFn: apiCleanFiles });
  const moveVideosMut = useMutation({ mutationFn: apiMoveVideos });
  const addSubtitles = useMutation(addSubtitlesMutation());

  // 05 剧照与主题视频批量维护
  const mediaAssetsMut = useMutation({ mutationFn: apiMaintainMediaAssets });

  // 06 演员工具全集
  const [actorListMode, setActorListMode] = useState<0 | 1 | 2>(0);
  const [collectionsOpen, setCollectionsOpen] = useState(false);
  const completeActors = useMutation(completeActorsMutation());
  const actorInfoMut = useMutation({ mutationFn: apiCompleteActorInfo });
  const actorPhotoMut = useMutation({ mutationFn: apiCompleteActorPhoto });
  const actorListMut = useMutation({ mutationFn: apiGetActorsList });
  const kodiActorsMut = useMutation({ mutationFn: apiKodiActors });
  const refreshEmbyMut = useMutation({ mutationFn: () => apiRefreshEmbyLibrary() });

  // 07 网站镜像 & 真实 Cookie / Token 检测
  const [site, setSite] = useState<Website>("javdb");
  const [siteUrl, setSiteUrl] = useState("");
  const [cookieResults, setCookieResults] = useState<CookieCheckItem[] | null>(null);
  const setSiteUrlMut = useMutation(setSiteUrlMutation());
  const checkCookiesMut = useMutation({ mutationFn: apiCheckCookies });
  const currentSiteUrl = useQuery(getSiteUrlsOptions());
  const currentUrls = currentSiteUrl.isSuccess ? currentSiteUrl.data : null;
  useEffect(() => setSiteUrl(currentUrls?.[site] ?? ""), [currentUrls, site]);

  const [pickerTarget, setPickerTarget] = useState<PickerTarget>(null);

  const runAndLog = async (fn: () => Promise<{ message?: string } | unknown>, startMsg: string, goLogs = true) => {
    showInfo(startMsg);
    try {
      const res = (await fn()) as { message?: string } | undefined;
      showSuccess(res?.message || "任务已启动");
      if (goLogs) setTimeout(() => navigate({ to: "/logs" }), 800);
    } catch (error) {
      showError(`执行失败: ${error}`);
    }
  };

  const handleScrapeSingleFile = async () => {
    if (!singleFilePath.trim()) {
      showError("请输入或选择文件路径");
      return;
    }
    if (!singleFileUrl.trim() && !singleFileNumber.trim()) {
      showError("请填写目标 URL 或指定番号");
      return;
    }
    await runAndLog(
      () =>
        scrapeSingleFile.mutateAsync({
          path: singleFilePath.trim(),
          url: singleFileUrl.trim(),
          number: singleFileNumber.trim(),
        }),
      "正在启动单文件精准刮削...",
    );
  };

  const handleCreateSymlink = async () => {
    if (!sourceDir.trim() || !destDir.trim()) {
      showError("请输入源目录和目标目录");
      return;
    }
    await runAndLog(
      () =>
        createSymlink.mutateAsync({
          body: { source_dir: sourceDir.trim(), dest_dir: destDir.trim(), copy_files: copyFiles },
        }),
      "正在启动软链接创建任务...",
    );
  };

  const handleCheckCookies = async () => {
    showInfo("正在并发检测 JavDB / JavBus Cookie 与 ThePornDB Token...");
    try {
      const resp = await checkCookiesMut.mutateAsync();
      setCookieResults(resp.results);
      const okCount = resp.results.filter((r) => r.ok).length;
      showSuccess(`检测完成：${okCount} / ${resp.results.length} 项有效`);
    } catch (error) {
      showError(`Cookie 检测失败: ${error}`);
    }
  };

  const handleSetSiteUrl = async () => {
    try {
      await setSiteUrlMut.mutateAsync({ body: { site, url: siteUrl.trim() } });
      await currentSiteUrl.refetch();
      siteUrl.trim()
        ? showSuccess(`已更新 ${site} 网址: ${siteUrl.trim()}`)
        : showSuccess(`已清除 ${site} 的自定义网址`);
    } catch (error) {
      showError(`设置网站网址失败: ${error}`);
    }
  };

  const handlePickerSelect = (paths: string[]) => {
    const picked = paths[0];
    if (picked) {
      if (pickerTarget === "singleFile") setSingleFilePath(picked);
      if (pickerTarget === "sourceDir") setSourceDir(picked);
      if (pickerTarget === "destDir") setDestDir(picked);
      if (pickerTarget === "moveSrc") setMoveSrc(picked);
      if (pickerTarget === "moveDst") setMoveDst(picked);
    }
    setPickerTarget(null);
  };

  const iconBoxSx = {
    width: 30,
    height: 30,
    borderRadius: 1.5,
    bgcolor: tokens.surfaceSubtle,
    border: `1px solid ${tokens.border}`,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    color: "text.secondary",
    flexShrink: 0,
  };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1.75 }}>
      {/* Header */}
      <Paper sx={{ p: 2, borderRadius: "20px", display: "flex", flexDirection: "column", gap: 1.25 }}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 1 }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <Button
              size="small"
              variant="outlined"
              onClick={() => (window.history.length > 1 ? window.history.back() : navigate({ to: "/organize" }))}
              sx={{ borderRadius: 999, minWidth: "auto", px: 1.25 }}
            >
              ‹ 返回
            </Button>
            <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
              工具箱
            </Typography>
          </Box>
          <Button
            variant="contained"
            size="small"
            startIcon={<PlayIcon sx={{ fontSize: 13 }} />}
            onClick={() => runAndLog(() => startScrape.mutateAsync(), "正在启动全量刮削...", false)}
            disabled={startScrape.isPending}
            sx={{ borderRadius: 999 }}
          >
            {startScrape.isPending ? "正在启动..." : "开始全量刮削"}
          </Button>
        </Box>
        <Typography variant="caption" sx={{ color: "text.secondary" }}>
          单文件补刮、软链接、缺失番号查询、目录清理与视频移动、剧照/主题视频维护、Emby/Kodi 演员与凭证检测
        </Typography>
      </Paper>

      {/* 01 Single File Scrape */}
      <Paper sx={{ p: 2, borderRadius: "20px" }}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 2 }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
            <Box sx={iconBoxSx}>
              <FileIcon sx={{ fontSize: 15 }} />
            </Box>
            <Box>
              <Typography variant="subtitle2">单文件精准刮削</Typography>
              <Typography variant="caption" sx={{ color: "text.disabled" }}>
                指定单个视频文件，支持填写目标详情页 URL 或直接指定番号强制刮削
              </Typography>
            </Box>
          </Box>
          <Typography variant="caption" className="mono" sx={{ color: "text.disabled" }}>
            01
          </Typography>
        </Box>

        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1.5, alignItems: "center" }}>
          <TextField
            label="文件路径"
            placeholder="/media/incoming/example.mkv"
            value={singleFilePath}
            onChange={(e) => setSingleFilePath(e.target.value)}
            size="small"
            sx={{ flex: "1.3 1 240px" }}
            slotProps={{
              input: {
                className: "mono",
                endAdornment: (
                  <InputAdornment position="end">
                    <Tooltip title="浏览选择视频文件">
                      <IconButton size="small" onClick={() => setPickerTarget("singleFile")}>
                        <FolderIcon sx={{ fontSize: 15 }} />
                      </IconButton>
                    </Tooltip>
                  </InputAdornment>
                ),
              },
            }}
          />
          <TextField
            label="指定番号（可选）"
            placeholder="例如：SSIS-001"
            value={singleFileNumber}
            onChange={(e) => setSingleFileNumber(e.target.value)}
            size="small"
            sx={{ flex: "0.7 1 150px" }}
            slotProps={{ input: { className: "mono" } }}
          />
          <TextField
            label="目标详情页 URL（可选）"
            placeholder="https://..."
            value={singleFileUrl}
            onChange={(e) => setSingleFileUrl(e.target.value)}
            size="small"
            sx={{ flex: "1.2 1 220px" }}
            slotProps={{ input: { className: "mono" } }}
          />
          <Button
            variant="contained"
            size="small"
            onClick={handleScrapeSingleFile}
            disabled={scrapeSingleFile.isPending}
            sx={{ height: 36, px: 2.25, whiteSpace: "nowrap" }}
          >
            {scrapeSingleFile.isPending ? "执行中..." : "立即刮削"}
          </Button>
        </Box>
      </Paper>

      {/* 02 Symlink & 03 Missing Numbers */}
      <Box sx={{ display: "flex", flexDirection: "column", gap: 1.75 }}>
        <Paper sx={{ p: 2, borderRadius: "20px", display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 2 }}>
          <Box>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 2 }}>
              <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
                <Box sx={iconBoxSx}>
                  <LinkIcon sx={{ fontSize: 15 }} />
                </Box>
                <Box>
                  <Typography variant="subtitle2">网盘软链接助手</Typography>
                  <Typography variant="caption" sx={{ color: "text.disabled" }}>
                    为 Alist / CloudDrive 挂载目录在本地磁盘批量生成软链接
                  </Typography>
                </Box>
              </Box>
              <Typography variant="caption" className="mono" sx={{ color: "text.disabled" }}>
                02
              </Typography>
            </Box>

            <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
              <TextField
                label="源目录"
                value={sourceDir}
                onChange={(e) => setSourceDir(e.target.value)}
                size="small"
                fullWidth
                slotProps={{
                  input: {
                    className: "mono",
                    endAdornment: (
                      <InputAdornment position="end">
                        <IconButton size="small" onClick={() => setPickerTarget("sourceDir")}>
                          <FolderIcon sx={{ fontSize: 15 }} />
                        </IconButton>
                      </InputAdornment>
                    ),
                  },
                }}
              />
              <TextField
                label="目标目录"
                value={destDir}
                onChange={(e) => setDestDir(e.target.value)}
                size="small"
                fullWidth
                slotProps={{
                  input: {
                    className: "mono",
                    endAdornment: (
                      <InputAdornment position="end">
                        <IconButton size="small" onClick={() => setPickerTarget("destDir")}>
                          <FolderIcon sx={{ fontSize: 15 }} />
                        </IconButton>
                      </InputAdornment>
                    ),
                  },
                }}
              />
              <FormControlLabel
                control={<Checkbox size="small" checked={copyFiles} onChange={(e) => setCopyFiles(e.target.checked)} />}
                label={
                  <Typography variant="caption" color="text.secondary">
                    同步复制已存在的 NFO、封面与字幕文件
                  </Typography>
                }
              />
            </Box>
          </Box>

          <Box sx={{ display: "flex", justifyContent: "flex-end", pt: 1.5, borderTop: `1px solid ${tokens.border}` }}>
            <Button variant="outlined" size="small" onClick={handleCreateSymlink} disabled={createSymlink.isPending}>
              {createSymlink.isPending ? "正在创建..." : "一键创建软链接"}
            </Button>
          </Box>
        </Paper>

        {/* 03 Missing Numbers */}
        <Paper sx={{ p: 2, borderRadius: "20px", display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 2 }}>
          <Box>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 2 }}>
              <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
                <Box sx={iconBoxSx}>
                  <SearchIcon sx={{ fontSize: 15 }} />
                </Box>
                <Box>
                  <Typography variant="subtitle2">查询演员缺失番号</Typography>
                  <Typography variant="caption" sx={{ color: "text.disabled" }}>
                    对比本地库与演员全部作品，在实时日志输出尚未收集的缺失番号清单
                  </Typography>
                </Box>
              </Box>
              <Typography variant="caption" className="mono" sx={{ color: "text.disabled" }}>
                03
              </Typography>
            </Box>

            <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
              <TextField
                label="待查询演员名称（多个用英文逗号分隔）"
                placeholder="例如：三上悠亜, 明日花キララ"
                value={missingActors}
                onChange={(e) => setMissingActors(e.target.value)}
                size="small"
                fullWidth
                multiline
                minRows={2}
              />
              <Typography variant="caption" sx={{ color: "text.disabled", lineHeight: 1.6 }}>
                本地库路径可在「偏好设置 → 高级与开关 → 本地库」中配置；留空则使用当前配置值。
              </Typography>
            </Box>
          </Box>

          <Box
            sx={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "flex-end",
              gap: 1,
              pt: 1.5,
              borderTop: `1px solid ${tokens.border}`,
            }}
          >
            <Button
              variant="contained"
              size="small"
              onClick={() => setActorRadarOpen(true)}
              sx={{ color: "#fff", "&:hover": { color: "#fff" } }}
            >
              打开可视化演员雷达
            </Button>
            <Button
              variant="outlined"
              size="small"
              onClick={() =>
                runAndLog(
                  () => findMissingMut.mutateAsync({ actors_name: missingActors }),
                  "正在扫描本地库并查询缺失番号...",
                )
              }
              disabled={findMissingMut.isPending}
            >
              {findMissingMut.isPending ? "查询中..." : "日志模式查缺"}
            </Button>
          </Box>
        </Paper>
      </Box>

      {/* 04 Directory Cleaning, Move Videos & Subtitles */}
      <Paper sx={{ p: 2, borderRadius: "20px" }}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 2 }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
            <Box sx={iconBoxSx}>
              <SubtitlesIcon sx={{ fontSize: 15 }} />
            </Box>
            <Box>
              <Typography variant="subtitle2">目录整理、垃圾清理与字幕匹配</Typography>
              <Typography variant="caption" sx={{ color: "text.disabled" }}>
                提取子目录视频/字幕、按配置清理广告垃圾文件、从本地字幕包自动挂载字幕
              </Typography>
            </Box>
          </Box>
          <Typography variant="caption" className="mono" sx={{ color: "text.disabled" }}>
            04
          </Typography>
        </Box>

        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1.5, alignItems: "center", mb: 2 }}>
          <TextField
            label="视频提取源目录（留空使用待刮削目录）"
            value={moveSrc}
            onChange={(e) => setMoveSrc(e.target.value)}
            size="small"
            sx={{ flex: "1 1 240px" }}
            slotProps={{
              input: {
                className: "mono",
                endAdornment: (
                  <InputAdornment position="end">
                    <IconButton size="small" onClick={() => setPickerTarget("moveSrc")}>
                      <FolderIcon sx={{ fontSize: 15 }} />
                    </IconButton>
                  </InputAdornment>
                ),
              },
            }}
          />
          <TextField
            label="提取目标目录（留空则输出至 movies_moved）"
            value={moveDst}
            onChange={(e) => setMoveDst(e.target.value)}
            size="small"
            sx={{ flex: "1 1 240px" }}
            slotProps={{
              input: {
                className: "mono",
                endAdornment: (
                  <InputAdornment position="end">
                    <IconButton size="small" onClick={() => setPickerTarget("moveDst")}>
                      <FolderIcon sx={{ fontSize: 15 }} />
                    </IconButton>
                  </InputAdornment>
                ),
              },
            }}
          />
        </Box>

        <Box
          sx={{
            display: "flex",
            flexWrap: "wrap",
            gap: 1.25,
            pt: 1.5,
            borderTop: `1px solid ${tokens.border}`,
          }}
        >
          <Button
            variant="outlined"
            size="small"
            onClick={() =>
              runAndLog(
                () =>
                  moveVideosMut.mutateAsync({
                    ...(moveSrc.trim() ? { source_dir: moveSrc.trim() } : {}),
                    ...(moveDst.trim() ? { target_dir: moveDst.trim() } : {}),
                  }),
                "正在提取移动子目录视频与字幕...",
              )
            }
            disabled={moveVideosMut.isPending}
          >
            提取移动视频与字幕
          </Button>
          <Button
            variant="outlined"
            size="small"
            startIcon={<TrashIcon sx={{ fontSize: 13 }} />}
            onClick={() => runAndLog(() => cleanFilesMut.mutateAsync(), "正在按清理规则检查待刮削目录...")}
            disabled={cleanFilesMut.isPending}
          >
            检查并清理垃圾文件
          </Button>
          <Button
            variant="outlined"
            size="small"
            onClick={() => runAndLog(() => addSubtitles.mutateAsync({}), "正在扫描媒体库并匹配字幕...")}
            disabled={addSubtitles.isPending}
          >
            检查并添加字幕
          </Button>
        </Box>
      </Paper>

      {/* 05 Media Assets Batch & 06 Actor Tools */}
      <Box sx={{ display: "flex", flexDirection: "column", gap: 1.75 }}>
        {/* 05 Extras / Extrafanart Copy / Theme Videos */}
        <Paper sx={{ p: 2, borderRadius: "20px", display: "flex", flexDirection: "column", gap: 2 }}>
          <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
              <Box sx={iconBoxSx}>
                <SparklesIcon sx={{ fontSize: 15 }} />
              </Box>
              <Box>
                <Typography variant="subtitle2">剧照与主题视频批量维护</Typography>
                <Typography variant="caption" sx={{ color: "text.disabled" }}>
                  批量为整个媒体库创建或清理剧照附加内容、剧照副本与主题视频
                </Typography>
              </Box>
            </Box>
            <Typography variant="caption" className="mono" sx={{ color: "text.disabled" }}>
              05
            </Typography>
          </Box>

          <Box sx={{ display: "flex", flexDirection: "column", gap: 1.25 }}>
            {(
              [
                { kind: "extras", title: "剧照附加内容 (extras)", desc: "用于 Emby / Jellyfin 附加内容展示" },
                { kind: "extrafanart_copy", title: "剧照副本目录 (extrafanart_copy)", desc: "同步或移除独立剧照副本" },
                { kind: "theme_videos", title: "主题视频 (backdrops / theme)", desc: "将预告片同步为主题背景视频" },
              ] as const
            ).map((row) => (
              <Box
                key={row.kind}
                sx={{
                  px: 1.5,
                  py: 1.25,
                  borderRadius: 1.5,
                  bgcolor: tokens.surfaceSubtle,
                  border: `1px solid ${tokens.border}`,
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 1,
                }}
              >
                <Box>
                  <Typography variant="caption" sx={{ fontWeight: 600, display: "block" }}>
                    {row.title}
                  </Typography>
                  <Typography variant="caption" sx={{ color: "text.disabled" }}>
                    {row.desc}
                  </Typography>
                </Box>
                <Box sx={{ display: "flex", gap: 0.75 }}>
                  <Button
                    variant="outlined"
                    size="small"
                    disabled={mediaAssetsMut.isPending}
                    onClick={() =>
                      runAndLog(
                        () => mediaAssetsMut.mutateAsync({ kind: row.kind, action: "add" }),
                        `正在批量创建 ${row.title}...`,
                      )
                    }
                  >
                    批量创建
                  </Button>
                  <Button
                    variant="outlined"
                    size="small"
                    color="error"
                    disabled={mediaAssetsMut.isPending}
                    onClick={() =>
                      runAndLog(
                        () => mediaAssetsMut.mutateAsync({ kind: row.kind, action: "del" }),
                        `正在批量删除 ${row.title}...`,
                      )
                    }
                  >
                    批量删除
                  </Button>
                </Box>
              </Box>
            ))}
          </Box>
        </Paper>

        {/* 06 Emby / Jellyfin / Kodi Actors */}
        <Paper sx={{ p: 2, borderRadius: "20px", display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 2 }}>
          <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
                <Box sx={iconBoxSx}>
                  <UsersIcon sx={{ fontSize: 15 }} />
                </Box>
                <Box>
                  <Typography variant="subtitle2">Emby / Jellyfin / Kodi 演员工具</Typography>
                  <Typography variant="caption" sx={{ color: "text.disabled" }}>
                    查看媒体服务器演员名单、独立补全资料/头像、以及 Kodi 本地头像维护
                  </Typography>
                </Box>
              </Box>
              <Typography variant="caption" className="mono" sx={{ color: "text.disabled" }}>
                06
              </Typography>
            </Box>

            {/* Query Actor List */}
            <Box
              sx={{
                p: 1.5,
                borderRadius: 1.5,
                bgcolor: tokens.surfaceSubtle,
                border: `1px solid ${tokens.border}`,
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 1.25,
              }}
            >
              <FormControl size="small" sx={{ minWidth: 150, flex: 1 }}>
                <InputLabel>筛选条件</InputLabel>
                <Select
                  value={actorListMode}
                  label="筛选条件"
                  onChange={(e) => setActorListMode(Number(e.target.value) as 0 | 1 | 2)}
                >
                  <MenuItem value={0}>全部演员</MenuItem>
                  <MenuItem value={1}>缺少资料的演员</MenuItem>
                  <MenuItem value={2}>缺少头像的演员</MenuItem>
                </Select>
              </FormControl>
              <Button
                variant="outlined"
                size="small"
                onClick={() =>
                  runAndLog(() => actorListMut.mutateAsync(actorListMode), "正在拉取媒体服务器演员名单...")
                }
                disabled={actorListMut.isPending}
              >
                查看演员名单
              </Button>
            </Box>

            {/* Emby / Jellyfin Actions */}
            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
              <Button
                variant="contained"
                size="small"
                onClick={() => setCollectionsOpen(true)}
                sx={{ color: "#fff", "&:hover": { color: "#fff" } }}
              >
                Emby 智能合集引擎
              </Button>
              <Button
                variant="outlined"
                size="small"
                onClick={() =>
                  runAndLog(() => refreshEmbyMut.mutateAsync(), "正在通知媒体服务器扫描刷新媒体库...", false)
                }
                disabled={refreshEmbyMut.isPending}
              >
                通知刷新媒体库
              </Button>
              <Button
                variant="outlined"
                size="small"
                onClick={() => runAndLog(() => actorInfoMut.mutateAsync(), "正在补全演员资料...")}
                disabled={actorInfoMut.isPending}
              >
                仅补全演员资料
              </Button>
              <Button
                variant="outlined"
                size="small"
                onClick={() => runAndLog(() => actorPhotoMut.mutateAsync(), "正在补全演员头像...")}
                disabled={actorPhotoMut.isPending}
              >
                仅补全演员头像
              </Button>
              <Button
                variant="contained"
                size="small"
                onClick={() => runAndLog(() => completeActors.mutateAsync({}), "正在补全演员资料与头像...")}
                disabled={completeActors.isPending}
              >
                一键全补（资料+头像）
              </Button>
            </Box>
          </Box>

          {/* Kodi Actors Footer */}
          <Box
            sx={{
              pt: 1.5,
              borderTop: `1px solid ${tokens.border}`,
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 1,
            }}
          >
            <Typography variant="caption" sx={{ color: "text.disabled" }}>
              Kodi 本地 `.actors` 文件夹
            </Typography>
            <Box sx={{ display: "flex", gap: 1 }}>
              <Button
                variant="outlined"
                size="small"
                disabled={kodiActorsMut.isPending}
                onClick={() => runAndLog(() => kodiActorsMut.mutateAsync(true), "正在生成 Kodi 演员头像...")}
              >
                生成 Kodi 头像
              </Button>
              <Button
                variant="outlined"
                size="small"
                color="error"
                disabled={kodiActorsMut.isPending}
                onClick={() => runAndLog(() => kodiActorsMut.mutateAsync(false), "正在清理 Kodi 演员头像目录...")}
              >
                清理 Kodi 目录
              </Button>
            </Box>
          </Box>
        </Paper>
      </Box>

      {/* 07 Custom Site URLs & Real Cookie/Token Checker */}
      <Paper sx={{ p: 2, borderRadius: "20px" }}>
        <Box
          sx={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1.5,
            mb: 2,
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
            <Box sx={iconBoxSx}>
              <GlobeIcon sx={{ fontSize: 15 }} />
            </Box>
            <Box>
              <Typography variant="subtitle2">站点自定义镜像与凭证有效性检测</Typography>
              <Typography variant="caption" sx={{ color: "text.disabled" }}>
                设置站点自定义免翻网址（留空保存即清除），或真实检测 JavDB / JavBus Cookie 与 ThePornDB API Token
              </Typography>
            </Box>
          </Box>

          <Button variant="outlined" size="small" onClick={handleCheckCookies} disabled={checkCookiesMut.isPending}>
            {checkCookiesMut.isPending ? "检测中..." : "检测 Cookie / Token 有效性"}
          </Button>
        </Box>

        {cookieResults && (
          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: { xs: "1fr", md: "repeat(3, 1fr)" },
              gap: 1.25,
              mb: 2,
            }}
          >
            {cookieResults.map((r) => {
              const color = r.ok ? tokens.ok : r.configured ? tokens.err : tokens.textMuted;
              return (
                <Box
                  key={r.service}
                  sx={{
                    px: 1.5,
                    py: 1.15,
                    borderRadius: 1.5,
                    bgcolor: tokens.surfaceSubtle,
                    border: `1px solid ${tokens.border}`,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 1,
                  }}
                >
                  <Typography variant="caption" className="mono" sx={{ fontWeight: 600, textTransform: "uppercase" }}>
                    {r.service}
                  </Typography>
                  <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
                    <Box
                      component="span"
                      sx={{ width: 6, height: 6, borderRadius: "50%", bgcolor: color, flexShrink: 0 }}
                    />
                    <Typography
                      variant="caption"
                      sx={{ color, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                      title={r.message}
                    >
                      {r.message}
                    </Typography>
                  </Box>
                </Box>
              );
            })}
          </Box>
        )}

        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1.5, alignItems: "center" }}>
          <FormControl size="small" sx={{ minWidth: 140 }}>
            <InputLabel>数据源网站</InputLabel>
            <Select value={site} label="数据源网站" onChange={(e) => setSite(e.target.value as Website)}>
              {WebsiteSchema.enum.map((w) => (
                <MenuItem key={w} value={w} className="mono" sx={{ fontSize: "0.8rem" }}>
                  {w}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
          <TextField
            label="自定义网址（留空保存即清除）"
            placeholder="https://mirror.example.com"
            value={siteUrl}
            onChange={(e) => setSiteUrl(e.target.value)}
            size="small"
            sx={{ flex: "1 1 280px" }}
            slotProps={{ input: { className: "mono" } }}
          />
          <Button
            variant="outlined"
            size="small"
            onClick={handleSetSiteUrl}
            disabled={setSiteUrlMut.isPending}
            sx={{ height: 36, px: 2, whiteSpace: "nowrap" }}
          >
            {setSiteUrlMut.isPending ? "保存中..." : "保存网址"}
          </Button>
        </Box>
      </Paper>

      {/* Server Path Picker Dialog */}
      <Dialog open={pickerTarget !== null} onClose={() => setPickerTarget(null)} maxWidth="md" fullWidth fullScreen={isMobile}>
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
          <Typography variant="subtitle2">
            {pickerTarget === "singleFile" ? "选择视频文件" : "选择服务器目录"}
          </Typography>
          <IconButton size="small" onClick={() => setPickerTarget(null)}>
            <CloseIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ p: 2.5 }}>
          <FileBrowser
            selectionType={pickerTarget === "singleFile" ? "file" : "directory"}
            onSelect={handlePickerSelect}
          />
        </DialogContent>
      </Dialog>
      <Suspense fallback={null}>
        {actorRadarOpen && (
          <ActorRadarDialog
            open={actorRadarOpen}
            onClose={() => setActorRadarOpen(false)}
            initialActor={missingActors.split(/[,，]/)[0]?.trim() || ""}
          />
        )}
        {collectionsOpen && <EmbyCollectionsDialog open={collectionsOpen} onClose={() => setCollectionsOpen(false)} />}
      </Suspense>
    </Box>
  );
}
