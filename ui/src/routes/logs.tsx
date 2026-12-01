import { Box, Button, IconButton, InputAdornment, Paper, TextField, Tooltip, Typography } from "@mui/material";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownIcon, CopyIcon, SearchIcon, TrashIcon } from "@/components/ObsidianIcons";
import { WebSocketStatus } from "@/components/WebSocketStatus";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";
import { useLogStore } from "@/store/logStore";

export const Route = createFileRoute("/logs")({
  component: LogsComponent,
});

type LogFilter = "all" | "detail_log" | "log_text" | "failed" | "net_info";

function LogsComponent() {
  const { logs, clearLogs } = useLogStore();
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const { showSuccess } = useToast();

  const [autoScroll, setAutoScroll] = useState(true);
  const [filter, setFilter] = useState<LogFilter>("all");
  const [query, setQuery] = useState("");
  const logsContainerRef = useRef<HTMLDivElement>(null);

  const filteredLogs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return logs.filter((log) => {
      const name = log.data?.name || "";
      if (filter === "detail_log" && name !== "detail_log") return false;
      if (filter === "log_text" && name !== "log_text" && name !== "scrape_info") return false;
      if (filter === "failed" && !name.includes("failed")) return false;
      if (filter === "net_info" && name !== "net_info") return false;
      if (!q) return true;
      const text = typeof log.data?.data === "string" ? log.data.data : JSON.stringify(log.data?.data ?? "");
      return name.toLowerCase().includes(q) || text.toLowerCase().includes(q);
    });
  }, [logs, filter, query]);

  useEffect(() => {
    if (autoScroll && logsContainerRef.current && filteredLogs.length > 0) {
      logsContainerRef.current.scrollTop = logsContainerRef.current.scrollHeight;
    }
  }, [filteredLogs.length, autoScroll]);

  const formatTimestamp = (timestamp: string): string => {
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
  };

  const formatBody = (data: string | object | null | undefined): string => {
    if (data == null) return "";
    if (typeof data === "string") return data;
    try {
      return JSON.stringify(data);
    } catch {
      return String(data);
    }
  };

  const getTagColor = (name = "") => {
    if (name.includes("fail") || name.includes("err")) return tokens.err;
    if (name.includes("net") || name.includes("warn")) return tokens.warn;
    if (name.includes("succ") || name.includes("show_list")) return tokens.ok;
    return tokens.textSecondary;
  };

  const handleCopyAll = async () => {
    const text = filteredLogs
      .map((l) => `[${formatTimestamp(l.timestamp)}] [${l.data?.name ?? "LOG"}] ${formatBody(l.data?.data)}`)
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      showSuccess(`已复制 ${filteredLogs.length} 条日志`);
    } catch {
      showSuccess("复制失败，请手动选中复制");
    }
  };

  return (
    <Paper
      sx={{
        height: "calc(100vh - 96px)",
        minHeight: 460,
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
      }}
    >
      {/* Terminal Header */}
      <Box
        sx={{
          px: 2.25,
          py: 1.5,
          borderBottom: `1px solid ${tokens.border}`,
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1.5,
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, flexWrap: "wrap" }}>
          <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
            实时日志终端
          </Typography>
          <Typography
            variant="caption"
            className="mono tabular-nums"
            sx={{
              px: 1,
              py: 0.2,
              borderRadius: 1,
              bgcolor: tokens.surfaceSubtle,
              border: `1px solid ${tokens.border}`,
              color: "text.secondary",
            }}
          >
            {filteredLogs.length} / {logs.length}
          </Typography>

          <Box
            sx={{
              display: "inline-flex",
              p: 0.35,
              borderRadius: 1.5,
              bgcolor: tokens.surfaceSubtle,
              border: `1px solid ${tokens.border}`,
              gap: 0.25,
            }}
          >
            {(
              [
                { id: "all", label: "全部" },
                { id: "detail_log", label: "详情" },
                { id: "log_text", label: "主日志" },
                { id: "failed", label: "失败" },
                { id: "net_info", label: "网络" },
              ] as const
            ).map((tab) => {
              const active = filter === tab.id;
              return (
                <Button
                  key={tab.id}
                  size="small"
                  onClick={() => setFilter(tab.id)}
                  sx={{
                    px: 1,
                    py: 0.2,
                    minWidth: "auto",
                    borderRadius: 1,
                    fontSize: "0.72rem",
                    bgcolor: active ? tokens.active : "transparent",
                    color: active ? "text.primary" : "text.disabled",
                  }}
                >
                  {tab.label}
                </Button>
              );
            })}
          </Box>
        </Box>

        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <TextField
            size="small"
            placeholder="过滤关键词..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            sx={{ width: 170 }}
            slotProps={{
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchIcon sx={{ fontSize: 13, color: "text.disabled" }} />
                  </InputAdornment>
                ),
              },
            }}
          />

          <WebSocketStatus />

          <Tooltip title={autoScroll ? "已开启自动滚动到底部" : "已暂停自动滚动"}>
            <IconButton
              size="small"
              onClick={() => setAutoScroll((v) => !v)}
              sx={{
                bgcolor: autoScroll ? tokens.active : "transparent",
                color: autoScroll ? "text.primary" : "text.disabled",
              }}
            >
              <ArrowDownIcon sx={{ fontSize: 15 }} />
            </IconButton>
          </Tooltip>

          <Tooltip title="复制当前日志">
            <IconButton size="small" onClick={handleCopyAll} disabled={filteredLogs.length === 0}>
              <CopyIcon sx={{ fontSize: 15 }} />
            </IconButton>
          </Tooltip>

          <Tooltip title="清空日志">
            <IconButton size="small" onClick={clearLogs} disabled={logs.length === 0}>
              <TrashIcon sx={{ fontSize: 15 }} />
            </IconButton>
          </Tooltip>
        </Box>
      </Box>

      {/* Monospace Log Stream */}
      <Box
        ref={logsContainerRef}
        className="mono"
        sx={{
          flex: 1,
          overflowY: "auto",
          p: 1.5,
          bgcolor: tokens.consoleBg,
          fontSize: "0.78rem",
          lineHeight: 1.55,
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
              {logs.length === 0 ? "等待 WebSocket 日志流..." : "没有符合筛选条件的日志"}
            </Typography>
          </Box>
        ) : (
          filteredLogs.map((log) => (
            <Box
              key={log.message_id}
              sx={{
                display: "flex",
                alignItems: "flex-start",
                gap: 1.5,
                px: 1.25,
                py: 0.65,
                borderRadius: 1,
                "&:hover": { bgcolor: tokens.hover },
              }}
            >
              <Box component="span" className="tabular-nums" sx={{ color: tokens.textMuted, flexShrink: 0, width: 62 }}>
                {formatTimestamp(log.timestamp)}
              </Box>
              <Box
                component="span"
                sx={{
                  color: getTagColor(log.data?.name),
                  fontWeight: 600,
                  textTransform: "uppercase",
                  fontSize: "0.7rem",
                  flexShrink: 0,
                  width: 112,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  pt: "1px",
                }}
              >
                {log.data?.name || "SIGNAL"}
              </Box>
              <Box
                component="span"
                sx={{
                  color: tokens.text,
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  flex: 1,
                }}
              >
                {formatBody(log.data?.data)}
              </Box>
            </Box>
          ))
        )}
      </Box>
    </Paper>
  );
}
