import {
  Alert,
  Box,
  Button,
  Chip,
  Collapse,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { useRef, useState } from "react";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useTheme } from "@/hooks/useTheme";

export interface NamingTemplateBuilderProps {
  folderName: string;
  namingFile: string;
  namingMedia: string;
  successOutputFolder?: string;
  picSimpleName?: boolean;
  folderNameMax?: number;
  onPatch: (patch: Record<string, unknown>) => void;
}

interface TemplatePreset {
  value: string;
  label: string;
  desc: string;
}

interface TokenDef {
  token: string;
  label: string;
  sample: string;
  hint: string;
  common?: boolean;
}

const FOLDER_PRESETS: readonly TemplatePreset[] = [
  { value: "actor/number", label: "演员 / 番号（推荐）", desc: "按演员建大目录，每部影片独立番号子目录" },
  { value: "first_actor/number", label: "主演员 / 番号（防多人建杂目录）", desc: "多人共演时仅归入第一位演员目录" },
  { value: "actor/number actor", label: "演员 / 番号 演员", desc: "MDCx 经典默认风格" },
  { value: "actor/number title", label: "演员 / 番号 标题", desc: "文件夹名直接可见中文标题" },
  { value: "year/actor/number", label: "年份 / 演员 / 番号", desc: "按发行年份分层归档" },
  { value: "studio/number", label: "片商 / 番号", desc: "按制作片商（如 S1 / MOODYZ）分类" },
  { value: "letters/number", label: "厂牌前缀 / 番号", desc: "按番号字母前缀（如 SSIS / IPX）分类" },
  { value: "number", label: "仅番号单层目录", desc: "不按演员分类，每部片一个目录" },
  { value: "", label: "不建子目录（全部平铺）", desc: "直接输出到成功目录根目录" },
];

const FILE_PRESETS: readonly TemplatePreset[] = [
  { value: "number", label: "纯番号（推荐）", desc: "最简洁，兼容所有播放器且不易超长" },
  { value: "number actor", label: "番号 演员", desc: "文件名附带演员名" },
  { value: "number title", label: "番号 标题", desc: "文件名附带翻译后标题" },
  { value: "number - title", label: "番号 - 标题", desc: "带连字符分隔，观感清晰" },
  { value: "[release] number title", label: "[发行日] 番号 标题", desc: "按发行日期排序方便浏览" },
  { value: "number [actor] title", label: "番号 [演员] 标题", desc: "信息完整，适合直接文件管理浏览" },
  { value: "filename", label: "保留原文件名", desc: "不做重命名，仅移动与生成配套文件" },
];

const MEDIA_PRESETS: readonly TemplatePreset[] = [
  { value: "number title", label: "番号 标题（推荐，Emby 默认）", desc: "详情页展示番号与中文标题" },
  { value: "title", label: "仅标题", desc: "界面更像电影库，隐藏番号前缀" },
  { value: "number originaltitle", label: "番号 日文原标题", desc: "保留原版日文片名" },
  { value: "[actor] number title", label: "[演员] 番号 标题", desc: "标题栏直接露出主演" },
  { value: "number", label: "仅番号", desc: "极简纯番号显示" },
];

/**
 * 与后端 mdcx/core/utils.py::render_name_template 保持完全一致的变量清单与替换顺序
 */
