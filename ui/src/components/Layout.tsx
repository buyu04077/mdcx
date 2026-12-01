import {
  Box,
  Button,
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
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { useTheme as useMuiTheme } from "@mui/material/styles";
import { useMutation } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { apiStartScrape, apiStopScrape } from "@/api/studioApi";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CloudIcon,
  EyeOffIcon,
  GlobeIcon,
  GridIcon,
  InfoCircleIcon,
  MonitorIcon,
  MoonIcon,
  PlayIcon,
  SearchIcon,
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

interface NavItem {
  text: string;
  to: FileRouteTypes["to"];
  icon: ReactNode;
  shortcut?: string;
}

const MENU_ITEMS: readonly NavItem[] = [
  { text: "工作台", to: "/", icon: <GridIcon sx={{ fontSize: 17 }} />, shortcut: "G H" },
  { text: "文件管理", to: "/files", icon: <CloudIcon sx={{ fontSize: 17 }} />, shortcut: "G F" },
  { text: "工具箱", to: "/tool", icon: <WrenchIcon sx={{ fontSize: 17 }} />, shortcut: "G T" },
  { text: "实时日志", to: "/logs", icon: <TerminalIcon sx={{ fontSize: 17 }} />, shortcut: "G L" },
  { text: "网络状态", to: "/network", icon: <GlobeIcon sx={{ fontSize: 17 }} />, shortcut: "G N" },
  { text: "偏好设置", to: "/settings", icon: <SlidersIcon sx={{ fontSize: 17 }} />, shortcut: "G S" },
  { text: "关于", to: "/about", icon: <InfoCircleIcon sx={{ fontSize: 17 }} /> },
];

export default function Layout({ children }: { children: ReactNode }) {
  const { mode, resolvedMode, setMode } = useTheme();
  const muiTheme = useMuiTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const location = useLocation();
  const navigate = useNavigate();
  const { showInfo, showSuccess, showError } = useToast();

  const [open, setOpen] = useState(true);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState("");

  const isRunning = useScrapeStore((s) => s.isRunning);
  const progress = useScrapeStore((s) => s.progress);
  const setRunning = useScrapeStore((s) => s.setRunning);
  const triggerGlobalHidePreview = useScrapeStore((s) => s.triggerGlobalHidePreview);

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

  const sidebarWidth = open ? DRAWER_WIDTH : COLLAPSED_WIDTH;

  return (
    <Box sx={{ display: "flex", minHeight: "100vh", bgcolor: "background.default", color: "text.primary" }}>
      {/* Obsidian Compact Sidebar */}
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
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
          },
        }}
      >
        <Box>
          {/* Brand Header */}
          <Box
            sx={{
              height: TOPBAR_HEIGHT,
              px: open ? 2 : 1.5,
              display: "flex",
              alignItems: "center",
              justifyContent: open ? "space-between" : "center",
              borderBottom: `1px solid ${tokens.border}`,
            }}
          >
            <Box
              component={Link}
              to="/"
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
              {open && (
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
            {open && (
              <Tooltip title="收起侧边栏">
                <IconButton size="small" onClick={() => setOpen(false)} sx={{ p: 0.5 }}>
                  <ChevronLeftIcon sx={{ fontSize: 16 }} />
                </IconButton>
              </Tooltip>
            )}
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
                  sx={{
                    minHeight: 36,
                    px: open ? 1.25 : 1,
                    justifyContent: open ? "flex-start" : "center",
                    color: active ? "text.primary" : "text.secondary",
                  }}
                >
                  <ListItemIcon
                    sx={{
                      minWidth: 0,
                      mr: open ? 1.25 : 0,
                      justifyContent: "center",
                      color: "inherit",
                    }}
                  >
                    {item.icon}
                  </ListItemIcon>
                  {open && (
                    <ListItemText
                      primary={item.text}
                      slotProps={{
                        primary: {
                          sx: {
                            fontSize: "0.8125rem",
                            fontWeight: active ? 600 : 450,
                          },
                        },
                      }}
                    />
                  )}
                </ListItemButton>
              );

              return (
                <ListItem key={item.to} disablePadding>
                  {open ? (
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
        </Box>

        {/* Sidebar Footer */}
        <Box
          sx={{ p: 1.25, borderTop: `1px solid ${tokens.border}`, display: "flex", flexDirection: "column", gap: 1 }}
        >
          <Box sx={{ display: "flex", alignItems: "center", justifyContent: open ? "space-between" : "center" }}>
            <WebSocketStatus compact={!open} />
            {open && isRunning && (
              <Typography variant="caption" className="mono tabular-nums" sx={{ color: "text.secondary" }}>
                {progress}%
              </Typography>
            )}
          </Box>
          {!open && (
            <Tooltip title="展开侧边栏" placement="right">
              <IconButton size="small" onClick={() => setOpen(true)} sx={{ mx: "auto" }}>
                <ChevronRightIcon sx={{ fontSize: 16 }} />
              </IconButton>
            </Tooltip>
          )}
        </Box>
      </Drawer>

      {/* Right Main Column */}
      <Box sx={{ flexGrow: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
        {/* Minimal Hairline Top Command Bar */}
        <Box
          component="header"
          sx={{
            position: "sticky",
            top: 0,
            zIndex: muiTheme.zIndex.appBar,
            height: TOPBAR_HEIGHT,
            px: { xs: 2, md: 3 },
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 2,
            bgcolor: tokens.bg,
            borderBottom: `1px solid ${tokens.border}`,
          }}
        >
          {/* Command Palette Trigger */}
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
              minWidth: { xs: 140, sm: 230 },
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

          {/* Right Global Actions */}
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <Tooltip title="无图隐私锁：点击或按 H 键立即隐藏所有展开的封面预览">
              <Button
                variant="outlined"
                size="small"
                startIcon={<EyeOffIcon sx={{ fontSize: 14 }} />}
                onClick={() => {
                  triggerGlobalHidePreview();
                  showInfo("已确保所有封面预览隐藏");
                }}
                sx={{
                  color: "text.secondary",
                  display: { xs: "none", sm: "inline-flex" },
                }}
              >
                无图模式
              </Button>
            </Tooltip>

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

            {isRunning ? (
              <Button
                variant="outlined"
                size="small"
                color="error"
                startIcon={<StopIcon sx={{ fontSize: 13 }} />}
                onClick={handleStopScrape}
                disabled={stopScrape.isPending}
                sx={{ px: 1.75, fontWeight: 600, borderColor: tokens.err, color: tokens.err }}
              >
                {stopScrape.isPending ? "停止中..." : `停止刮削 (${progress}%)`}
              </Button>
            ) : (
              <Button
                variant="contained"
                size="small"
                startIcon={<PlayIcon sx={{ fontSize: 13 }} />}
                onClick={handleStartScrape}
                disabled={startScrape.isPending}
                sx={{ px: 1.75, fontWeight: 600 }}
              >
                {startScrape.isPending ? "启动中..." : "开始刮削"}
              </Button>
            )}
          </Box>
        </Box>

        {/* Main Content Viewport */}
        <Box
          component="main"
          sx={{
            flexGrow: 1,
            px: { xs: 2, md: 3 },
            py: 2.5,
            width: "100%",
            maxWidth: 1440,
            mx: "auto",
          }}
        >
          {children}
        </Box>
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
