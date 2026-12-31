import { Box, Paper, Typography } from "@mui/material";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useState } from "react";
import {
  ChevronRightIcon,
  FolderIcon,
  LayersIcon,
  SearchIcon,
  SparklesIcon,
  UsersIcon,
  WrenchIcon,
} from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useTheme } from "@/hooks/useTheme";
import { type ScrapeQueueItem, useScrapeStore } from "@/store/scrapeStore";

const MetadataVaultDialog = lazy(() =>
  import("@/components/MetadataVaultDialog").then((m) => ({ default: m.MetadataVaultDialog })),
);
const EmbyCollectionsDialog = lazy(() =>
  import("@/components/EmbyCollectionsDialog").then((m) => ({ default: m.EmbyCollectionsDialog })),
);
const LibraryAuditDialog = lazy(() =>
  import("@/components/LibraryAuditDialog").then((m) => ({ default: m.LibraryAuditDialog })),
);
const ActorRadarDialog = lazy(() =>
  import("@/components/ActorRadarDialog").then((m) => ({ default: m.ActorRadarDialog })),
);
const MultiSourcePickerDialog = lazy(() =>
  import("@/components/MultiSourcePicker").then((m) => ({ default: m.MultiSourcePickerDialog })),
);
const InspectorDrawer = lazy(() =>
  import("@/components/InspectorDrawer").then((m) => ({ default: m.InspectorDrawer })),
);

export const Route = createFileRoute("/organize")({
  component: OrganizePage,
});

type ActiveTool = null | "vault" | "collections" | "audit" | "radar" | "multisource";

function OrganizePage() {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const navigate = useNavigate();
  const setRunning = useScrapeStore((s) => s.setRunning);

  const [activeTool, setActiveTool] = useState<ActiveTool>(null);
  const [inspectItem, setInspectItem] = useState<ScrapeQueueItem | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const cards = [
    {
      id: "vault" as const,
      title: "元数据仓库",
      desc: "无视频建档 · 绑 .strm · 老库分家与平铺",
      icon: <FolderIcon sx={{ fontSize: 22 }} />,
      tint: "rgba(37, 99, 235, 0.12)",
      color: tokens.accent,
    },
    {
      id: "collections" as const,
      title: "Emby 智能合集",
      desc: "系列清洗归并 · 隐性挖掘 · 双保险同步",
      icon: <LayersIcon sx={{ fontSize: 22 }} />,
      tint: "rgba(5, 150, 105, 0.12)",
      color: tokens.ok,
    },
    {
      id: "audit" as const,
      title: "体检与洗版",
      desc: "重复画质打分删旧留新 · 缺损补刮",
      icon: <SparklesIcon sx={{ fontSize: 22 }} />,
      tint: "rgba(217, 119, 6, 0.14)",
      color: tokens.warn,
    },
    {
      id: "radar" as const,
      title: "演员收藏雷达",
      desc: "已收统计 · 缺失番号清单 · 一键复制建档",
      icon: <UsersIcon sx={{ fontSize: 22 }} />,
      tint: "rgba(139, 92, 246, 0.14)",
      color: "#7c3aed",
    },
  ];

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
      {/* Clean Page Title */}
      <Box sx={{ px: 0.5 }}>
        <Typography variant="h6" sx={{ fontWeight: 800, lineHeight: 1.25 }}>
          片库整理中心
        </Typography>
        <Typography variant="caption" color="text.secondary">
          全部功能均为纯手动按需触发，点选进入独立页面
        </Typography>
      </Box>

      {/* 2x2 fnOS Native Bento App Grid */}
      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 1.25 }}>
        {cards.map((c) => (
          <Paper
            key={c.id}
            onClick={() => setActiveTool(c.id)}
            sx={{
              p: 2,
              borderRadius: "20px",
              cursor: "pointer",
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
              minHeight: 126,
              "&:hover": { borderColor: tokens.accent },
            }}
          >
            <Box
              sx={{
                width: 42,
                height: 42,
                borderRadius: "14px",
                bgcolor: c.tint,
                color: c.color,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {c.icon}
            </Box>
            <Box sx={{ mt: 1.5 }}>
              <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>
                {c.title}
              </Typography>
              <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 0.3, lineHeight: 1.4 }}>
                {c.desc}
              </Typography>
            </Box>
          </Paper>
        ))}
      </Box>

      {/* Secondary Utility Rows */}
      <Paper sx={{ borderRadius: "20px", overflow: "hidden" }}>
        <Box
          onClick={() => setActiveTool("multisource")}
          sx={{
            px: 2,
            py: 1.6,
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1.5,
            borderBottom: `1px solid ${tokens.border}`,
            "&:hover": { bgcolor: tokens.hover },
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.25, minWidth: 0 }}>
            <Box
              sx={{
                width: 34,
                height: 34,
                borderRadius: "11px",
                bgcolor: tokens.active,
                color: tokens.accent,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <SearchIcon sx={{ fontSize: 17 }} />
            </Box>
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                多源聚合挑片 & 手动换封面
              </Typography>
              <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block" }}>
                并发比对多站点元数据，隐私锁内挑选海报并刷新 Emby
              </Typography>
            </Box>
          </Box>
          <ChevronRightIcon sx={{ fontSize: 16, color: "text.disabled", flexShrink: 0 }} />
        </Box>

        <Box
          onClick={() => navigate({ to: "/tool" })}
          sx={{
            px: 2,
            py: 1.6,
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1.5,
            "&:hover": { bgcolor: tokens.hover },
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.25, minWidth: 0 }}>
            <Box
              sx={{
                width: 34,
                height: 34,
                borderRadius: "11px",
                bgcolor: tokens.surfaceSubtle,
                color: "text.secondary",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <WrenchIcon sx={{ fontSize: 17 }} />
            </Box>
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                更多维护工具箱
              </Typography>
              <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block" }}>
                单文件补刮、软链接、字幕、剧照维护、Emby 头像与 Cookie 检测
              </Typography>
            </Box>
          </Box>
          <ChevronRightIcon sx={{ fontSize: 16, color: "text.disabled", flexShrink: 0 }} />
        </Box>
      </Paper>

      {/* Lazy-Loaded Tool Dialogs (0 KB until opened) */}
      <Suspense fallback={null}>
        {activeTool === "vault" && (
          <MetadataVaultDialog
            open
            onClose={() => setActiveTool(null)}
            onInspectItem={(item) => {
              setInspectItem(item);
              setDrawerOpen(true);
            }}
          />
        )}
        {activeTool === "collections" && <EmbyCollectionsDialog open onClose={() => setActiveTool(null)} />}
        {activeTool === "audit" && (
          <LibraryAuditDialog
            open
            onClose={() => setActiveTool(null)}
            onRescrapeStarted={() => {
              setRunning(true);
              setActiveTool(null);
              navigate({ to: "/" });
            }}
          />
        )}
        {activeTool === "radar" && <ActorRadarDialog open onClose={() => setActiveTool(null)} />}
        {activeTool === "multisource" && <MultiSourcePickerDialog open onClose={() => setActiveTool(null)} />}
        {drawerOpen && <InspectorDrawer item={inspectItem} open={drawerOpen} onClose={() => setDrawerOpen(false)} />}
      </Suspense>
    </Box>
  );
}