const TEMPLATE_TOKENS: readonly TokenDef[] = [
  { token: "actor", label: "演员", sample: "三上悠亜", hint: "演员名称（多人以逗号分隔）", common: true },
  { token: "first_actor", label: "首位演员", sample: "三上悠亜", hint: "仅取第一位演员，适合建主目录", common: true },
  { token: "number", label: "番号", sample: "SSIS-001-C", hint: "番号（自动带字幕/无码/4K后缀）", common: true },
  { token: "title", label: "标题", sample: "绝美新婚生活", hint: "刮削/翻译后的影片标题", common: true },
  { token: "year", label: "年份", sample: "2024", hint: "发行年份（4 位数字）", common: true },
  { token: "release", label: "发行日期", sample: "2024-05-20", hint: "完整发行日期", common: true },
  { token: "studio", label: "片商", sample: "S1 NO.1 STYLE", hint: "制作商 / 片商名称", common: true },
  { token: "series", label: "系列", sample: "新婚物语", hint: "所属系列名称", common: true },
  { token: "letters", label: "厂牌前缀", sample: "SSIS", hint: "番号字母部分", common: true },
  { token: "definition", label: "清晰度", sample: "4K", hint: "分辨率标签（4K/1080P等）", common: true },
  { token: "originaltitle", label: "原标题", sample: "絶美な新婚生活", hint: "未翻译的原始标题" },
  { token: "all_actor", label: "全部演员", sample: "三上悠亜,结城结弦", hint: "包含男女全部演员" },
  { token: "publisher", label: "发行商", sample: "S1", hint: "发行商名称" },
  { token: "director", label: "导演", sample: "紋℃", hint: "导演名称" },
  { token: "first_letter", label: "首字母", sample: "S", hint: "番号首字母（A-Z）" },
  { token: "4K", label: "4K标识", sample: "4K", hint: "仅 4K/8K 视频有值，其余为空" },
  { token: "cnword", label: "字幕标识", sample: "-C", hint: "中文字幕后缀标识" },
  { token: "moword", label: "版本标识", sample: "-UC", hint: "无码/破解/流出标识" },
  { token: "mosaic", label: "有码/无码", sample: "有码", hint: "马赛克类型" },
  { token: "runtime", label: "时长", sample: "120", hint: "影片分钟数" },
  { token: "score", label: "评分", sample: "4.6", hint: "站点评分" },
  { token: "wanted", label: "想看人数", sample: "1280", hint: "收藏/想看热度" },
  { token: "filename", label: "原文件名", sample: "ssis00001-c", hint: "刮削前的原始文件名（不含后缀）" },
  { token: "outline", label: "简介", sample: "新婚夫妻的甜蜜日常", hint: "影片剧情简介（较长，慎用于目录）" },
];

/** 严格按后端 render_name_template 顺序替换，避免子串互相覆盖（如 originaltitle vs title, first_actor vs actor） */
const RENDER_ORDER: readonly [string, string][] = [
  ["4K", "4K"],
  ["originaltitle", "絶美な新婚生活"],
  ["title", "绝美新婚生活"],
  ["outline", "新婚夫妻的甜蜜日常"],
  ["number", "SSIS-001-C"],
  ["first_actor", "三上悠亜"],
  ["all_actor", "三上悠亜,结城结弦"],
  ["actor", "三上悠亜"],
  ["release", "2024-05-20"],
  ["year", "2024"],
  ["runtime", "120"],
  ["director", "紋℃"],
  ["series", "新婚物语"],
  ["studio", "S1 NO.1 STYLE"],
  ["publisher", "S1"],
  ["mosaic", "有码"],
  ["definition", "4K"],
  ["cnword", "-C"],
  ["moword", "-UC"],
  ["first_letter", "S"],
  ["letters", "SSIS"],
  ["filename", "ssis00001-c"],
  ["wanted", "1280"],
  ["score", "4.6"],
];

function renderPreview(template: string, isPath: boolean): string {
  let out = template;
  for (const [k, v] of RENDER_ORDER) {
    out = out.split(k).join(v);
  }
  if (isPath) {
    out = out
      .replace(/\\/g, "/")
      .replace(/\/+/g, "/")
      .replace(/^\/|\/$/g, "");
  }
  return out.trim();
}

