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
  InputAdornment,
  MenuItem,
  Paper,
  Select,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { Form } from "@rjsf/mui";
import type { RJSFSchema, UiSchema } from "@rjsf/utils";
import validator from "@rjsf/validator-ajv8";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AxiosError } from "axios";
import { useEffect, useMemo, useState } from "react";
import { apiListConfigs } from "@/api/studioApi";
import {
  createConfigMutation,
  deleteConfigMutation,
  getConfigSchemaOptions,
  getConfigUiSchemaOptions,
  getCurrentConfigOptions,
  getCurrentConfigQueryKey,
  resetConfigMutation,
  switchConfigMutation,
  updateConfigMutation,
} from "@/client/@tanstack/react-query.gen";
import type { Config } from "@/client/types.gen";
import { ConfigTransferDialog } from "@/components/ConfigTransferDialog";
import { DirectoryWorkflowCard } from "@/components/DirectoryWorkflowCard";
import { fields } from "@/components/form";
import {
  ChevronRightIcon,
  CloseIcon,
  DownloadIcon,
  InfoCircleIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  TrashIcon,
  UploadIcon,
  WrenchIcon,
} from "@/components/ObsidianIcons";
import { SchedulerCard } from "@/components/SchedulerCard";
import { SimpleSettingsView } from "@/components/SimpleSettingsView";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";

export const Route = createFileRoute("/settings")({
  component: SettingsComponent,
});

interface SettingCategory {
  id: string;
  label: string;
  desc: string;
  keys: string[];
}

const DEPRECATED_DESKTOP_KEYS = new Set(["window_title", "show_poster", "timed_interval"]);

const WORKFLOW_CARD_KEYS = new Set([
  "media_path",
  "media_paths",
  "success_output_folder",
  "failed_output_folder",
  "drain_source_dir",
  "drain_leftover_action",
]);

const CATEGORIES: readonly SettingCategory[] = [
  {
    id: "paths",
    label: "目录与路径",
    desc: "多选待刮削目录、单选成功/失败输出目录、清空源目录策略与文件类型",
    keys: [
      "media_path",
      "media_paths",
      "softlink_path",
      "success_output_folder",
      "failed_output_folder",
      "drain_source_dir",
      "drain_leftover_action",
      "extrafanart_folder",
      "media_type",
      "sub_type",
      "scrape_softlink_path",
      "auto_link",
    ],
  },
  {
    id: "cleaning",
    label: "清理与过滤",
    desc: "排除目录、文件名清洗字符、大小阈值与清理策略",
    keys: [
      "folders",
      "string",
      "file_size",
      "no_escape",
      "clean_ext",
      "clean_name",
      "clean_contains",
      "clean_size",
      "clean_ignore_ext",
      "clean_ignore_contains",
      "clean_enable",
    ],
  },
  {
    id: "scraping",
    label: "刮削与下载",
    desc: "并发线程、运行模式、文件移动重命名与下载保留清单",
    keys: [
      "thread_number",
      "thread_time",
      "javdb_time",
      "main_mode",
      "read_mode",
      "update_mode",
      "update_a_folder",
      "update_b_folder",
      "update_c_filetemplate",
      "update_d_folder",
      "update_titletemplate",
      "soft_link",
      "success_file_move",
      "failed_file_move",
      "success_file_rename",
      "del_empty_folder",
      "show_poster",
      "download_files",
      "keep_files",
      "download_hd_pics",
      "google_used",
      "google_exclude",
      "scrape_like",
    ],
  },
  {
    id: "websites",
    label: "网站与字段源",
    desc: "各分类数据源列表、字段优先级与独立站点配置",
    keys: [
      "website_single",
      "website_youma",
      "website_wuma",
      "website_suren",
      "website_fc2",
      "website_oumei",
      "website_guochan",
      "title_sehua",
      "title_yesjav",
      "title_sehua_zh",
      "actor_realname",
      "outline_format",
      "field_configs",
      "site_configs",
    ],
  },
  {
    id: "translate",
    label: "翻译与 LLM",
    desc: "DeepL / OpenAI 兼容 LLM 翻译接口、提示词与速率限制",
    keys: ["translate_config"],
  },
  {
    id: "naming",
    label: "命名与 NFO",
    desc: "文件夹与文件命名模板、NFO 字段、标签与分集规则",
    keys: [
      "nfo_include_new",
      "nfo_tagline",
      "nfo_tag_include",
      "nfo_tag_series",
      "nfo_tag_studio",
      "nfo_tag_publisher",
      "nfo_tag_actor",
      "nfo_tag_actor_contains",
      "folder_name",
      "naming_file",
      "naming_media",
      "prevent_char",
      "fields_rule",
      "suffix_sort",
      "actor_no_name",
      "release_rule",
      "folder_name_max",
      "file_name_max",
      "actor_name_max",
      "actor_name_more",
      "umr_style",
      "leak_style",
      "wuma_style",
      "youma_style",
      "cd_name",
      "cd_char",
      "pic_simple_name",
      "trailer_simple_name",
      "hd_name",
      "hd_get",
    ],
  },
  {
    id: "sub_watermark",
    label: "字幕与水印",
    desc: "中文字幕识别、自动挂字幕与封面/剧照水印位置规则",
    keys: [
      "cnword_char",
      "cnword_style",
      "folder_cnword",
      "file_cnword",
      "subtitle_folder",
      "subtitle_add",
      "subtitle_add_chs",
      "subtitle_add_rescrape",
      "poster_mark",
      "thumb_mark",
      "fanart_mark",
      "mark_size",
      "mark_type",
      "mark_fixed",
      "mark_pos",
      "mark_pos_corner",
      "mark_pos_sub",
      "mark_pos_mosaic",
      "mark_pos_hd",
    ],
  },
  {
    id: "server",
    label: "媒体服务器",
    desc: "Emby / Jellyfin 连接配置、演员头像库与本地数据库",
    keys: [
      "server_type",
      "emby_url",
      "api_key",
      "user_id",
      "emby_on",
      "use_database",
      "info_database_path",
      "gfriends_github",
      "actor_photo_folder",
      "actor_photo_kodi_auto",
    ],
  },
  {
    id: "network_log",
    label: "网络与日志",
    desc: "代理地址、超时重试、令牌 Cookie 与日志详细级别",
    keys: [
      "use_proxy",
      "proxy_type",
      "proxy",
      "timeout",
      "retry",
      "theporndb_api_token",
      "javdb",
      "javbus",
      "show_web_log",
      "show_from_log",
      "show_data_log",
      "save_log",
    ],
  },
  {
    id: "advanced",
    label: "高级与开关",
    desc: "定时任务、间歇休息、功能开关与本地目录映射",
    keys: [
      "update_check",
      "local_library",
      "actors_name",
      "netdisk_path",
      "localdisk_path",
      "window_title",
      "switch_on",
      "timed_interval",
      "rest_count",
      "rest_time",
    ],
  },
];

