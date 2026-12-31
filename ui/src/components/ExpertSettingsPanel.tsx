import { Alert, Box, Chip, CircularProgress, InputAdornment, Paper, TextField, Typography } from "@mui/material";
import { Form } from "@rjsf/mui";
import type { RJSFSchema, UiSchema } from "@rjsf/utils";
import validator from "@rjsf/validator-ajv8";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import type { VaultConfigData } from "@/api/studioApi";
import { getConfigSchemaOptions, getConfigUiSchemaOptions } from "@/client/@tanstack/react-query.gen";
import { DirectoryWorkflowCard } from "@/components/DirectoryWorkflowCard";
import { fields } from "@/components/form";
import { SearchIcon } from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useTheme } from "@/hooks/useTheme";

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
  "vault",
]);

const CATEGORIES: readonly SettingCategory[] = [
  {
    id: "paths",
    label: "目录与路径",
    desc: "A/B/C 三目录工作流、清理策略与媒体扩展名",
    keys: [
      "media_path",
      "media_paths",
      "softlink_path",
      "success_output_folder",
      "failed_output_folder",
      "drain_source_dir",
      "drain_leftover_action",
      "vault",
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
    desc: "间歇休息、功能开关与本地目录映射",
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

interface ExpertSettingsPanelProps {
  draftData: Record<string, unknown>;
  onChange: (changedSlice: Record<string, unknown>) => void;
  onSubmit: () => void;
}

export function ExpertSettingsPanel({ draftData, onChange, onSubmit }: ExpertSettingsPanelProps) {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];

  const schemaQ = useQuery(getConfigSchemaOptions());
  const uiSchemaQ = useQuery(getConfigUiSchemaOptions());
  const [activeCategory, setActiveCategory] = useState<string>(CATEGORIES[0].id);
  const [searchQuery, setSearchQuery] = useState("");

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

  if (schemaQ.isLoading || uiSchemaQ.isLoading) {
    return (
      <Box sx={{ py: 8, display: "flex", flexDirection: "column", alignItems: "center", gap: 1 }}>
        <CircularProgress size={22} />
        <Typography variant="caption" color="text.secondary">
          按需加载 140+ 专家参数表单...
        </Typography>
      </Box>
    );
  }

  if (schemaQ.isError || uiSchemaQ.isError) {
    return <Alert severity="error">加载专家参数 Schema 失败，请检查服务端状态。</Alert>;
  }

  const currentCatMeta = categories.find((c) => c.id === activeCategory);

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
      {/* Search + Wrapping Category Chips */}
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

      {/* Active Category Form */}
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
          {!searchQuery.trim() && activeCategory === "paths" && (
            <Box sx={{ mb: 2 }}>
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
                vault={(draftData.vault as Partial<VaultConfigData> | undefined) ?? undefined}
                onChange={(patch) => onChange(patch)}
              />
            </Box>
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
              onChange={(e) => onChange((e.formData || {}) as Record<string, unknown>)}
              onSubmit={onSubmit}
            />
          )}
        </Box>
      </Paper>
    </Box>
  );
}