function getTailFolderLabel(rawPath?: string): string {
  const cleaned = (rawPath || "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (!cleaned) return "成功目录";
  const parts = cleaned.split("/").filter(Boolean);
  return parts[parts.length - 1] || "成功目录";
}

function matchPresetValue(current: string, presets: readonly TemplatePreset[]): string {
  return presets.some((p) => p.value === current) ? current : "__custom__";
}

function appendToken(current: string, token: string, inputEl: HTMLInputElement | null): string {
  if (inputEl && inputEl.selectionStart !== null && inputEl.selectionEnd !== null) {
    const start = inputEl.selectionStart;
    const end = inputEl.selectionEnd;
    const before = current.slice(0, start);
    const after = current.slice(end);
    const isSep = token === "/" || token === " - " || token === "[]" || token === " ";
    if (token === "[]") {
      return `${before}[]${after}`;
    }
    const needLeadingSpace =
      !isSep &&
      before.length > 0 &&
      !before.endsWith("/") &&
      !before.endsWith(" ") &&
      !before.endsWith("[") &&
      !before.endsWith("-");
    const inserted = (needLeadingSpace ? " " : "") + token;
    return `${before}${inserted}${after}`;
  }
  if (token === "[]") return `${current}${current && !current.endsWith(" ") && !current.endsWith("/") ? " " : ""}[]`;
  if (token === "/" || token === " - ") return `${current}${token}`;
  if (!current || current.endsWith("/") || current.endsWith(" ") || current.endsWith("[") || current.endsWith("-")) {
    return `${current}${token}`;
  }
  return `${current} ${token}`;
}

export function NamingTemplateBuilder({
  folderName,
  namingFile,
  namingMedia,
  successOutputFolder,
  picSimpleName = false,
  folderNameMax = 60,
  onPatch,
}: NamingTemplateBuilderProps) {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];

  const [activeTarget, setActiveTarget] = useState<"folder" | "file" | "media">("folder");
  const [showAllTokens, setShowAllTokens] = useState(false);

  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mediaInputRef = useRef<HTMLInputElement | null>(null);

  const rootLabel = getTailFolderLabel(successOutputFolder);
  const renderedFolder = renderPreview(folderName, true);
  const renderedFile = renderPreview(namingFile, false) || "SSIS-001-C";
  const renderedMedia = renderPreview(namingMedia, false) || "SSIS-001-C 绝美新婚生活";

  const fullVideoPreview = renderedFolder
    ? `${rootLabel}/${renderedFolder}/${renderedFile}.mp4`
    : `${rootLabel}/${renderedFile}.mp4`;

  const sidecarPreview = picSimpleName
    ? `${renderedFile}.nfo · poster.jpg · fanart.jpg · thumb.jpg`
    : `${renderedFile}.nfo · ${renderedFile}-poster.jpg · ${renderedFile}-fanart.jpg`;

  const fileHasSlashOrIllegal = /[\\/:*?"<>|]/.test(namingFile);
  const folderHasIllegal = /[:*?"<>|]/.test(folderName);
  const folderTooLong = renderedFolder.length > folderNameMax;

  const insertToken = (tok: string) => {
    if (activeTarget === "folder") {
      onPatch({ folder_name: appendToken(folderName, tok, folderInputRef.current) });
    } else if (activeTarget === "file") {
      if (tok === "/") return;
      onPatch({ naming_file: appendToken(namingFile, tok, fileInputRef.current) });
    } else {
      if (tok === "/") return;
      onPatch({ naming_media: appendToken(namingMedia, tok, mediaInputRef.current) });
    }
  };

  const visibleTokens = showAllTokens ? TEMPLATE_TOKENS : TEMPLATE_TOKENS.filter((t) => t.common);
  const targetNameMap = {
    folder: "目录命名模板",
    file: "文件命名模板",
    media: "Emby / NFO 标题模板",
  } as const;

  return (
    <Box
      sx={{
        p: 1.75,
        borderRadius: 1.5,
        bgcolor: tokens.surfaceSubtle,
        border: `1px solid ${tokens.border}`,
        display: "flex",
        flexDirection: "column",
        gap: 1.75,
      }}
    >
      {/* Header + Live Preview */}
      <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 1 }}>
          <Box>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>
              目录与文件命名规则（所见即所得）
            </Typography>
            <Typography variant="caption" color="text.secondary">
              先选下拉常用方案，或点击下方字段积木自由拼接；修改会实时反映在预览路径中
            </Typography>
          </Box>
          <Chip
            size="small"
            variant="outlined"
            label={`当前积木插入目标：${targetNameMap[activeTarget]}`}
            sx={{ height: 22, fontSize: "0.7rem", borderColor: tokens.ok, color: tokens.ok }}
          />
        </Box>

        {/* Real-time Output Path & Emby Preview Box */}
        <Box
          sx={{
            px: 1.5,
            py: 1.15,
            borderRadius: 1.25,
            bgcolor: tokens.surface,
            border: `1px solid ${tokens.borderStrong}`,
            display: "flex",
            flexDirection: "column",
            gap: 0.45,
          }}
        >
          <Box sx={{ display: "flex", alignItems: "baseline", gap: 1, flexWrap: "wrap" }}>
            <Typography variant="caption" color="text.secondary" sx={{ minWidth: 74, flexShrink: 0 }}>
              落盘路径：
            </Typography>
            <Typography
              variant="caption"
              className="mono"
              sx={{ color: tokens.ok, fontWeight: 600, wordBreak: "break-all" }}
            >
              {fullVideoPreview}
            </Typography>
          </Box>
          <Box sx={{ display: "flex", alignItems: "baseline", gap: 1, flexWrap: "wrap" }}>
            <Typography variant="caption" color="text.secondary" sx={{ minWidth: 74, flexShrink: 0 }}>
              配套文件：
            </Typography>
            <Typography variant="caption" className="mono" color="text.secondary" sx={{ wordBreak: "break-all" }}>
              {sidecarPreview}
            </Typography>
          </Box>
          <Box sx={{ display: "flex", alignItems: "baseline", gap: 1, flexWrap: "wrap" }}>
            <Typography variant="caption" color="text.secondary" sx={{ minWidth: 74, flexShrink: 0 }}>
              Emby 标题：
            </Typography>
            <Typography variant="caption" sx={{ color: "text.primary", fontWeight: 500 }}>
              {renderedMedia}
            </Typography>
          </Box>
        </Box>
      </Box>

      {/* Validation alerts */}
      {fileHasSlashOrIllegal && (
        <Alert severity="warning" sx={{ py: 0.25 }}>
          <Typography variant="caption">
            文件命名模板包含路径分隔符或系统非法字符（<code>/ \ : * ? &quot; &lt; &gt; |</code>
            ），建议仅在「目录命名模板」中使用 <code>/</code> 分级建文件夹。
          </Typography>
        </Alert>
      )}
      {folderHasIllegal && (
        <Alert severity="warning" sx={{ py: 0.25 }}>
          <Typography variant="caption">
            目录命名模板包含 Windows/NAS 非法字符（<code>: * ? &quot; &lt; &gt; |</code>），运行时会被自动剔除。
          </Typography>
        </Alert>
      )}
      {folderTooLong && (
        <Alert severity="info" sx={{ py: 0.25 }}>
          <Typography variant="caption">
            示例目录名长度为 {renderedFolder.length} 字符，超过当前最大限制（{folderNameMax}
            ），刮削时会自动截断标题末尾。
          </Typography>
        </Alert>
      )}

      {/* 1. Folder Naming Row */}
      <Box
        sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "260px 1fr" }, gap: 1.25, alignItems: "start" }}
      >
        <FormControl size="small" fullWidth>
          <InputLabel shrink>目录模板预设</InputLabel>
          <Select
            label="目录模板预设"
            displayEmpty
            value={matchPresetValue(folderName, FOLDER_PRESETS)}
            renderValue={(val) => FOLDER_PRESETS.find((p) => p.value === val)?.label ?? "自定义模板"}
            onFocus={() => setActiveTarget("folder")}
            onChange={(e) => {
              const v = String(e.target.value);
              setActiveTarget("folder");
              if (v !== "__custom__") onPatch({ folder_name: v });
            }}
          >
            {FOLDER_PRESETS.map((p) => (
              <MenuItem key={p.value || "__empty__"} value={p.value}>
                <Box>
                  <Typography variant="body2" sx={{ fontSize: "0.82rem" }}>
                    {p.label}
                  </Typography>
                  <Typography variant="caption" color="text.secondary" sx={{ display: "block", fontSize: "0.7rem" }}>
                    {p.desc}
                  </Typography>
                </Box>
              </MenuItem>
            ))}
            <MenuItem value="__custom__">自定义模板</MenuItem>
          </Select>
        </FormControl>

        <TextField
          size="small"
          fullWidth
          label="目录命名模板（用 / 分隔多级子目录）"
          placeholder="例如 actor/number（留空则不建子目录）"
          value={folderName}
          inputRef={folderInputRef}
          onFocus={() => setActiveTarget("folder")}
          onChange={(e) => onPatch({ folder_name: e.target.value })}
          slotProps={{ input: { className: "mono" } }}
          sx={
            activeTarget === "folder" ? { "& .MuiOutlinedInput-notchedOutline": { borderColor: tokens.ok } } : undefined
          }
        />
      </Box>

      {/* 2. File Naming Row */}
      <Box
        sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "260px 1fr" }, gap: 1.25, alignItems: "start" }}
      >
        <FormControl size="small" fullWidth>
          <InputLabel shrink>文件模板预设</InputLabel>
          <Select
            label="文件模板预设"
            displayEmpty
            value={matchPresetValue(namingFile, FILE_PRESETS)}
            renderValue={(val) => FILE_PRESETS.find((p) => p.value === val)?.label ?? "自定义模板"}
            onFocus={() => setActiveTarget("file")}
            onChange={(e) => {
              const v = String(e.target.value);
              setActiveTarget("file");
              if (v !== "__custom__") onPatch({ naming_file: v });
            }}
          >
            {FILE_PRESETS.map((p) => (
              <MenuItem key={p.value} value={p.value}>
                <Box>
                  <Typography variant="body2" sx={{ fontSize: "0.82rem" }}>
                    {p.label}
                  </Typography>
                  <Typography variant="caption" color="text.secondary" sx={{ display: "block", fontSize: "0.7rem" }}>
                    {p.desc}
                  </Typography>
                </Box>
              </MenuItem>
            ))}
            <MenuItem value="__custom__">自定义模板</MenuItem>
          </Select>
        </FormControl>

        <TextField
          size="small"
          fullWidth
          label="文件命名模板（不含扩展名，自动沿用于视频/NFO/海报）"
          placeholder="例如 number 或 number - title"
          value={namingFile}
          inputRef={fileInputRef}
          onFocus={() => setActiveTarget("file")}
          onChange={(e) => onPatch({ naming_file: e.target.value })}
          slotProps={{ input: { className: "mono" } }}
          sx={
            activeTarget === "file" ? { "& .MuiOutlinedInput-notchedOutline": { borderColor: tokens.ok } } : undefined
          }
        />
      </Box>

      {/* 3. Emby/NFO Media Title Row */}
      <Box
        sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "260px 1fr" }, gap: 1.25, alignItems: "start" }}
      >
        <FormControl size="small" fullWidth>
          <InputLabel shrink>Emby 标题预设</InputLabel>
          <Select
            label="Emby 标题预设"
            displayEmpty
            value={matchPresetValue(namingMedia, MEDIA_PRESETS)}
            renderValue={(val) => MEDIA_PRESETS.find((p) => p.value === val)?.label ?? "自定义模板"}
            onFocus={() => setActiveTarget("media")}
            onChange={(e) => {
              const v = String(e.target.value);
              setActiveTarget("media");
              if (v !== "__custom__") onPatch({ naming_media: v });
            }}
          >
            {MEDIA_PRESETS.map((p) => (
              <MenuItem key={p.value} value={p.value}>
                <Box>
                  <Typography variant="body2" sx={{ fontSize: "0.82rem" }}>
                    {p.label}
                  </Typography>
                  <Typography variant="caption" color="text.secondary" sx={{ display: "block", fontSize: "0.7rem" }}>
                    {p.desc}
                  </Typography>
                </Box>
              </MenuItem>
            ))}
            <MenuItem value="__custom__">自定义模板</MenuItem>
          </Select>
        </FormControl>

        <TextField
          size="small"
          fullWidth
          label="Emby / NFO 媒体标题模板（写入 NFO <title>）"
          placeholder="例如 number title"
          value={namingMedia}
          inputRef={mediaInputRef}
          onFocus={() => setActiveTarget("media")}
          onChange={(e) => onPatch({ naming_media: e.target.value })}
          slotProps={{ input: { className: "mono" } }}
          sx={
            activeTarget === "media" ? { "& .MuiOutlinedInput-notchedOutline": { borderColor: tokens.ok } } : undefined
          }
        />
      </Box>

      {/* 4. Clickable Token Chips Palette */}
      <Box sx={{ display: "flex", flexDirection: "column", gap: 0.9 }}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 1 }}>
          <Typography variant="caption" color="text.secondary">
            点击下方变量积木快速插入到「{targetNameMap[activeTarget]}」：
          </Typography>
          <Box sx={{ display: "flex", gap: 0.75 }}>
            <Button
              size="small"
              variant="text"
              sx={{ py: 0, minHeight: 22, fontSize: "0.72rem" }}
              onClick={() => setShowAllTokens((prev) => !prev)}
            >
              {showAllTokens ? "收起高级变量" : `展开全部 ${TEMPLATE_TOKENS.length} 个可用变量`}
            </Button>
            <Button
              size="small"
              variant="text"
              color="inherit"
              sx={{ py: 0, minHeight: 22, fontSize: "0.72rem", color: "text.secondary" }}
              onClick={() => {
                if (activeTarget === "folder") onPatch({ folder_name: "" });
                else if (activeTarget === "file") onPatch({ naming_file: "" });
                else onPatch({ naming_media: "" });
              }}
            >
              清空当前框
            </Button>
          </Box>
        </Box>

        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75 }}>
          {activeTarget === "folder" && (
            <Tooltip title="插入子目录斜杠 /，用于多级文件夹归类" arrow>
              <Chip
                size="small"
                label="/ 子目录"
                onClick={() => insertToken("/")}
                sx={{
                  height: 24,
                  fontSize: "0.73rem",
                  fontFamily: "monospace",
                  bgcolor: tokens.active,
                  color: tokens.ok,
                  border: `1px solid ${tokens.ok}`,
                  cursor: "pointer",
                }}
              />
            </Tooltip>
          )}
          <Tooltip title="插入分隔符：空格 - 空格" arrow>
            <Chip
              size="small"
              variant="outlined"
              label=" - 分隔"
              onClick={() => insertToken(" - ")}
              sx={{ height: 24, fontSize: "0.73rem", cursor: "pointer" }}
            />
          </Tooltip>
          <Tooltip title="插入方括号 []（如 [release] 或 [actor]）" arrow>
            <Chip
              size="small"
              variant="outlined"
              label="[ ] 括号"
              onClick={() => insertToken("[]")}
              sx={{ height: 24, fontSize: "0.73rem", cursor: "pointer" }}
            />
          </Tooltip>

          {visibleTokens.map((item) => (
            <Tooltip key={item.token} title={`${item.hint}（示例：${item.sample}）`} arrow>
              <Chip
                size="small"
                variant="outlined"
                label={`${item.label} · ${item.token}`}
                onClick={() => insertToken(item.token)}
                sx={{
                  height: 24,
                  fontSize: "0.73rem",
                  cursor: "pointer",
                  "&:hover": { borderColor: tokens.accent, bgcolor: tokens.hover },
                }}
              />
            </Tooltip>
          ))}
        </Box>

        <Collapse in={showAllTokens}>
          <Typography variant="caption" color="text.secondary" sx={{ display: "block", pt: 0.5 }}>
            提示：所有字段区分大小写；悬停任意变量积木可查看含义与示例效果。
          </Typography>
        </Collapse>
      </Box>
    </Box>
  );
}
