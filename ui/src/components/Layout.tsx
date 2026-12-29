import {
  BottomNavigation,
  BottomNavigationAction,
  Box,
  Button,
  Chip,
  Dialog,
  DialogContent,
  Divider,
  Drawer,
  IconButton,
  InputAdornment,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Paper,
  TextField,
  Tooltip,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { useTheme as useMuiTheme } from "@mui/material/styles";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { apiStartScrape, apiStopScrape } from "@/api/studioApi";
import { apiGetVpnStatus } from "@/api/vpnApi";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CloudIcon,
  EyeOffIcon,
  GridIcon,
  InfoCircleIcon,
  MenuIcon,
  MonitorIcon,
  MoonIcon,
  PlayIcon,
  SearchIcon,
  ShieldIcon,
  SlidersIcon,
  StopIcon,
  SunIcon,
  TerminalIcon,
  WrenchIcon,
} from "@/components/ObsidianIcons";
import { WebSocketStatus } from "@/components/WebSocketStatus";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";
import type { FileRouteTypes } from "@/routeTree.gen";
import { useScrapeStore } from "@/store/scrapeStore";

const DRAWER_WIDTH = 216;
const COLLAPSED_WIDTH = 62;
const TOPBAR_HEIGHT = 52;
const MOBILE_BOTTOM_NAV_HEIGHT = 60;

interface NavItem {
  text: string;
  shortText: string;
  to: FileRouteTypes["to"];
  icon: ReactNode;
  shortcut?: string;
  inBottomNav?: boolean;
}

const MENU_ITEMS: readonly NavItem[] = [
  { text: "工作台", shortText: "工作台", to: "/", icon: <GridIcon sx={{ fontSize: 17 }} />, shortcut: "G H", inBottomNav: true },
  { text: "文件管理", shortText: "文件", to: "/files", icon: <CloudIcon sx={{ fontSize: 17 }} />, shortcut: "G F", inBottomNav: true },
  { text: "实时日志", shortText: "日志", to: "/logs", icon: <TerminalIcon sx={{ fontSize: 17 }} />, shortcut: "G L", inBottomNav: true },
  { text: "代理与网络", shortText: "代理", to: "/network", icon: <ShieldIcon sx={{ fontSize: 17 }} />, shortcut: "G N", inBottomNav: true },
  { text: "偏好设置", shortText: "设置", to: "/settings", icon: <SlidersIcon sx={{ fontSize: 17 }} />, shortcut: "G S", inBottomNav: true },
  { text: "工具箱", shortText: "工具箱", to: "/tool", icon: <WrenchIcon sx={{ fontSize: 17 }} />, shortcut: "G T" },
  { text: "关于", shortText: "关于", to: "/about", icon: <InfoCircleIcon sx={{ fontSize: 17 }} /> },
];

const BOTTOM_NAV_ITEMS = MENU_ITEMS.filter((item) => item.inBottomNav);

