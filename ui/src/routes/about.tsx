import { Box, Button, Paper, Typography } from "@mui/material";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useTheme } from "@/hooks/useTheme";

export const Route = createFileRoute("/about")({
  component: About,
});

function About() {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const navigate = useNavigate();

  const specs = [
    { label: "项目名称", value: "MDCx" },
    { label: "当前版本", value: "2.11.3" },
    { label: "界面主题", value: "飞牛原生浅色 Bento · 四页签极简 · 无图隐私优先" },
    { label: "网络架构", value: "内置 Mihomo 私有代理（127.0.0.1 仅本应用转发）" },
    { label: "授权许可", value: "GPLv3（仅供学习与技术交流）" },
  ];

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1.75 }}>
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <Button
          size="small"
          variant="outlined"
          onClick={() => navigate({ to: "/settings" })}
          sx={{ borderRadius: 999 }}
        >
          ‹ 返回设置
        </Button>
      </Box>

      <Paper sx={{ p: 2.5, borderRadius: "20px" }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, mb: 2 }}>
          <Box
            sx={{
              width: 40,
              height: 40,
              borderRadius: "14px",
              background: "linear-gradient(135deg, #1d4ed8 0%, #3b82f6 100%)",
              color: "#ffffff",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontWeight: 800,
              fontSize: "1.05rem",
              boxShadow: "0 6px 16px rgba(37, 99, 235, 0.25)",
            }}
          >
            M
          </Box>
          <Box>
            <Typography variant="h6" sx={{ fontWeight: 800 }}>
              MDCx
            </Typography>
            <Typography variant="caption" sx={{ color: "text.secondary" }}>
              飞牛 NAS 媒体刮削、整理与私有代理中心
            </Typography>
          </Box>
        </Box>

        <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
          {specs.map((item) => (
            <Box
              key={item.label}
              sx={{
                py: 1.25,
                px: 1.5,
                borderRadius: "14px",
                bgcolor: tokens.surfaceSubtle,
                display: "flex",
                flexWrap: "wrap",
                justifyContent: "space-between",
                gap: 1,
              }}
            >
              <Typography variant="caption" sx={{ color: "text.disabled", fontWeight: 600 }}>
                {item.label}
              </Typography>
              <Typography variant="caption" className="mono" sx={{ fontWeight: 600 }}>
                {item.value}
              </Typography>
            </Box>
          ))}
        </Box>
      </Paper>
    </Box>
  );
}
