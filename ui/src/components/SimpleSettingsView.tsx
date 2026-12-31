import {
  Alert,
  Box,
  Button,
  Chip,
  Divider,
  FormControl,
  FormControlLabel,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Switch,
  TextField,
  Typography,
} from "@mui/material";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import {
  apiCheckCookies,
  apiCompleteActorPhoto,
  apiRefreshEmbyLibrary,
  apiTestEmbyConnection,
  type CookieCheckItem,
  type EmbyTestResponse,
  type VaultConfigData,
} from "@/api/studioApi";
import { apiGetVpnStatus } from "@/api/vpnApi";
import { DirectoryWorkflowCard } from "@/components/DirectoryWorkflowCard";
import { NamingTemplateBuilder } from "@/components/NamingTemplateBuilder";
import { GlobeIcon, ShieldIcon, SparklesIcon } from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";

export type SettingsSection = "all" | "dirs" | "emby" | "rules" | "automation";

interface SimpleSettingsViewProps {
  draftData: Record<string, unknown>;
  onPatch: (patch: Record<string, unknown>) => void;
  schedulerSlot?: React.ReactNode;
  section?: SettingsSection;
}

interface PresetDef {
  id: string;
  title: string;
  desc: string;
  badge: string;
  patch: Record<string, unknown>;
}

const STYLE_PRESETS: readonly PresetDef[] = [
  {
    id: "emby",
    title: "Emby / Jellyfin 推荐",
    desc: "标准「演员/番号」目录、生成 NFO + 海报/缩略图/剧照、自动打高清与字幕角标水印",
    badge: "最常用",
    patch: {
      main_mode: 1,
      folder_name: "actor/number",
      naming_file: "number",
      naming_media: "number title",
      pic_simple_name: false,
      success_file_move: true,
      failed_file_move: true,
      success_file_rename: true,
      download_files: ["poster", "thumb", "fanart", "nfo"],
      poster_mark: 1,
      thumb_mark: 1,
      fanart_mark: 0,
      hd_get: "video",
    },
  },
  {
    id: "kodi",
    title: "Kodi 媒体库推荐",
    desc: "简洁图片命名（poster.jpg / fanart.jpg）、下载额外剧照并自动同步 Kodi 本地演员图",
    badge: "Kodi",
    patch: {
      main_mode: 1,
      folder_name: "actor/number",
      naming_file: "number",
      naming_media: "number title",
      pic_simple_name: true,
      success_file_move: true,
      failed_file_move: true,
      success_file_rename: true,
      download_files: ["poster", "thumb", "fanart", "extrafanart", "nfo"],
      actor_photo_kodi_auto: true,
      poster_mark: 1,
      thumb_mark: 1,
      fanart_mark: 0,
    },
  },
  {
    id: "sort_only",
    title: "极简仅整理重命名",
    desc: "只识别番号并归类重命名视频文件（不下载封面、不生成 NFO），NAS 整理速度极快",
    badge: "极速",
    patch: {
      main_mode: 2,
      folder_name: "actor/number",
      naming_file: "number",
      success_file_move: true,
      failed_file_move: true,
      success_file_rename: true,
    },
  },
];