function SettingsComponent() {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const navigate = useNavigate();
  const { showSuccess, showError } = useToast();
  const queryClient = useQueryClient();

  const configQ = useQuery(getCurrentConfigOptions());
  const schemaQ = useQuery(getConfigSchemaOptions());
  const uiSchemaQ = useQuery(getConfigUiSchemaOptions());
  const configListQ = useQuery({
    queryKey: ["configList"],
    queryFn: apiListConfigs,
    retry: false,
  });

  const updateConfig = useMutation(updateConfigMutation());
  const resetConfig = useMutation(resetConfigMutation());
  const switchConfigMut = useMutation(switchConfigMutation());
  const createConfigMut = useMutation(createConfigMutation());
  const deleteConfigMut = useMutation(deleteConfigMutation());

  const [settingsMode, setSettingsMode] = useState<"simple" | "expert">("simple");
  const [activeCategory, setActiveCategory] = useState<string>(CATEGORIES[0].id);
  const [searchQuery, setSearchQuery] = useState("");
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

  const fullSchema = schemaQ.data as RJSFSchema | undefined;
  const fullUiSchema = (uiSchemaQ.data as UiSchema | undefined) ?? {};

  const categories = useMemo(() => {
    if (!fullSchema?.properties) return CATEGORIES;
    const mappedKeys = new Set(CATEGORIES.flatMap((c) => c.keys));
    const extraKeys = Object.keys(fullSchema.properties).filter(
      (k) => !mappedKeys.has(k) && !DEPRECATED_DESKTOP_KEYS.has(k),
    );
    if (extraKeys.length === 0) return CATEGORIES;
    return [...CATEGORIES, { id: "other", label: "其他设置", desc: "其余未归类配置字段", keys: extraKeys }];
  }, [fullSchema]);

  const { slicedSchema, slicedUiSchema, matchedCount } = useMemo(() => {
    if (!fullSchema?.properties) {
      return { slicedSchema: null, slicedUiSchema: {}, matchedCount: 0 };
    }
    const allProps = fullSchema.properties as Record<string, RJSFSchema>;
    const q = searchQuery.trim().toLowerCase();

    let targetKeys: string[] = [];
    if (q) {
      targetKeys = Object.keys(allProps).filter((key) => {
        if (DEPRECATED_DESKTOP_KEYS.has(key)) return false;
        const prop = allProps[key];
        const title = String(prop?.title || "").toLowerCase();
        const desc = String(prop?.description || "").toLowerCase();
        return key.toLowerCase().includes(q) || title.includes(q) || desc.includes(q);
      });
    } else {
      const cat = categories.find((c) => c.id === activeCategory);
      targetKeys = (cat?.keys || []).filter(
        (k) =>
          k in allProps &&
          !DEPRECATED_DESKTOP_KEYS.has(k) &&
          !(activeCategory === "paths" && WORKFLOW_CARD_KEYS.has(k)),
      );
    }

    const properties: Record<string, RJSFSchema> = {};
    const uiProps: UiSchema = {};
    for (const key of targetKeys) {
      properties[key] = allProps[key];
      if (key in fullUiSchema) {
        uiProps[key] = fullUiSchema[key];
      }
    }

    const sliced: RJSFSchema = {
      ...fullSchema,
      title: "",
      description: "",
      properties,
      required: (fullSchema.required || []).filter((r) => r in properties),
    };

    return {
      slicedSchema: sliced,
      slicedUiSchema: { ...uiProps, "ui:submitButtonOptions": { norender: true } },
      matchedCount: targetKeys.length,
    };
  }, [fullSchema, fullUiSchema, activeCategory, searchQuery, categories]);

  const slicedFormData = useMemo(() => {
    if (!draftData || !slicedSchema?.properties) return {};
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(slicedSchema.properties)) {
      if (key in draftData) {
        out[key] = draftData[key];
      }
    }
    return out;
  }, [draftData, slicedSchema]);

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
      await queryClient.invalidateQueries({ queryKey: getCurrentConfigQueryKey() });
      await queryClient.invalidateQueries({ queryKey: ["storageRoots"] });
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
      await queryClient.invalidateQueries({ queryKey: getCurrentConfigQueryKey() });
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
      await queryClient.invalidateQueries({ queryKey: getCurrentConfigQueryKey() });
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

  if (configQ.isLoading || schemaQ.isLoading || uiSchemaQ.isLoading) {
    return (
      <Box sx={{ py: 12, display: "flex", justifyContent: "center" }}>
        <CircularProgress size={24} />
      </Box>
    );
  }

  if (configQ.isError || schemaQ.isError || uiSchemaQ.isError) {
    return <Alert severity="error">加载配置架构失败，请确认 MDCx 服务端运行正常且 API Key 有效。</Alert>;
  }

  const currentCatMeta = categories.find((c) => c.id === activeCategory);
  const currentProfile = configListQ.data?.current ?? "config";
  const allProfiles = configListQ.data?.configs ?? [currentProfile];
  const deletableProfiles = allProfiles.filter((n) => n !== currentProfile);

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1.75 }}>
      {/* 1. Scheme A Profile & Mode Switcher Card */}
      <Paper sx={{ p: 2, borderRadius: "20px", display: "flex", flexDirection: "column", gap: 1.5 }}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 1 }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
              偏好设置
            </Typography>
            {isDirty && (
              <Chip
                size="small"
                label="未保存"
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

          <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
            <Button
              variant="outlined"
              size="small"
              startIcon={<RefreshIcon sx={{ fontSize: 13 }} />}
              onClick={handleReset}
              disabled={resetConfig.isPending}
              sx={{ borderRadius: 999 }}
            >
              {resetConfig.isPending ? "重置中..." : "重置"}
            </Button>
            <Button
              variant="contained"
              size="small"
              onClick={handleSave}
              disabled={updateConfig.isPending || !isDirty}
              sx={{ borderRadius: 999, px: 2 }}
            >
              {updateConfig.isPending ? "保存中..." : "保存配置"}
            </Button>
          </Box>
        </Box>

        {/* 2-Column Mode Toggle */}
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
            p: 0.45,
            borderRadius: "14px",
            bgcolor: tokens.surfaceSubtle,
            gap: 0.45,
          }}
        >
          {(
            [
              { id: "simple", label: "常用精简设置" },
              { id: "expert", label: "全部专家参数" },
            ] as const
          ).map((m) => {
            const active = settingsMode === m.id;
            return (
              <Button
                key={m.id}
                size="small"
                onClick={() => setSettingsMode(m.id)}
                sx={{
                  py: 0.65,
                  borderRadius: "10px",
                  fontWeight: active ? 700 : 500,
                  bgcolor: active ? tokens.surface : "transparent",
                  color: active ? tokens.accent : "text.secondary",
                  boxShadow: active ? "0 1px 4px rgba(15,23,42,0.08)" : "none",
                  "&:hover": { bgcolor: active ? tokens.surface : tokens.hover },
                }}
              >
                {m.label}
              </Button>
            );
          })}
        </Box>

        {/* Config Profile Switcher Row */}
        <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 0.85 }}>
          <FormControl size="small" sx={{ flex: "1 1 160px" }}>
            <Select
              value={currentProfile}
              onChange={(e) => handleSwitchProfile(e.target.value)}
              disabled={switchConfigMut.isPending}
              className="mono"
              sx={{ fontSize: "0.8rem" }}
            >
              {allProfiles.map((name) => (
                <MenuItem key={name} value={name} className="mono" sx={{ fontSize: "0.8rem" }}>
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
            新建方案
          </Button>
          <Button
            variant="outlined"
            size="small"
            startIcon={<UploadIcon sx={{ fontSize: 13 }} />}
            onClick={() => {
              setTransferTab("import");
              setTransferOpen(true);
            }}
            sx={{ borderRadius: 999 }}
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
            sx={{ borderRadius: 999 }}
          >
            导出
          </Button>
          {deletableProfiles.length > 0 && (
            <Tooltip title={`删除非激活方案: ${deletableProfiles[0]}.json`}>
              <Button
                variant="outlined"
                size="small"
                color="error"
                startIcon={<TrashIcon sx={{ fontSize: 13 }} />}
                onClick={() => handleDeleteProfile(deletableProfiles[0])}
                disabled={deleteConfigMut.isPending}
                sx={{ borderRadius: 999 }}
              >
                删除 {deletableProfiles[0]}
              </Button>
            </Tooltip>
          )}
        </Box>
      </Paper>

      {/* 2. Settings Content */}
      {settingsMode === "simple" ? (
        draftData && (
          <SimpleSettingsView
            draftData={draftData}
            onPatch={(patch) => handleFormChange(patch)}
            schedulerSlot={<SchedulerCard />}
          />
        )
      ) : (
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
          {/* Wrapping Category Selector Card (Zero PC Sidebar, Zero Horizontal Scrollbar) */}
          <Paper sx={{ p: 2, borderRadius: "20px", display: "flex", flexDirection: "column", gap: 1.25 }}>
            <TextField
              size="small"
              fullWidth
              placeholder="搜索 140+ 底层配置项..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              slotProps={{
                input: {
                  startAdornment: (
                    <InputAdornment position="start">
                      <SearchIcon sx={{ fontSize: 14, color: "text.disabled" }} />
                    </InputAdornment>
                  ),
                },
              }}
            />

            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.7 }}>
              {categories.map((cat) => {
                const selected = !searchQuery.trim() && activeCategory === cat.id;
                return (
                  <Chip
                    key={cat.id}
                    size="small"
                    label={cat.label}
                    onClick={() => {
                      setActiveCategory(cat.id);
                      setSearchQuery("");
                    }}
                    sx={{
                      height: 29,
                      fontSize: "0.75rem",
                      fontWeight: selected ? 700 : 500,
                      bgcolor: selected ? tokens.accent : tokens.surfaceSubtle,
                      color: selected ? "#ffffff" : "text.secondary",
                      "&:hover": { bgcolor: selected ? tokens.accent : tokens.hover },
                    }}
                  />
                );
              })}
            </Box>
          </Paper>

          {/* Active Category RJSF Form Card */}
          <Paper sx={{ overflow: "hidden", borderRadius: "20px" }}>
            <Box sx={{ px: 2.25, py: 1.5, borderBottom: `1px solid ${tokens.border}` }}>
              <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                {searchQuery.trim() ? `搜索结果 (${matchedCount})` : currentCatMeta?.label}
              </Typography>
              {!searchQuery.trim() && currentCatMeta?.desc && (
                <Typography variant="caption" sx={{ color: "text.secondary" }}>
                  {currentCatMeta.desc}
                </Typography>
              )}
            </Box>

            <Box
              sx={{
                p: 2,
                "& .MuiGrid-root": { gap: 1.75 },
                "& .MuiFormControl-root": { mb: 0.5 },
                "& h5": { fontSize: "0.875rem", fontWeight: 700, mb: 1 },
              }}
            >
              {!searchQuery.trim() && activeCategory === "paths" && draftData && (
                <DirectoryWorkflowCard
                  mediaPaths={(() => {
                    const arr = Array.isArray(draftData.media_paths)
                      ? (draftData.media_paths as string[]).filter(Boolean)
                      : [];
                    if (arr.length > 0) return arr;
                    const legacy = typeof draftData.media_path === "string" ? draftData.media_path.trim() : "";
                    return legacy ? [legacy] : [];
                  })()}
                  successOutputFolder={String(draftData.success_output_folder ?? "JAV_output")}
                  drainSourceDir={draftData.drain_source_dir !== false}
                  onChange={(patch) => handleFormChange(patch)}
                />
              )}

              {matchedCount === 0 || !slicedSchema ? (
                !searchQuery.trim() && activeCategory === "paths" ? null : (
                  <Box sx={{ py: 6, textAlign: "center" }}>
                    <Typography variant="body2" color="text.disabled">
                      未找到匹配的设置项，请尝试其他关键词。
                    </Typography>
                  </Box>
                )
              ) : (
                <Form
                  key={`${activeCategory}-${searchQuery}`}
                  schema={slicedSchema}
                  uiSchema={slicedUiSchema}
                  validator={validator}
                  formData={slicedFormData}
                  formContext={{ formData: draftData }}
                  fields={fields}
                  onChange={(e) => handleFormChange((e.formData || {}) as Record<string, unknown>)}
                  onSubmit={handleSave}
                />
              )}
            </Box>
          </Paper>
        </Box>
      )}

      {/* 3. Quick Secondary Entries Bento Card (Tools & About) */}
      <Paper sx={{ p: 1.25, borderRadius: "20px", display: "flex", flexDirection: "column", gap: 0.5 }}>
        <Box
          onClick={() => navigate({ to: "/tool" })}
          sx={{
            px: 1.5,
            py: 1.25,
            borderRadius: "14px",
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1.25,
            "&:hover": { bgcolor: tokens.hover },
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.25, minWidth: 0 }}>
            <Box
              sx={{
                width: 34,
                height: 34,
                borderRadius: "10px",
                bgcolor: tokens.active,
                color: tokens.accent,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <WrenchIcon sx={{ fontSize: 17 }} />
            </Box>
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="body2" sx={{ fontWeight: 700 }}>
                工具箱
              </Typography>
              <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block" }}>
                单文件补刮、网盘软链接、缺失番号查询、Emby 演员工具
              </Typography>
            </Box>
          </Box>
          <ChevronRightIcon sx={{ fontSize: 16, color: "text.disabled", flexShrink: 0 }} />
        </Box>

        <Box
          onClick={() => navigate({ to: "/about" })}
          sx={{
            px: 1.5,
            py: 1.25,
            borderRadius: "14px",
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1.25,
            "&:hover": { bgcolor: tokens.hover },
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.25, minWidth: 0 }}>
            <Box
              sx={{
                width: 34,
                height: 34,
                borderRadius: "10px",
                bgcolor: tokens.surfaceSubtle,
                color: "text.secondary",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <InfoCircleIcon sx={{ fontSize: 17 }} />
            </Box>
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="body2" sx={{ fontWeight: 700 }}>
                关于 MDCx
              </Typography>
              <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block" }}>
                飞牛原生浅色 Bento · 版本 2.10.0 与开源许可
              </Typography>
            </Box>
          </Box>
          <ChevronRightIcon sx={{ fontSize: 16, color: "text.disabled", flexShrink: 0 }} />
        </Box>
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

      {/* Import / Export Config Transfer Dialog */}
      <ConfigTransferDialog
        open={transferOpen}
        initialTab={transferTab}
        currentProfile={currentProfile}
        onClose={() => setTransferOpen(false)}
        onImported={async () => {
          setIsDirty(false);
          await queryClient.invalidateQueries({ queryKey: getCurrentConfigQueryKey() });
          await queryClient.invalidateQueries({ queryKey: ["configList"] });
          await queryClient.invalidateQueries({ queryKey: ["storageRoots"] });
          await queryClient.invalidateQueries({ queryKey: ["schedulerStatus"] });
          await queryClient.invalidateQueries({ queryKey: ["vpnStatus"] });
        }}
      />
    </Box>
  );
}
