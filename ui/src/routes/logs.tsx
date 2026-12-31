import { Box, Button, Chip, IconButton, InputAdornment, Paper, TextField, Tooltip, Typography } from "@mui/material";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { apiGetScrapeSnapshot } from "@/api/studioApi";
import { ArrowDownIcon, CopyIcon, SearchIcon, TrashIcon } from "@/components/ObsidianIcons";
import { WebSocketStatus } from "@/components/WebSocketStatus";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useWebSocketContext } from "@/contexts/WebSocketProvider";
import { useTheme } from "@/hooks/useTheme";
import type { WebSocketMessage } from "@/hooks/useWebSocket";
import { type LogEntry, useLogStore } from "@/store/logStore";
import { type ShowDataPayload, useScrapeStore } from "@/store/scrapeStore";

export const Route = createFileRoute("/logs")({
  component: LogsComponent,
});

type LogLevel = "success" | "error" | "warn" | "info";
type LogModule = "刮削" | "Emby" | "WebDAV" | "清理" | "网络" | "详情";
type LogFilter = "all" | "success" | "error" | "warn" | "emby" | "network";

interface ParsedLogRow {
  id: string;
  timestamp: string;
  rawName: string;
  level: LogLevel;
  module: LogModule;
  headline: string;
  details: string[];
  rawText: string;
}

const DECORATIVE_LINE_RE = /^[\s=\-_*👇👆]+$/u;

function stringifyBody(data: string | object | null | undefined): string {
  if (data == null) return "";
  if (typeof data === "string") return data;
  try {
    return JSON.stringify(data);
  } catch {
    return String(data);
  }
}

function detectModule(name: string, text: string): LogModule {
  if (name === "net_info") return "网络";
  if (name === "detail_log") return "详情";
  if (/emby|jellyfin|gfriends|graphis|头像|演员/i.test(text)) return "Emby";
  if (/清空源目录|杂文件|预过滤|垃圾文件|clean remote/i.test(text)) return "清理";
  if (/cookie|theporndb|代理|网络检测/i.test(text)) return "网络";
  if (/webdav|远程|nas/i.test(text)) return "WebDAV";
  return "刮削";
}

function detectLevel(name: string, headline: string, fullText: string): LogLevel {
  const probe = `${headline}\n${fullText.slice(0, 400)}`;
  if (
    name.includes("fail") ||
    name.includes("err") ||
    /🔴|❌|\[Failed\]|刮削失败|上传失败|连接失败|校验失败|Traceback|Exception/i.test(probe)
  ) {
    return "error";
  }
  if (/⚠️|⏭|⏸|未找到头像|跳过|预过滤|回退|失败原因|注意/.test(headline)) {
    return "warn";
  }
  if (/✅|🎉|🍀|刮削成功|更新成功|连接成功|全部完成|已完成/.test(headline)) {
    return "success";
  }
  return "info";
}

function parseLogMessage(log: WebSocketMessage<LogEntry>): ParsedLogRow | null {
  const rawName = log.data?.name || "log_text";
  const rawText = stringifyBody(log.data?.data);
  const lines = rawText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => {
      const trimmed = l.trim();
      return trimmed.length > 0 && !DECORATIVE_LINE_RE.test(trimmed);
    });

  if (lines.length === 0) return null;

  const headline = lines[0].trim();
  const details = lines.slice(1);
  const fullClean = lines.join("\n");

  return {
    id: log.message_id,
    timestamp: log.timestamp,
    rawName,
    level: detectLevel(rawName, headline, fullClean),
    module: detectModule(rawName, fullClean),
    headline,
    details,
    rawText: fullClean,
  };
}