export function SimpleSettingsView({ draftData, onPatch, schedulerSlot, section = "all" }: SimpleSettingsViewProps) {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const navigate = useNavigate();
  const { showSuccess, showError } = useToast();

  const showDirs = section === "all" || section === "dirs";
  const showRules = section === "all" || section === "rules";
  const showEmbyAndCreds = section === "all" || section === "emby";
  const showAutomation = section === "all" || section === "automation";

  const vpnQ = useQuery({
    queryKey: ["vpnStatus"],
    queryFn: apiGetVpnStatus,
    retry: false,
    enabled: showEmbyAndCreds,
  });
  const [cookieChecks, setCookieChecks] = useState<CookieCheckItem[] | null>(null);
  const checkCookiesMut = useMutation({ mutationFn: apiCheckCookies });
  const [embyTestResult, setEmbyTestResult] = useState<EmbyTestResponse | null>(null);
  const testEmbyMut = useMutation({ mutationFn: apiTestEmbyConnection });
  const refreshEmbyMut = useMutation({ mutationFn: apiRefreshEmbyLibrary });
  const runActorPhotoMut = useMutation({ mutationFn: apiCompleteActorPhoto });

  const mediaPaths = (() => {
    const arr = Array.isArray(draftData.media_paths) ? (draftData.media_paths as string[]).filter(Boolean) : [];
    if (arr.length > 0) return arr;
    const legacy = typeof draftData.media_path === "string" ? draftData.media_path.trim() : "";
    return legacy ? [legacy] : [];
  })();

  const translateConfig = (draftData.translate_config as Record<string, unknown> | undefined) ?? {};
  const translateBy = Array.isArray(translateConfig.translate_by) ? (translateConfig.translate_by as string[]) : [];
  const primaryTranslator = translateBy[0] || "none";

  const fieldConfigs = (draftData.field_configs as Record<string, Record<string, unknown>> | undefined) ?? {};
  const titleLang = String(fieldConfigs?.title?.language ?? "zh_cn");

  const embyOn = Array.isArray(draftData.emby_on) ? (draftData.emby_on as string[]) : [];
  const autoActorPhoto = embyOn.includes("actor_photo_auto");
  const photoSourceMode: "net" | "local" = embyOn.includes("actor_photo_net") ? "net" : "local";
  const photoScopeMode: "miss" | "all" = embyOn.includes("actor_photo_all") ? "all" : "miss";
  const graphisFace = embyOn.includes("graphis_face");
  const graphisBackdrop = embyOn.includes("graphis_backdrop");
  const graphisNew = embyOn.includes("graphis_new");

  const toggleEmbyFlag = (flag: string, enabled: boolean) => {
    const next = enabled ? Array.from(new Set([...embyOn, flag])) : embyOn.filter((x) => x !== flag);
    onPatch({ emby_on: next });
  };

  const setEmbyPhotoSource = (mode: "net" | "local") => {
    const cleaned = embyOn.filter((x) => x !== "actor_photo_net" && x !== "actor_photo_local");
    onPatch({ emby_on: [...cleaned, mode === "net" ? "actor_photo_net" : "actor_photo_local"] });
  };

  const setEmbyPhotoScope = (mode: "miss" | "all") => {
    const cleaned = embyOn.filter((x) => x !== "actor_photo_miss" && x !== "actor_photo_all");
    onPatch({ emby_on: [...cleaned, mode === "all" ? "actor_photo_all" : "actor_photo_miss"] });
  };

  const currentEmbyPayload = () => ({
    server_type: (draftData.server_type === "jellyfin" ? "jellyfin" : "emby") as "emby" | "jellyfin",
    emby_url: String(draftData.emby_url ?? "").trim(),
    api_key: String(draftData.api_key ?? "").trim(),
    user_id: String(draftData.user_id ?? "").trim(),
  });

  const handleTestEmby = async () => {
    try {
      const res = await testEmbyMut.mutateAsync(currentEmbyPayload());
      setEmbyTestResult(res);
      if (res.ok) {
        showSuccess(res.message);
      } else {
        showError(res.message);
      }
    } catch (error) {
      showError(`连接测试失败：${error}`);
    }
  };

  const handleRefreshEmby = async () => {
    try {
      const res = await refreshEmbyMut.mutateAsync(currentEmbyPayload());
      showSuccess(res.message);
    } catch (error) {
      showError(`刷新媒体库失败：${error}`);
    }
  };

  const handleRunActorPhoto = async () => {
    try {
      const res = await runActorPhotoMut.mutateAsync();
      showSuccess(res.message);
    } catch (error) {
      showError(`启动补全失败：${error}`);
    }
  };

  const handleApplyPreset = (preset: PresetDef) => {
    onPatch(preset.patch);
    showSuccess(`已套用「${preset.title}」预设（别忘了点右上角保存配置）`);
  };

  const handleTranslatorChange = (engine: string) => {
    const nextBy = engine === "none" ? [] : [engine];
    onPatch({
      translate_config: {
        ...translateConfig,
        translate_by: nextBy,
      },
    });
  };

  const handleTranslateFieldChange = (key: string, value: unknown) => {
    onPatch({
      translate_config: {
        ...translateConfig,
        [key]: value,
      },
    });
  };

  const handleTargetLangChange = (lang: string) => {
    const shouldTranslate = lang !== "jp";
    onPatch({
      field_configs: {
        ...fieldConfigs,
        title: { ...(fieldConfigs.title || {}), language: lang, translate: shouldTranslate },
        outline: { ...(fieldConfigs.outline || {}), language: lang, translate: shouldTranslate },
      },
    });
  };

  const handleCheckCookies = async () => {
    try {
      const res = await checkCookiesMut.mutateAsync();
      setCookieChecks(res.results);
    } catch (e) {
      showError(`Cookie 测通失败: ${e}`);
    }
  };

  const cardSx = {
    p: 2,
    borderRadius: "20px",
    border: `1px solid ${tokens.border}`,
    bgcolor: tokens.surface,
    display: "flex",
    flexDirection: "column" as const,
    gap: 1.75,
  };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1.75 }}>
      {/* 1. Unified A/B/C Directory Workflow Card */}
      {showDirs && (
        <DirectoryWorkflowCard
          mediaPaths={mediaPaths}
          successOutputFolder={String(draftData.success_output_folder ?? "JAV_output")}
          drainSourceDir={draftData.drain_source_dir !== false}
          vault={(draftData.vault as Partial<VaultConfigData> | undefined) ?? undefined}
          onChange={(patch) => onPatch(patch)}
        />
      )}

      {/* Optional Scheduler Slot */}
      {showAutomation && schedulerSlot}

      {/* Automation Runtime Thresholds (shown inside automation sub-page) */}
      {section === "automation" && (
        <Paper sx={cardSx}>
          <Box>
            <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
              并发、过滤与超时参数
            </Typography>
            <Typography variant="caption" color="text.secondary">
              调整刮削并发线程、广告小视频过滤阈值与网络超时重试
            </Typography>
          </Box>
          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "repeat(2, 1fr)" }, gap: 1.5 }}>
            <TextField
              size="small"
              type="number"
              label="并发线程数"
              value={Number(draftData.thread_number ?? 10)}
              onChange={(e) => onPatch({ thread_number: Math.max(1, Math.min(50, Number(e.target.value) || 1)) })}
            />
            <TextField
              size="small"
              type="number"
              label="最小过滤大小 (MB)"
              helperText="小于此大小的视频视为广告/样片跳过"
              value={Number(draftData.file_size ?? 100)}
              onChange={(e) => onPatch({ file_size: Math.max(0, Number(e.target.value) || 0) })}
            />
            <TextField
              size="small"
              type="number"
              label="网络请求超时 (秒)"
              value={Number(draftData.timeout ?? 10)}
              onChange={(e) => onPatch({ timeout: Math.max(2, Number(e.target.value) || 10) })}
            />
            <TextField
              size="small"
              type="number"
              label="失败重试次数"
              value={Number(draftData.retry ?? 3)}
              onChange={(e) => onPatch({ retry: Math.max(1, Number(e.target.value) || 3) })}
            />
          </Box>
        </Paper>
      )}

      {/* 2. Presets + Scrape Mode Card */}
      {showRules && (
        <Paper sx={cardSx}>
        <Box>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <SparklesIcon sx={{ fontSize: 16, color: tokens.accent }} />
            <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
              整理风格预设与刮削模式
            </Typography>
          </Box>
          <Typography variant="caption" color="text.secondary">
            点击下方预设一键配好命名规则、NFO 与图片下载清单，告别逐项勾选；也可微调常用模式与并发参数
          </Typography>
        </Box>

        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "repeat(3, 1fr)" }, gap: 1.5 }}>
          {STYLE_PRESETS.map((preset) => (
            <Box
              key={preset.id}
              onClick={() => handleApplyPreset(preset)}
              sx={{
                p: 1.5,
                borderRadius: 1.5,
                border: `1px solid ${tokens.border}`,
                bgcolor: tokens.surfaceSubtle,
                cursor: "pointer",
                transition: "border-color 140ms, background-color 140ms",
                "&:hover": { borderColor: tokens.borderStrong, bgcolor: tokens.hover },
              }}
            >
              <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 0.5 }}>
                <Typography variant="body2" sx={{ fontWeight: 600, fontSize: "0.84rem" }}>
                  {preset.title}
                </Typography>
                <Chip size="small" label={preset.badge} variant="outlined" sx={{ height: 20, fontSize: "0.68rem" }} />
              </Box>
              <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.5 }}>
                {preset.desc}
              </Typography>
            </Box>
          ))}
        </Box>

        <Divider />

        <Box
          sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr", md: "repeat(3, 1fr)" }, gap: 1.75 }}
        >
          <FormControl size="small" fullWidth>
            <InputLabel>运行模式</InputLabel>
            <Select
              label="运行模式"
              value={Number(draftData.main_mode ?? 1)}
              onChange={(e) => onPatch({ main_mode: Number(e.target.value) })}
            >
              <MenuItem value={1}>正常刮削（下载封面/NFO并整理）</MenuItem>
              <MenuItem value={2}>仅整理重命名（不下载图片与NFO）</MenuItem>
              <MenuItem value={3}>更新模式（原位更新封面与NFO）</MenuItem>
              <MenuItem value={4}>读取模式（读取已有NFO整理）</MenuItem>
            </Select>
          </FormControl>

          <FormControl size="small" fullWidth>
            <InputLabel>刮削匹配策略</InputLabel>
            <Select
              label="刮削匹配策略"
              value={String(draftData.scrape_like ?? "info")}
              onChange={(e) => onPatch({ scrape_like: e.target.value })}
            >
              <MenuItem value="info">完整度优先（多源聚合补全）</MenuItem>
              <MenuItem value="speed">速度优先（首个命中即返回）</MenuItem>
              <MenuItem value="single">仅使用单一指定站点</MenuItem>
            </Select>
          </FormControl>

          <FormControl size="small" fullWidth>
            <InputLabel>清晰度与编码识别</InputLabel>
            <Select
              label="清晰度与编码识别"
              value={String(draftData.hd_get ?? "video")}
              onChange={(e) => onPatch({ hd_get: e.target.value })}
            >
              <MenuItem value="video">读取视频头（WebDAV 走 Range 零下载）</MenuItem>
              <MenuItem value="path">仅按文件名关键词（4K/1080P）</MenuItem>
              <MenuItem value="none">不识别清晰度</MenuItem>
            </Select>
          </FormControl>

          <TextField
            size="small"
            type="number"
            label="并发线程数"
            value={Number(draftData.thread_number ?? 10)}
            onChange={(e) => onPatch({ thread_number: Math.max(1, Math.min(50, Number(e.target.value) || 1)) })}
          />

          <TextField
            size="small"
            type="number"
            label="最小过滤大小 (MB)"
            helperText="小于此大小的视频视为广告/样片跳过"
            value={Number(draftData.file_size ?? 100)}
            onChange={(e) => onPatch({ file_size: Math.max(0, Number(e.target.value) || 0) })}
          />

          <TextField
            size="small"
            type="number"
            label="目录名最大字符数"
            helperText="超出时自动截断标题末尾，避免路径过长"
            value={Number(draftData.folder_name_max ?? 60)}
            onChange={(e) => onPatch({ folder_name_max: Math.max(20, Math.min(240, Number(e.target.value) || 60)) })}
          />
        </Box>

        <NamingTemplateBuilder
          folderName={String(draftData.folder_name ?? "actor/number")}
          namingFile={String(draftData.naming_file ?? "number")}
          namingMedia={String(draftData.naming_media ?? "number title")}
          successOutputFolder={String(draftData.success_output_folder ?? "")}
          picSimpleName={Boolean(draftData.pic_simple_name)}
          folderNameMax={Number(draftData.folder_name_max ?? 60)}
          onPatch={onPatch}
        />

        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 2 }}>
          <FormControlLabel
            control={
              <Switch
                size="small"
                checked={Number(draftData.poster_mark ?? 1) === 1}
                onChange={(_, v) => onPatch({ poster_mark: v ? 1 : 0 })}
              />
            }
            label={<Typography variant="caption">海报角标水印（4K/字幕/无码）</Typography>}
          />
          <FormControlLabel
            control={
              <Switch
                size="small"
                checked={Number(draftData.thumb_mark ?? 1) === 1}
                onChange={(_, v) => onPatch({ thumb_mark: v ? 1 : 0 })}
              />
            }
            label={<Typography variant="caption">缩略图角标水印</Typography>}
          />
          <FormControlLabel
            control={
              <Switch
                size="small"
                checked={Number(draftData.fanart_mark ?? 0) === 1}
                onChange={(_, v) => onPatch({ fanart_mark: v ? 1 : 0 })}
              />
            }
            label={<Typography variant="caption">背景图 Fanart 水印</Typography>}
          />
        </Box>
      </Paper>
      )}

      {/* 3. Network Proxy & Site Cookies Card */}
      {showEmbyAndCreds && (
      <Paper sx={cardSx}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 1 }}>
          <Box>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
              <GlobeIcon sx={{ fontSize: 16, color: tokens.accent }} />
              <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                网络代理与站点凭据（Cookie / Token）
              </Typography>
            </Box>
            <Typography variant="caption" color="text.secondary">
              配置代理地址以及 JavDB / JavBus / ThePornDB 凭据，提升刮削成功率
            </Typography>
          </Box>
          <Button size="small" variant="outlined" disabled={checkCookiesMut.isPending} onClick={handleCheckCookies}>
            {checkCookiesMut.isPending ? "检测中..." : "检测当前已保存 Cookie"}
          </Button>
        </Box>

        {/* Built-in Private VPN Quick Banner */}
        <Box
          sx={{
            p: 1.5,
            borderRadius: 1.5,
            bgcolor: vpnQ.data?.running ? "rgba(16,185,129,0.08)" : tokens.surfaceSubtle,
            border: `1px solid ${vpnQ.data?.running ? "rgba(16,185,129,0.35)" : tokens.border}`,
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1.25,
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
            <ShieldIcon sx={{ fontSize: 17, color: vpnQ.data?.running ? tokens.ok : tokens.accent, flexShrink: 0 }} />
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="body2" sx={{ fontWeight: 600, fontSize: "0.82rem" }}>
                {vpnQ.data?.running
                  ? `内置私有代理生效中：${vpnQ.data.selected_node || "默认节点"}`
                  : "推荐：使用内置私有代理（支持机场一键导入链接）"}
              </Typography>
              <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
                {vpnQ.data?.running
                  ? "仅本应用内部转发，不对外开放端口；下方外部手动代理自动退居备用"
                  : "无需部署第二套 Docker 代理容器，在「代理与网络」粘贴订阅即可选节点直接生效"}
              </Typography>
            </Box>
          </Box>
          <Button
            size="small"
            variant={vpnQ.data?.running ? "outlined" : "contained"}
            onClick={() => navigate({ to: "/network" })}
            sx={{ flexShrink: 0 }}
          >
            {vpnQ.data?.running ? "切换节点 / 管理订阅" : "前往一键导入"}
          </Button>
        </Box>

        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: { xs: "1fr", md: "140px 1fr 110px 110px" },
            gap: 1.5,
            alignItems: "center",
          }}
        >
          <FormControlLabel
            control={
              <Switch
                size="small"
                checked={Boolean(draftData.use_proxy)}
                onChange={(_, v) => onPatch({ use_proxy: v })}
              />
            }
            label={
              <Typography variant="body2" sx={{ fontSize: "0.82rem" }}>
                启用代理
              </Typography>
            }
          />
          <TextField
            size="small"
            fullWidth
            label="代理地址"
            placeholder="http://127.0.0.1:7890 或 socks5://127.0.0.1:7891"
            disabled={!draftData.use_proxy}
            value={String(draftData.proxy ?? "")}
            onChange={(e) => onPatch({ proxy: e.target.value })}
            slotProps={{ input: { className: "mono" } }}
          />
          <TextField
            size="small"
            type="number"
            label="超时 (秒)"
            value={Number(draftData.timeout ?? 10)}
            onChange={(e) => onPatch({ timeout: Math.max(2, Number(e.target.value) || 10) })}
          />
          <TextField
            size="small"
            type="number"
            label="重试次数"
            value={Number(draftData.retry ?? 3)}
            onChange={(e) => onPatch({ retry: Math.max(1, Number(e.target.value) || 3) })}
          />
        </Box>

        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "repeat(3, 1fr)" }, gap: 1.5 }}>
          <TextField
            size="small"
            label="JavDB Cookie"
            placeholder="粘贴浏览器 JavDB Cookie（选填）"
            value={String(draftData.javdb ?? "")}
            onChange={(e) => onPatch({ javdb: e.target.value })}
            slotProps={{ input: { className: "mono" } }}
          />
          <TextField
            size="small"
            label="JavBus Cookie"
            placeholder="粘贴浏览器 JavBus Cookie（选填）"
            value={String(draftData.javbus ?? "")}
            onChange={(e) => onPatch({ javbus: e.target.value })}
            slotProps={{ input: { className: "mono" } }}
          />
          <TextField
            size="small"
            label="ThePornDB API Token"
            placeholder="欧美片源 API Token（选填）"
            value={String(draftData.theporndb_api_token ?? "")}
            onChange={(e) => onPatch({ theporndb_api_token: e.target.value })}
            slotProps={{ input: { className: "mono" } }}
          />
        </Box>

        {cookieChecks && (
          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
            {cookieChecks.map((item) => (
              <Alert
                key={item.service}
                severity={!item.configured ? "info" : item.ok ? "success" : "warning"}
                sx={{ py: 0.25, flex: "1 1 200px" }}
              >
                <Typography variant="caption" sx={{ fontWeight: 600 }}>
                  {item.service.toUpperCase()}
                </Typography>{" "}
                <Typography variant="caption">{item.message}</Typography>
              </Alert>
            ))}
          </Box>
        )}
      </Paper>
      )}

      {/* 4. Translation Card */}
      {showRules && (
      <Paper sx={cardSx}>
        <Box>
          <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
            标题与简介翻译
          </Typography>
          <Typography variant="caption" color="text.secondary">
            选择首选翻译引擎与目标语言；此处填写的 LLM 配置会与「AI 私人片库大脑」自动共用（支持 DeepSeek / OpenAI / Gemini 兼容 / 本机 Ollama）
          </Typography>
        </Box>

        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1.5 }}>
          <FormControl size="small" fullWidth>
            <InputLabel>翻译引擎</InputLabel>
            <Select label="翻译引擎" value={primaryTranslator} onChange={(e) => handleTranslatorChange(e.target.value)}>
              <MenuItem value="none">关闭自动翻译</MenuItem>
              <MenuItem value="llm">LLM（OpenAI 兼容接口）</MenuItem>
              <MenuItem value="deepl">DeepL API</MenuItem>
              <MenuItem value="google">Google 翻译</MenuItem>
              <MenuItem value="youdao">有道翻译</MenuItem>
            </Select>
          </FormControl>

          <FormControl size="small" fullWidth>
            <InputLabel>标题/简介目标语言</InputLabel>
            <Select
              label="标题/简介目标语言"
              value={titleLang}
              onChange={(e) => handleTargetLangChange(e.target.value)}
            >
              <MenuItem value="zh_cn">简体中文</MenuItem>
              <MenuItem value="zh_tw">繁体中文</MenuItem>
              <MenuItem value="jp">保留日文原文</MenuItem>
            </Select>
          </FormControl>
        </Box>

        {primaryTranslator === "llm" && (
          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "1.4fr 1fr 1.2fr" }, gap: 1.5 }}>
            <TextField
              size="small"
              label="LLM API Host"
              placeholder="https://api.openai.com/v1"
              value={String(translateConfig.llm_url ?? "")}
              onChange={(e) => handleTranslateFieldChange("llm_url", e.target.value)}
              slotProps={{ input: { className: "mono" } }}
            />
            <TextField
              size="small"
              label="模型 ID"
              placeholder="gpt-4o-mini / deepseek-chat"
              value={String(translateConfig.llm_model ?? "")}
              onChange={(e) => handleTranslateFieldChange("llm_model", e.target.value)}
              slotProps={{ input: { className: "mono" } }}
            />
            <TextField
              size="small"
              type="password"
              label="LLM API Key"
              value={String(translateConfig.llm_key ?? "")}
              onChange={(e) => handleTranslateFieldChange("llm_key", e.target.value)}
              slotProps={{ input: { className: "mono" } }}
            />
          </Box>
        )}

        {primaryTranslator === "deepl" && (
          <TextField
            size="small"
            type="password"
            label="DeepL API Key"
            value={String(translateConfig.deepl_key ?? "")}
            onChange={(e) => handleTranslateFieldChange("deepl_key", e.target.value)}
            slotProps={{ input: { className: "mono" } }}
          />
        )}
      </Paper>
      )}

      {/* 5. Emby / Jellyfin Media Server Card */}
      {showEmbyAndCreds && (
      <Paper sx={cardSx}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 1 }}>
          <Box>
            <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
              Emby / Jellyfin 媒体库与演员头像联动
            </Typography>
            <Typography variant="caption" color="text.secondary">
              直连内网服务器（不走代理），支持 Gfriends 网络库与 Graphis 高清写真源自动补全头像和背景图
            </Typography>
          </Box>
          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
            <Button size="small" variant="outlined" disabled={testEmbyMut.isPending} onClick={handleTestEmby}>
              {testEmbyMut.isPending ? "测试中..." : "测试连接"}
            </Button>
            <Button size="small" variant="outlined" disabled={refreshEmbyMut.isPending} onClick={handleRefreshEmby}>
              {refreshEmbyMut.isPending ? "通知中..." : "刷新媒体库"}
            </Button>
            <Button
              size="small"
              variant="contained"
              disabled={runActorPhotoMut.isPending}
              onClick={handleRunActorPhoto}
            >
              {runActorPhotoMut.isPending ? "已启动..." : "立即补全头像"}
            </Button>
          </Box>
        </Box>

        {embyTestResult && (
          <Alert severity={embyTestResult.ok ? "success" : "error"} sx={{ py: 0.4 }}>
            <Typography variant="caption">{embyTestResult.message}</Typography>
          </Alert>
        )}

        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "140px 1.2fr 1fr 1fr" }, gap: 1.5 }}>
          <FormControl size="small" fullWidth>
            <InputLabel>媒体服务器</InputLabel>
            <Select
              label="媒体服务器"
              value={String(draftData.server_type ?? "emby")}
              onChange={(e) => onPatch({ server_type: e.target.value })}
            >
              <MenuItem value="emby">Emby</MenuItem>
              <MenuItem value="jellyfin">Jellyfin</MenuItem>
            </Select>
          </FormControl>

          <TextField
            size="small"
            label="服务器地址"
            placeholder="http://192.168.1.10:8096"
            value={String(draftData.emby_url ?? "")}
            onChange={(e) => onPatch({ emby_url: e.target.value })}
            slotProps={{ input: { className: "mono" } }}
          />

          <TextField
            size="small"
            type="password"
            label="API Key"
            value={String(draftData.api_key ?? "")}
            onChange={(e) => onPatch({ api_key: e.target.value })}
            slotProps={{ input: { className: "mono" } }}
          />

          <TextField
            size="small"
            label="User ID（选填）"
            value={String(draftData.user_id ?? "")}
            onChange={(e) => onPatch({ user_id: e.target.value })}
            slotProps={{ input: { className: "mono" } }}
          />
        </Box>

        {/* Avatar Source & Graphis Strategy */}
        <Box
          sx={{
            p: 1.5,
            borderRadius: 1.5,
            bgcolor: tokens.surfaceSubtle,
            border: `1px solid ${tokens.border}`,
            display: "flex",
            flexDirection: "column",
            gap: 1.25,
          }}
        >
          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "1fr 1fr 1fr" }, gap: 1.5 }}>
            <FormControl size="small" fullWidth>
              <InputLabel>头像主源</InputLabel>
              <Select
                label="头像主源"
                value={photoSourceMode}
                onChange={(e) => setEmbyPhotoSource(e.target.value as "net" | "local")}
              >
                <MenuItem value="net">Gfriends 在线头像库（需代理连 GitHub）</MenuItem>
                <MenuItem value="local">本地离线头像目录</MenuItem>
              </Select>
            </FormControl>

            <FormControl size="small" fullWidth>
              <InputLabel>补全范围</InputLabel>
              <Select
                label="补全范围"
                value={photoScopeMode}
                onChange={(e) => setEmbyPhotoScope(e.target.value as "miss" | "all")}
              >
                <MenuItem value="miss">仅补全缺失头像（推荐）</MenuItem>
                <MenuItem value="all">覆盖刷新全部演员头像</MenuItem>
              </Select>
            </FormControl>

            <FormControl
              size="small"
              fullWidth
              disabled={photoSourceMode !== "net" || (!graphisFace && !graphisBackdrop)}
            >
              <InputLabel>Graphis 选图偏好</InputLabel>
              <Select
                label="Graphis 选图偏好"
                value={graphisNew ? "new" : "old"}
                onChange={(e) => toggleEmbyFlag("graphis_new", e.target.value === "new")}
              >
                <MenuItem value="new">优先最新一期写真（推荐）</MenuItem>
                <MenuItem value="old">优先最早经典写真</MenuItem>
              </Select>
            </FormControl>
          </Box>

          {photoSourceMode === "local" && (
            <TextField
              size="small"
              fullWidth
              label="本地离线头像文件夹路径"
              placeholder="例如 D:\ActorPhotos（内含 <演员名>.jpg/.png）"
              value={String(draftData.actor_photo_folder ?? "")}
              onChange={(e) => onPatch({ actor_photo_folder: e.target.value })}
              slotProps={{ input: { className: "mono" } }}
            />
          )}

          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 2 }}>
            <FormControlLabel
              control={
                <Switch
                  size="small"
                  checked={autoActorPhoto}
                  onChange={(_, checked) => toggleEmbyFlag("actor_photo_auto", checked)}
                />
              }
              label={<Typography variant="caption">刮削后自动刷新 Emby 并补全头像</Typography>}
            />
            <FormControlLabel
              control={
                <Switch
                  size="small"
                  disabled={photoSourceMode !== "net"}
                  checked={graphisFace}
                  onChange={(_, checked) => toggleEmbyFlag("graphis_face", checked)}
                />
              }
              label={<Typography variant="caption">优先使用 Graphis 高清头像（未命中回退 Gfriends）</Typography>}
            />
            <FormControlLabel
              control={
                <Switch
                  size="small"
                  disabled={photoSourceMode !== "net"}
                  checked={graphisBackdrop}
                  onChange={(_, checked) => toggleEmbyFlag("graphis_backdrop", checked)}
                />
              }
              label={<Typography variant="caption">优先使用 Graphis 高清写真背景图</Typography>}
            />
          </Box>
        </Box>
      </Paper>
      )}
    </Box>
  );
}
