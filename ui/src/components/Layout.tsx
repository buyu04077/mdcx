import { BottomNavigation, BottomNavigationAction, Box, Paper } from "@mui/material";
import { useTheme as useMuiTheme } from "@mui/material/styles";
import { useLocation, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { FilmIcon, GridIcon, SlidersIcon, SparklesIcon } from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useTheme } from "@/hooks/useTheme";
import type { FileRouteTypes } from "@/routeTree.gen";

const BOTTOM_NAV_HEIGHT = 60;

interface NavItem {
  label: string;
  to: FileRouteTypes["to"];
  icon: ReactNode;
}

// 方案 A · 4 页签极简工作流：刮削 / 片库 / 整理 / 设置（代理、日志、文件、工具箱全部收进二级页面）
const BOTTOM_NAV_ITEMS: readonly NavItem[] = [
  { label: "刮削", to: "/", icon: <GridIcon sx={{ fontSize: 20 }} /> },
  { label: "片库", to: "/library", icon: <FilmIcon sx={{ fontSize: 20 }} /> },
  { label: "整理", to: "/organize", icon: <SparklesIcon sx={{ fontSize: 20 }} /> },
  { label: "设置", to: "/settings", icon: <SlidersIcon sx={{ fontSize: 20 }} /> },
];

export default function Layout({ children }: { children: ReactNode }) {
  const { resolvedMode } = useTheme();
  const muiTheme = useMuiTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const location = useLocation();
  const navigate = useNavigate();

  const activeBottomPath: FileRouteTypes["to"] | false = (() => {
    const p = location.pathname;
    if (p === "/" || p.startsWith("/logs")) return "/";
    if (p.startsWith("/library") || p.startsWith("/files")) return "/library";
    if (p.startsWith("/organize") || p.startsWith("/tool")) return "/organize";
    if (p.startsWith("/settings") || p.startsWith("/network") || p.startsWith("/about")) return "/settings";
    return "/";
  })();

  return (
    <Box
      sx={{
        minHeight: "100dvh",
        bgcolor: "background.default",
        color: "text.primary",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {/* Unified Scheme A Viewport */}
      <Box
        component="main"
        sx={{
          flexGrow: 1,
          width: "100%",
          maxWidth: 760,
          mx: "auto",
          px: { xs: 1.75, sm: 2.5 },
          pt: 1.25,
          pb: `calc(${BOTTOM_NAV_HEIGHT + 20}px + env(safe-area-inset-bottom))`,
        }}
      >
        {children}
      </Box>

      {/* High-FPS 4-Tab Bottom Navigation (No Mobile GPU-Blocking backdrop-filter blur) */}
      <Paper
        elevation={0}
        sx={{
          position: "fixed",
          left: 0,
          right: 0,
          bottom: 0,
          zIndex: muiTheme.zIndex.appBar + 1,
          borderTop: `1px solid ${tokens.border}`,
          borderLeft: "none",
          borderRight: "none",
          borderBottom: "none",
          borderRadius: 0,
          bgcolor: resolvedMode === "dark" ? "#101622" : "#ffffff",
          transform: "translateZ(0)",
          pb: "env(safe-area-inset-bottom)",
        }}
      >
        <Box sx={{ maxWidth: 760, mx: "auto" }}>
          <BottomNavigation
            showLabels
            value={activeBottomPath}
            onChange={(_, nextPath) => {
              if (typeof nextPath === "string") {
                navigate({ to: nextPath as FileRouteTypes["to"] });
              }
            }}
            sx={{
              height: BOTTOM_NAV_HEIGHT,
              bgcolor: "transparent",
              px: 1.25,
              "& .MuiBottomNavigationAction-root": {
                minWidth: 0,
                px: 0.75,
                py: 0.6,
                my: 0.45,
                borderRadius: "14px",
                color: "text.secondary",
                "&.Mui-selected": {
                  color: tokens.accent,
                  bgcolor: tokens.active,
                },
              },
              "& .MuiBottomNavigationAction-label": {
                fontSize: "0.7rem",
                mt: 0.3,
                "&.Mui-selected": {
                  fontSize: "0.72rem",
                  fontWeight: 700,
                },
              },
            }}
          >
            {BOTTOM_NAV_ITEMS.map((item) => (
              <BottomNavigationAction key={item.to} value={item.to} label={item.label} icon={item.icon} />
            ))}
          </BottomNavigation>
        </Box>
      </Paper>
    </Box>
  );
}
