import { BottomNavigation, BottomNavigationAction, Box, Paper } from "@mui/material";
import { useTheme as useMuiTheme } from "@mui/material/styles";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { apiGetVpnStatus } from "@/api/vpnApi";
import { CloudIcon, GridIcon, ShieldIcon, SlidersIcon, TerminalIcon } from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useTheme } from "@/hooks/useTheme";
import type { FileRouteTypes } from "@/routeTree.gen";

const BOTTOM_NAV_HEIGHT = 62;

interface NavItem {
  label: string;
  to: FileRouteTypes["to"];
  icon: ReactNode;
}

const BOTTOM_NAV_ITEMS: readonly NavItem[] = [
  { label: "工作台", to: "/", icon: <GridIcon sx={{ fontSize: 20 }} /> },
  { label: "代理", to: "/network", icon: <ShieldIcon sx={{ fontSize: 20 }} /> },
  { label: "文件", to: "/files", icon: <CloudIcon sx={{ fontSize: 20 }} /> },
  { label: "日志", to: "/logs", icon: <TerminalIcon sx={{ fontSize: 20 }} /> },
  { label: "设置", to: "/settings", icon: <SlidersIcon sx={{ fontSize: 20 }} /> },
];

export default function Layout({ children }: { children: ReactNode }) {
  const { resolvedMode } = useTheme();
  const muiTheme = useMuiTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const location = useLocation();
  const navigate = useNavigate();

  const vpnQ = useQuery({
    queryKey: ["vpnStatus"],
    queryFn: apiGetVpnStatus,
    retry: false,
    refetchInterval: 20000,
  });

  const vpnRunning = Boolean(vpnQ.data?.running && vpnQ.data?.enabled);

  const activeBottomPath: FileRouteTypes["to"] | false = (() => {
    const p = location.pathname;
    if (p === "/") return "/";
    for (const item of BOTTOM_NAV_ITEMS) {
      if (item.to !== "/" && (p === item.to || p.startsWith(`${item.to}/`))) {
        return item.to;
      }
    }
    // 二级页面（工具箱/关于）归属在工作台或设置下，保持导航清晰
    if (p.startsWith("/tool")) return "/";
    if (p.startsWith("/about")) return "/settings";
    return false;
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
      {/* Unified Scheme A Viewport — Zero Left Sidebar, Zero Duplicate Topbar */}
      <Box
        component="main"
        sx={{
          flexGrow: 1,
          width: "100%",
          maxWidth: 760,
          mx: "auto",
          px: { xs: 1.75, sm: 2.5 },
          pt: "calc(14px + env(safe-area-inset-top))",
          pb: `calc(${BOTTOM_NAV_HEIGHT + 24}px + env(safe-area-inset-bottom))`,
        }}
      >
        {children}
      </Box>

      {/* Unified Bottom 5-Tab Navigation Bar (fnOS Native Light Bento Style) */}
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
          boxShadow: resolvedMode === "dark" ? "0 -6px 24px rgba(0,0,0,0.35)" : "0 -4px 18px rgba(15,23,42,0.06)",
          bgcolor: resolvedMode === "dark" ? "rgba(16, 22, 34, 0.94)" : "rgba(255, 255, 255, 0.96)",
          backdropFilter: "blur(18px)",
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
              px: 1,
              "& .MuiBottomNavigationAction-root": {
                minWidth: 0,
                px: 0.5,
                py: 0.65,
                my: 0.5,
                borderRadius: "14px",
                color: "text.secondary",
                transition: "color 0.15s ease, background-color 0.15s ease",
                "&.Mui-selected": {
                  color: tokens.accent,
                  bgcolor: tokens.active,
                },
              },
              "& .MuiBottomNavigationAction-label": {
                fontSize: "0.7rem",
                mt: 0.35,
                "&.Mui-selected": {
                  fontSize: "0.72rem",
                  fontWeight: 700,
                },
              },
            }}
          >
            {BOTTOM_NAV_ITEMS.map((item) => (
              <BottomNavigationAction
                key={item.to}
                value={item.to}
                label={item.label}
                icon={
                  <Box sx={{ position: "relative", display: "inline-flex" }}>
                    {item.icon}
                    {item.to === "/network" && vpnRunning && (
                      <Box
                        component="span"
                        sx={{
                          position: "absolute",
                          top: -1,
                          right: -3,
                          width: 7,
                          height: 7,
                          borderRadius: "50%",
                          bgcolor: tokens.ok,
                          border: `1.5px solid ${tokens.surface}`,
                        }}
                      />
                    )}
                  </Box>
                }
              />
            ))}
          </BottomNavigation>
        </Box>
      </Paper>
    </Box>
  );
}