export default function Layout({ children }: { children: ReactNode }) {
  const { mode, resolvedMode, setMode } = useTheme();
  const muiTheme = useMuiTheme();
  const isMobile = useMediaQuery(muiTheme.breakpoints.down("md"));
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const location = useLocation();
  const navigate = useNavigate();
  const { showInfo, showSuccess, showError } = useToast();

  const [open, setOpen] = useState(true);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState("");

  const isRunning = useScrapeStore((s) => s.isRunning);
  const progress = useScrapeStore((s) => s.progress);
  const setRunning = useScrapeStore((s) => s.setRunning);
  const triggerGlobalHidePreview = useScrapeStore((s) => s.triggerGlobalHidePreview);

  const vpnQ = useQuery({
    queryKey: ["vpnStatus"],
    queryFn: apiGetVpnStatus,
    retry: false,
    refetchInterval: 20000,
  });

  const startScrape = useMutation({ mutationFn: () => apiStartScrape(false) });
  const stopScrape = useMutation({ mutationFn: apiStopScrape });

  const handleStartScrape = useCallback(async () => {
    showInfo("正在启动刮削任务...");
    try {
      await startScrape.mutateAsync();
      setRunning(true);
      showSuccess("刮削任务已启动");
    } catch (error) {
      showError(`启动刮削失败: ${error}`);
    }
  }, [showInfo, showSuccess, showError, startScrape, setRunning]);

  const handleStopScrape = useCallback(async () => {
    showInfo("正在停止刮削任务...");
    try {
      await stopScrape.mutateAsync();
      setRunning(false);
      showSuccess("已停止刮削并保存成功列表");
    } catch (error) {
      showError(`停止刮削失败: ${error}`);
    }
  }, [showInfo, showSuccess, showError, stopScrape, setRunning]);

  const handleThemeCycle = useCallback(() => {
    const next = mode === "dark" ? "light" : mode === "light" ? "system" : "dark";
    setMode(next);
  }, [mode, setMode]);

  // Global keyboard shortcuts: Ctrl/Cmd+K for command palette, H to hide previews
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((v) => !v);
        setCmdQuery("");
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      const isTyping = tag === "INPUT" || tag === "TEXTAREA" || (e.target as HTMLElement | null)?.isContentEditable;
      if (!isTyping && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === "h") {
        triggerGlobalHidePreview();
        showInfo("已隐藏所有封面预览");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [triggerGlobalHidePreview, showInfo]);

  const commandActions = useMemo(() => {
    const base = [
      ...MENU_ITEMS.map((item) => ({
        id: `nav-${item.to}`,
        label: `前往 · ${item.text}`,
        hint: item.to,
        icon: item.icon,
        run: () => navigate({ to: item.to }),
      })),
      {
        id: "action-scrape",
        label: isRunning ? "执行 · 停止当前刮削任务" : "执行 · 开始批量刮削",
        hint: isRunning ? "STOP" : "SCRAPE",
        icon: isRunning ? <StopIcon sx={{ fontSize: 15 }} /> : <PlayIcon sx={{ fontSize: 15 }} />,
        run: isRunning ? handleStopScrape : handleStartScrape,
      },
      {
        id: "action-privacy",
        label: "隐私 · 一键隐藏所有封面预览",
        hint: "H",
        icon: <EyeOffIcon sx={{ fontSize: 16 }} />,
        run: () => {
          triggerGlobalHidePreview();
          showInfo("已隐藏所有封面预览");
        },
      },
      {
        id: "action-theme",
        label: `外观 · 切换主题模式（当前：${mode}）`,
        hint: "THEME",
        icon: resolvedMode === "dark" ? <MoonIcon sx={{ fontSize: 16 }} /> : <SunIcon sx={{ fontSize: 16 }} />,
        run: handleThemeCycle,
      },
    ];
    const q = cmdQuery.trim().toLowerCase();
    if (!q) return base;
    return base.filter((a) => a.label.toLowerCase().includes(q) || a.hint.toLowerCase().includes(q));
  }, [
    cmdQuery,
    mode,
    resolvedMode,
    isRunning,
    navigate,
    triggerGlobalHidePreview,
    showInfo,
    handleStartScrape,
    handleStopScrape,
    handleThemeCycle,
  ]);

  const vpnRunning = Boolean(vpnQ.data?.running && vpnQ.data?.enabled);
  const vpnNodeLabel = vpnRunning
    ? vpnQ.data?.selected_node || "内置代理"
    : vpnQ.data?.proxy_mode === "manual"
      ? "外部代理"
      : "直连";

  const currentNavItem =
    MENU_ITEMS.find((item) =>
      item.to === "/"
        ? location.pathname === "/"
        : location.pathname === item.to || location.pathname.startsWith(`${item.to}/`),
    ) ?? MENU_ITEMS[0];

  const activeBottomPath = BOTTOM_NAV_ITEMS.some((i) => i.to === currentNavItem.to) ? currentNavItem.to : false;
  const sidebarWidth = open ? DRAWER_WIDTH : COLLAPSED_WIDTH;

  const renderSidebarContent = (expanded: boolean, isDrawerMobile = false) => (
    <Box
      sx={{
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
      }}
    >
      <Box>
        {/* Brand Header */}
        <Box
          sx={{
            height: TOPBAR_HEIGHT,
            px: expanded ? 2 : 1.5,
            display: "flex",
            alignItems: "center",
            justifyContent: expanded ? "space-between" : "center",
            borderBottom: `1px solid ${tokens.border}`,
          }}
        >
          <Box
            component={Link}
            to="/"
            onClick={() => isDrawerMobile && setMobileMenuOpen(false)}
            sx={{
              display: "flex",
              alignItems: "center",
              gap: 1.25,
              textDecoration: "none",
              color: "text.primary",
            }}
          >
            <Box
              sx={{
                width: 24,
                height: 24,
                borderRadius: 1.5,
                bgcolor: tokens.accent,
                color: tokens.accentFg,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: "0.75rem",
                fontWeight: 700,
                flexShrink: 0,
              }}
            >
              M
            </Box>
            {expanded && (
              <Box sx={{ display: "flex", alignItems: "baseline", gap: 0.75 }}>
                <Typography variant="subtitle2" sx={{ fontWeight: 600, letterSpacing: "-0.02em" }}>
                  MDCx
                </Typography>
                <Typography variant="caption" className="mono" sx={{ color: "text.disabled", fontSize: "0.7rem" }}>
                  2.0
                </Typography>
              </Box>
            )}
          </Box>
          {expanded &&
            (isDrawerMobile ? (
              <IconButton size="small" onClick={() => setMobileMenuOpen(false)}>
                <CloseIcon sx={{ fontSize: 16 }} />
              </IconButton>
            ) : (
              <Tooltip title="收起侧边栏">
                <IconButton size="small" onClick={() => setOpen(false)} sx={{ p: 0.5 }}>
                  <ChevronLeftIcon sx={{ fontSize: 16 }} />
                </IconButton>
              </Tooltip>
            ))}
        </Box>

        {/* Navigation List */}
        <List sx={{ px: 1, py: 1.5, display: "flex", flexDirection: "column", gap: 0.4 }}>
          {MENU_ITEMS.map((item) => {
            const active =
              item.to === "/"
                ? location.pathname === "/"
                : location.pathname === item.to || location.pathname.startsWith(`${item.to}/`);
            const btn = (
              <ListItemButton
                component={Link}
                to={item.to}
                selected={active}
                onClick={() => isDrawerMobile && setMobileMenuOpen(false)}
                sx={{
                  minHeight: isDrawerMobile ? 42 : 36,
                  px: expanded ? 1.25 : 1,
                  justifyContent: expanded ? "flex-start" : "center",
                  color: active ? "text.primary" : "text.secondary",
                }}
              >
                <ListItemIcon
                  sx={{
                    minWidth: 0,
                    mr: expanded ? 1.25 : 0,
                    justifyContent: "center",
                    color: "inherit",
                  }}
                >
                  {item.icon}
                </ListItemIcon>
                {expanded && (
                  <ListItemText
                    primary={item.text}
                    slotProps={{
                      primary: {
                        sx: {
                          fontSize: isDrawerMobile ? "0.875rem" : "0.8125rem",
                          fontWeight: active ? 600 : 450,
                        },
                      },
                    }}
                  />
                )}
                {expanded && item.to === "/network" && vpnRunning && (
                  <Box
                    component="span"
                    sx={{ width: 7, height: 7, borderRadius: "50%", bgcolor: tokens.ok, flexShrink: 0 }}
                  />
                )}
              </ListItemButton>
            );

            return (
              <ListItem key={item.to} disablePadding>
                {expanded ? (
                  btn
                ) : (
                  <Tooltip title={item.text} placement="right">
                    <Box sx={{ width: "100%" }}>{btn}</Box>
                  </Tooltip>
                )}
              </ListItem>
            );
          })}
        </List>

        {isDrawerMobile && (
          <>
            <Divider sx={{ mx: 1.5 }} />
            <Box sx={{ p: 1.5, display: "flex", flexDirection: "column", gap: 1 }}>
              <Button
                fullWidth
                size="small"
                variant="outlined"
                startIcon={<EyeOffIcon sx={{ fontSize: 14 }} />}
                onClick={() => {
                  triggerGlobalHidePreview();
                  showInfo("已隐藏所有封面预览");
                  setMobileMenuOpen(false);
                }}
              >
                无图隐私锁（隐藏封面）
              </Button>
              <Button
                fullWidth
                size="small"
                variant="outlined"
                startIcon={
                  mode === "light" ? (
                    <SunIcon sx={{ fontSize: 15 }} />
                  ) : mode === "dark" ? (
                    <MoonIcon sx={{ fontSize: 15 }} />
                  ) : (
                    <MonitorIcon sx={{ fontSize: 15 }} />
                  )
                }
                onClick={handleThemeCycle}
              >
                主题：{mode === "dark" ? "深色" : mode === "light" ? "浅色" : "跟随系统"}
              </Button>
            </Box>
          </>
        )}
      </Box>

      {/* Sidebar Footer */}
      <Box
        sx={{
          p: 1.25,
          pb: isDrawerMobile ? "calc(12px + env(safe-area-inset-bottom))" : 1.25,
          borderTop: `1px solid ${tokens.border}`,
          display: "flex",
          flexDirection: "column",
          gap: 1,
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: expanded ? "space-between" : "center" }}>
          <WebSocketStatus compact={!expanded} />
          {expanded && isRunning && (
            <Typography variant="caption" className="mono tabular-nums" sx={{ color: "text.secondary" }}>
              {progress}%
            </Typography>
          )}
        </Box>
        {!expanded && !isDrawerMobile && (
          <Tooltip title="展开侧边栏" placement="right">
            <IconButton size="small" onClick={() => setOpen(true)} sx={{ mx: "auto" }}>
              <ChevronRightIcon sx={{ fontSize: 16 }} />
            </IconButton>
          </Tooltip>
        )}
      </Box>
    </Box>
  );

  return (
    <Box sx={{ display: "flex", minHeight: "100dvh", bgcolor: "background.default", color: "text.primary" }}>
      {/* Desktop Permanent Sidebar */}
      {!isMobile && (
        <Drawer
          variant="permanent"
          sx={{
            width: sidebarWidth,
            flexShrink: 0,
            transition: "width 0.18s ease",
            "& .MuiDrawer-paper": {
              width: sidebarWidth,
              boxSizing: "border-box",
              overflowX: "hidden",
              transition: "width 0.18s ease",
            },
          }}
        >
          {renderSidebarContent(open, false)}
        </Drawer>
      )}

      {/* Mobile Temporary Slide-Out Drawer (for Tools / About / Privacy / Theme) */}
      {isMobile && (
        <Drawer
          variant="temporary"
          open={mobileMenuOpen}
          onClose={() => setMobileMenuOpen(false)}
          ModalProps={{ keepMounted: true }}
          slotProps={{
            paper: {
              sx: {
                width: 260,
                boxSizing: "border-box",
                pt: "env(safe-area-inset-top)",
              },
            },
          }}
        >
          {renderSidebarContent(true, true)}
        </Drawer>
      )}

      {/* Right Main Column */}
      <Box sx={{ flexGrow: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
        {/* Sticky Top Command Bar (Desktop & Mobile Adapted) */}
        <Box
          component="header"
          sx={{
            position: "sticky",
            top: 0,
            zIndex: muiTheme.zIndex.appBar,
            minHeight: TOPBAR_HEIGHT,
            pt: isMobile ? "env(safe-area-inset-top)" : 0,
            px: { xs: 1.25, md: 3 },
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1.25,
            bgcolor: tokens.bg,
            borderBottom: `1px solid ${tokens.border}`,
          }}
        >
          {isMobile ? (
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
              <IconButton size="small" onClick={() => setMobileMenuOpen(true)} aria-label="打开导航菜单">
                <MenuIcon sx={{ fontSize: 19 }} />
              </IconButton>
              <Typography variant="subtitle2" noWrap sx={{ fontWeight: 700, letterSpacing: "-0.01em" }}>
                {currentNavItem.text}
              </Typography>
              <Chip
                size="small"
                onClick={() => navigate({ to: "/network" })}
                icon={
                  <Box
                    component="span"
                    sx={{
                      width: 6,
                      height: 6,
                      borderRadius: "50%",
                      bgcolor: vpnRunning ? tokens.ok : tokens.textMuted,
                      ml: "6px !important",
                    }}
                  />
                }
                label={vpnRunning ? "代理中" : "直连"}
                variant="outlined"
                sx={{
                  height: 22,
                  fontSize: "0.66rem",
                  borderColor: vpnRunning ? "rgba(16,185,129,0.4)" : tokens.border,
                  color: vpnRunning ? tokens.ok : "text.disabled",
                }}
              />
            </Box>
          ) : (
            <Button
              variant="outlined"
              size="small"
              onClick={() => {
                setCmdOpen(true);
                setCmdQuery("");
              }}
              startIcon={<SearchIcon sx={{ fontSize: 14 }} />}
              sx={{
                bgcolor: tokens.surfaceSubtle,
                borderColor: tokens.border,
                color: "text.disabled",
                justifyContent: "space-between",
                minWidth: 230,
                px: 1.25,
                py: 0.6,
                "&:hover": {
                  bgcolor: tokens.surfaceSubtle,
                  borderColor: tokens.borderStrong,
                  color: "text.secondary",
                },
              }}
            >
              <Box component="span" sx={{ mr: 2, fontWeight: 400 }}>
                搜索命令或跳转...
              </Box>
              <Box
                component="kbd"
                className="mono"
                sx={{
                  fontSize: "0.6875rem",
                  px: 0.6,
                  py: 0.1,
                  borderRadius: 1,
                  border: `1px solid ${tokens.border}`,
                  color: "text.disabled",
                }}
              >
                ⌘K
              </Box>
            </Button>
          )}

          {/* Right Global Actions */}
          <Box sx={{ display: "flex", alignItems: "center", gap: { xs: 0.5, md: 1 }, flexShrink: 0 }}>
            {!isMobile && (
              <Tooltip title={vpnRunning ? `内置私有代理生效中：${vpnNodeLabel}（点击切换节点）` : "点击配置一键导入内置代理"}>
                <Chip
                  size="small"
                  onClick={() => navigate({ to: "/network" })}
                  icon={<ShieldIcon sx={{ fontSize: 13, color: vpnRunning ? tokens.ok : "text.disabled" }} />}
                  label={vpnNodeLabel}
                  variant="outlined"
                  sx={{
                    maxWidth: 180,
                    height: 28,
                    cursor: "pointer",
                    fontSize: "0.72rem",
                    borderColor: vpnRunning ? "rgba(16,185,129,0.4)" : tokens.border,
                    color: vpnRunning ? tokens.ok : "text.secondary",
                    bgcolor: vpnRunning ? "rgba(16,185,129,0.08)" : "transparent",
                  }}
                />
              </Tooltip>
            )}

            {!isMobile && (
              <Tooltip title="无图隐私锁：点击或按 H 键立即隐藏所有展开的封面预览">
                <Button
                  variant="outlined"
                  size="small"
                  startIcon={<EyeOffIcon sx={{ fontSize: 14 }} />}
                  onClick={() => {
                    triggerGlobalHidePreview();
                    showInfo("已确保所有封面预览隐藏");
                  }}
                  sx={{ color: "text.secondary" }}
                >
                  无图模式
                </Button>
              </Tooltip>
            )}

            {!isMobile && (
              <Tooltip title={`外观主题：${mode === "dark" ? "深色" : mode === "light" ? "浅色" : "跟随系统"}`}>
                <IconButton size="small" onClick={handleThemeCycle}>
                  {mode === "light" ? (
                    <SunIcon sx={{ fontSize: 16 }} />
                  ) : mode === "dark" ? (
                    <MoonIcon sx={{ fontSize: 16 }} />
                  ) : (
                    <MonitorIcon sx={{ fontSize: 16 }} />
                  )}
                </IconButton>
              </Tooltip>
            )}

            {isRunning ? (
              <Button
                variant="outlined"
                size="small"
                color="error"
                startIcon={<StopIcon sx={{ fontSize: 12 }} />}
                onClick={handleStopScrape}
                disabled={stopScrape.isPending}
                sx={{ px: { xs: 1.25, md: 1.75 }, fontWeight: 600, borderColor: tokens.err, color: tokens.err }}
              >
                {stopScrape.isPending ? "停止中" : isMobile ? `${progress}%` : `停止刮削 (${progress}%)`}
              </Button>
            ) : (
              <Button
                variant="contained"
                size="small"
                startIcon={<PlayIcon sx={{ fontSize: 12 }} />}
                onClick={handleStartScrape}
                disabled={startScrape.isPending}
                sx={{ px: { xs: 1.25, md: 1.75 }, fontWeight: 600 }}
              >
                {startScrape.isPending ? "启动中" : isMobile ? "刮削" : "开始刮削"}
              </Button>
            )}
          </Box>
        </Box>

        {/* Main Content Viewport */}
        <Box
          component="main"
          sx={{
            flexGrow: 1,
            px: { xs: 1.5, sm: 2, md: 3 },
            pt: { xs: 1.75, md: 2.5 },
            pb: isMobile ? `calc(${MOBILE_BOTTOM_NAV_HEIGHT + 18}px + env(safe-area-inset-bottom))` : 3,
            width: "100%",
            maxWidth: 1440,
            mx: "auto",
          }}
        >
          {children}
        </Box>

        {/* Mobile Bottom Tab Bar (fnOS Mobile App Native Style) */}
        {isMobile && (
          <Paper
            elevation={0}
            sx={{
              position: "fixed",
              left: 0,
              right: 0,
              bottom: 0,
              zIndex: muiTheme.zIndex.appBar + 1,
              borderTop: `1px solid ${tokens.border}`,
              borderRadius: 0,
              bgcolor: tokens.bg,
              pb: "env(safe-area-inset-bottom)",
            }}
          >
            <BottomNavigation
              showLabels
              value={activeBottomPath}
              onChange={(_, nextPath) => {
                if (typeof nextPath === "string") {
                  navigate({ to: nextPath as FileRouteTypes["to"] });
                }
              }}
              sx={{
                height: MOBILE_BOTTOM_NAV_HEIGHT,
                bgcolor: "transparent",
                "& .MuiBottomNavigationAction-root": {
                  minWidth: 0,
                  px: 0.5,
                  color: "text.disabled",
                  "&.Mui-selected": {
                    color: tokens.accent,
                  },
                },
                "& .MuiBottomNavigationAction-label": {
                  fontSize: "0.68rem",
                  mt: 0.35,
                  "&.Mui-selected": {
                    fontSize: "0.7rem",
                    fontWeight: 600,
                  },
                },
              }}
            >
              {BOTTOM_NAV_ITEMS.map((item) => (
                <BottomNavigationAction
                  key={item.to}
                  value={item.to}
                  label={item.shortText}
                  icon={
                    item.to === "/network" && vpnRunning ? (
                      <Box sx={{ position: "relative", display: "inline-flex" }}>
                        {item.icon}
                        <Box
                          component="span"
                          sx={{
                            position: "absolute",
                            top: -2,
                            right: -3,
                            width: 7,
                            height: 7,
                            borderRadius: "50%",
                            bgcolor: tokens.ok,
                            border: `1.5px solid ${tokens.bg}`,
                          }}
                        />
                      </Box>
                    ) : (
                      item.icon
                    )
                  }
                />
              ))}
            </BottomNavigation>
          </Paper>
        )}
      </Box>

      {/* Obsidian Command Palette (⌘K) */}
      <Dialog open={cmdOpen} onClose={() => setCmdOpen(false)} maxWidth="xs" fullWidth>
        <DialogContent sx={{ p: 0 }}>
          <Box sx={{ p: 1.5, pb: 1 }}>
            <TextField
              autoFocus
              fullWidth
              size="small"
              placeholder="输入页面名称或命令..."
              value={cmdQuery}
              onChange={(e) => setCmdQuery(e.target.value)}
              slotProps={{
                input: {
                  startAdornment: (
                    <InputAdornment position="start">
                      <SearchIcon sx={{ fontSize: 16, color: "text.disabled" }} />
                    </InputAdornment>
                  ),
                },
              }}
            />
          </Box>
          <Divider />
          <List sx={{ py: 0.75, px: 1, maxHeight: 340, overflow: "auto" }}>
            {commandActions.length === 0 ? (
              <Box sx={{ py: 4, textAlign: "center" }}>
                <Typography variant="caption" color="text.disabled">
                  未找到匹配命令
                </Typography>
              </Box>
            ) : (
              commandActions.map((act) => (
                <ListItem key={act.id} disablePadding>
                  <ListItemButton
                    onClick={() => {
                      setCmdOpen(false);
                      act.run();
                    }}
                    sx={{ py: 0.9, px: 1.25 }}
                  >
                    <ListItemIcon sx={{ minWidth: 28, color: "text.secondary" }}>{act.icon}</ListItemIcon>
                    <ListItemText primary={act.label} slotProps={{ primary: { sx: { fontSize: "0.8125rem" } } }} />
                    <Typography variant="caption" className="mono" sx={{ color: "text.disabled", fontSize: "0.7rem" }}>
                      {act.hint}
                    </Typography>
                  </ListItemButton>
                </ListItem>
              ))
            )}
          </List>
        </DialogContent>
      </Dialog>
    </Box>
  );
}
