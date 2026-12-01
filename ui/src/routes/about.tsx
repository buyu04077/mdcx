import { Box, Paper, Typography } from "@mui/material";
import { createFileRoute } from "@tanstack/react-router";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useTheme } from "@/hooks/useTheme";

export const Route = createFileRoute("/about")({
  component: About,
});

function About() {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];

  const specs = [
    { label: "项目名称", value: "MDCx" },
    { label: "核心版本", value: "2.0.0" },
    { label: "界面语言", value: "Obsidian Studio · A1（无图极简）" },
    { label: "快捷操作", value: "⌘K / Ctrl+K 命令面板 · H 一键隐藏封面 · Esc 关闭抽屉" },
    { label: "授权许可", value: "GPLv3（仅供学习与技术交流）" },
  ];

  return (
    <Box sx={{ maxWidth: 720, display: "flex", flexDirection: "column", gap: 2.5 }}>
      <Paper sx={{ p: 3 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, mb: 1.5 }}>
          <Box
            sx={{
              width: 32,
              height: 32,
              borderRadius: 2,
              bgcolor: tokens.accent,
              color: tokens.accentFg,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontWeight: 700,
            }}
          >
            M
          </Box>
          <Box>
            <Typography variant="h5">MDCx Studio</Typography>
            <Typography variant="caption" sx={{ color: "text.disabled" }}>
              极简现代化媒体元数据刮削与整理工作台
            </Typography>
          </Box>
        </Box>

        <Box sx={{ mt: 2.5, display: "flex", flexDirection: "column", gap: 1 }}>
          {specs.map((item) => (
            <Box
              key={item.label}
              sx={{
                py: 1.25,
                px: 1.5,
                borderRadius: 1.5,
                bgcolor: tokens.surfaceSubtle,
                border: `1px solid ${tokens.border}`,
                display: "flex",
                flexWrap: "wrap",
                justifyContent: "space-between",
                gap: 1,
              }}
            >
              <Typography variant="caption" sx={{ color: "text.disabled" }}>
                {item.label}
              </Typography>
              <Typography variant="caption" className="mono" sx={{ fontWeight: 500 }}>
                {item.value}
              </Typography>
            </Box>
          ))}
        </Box>
      </Paper>
    </Box>
  );
}