function formatTimestamp(timestamp: string): string {
  try {
    const date = new Date(timestamp);
    return date.toLocaleTimeString("zh-CN", {
      hour12: false,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return timestamp;
  }
}

function LogsComponent() {
  const { logs, liveFilePath, liveResultText, clearLogs } = useLogStore();
  const navigate = useNavigate();
  const isRunning = useScrapeStore((s) => s.isRunning);
  const progress = useScrapeStore((s) => s.progress);
  const statusText = useScrapeStore((s) => s.statusText);
  const { isConnected } = useWebSocketContext();

  // 当 WebSocket 断开且刮削运行中时，每 2.5s 自动拉取后端快照回补日志与实时状态条
  const fallbackSnapQ = useQuery({
    queryKey: ["logsSnapshotFallback"],
    queryFn: apiGetScrapeSnapshot,
    enabled: isRunning && !isConnected,
    refetchInterval: isRunning && !isConnected ? 2500 : false,
    staleTime: 0,
    retry: false,
  });

  useEffect(() => {
    const snap = fallbackSnapQ.data;
    if (!snap) return;
    useScrapeStore.getState().hydrateSnapshot(
      {
        running: snap.running,
        progress: snap.progress,
        status_text: snap.status_text,
        queue: (snap.queue || []).map((q) => ({
          ...q,
          show_data: q.show_data as ShowDataPayload | null,
        })),
        failed_lines: snap.failed_lines || [],
      },
      { force: true },
    );
    if (snap.logs?.length) {
      useLogStore.getState().hydrateLogs(snap.logs as unknown as WebSocketMessage<LogEntry>[]);
    }
    useLogStore.getState().setLiveStatus({
      liveFilePath: snap.current_file_path ?? "",
      liveResultText: snap.result_text ?? "",
    });
  }, [fallbackSnapQ.data]);
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const { showSuccess } = useToast();

  const [autoScroll, setAutoScroll] = useState(true);
  const [filter, setFilter] = useState<LogFilter>("all");
  const [hideSkip, setHideSkip] = useState(false);
  const [expandAll, setExpandAll] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState("");
  const logsContainerRef = useRef<HTMLDivElement>(null);

  const parsedLogs = useMemo(() => {
    const rows: ParsedLogRow[] = [];
    for (const log of logs) {
      const parsed = parseLogMessage(log);
      if (parsed) rows.push(parsed);
    }
    return rows;
  }, [logs]);

  const counts = useMemo(() => {
    let success = 0;
    let error = 0;
    let warn = 0;
    let emby = 0;
    let network = 0;
    for (const r of parsedLogs) {
      if (r.level === "success") success++;
      else if (r.level === "error") error++;
      else if (r.level === "warn") warn++;
      if (r.module === "Emby") emby++;
      if (r.module === "网络") network++;
    }
    return { all: parsedLogs.length, success, error, warn, emby, network };
  }, [parsedLogs]);

  const filteredLogs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return parsedLogs.filter((row) => {
      if (hideSkip && row.level === "warn") return false;
      if (filter === "success" && row.level !== "success") return false;
      if (filter === "error" && row.level !== "error") return false;
      if (filter === "warn" && row.level !== "warn") return false;
      if (filter === "emby" && row.module !== "Emby") return false;
      if (filter === "network" && row.module !== "网络") return false;
      if (!q) return true;
      return row.module.toLowerCase().includes(q) || row.rawText.toLowerCase().includes(q);
    });
  }, [parsedLogs, filter, hideSkip, query]);

  useEffect(() => {
    if (autoScroll && logsContainerRef.current && filteredLogs.length > 0) {
      logsContainerRef.current.scrollTop = logsContainerRef.current.scrollHeight;
    }
  }, [filteredLogs.length, autoScroll]);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const getLevelColor = (level: LogLevel) => {
    if (level === "error") return tokens.err;
    if (level === "success") return tokens.ok;
    if (level === "warn") return tokens.warn;
    return tokens.textSecondary;
  };

  const getLevelRowBg = (level: LogLevel) => {
    if (level === "error") {
      return resolvedMode === "dark" ? "rgba(244, 63, 94, 0.08)" : "rgba(225, 29, 72, 0.05)";
    }
    return "transparent";
  };

  const getModuleBadgeColors = (mod: LogModule) => {
    if (mod === "Emby") {
      return {
        color: resolvedMode === "dark" ? "#60a5fa" : "#2563eb",
        borderColor: resolvedMode === "dark" ? "rgba(96,165,250,0.3)" : "rgba(37,99,235,0.28)",
      };
    }
    if (mod === "清理") {
      return {
        color: tokens.warn,
        borderColor: resolvedMode === "dark" ? "rgba(245,158,11,0.3)" : "rgba(217,119,6,0.28)",
      };
    }
    if (mod === "WebDAV") {
      return {
        color: tokens.ok,
        borderColor: resolvedMode === "dark" ? "rgba(16,185,129,0.3)" : "rgba(5,150,105,0.28)",
      };
    }
    return {
      color: tokens.textSecondary,
      borderColor: tokens.border,
    };
  };

  const handleCopyAll = async () => {
    const text = filteredLogs.map((l) => `[${formatTimestamp(l.timestamp)}] [${l.module}] ${l.rawText}`).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      showSuccess(`已复制 ${filteredLogs.length} 条日志`);
    } catch {
      showSuccess("复制失败，请手动选中复制");
    }
  };

  const showLiveBar = Boolean(isRunning || liveFilePath || liveResultText || (statusText && statusText !== "就绪"));
  const singleLineFile = liveFilePath.replace(/\s*\n\s*/g, " · ").trim();

  return (
    <Paper
      sx={{
        height: "calc(100dvh - 96px - env(safe-area-inset-bottom))",
        minHeight: 420,
        borderRadius: "20px",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
      }}
    >
      {/* Scheme A Terminal Header — Wrapping Filter Chips, Zero Horizontal Scrollbars */}
      <Box
        sx={{
          p: 2,
          borderBottom: `1px solid ${tokens.border}`,
          display: "flex",
          flexDirection: "column",
          gap: 1.25,
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <Button
              size="small"
              variant="outlined"
              onClick={() => (window.history.length > 1 ? window.history.back() : navigate({ to: "/" }))}
              sx={{ borderRadius: 999, minWidth: "auto", px: 1.25 }}
            >
              ‹ 返回
            </Button>
            <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
              实时日志
            </Typography>
            <Typography
              variant="caption"
              className="mono tabular-nums"
              sx={{
                px: 1,
                py: 0.2,
                borderRadius: 999,
                bgcolor: tokens.surfaceSubtle,
                color: "text.secondary",
                fontWeight: 600,
              }}
            >
              {filteredLogs.length} / {parsedLogs.length}
            </Typography>
          </Box>

          <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
            <WebSocketStatus compact />
            <Tooltip title={autoScroll ? "已开启自动滚动到底部" : "已暂停自动滚动"}>
              <IconButton
                size="small"
                onClick={() => setAutoScroll((v) => !v)}
                sx={{
                  bgcolor: autoScroll ? tokens.active : tokens.surfaceSubtle,
                  color: autoScroll ? tokens.accent : "text.disabled",
                }}
              >
                <ArrowDownIcon sx={{ fontSize: 15 }} />
              </IconButton>
            </Tooltip>
            <Tooltip title="复制当前筛选日志">
              <IconButton
                size="small"
                onClick={handleCopyAll}
                disabled={filteredLogs.length === 0}
                sx={{ bgcolor: tokens.surfaceSubtle }}
              >
                <CopyIcon sx={{ fontSize: 15 }} />
              </IconButton>
            </Tooltip>
            <Tooltip title="清空日志">
              <IconButton
                size="small"
                onClick={() => {
                  clearLogs();
                  setExpandedIds(new Set());
                }}
                disabled={logs.length === 0}
                sx={{ bgcolor: tokens.surfaceSubtle }}
              >
                <TrashIcon sx={{ fontSize: 15 }} />
              </IconButton>
            </Tooltip>
          </Box>
        </Box>

        {/* Wrapping Filter Chips */}
        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.65 }}>
          {(
            [
              { id: "all", label: "全部", count: counts.all, dot: "" },
              { id: "success", label: "成功", count: counts.success, dot: tokens.ok },
              { id: "error", label: "错误", count: counts.error, dot: tokens.err },
              { id: "warn", label: "提示", count: counts.warn, dot: tokens.warn },
              { id: "emby", label: "Emby", count: counts.emby, dot: "" },
              { id: "network", label: "网络", count: counts.network, dot: "" },
            ] as const
          ).map((tab) => {
            const active = filter === tab.id;
            return (
              <Chip
                key={tab.id}
                size="small"
                onClick={() => setFilter(tab.id)}
                label={
                  <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.55 }}>
                    {tab.dot && (
                      <Box
                        component="span"
                        sx={{
                          width: 6,
                          height: 6,
                          borderRadius: "50%",
                          bgcolor: active ? "#ffffff" : tab.dot,
                          flexShrink: 0,
                        }}
                      />
                    )}
                    <span>{tab.label}</span>
                    {tab.count > 0 && (
                      <Box component="span" className="mono tabular-nums" sx={{ opacity: 0.8, fontSize: "0.7rem" }}>
                        {tab.count}
                      </Box>
                    )}
                  </Box>
                }
                sx={{
                  height: 28,
                  fontSize: "0.74rem",
                  fontWeight: active ? 700 : 500,
                  bgcolor: active ? tokens.accent : tokens.surfaceSubtle,
                  color: active ? "#ffffff" : "text.secondary",
                  "&:hover": { bgcolor: active ? tokens.accent : tokens.hover },
                }}
              />
            );
          })}
        </Box>

        {/* Search + Quick Toggle Pills */}
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, flexWrap: "wrap" }}>
          <TextField
            size="small"
            placeholder="搜索番号 / 演员 / 错误..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            sx={{ flex: "1 1 160px" }}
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
          <Button
            size="small"
            variant={hideSkip ? "contained" : "outlined"}
            onClick={() => setHideSkip((v) => !v)}
            sx={{ borderRadius: 999, fontSize: "0.72rem", px: 1.25 }}
          >
            {hideSkip ? "已隐提示" : "隐藏提示"}
          </Button>
          <Button
            size="small"
            variant={expandAll ? "contained" : "outlined"}
            onClick={() => {
              setExpandAll((v) => !v);
              setExpandedIds(new Set());
            }}
            sx={{ borderRadius: 999, fontSize: "0.72rem", px: 1.25 }}
          >
            {expandAll ? "单行折叠" : "展开全部"}
          </Button>
        </Box>
      </Box>

      {/* Compact Live Status Strip */}
      {showLiveBar && (
        <Box
          sx={{
            px: 2,
            py: 0.9,
            borderBottom: `1px solid ${tokens.border}`,
            bgcolor: tokens.surfaceSubtle,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1.5,
            flexWrap: "wrap",
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexShrink: 0 }}>
            <Box
              component="span"
              className={isRunning ? "obsidian-pulse" : undefined}
              sx={{
                width: 7,
                height: 7,
                borderRadius: "50%",
                bgcolor: isRunning ? tokens.warn : tokens.ok,
                flexShrink: 0,
              }}
            />
            <Typography variant="caption" sx={{ fontWeight: 700, color: "text.primary" }}>
              {statusText || (isRunning ? "任务运行中" : "就绪")}
            </Typography>
            {liveResultText && (
              <Typography variant="caption" className="mono tabular-nums" color="text.secondary">
                {liveResultText}
              </Typography>
            )}
            {isRunning && progress > 0 && (
              <Typography variant="caption" className="mono tabular-nums" sx={{ color: tokens.ok, fontWeight: 700 }}>
                {progress}%
              </Typography>
            )}
          </Box>
          {singleLineFile && (
            <Tooltip title={liveFilePath}>
              <Typography variant="caption" className="mono" color="text.disabled" noWrap sx={{ maxWidth: "100%" }}>
                {singleLineFile}
              </Typography>
            </Tooltip>
          )}
        </Box>
      )}

      {/* Structured Scannable Log Stream */}
      <Box
        ref={logsContainerRef}
        className="mono"
        sx={{
          flex: 1,
          overflowY: "auto",
          p: 1.25,
          bgcolor: tokens.consoleBg,
          fontSize: "0.78rem",
          lineHeight: 1.5,
          display: "flex",
          flexDirection: "column",
          gap: 0.5,
        }}
      >
        {filteredLogs.length === 0 ? (
          <Box
            sx={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              color: "text.disabled",
              gap: 0.5,
            }}
          >
            <Typography variant="body2" color="text.disabled">
              {parsedLogs.length === 0 ? "等待实时日志流..." : "当前筛选条件下暂无日志"}
            </Typography>
          </Box>
        ) : (
          filteredLogs.map((row) => {
            const hasDetails = row.details.length > 0;
            const isExpanded = expandAll || expandedIds.has(row.id);
            const levelColor = getLevelColor(row.level);
            const modColors = getModuleBadgeColors(row.module);

            return (
              <Box
                key={row.id}
                onClick={hasDetails ? () => toggleExpand(row.id) : undefined}
                sx={{
                  px: 1.25,
                  py: 0.7,
                  borderRadius: "10px",
                  bgcolor: getLevelRowBg(row.level),
                  borderLeft: `3px solid ${row.level === "info" ? "transparent" : levelColor}`,
                  cursor: hasDetails ? "pointer" : "default",
                  "&:hover": { bgcolor: tokens.hover },
                }}
              >
                <Box sx={{ display: "flex", alignItems: "flex-start", gap: 0.9 }}>
                  <Box
                    component="span"
                    className="tabular-nums"
                    sx={{ color: tokens.textMuted, flexShrink: 0, width: 54, fontSize: "0.71rem", pt: "1px" }}
                  >
                    {formatTimestamp(row.timestamp)}
                  </Box>

                  <Chip
                    size="small"
                    variant="outlined"
                    label={row.module}
                    sx={{
                      height: 19,
                      fontSize: "0.65rem",
                      fontWeight: 600,
                      flexShrink: 0,
                      borderColor: modColors.borderColor,
                      color: modColors.color,
                      bgcolor: "transparent",
                      "& .MuiChip-label": { px: 0.7 },
                    }}
                  />

                  <Box
                    component="span"
                    sx={{
                      color: row.level === "error" ? tokens.err : row.level === "warn" ? tokens.warn : tokens.text,
                      fontWeight: row.level === "error" || row.level === "success" ? 600 : 400,
                      wordBreak: "break-word",
                      flex: 1,
                    }}
                  >
                    {row.headline}
                  </Box>

                  {hasDetails && (
                    <Box
                      component="span"
                      sx={{
                        flexShrink: 0,
                        px: 0.75,
                        py: 0.1,
                        borderRadius: 999,
                        fontSize: "0.66rem",
                        color: tokens.textSecondary,
                        bgcolor: tokens.surfaceSubtle,
                        userSelect: "none",
                      }}
                    >
                      {isExpanded ? "收起" : `+${row.details.length}`}
                    </Box>
                  )}
                </Box>

                {hasDetails && isExpanded && (
                  <Box
                    sx={{
                      mt: 0.75,
                      px: 1.25,
                      py: 0.85,
                      borderRadius: "10px",
                      bgcolor: tokens.surface,
                      border: `1px solid ${tokens.border}`,
                      color: tokens.textSecondary,
                      fontSize: "0.73rem",
                      lineHeight: 1.55,
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                    }}
                  >
                    {row.details.join("\n")}
                  </Box>
                )}
              </Box>
            );
          })
        )}
      </Box>
    </Paper>
  );
}
