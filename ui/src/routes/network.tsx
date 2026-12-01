import {
  Box,
  Button,
  Chip,
  CircularProgress,
  InputAdornment,
  Link,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from "@mui/material";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { getCurrentConfigOptions, getWebSocketConnectionsOptions } from "@/client/@tanstack/react-query.gen";
import { client } from "@/client/client.gen";
import { GlobeIcon, PlayIcon, RefreshIcon, SearchIcon, SlidersIcon, TrashIcon } from "@/components/ObsidianIcons";
import { WebSocketStatus } from "@/components/WebSocketStatus";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";
import { useScrapeStore } from "@/store/scrapeStore";

export const Route = createFileRoute("/network")({
  component: NetworkComponent,
});

type TargetCategory = "core" | "general" | "uncensored" | "studio";
type FilterCategory = "all" | TargetCategory | "failed";

interface NetworkTarget {
  name: string;
  url: string;
  category: TargetCategory;
  custom: boolean;
  note: string;
}

interface NetworkCheckResult {
  name: string;
  url: string;
  category: TargetCategory;
  ok: boolean;
  status: "ok" | "blocked" | "region_limit" | "error";
  latency_ms: number | null;
  message: string;
  custom: boolean;
}

interface NetworkCheckResponse {
  results: NetworkCheckResult[];
  total: number;
  passed: number;
  failed: number;
  elapsed_ms: number;
}

const API_SECURITY = [{ name: "X-API-KEY", type: "apiKey" as const }];

async function fetchNetworkTargets(): Promise<NetworkTarget[]> {
  const { data } = await client.get<NetworkTarget[], unknown, true>({
    url: "/api/v1/network/targets",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

async function runNetworkCheck(body: { sites?: string[]; custom_url?: string }): Promise<NetworkCheckResponse> {
  const { data } = await client.post<NetworkCheckResponse, unknown, true>({
    url: "/api/v1/network/check",
    body,
    headers: { "Content-Type": "application/json" },
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

function NetworkComponent() {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const navigate = useNavigate();
  const { showInfo, showSuccess, showError } = useToast();

  const configQ = useQuery({ ...getCurrentConfigOptions(), retry: false });
  const wsQ = useQuery({ ...getWebSocketConnectionsOptions(), retry: false });
  const targetsQ = useQuery({
    queryKey: ["networkTargets"],
    queryFn: fetchNetworkTargets,
    retry: false,
  });

  const netLogs = useScrapeStore((s) => s.netLogs);
  const clearNetLogs = useScrapeStore((s) => s.clearNetLogs);

  const [resultsMap, setResultsMap] = useState<Record<string, NetworkCheckResult>>({});
  const [testingSites, setTestingSites] = useState<Set<string>>(new Set());
  const [category, setCategory] = useState<FilterCategory>("all");
  const [search, setSearch] = useState("");
  const [customUrlInput, setCustomUrlInput] = useState("");
  const [customResult, setCustomResult] = useState<NetworkCheckResult | null>(null);

  const checkMut = useMutation({
    mutationFn: runNetworkCheck,
  });

  const targets = targetsQ.data ?? [];
  const cfg = configQ.data as (typeof configQ.data & { use_proxy?: boolean }) | undefined;
  const proxyEnabled = Boolean(cfg?.use_proxy ?? (cfg?.proxy_type && cfg.proxy_type !== "no"));

  const stats = useMemo(() => {
    const vals = Object.values(resultsMap);
    return {
      tested: vals.length,
      passed: vals.filter((r) => r.ok).length,
      failed: vals.filter((r) => !r.ok).length,
    };
  }, [resultsMap]);

  const filteredTargets = useMemo(() => {
    const q = search.trim().toLowerCase();
    return targets.filter((t) => {
      if (category === "failed") {
        const r = resultsMap[t.name];
        if (!r || r.ok) return false;
      } else if (category !== "all" && t.category !== category) {
        return false;
      }
      if (!q) return true;
      return t.name.toLowerCase().includes(q) || t.url.toLowerCase().includes(q) || t.note.toLowerCase().includes(q);
    });
  }, [targets, category, search, resultsMap]);

  const handleBatchCheck = async (sites?: string[], label = "全部站点") => {
    const targetNames = sites ?? targets.map((t) => t.name);
    if (targetNames.length === 0) return;

    setTestingSites((prev) => new Set([...prev, ...targetNames]));
    showInfo(`开始检测${label}（共 ${targetNames.length} 个网址）...`);

    try {
      const resp = await checkMut.mutateAsync(sites ? { sites } : {});
      setResultsMap((prev) => {
        const next = { ...prev };
        for (const r of resp.results) {
          next[r.name] = r;
        }
        return next;
      });
      showSuccess(`检测完成：正常 ${resp.passed} / 异常 ${resp.failed}（${(resp.elapsed_ms / 1000).toFixed(1)}s）`);
    } catch (error) {
      showError(`网络检测失败: ${error}`);
    } finally {
      setTestingSites((prev) => {
        const next = new Set(prev);
        for (const n of targetNames) next.delete(n);
        return next;
      });
    }
  };

  const handleCheckCustomUrl = async () => {
    const raw = customUrlInput.trim();
    if (!raw) return;
    setTestingSites((prev) => new Set([...prev, "__custom__"]));
    try {
      const resp = await checkMut.mutateAsync({ custom_url: raw });
      const first = resp.results[0] ?? null;
      setCustomResult(first);
      if (first?.ok) {
        showSuccess(`连接正常 (${first.latency_ms ?? "--"}ms)`);
      } else if (first) {
        showError(first.message);
      }
    } catch (error) {
      showError(`自定义网址检测失败: ${error}`);
    } finally {
      setTestingSites((prev) => {
        const next = new Set(prev);
        next.delete("__custom__");
        return next;
      });
    }
  };

  const coreSiteNames = useMemo(() => targets.filter((t) => t.category === "core").map((t) => t.name), [targets]);

  const renderResultStatus = (name: string) => {
    if (testingSites.has(name)) {
      return (
        <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.75, color: "text.secondary" }}>
          <CircularProgress size={11} thickness={5} />
          <Typography variant="caption">检测中...</Typography>
        </Box>
      );
    }
    const r = resultsMap[name];
    if (!r) {
      return (
        <Typography variant="caption" sx={{ color: "text.disabled" }}>
          未检测
        </Typography>
      );
    }
    const color = r.ok ? tokens.ok : r.status === "blocked" || r.status === "region_limit" ? tokens.warn : tokens.err;
    return (
      <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.75, maxWidth: 260 }}>
        <Box component="span" sx={{ width: 6, height: 6, borderRadius: "50%", bgcolor: color, flexShrink: 0 }} />
        <Typography
          variant="caption"
          sx={{
            color,
            fontWeight: 500,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
          title={r.message}
        >
          {r.message}
        </Typography>
      </Box>
    );
  };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
      {/* Header */}
      <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 2 }}>
        <Box>
          <Typography variant="h5">网络状态与连通性检测</Typography>
          <Typography variant="caption" sx={{ color: "text.disabled" }}>
            内置 {targets.length} 个数据源测试网址（自动同步自定义镜像），支持单点、核心组与全量并发测通
          </Typography>
        </Box>
        <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1 }}>
          <WebSocketStatus />
          <Button
            variant="outlined"
            size="small"
            startIcon={<PlayIcon sx={{ fontSize: 12 }} />}
            disabled={checkMut.isPending || coreSiteNames.length === 0}
            onClick={() => handleBatchCheck(coreSiteNames, "核心站点")}
          >
            检测核心站点 ({coreSiteNames.length})
          </Button>
          <Button
            variant="contained"
            size="small"
            startIcon={<PlayIcon sx={{ fontSize: 12 }} />}
            disabled={checkMut.isPending || targets.length === 0}
            onClick={() => handleBatchCheck(undefined, "全部站点")}
          >
            {checkMut.isPending ? "检测中..." : `开始全量检测 (${targets.length})`}
          </Button>
          <Button
            variant="outlined"
            size="small"
            startIcon={<SlidersIcon sx={{ fontSize: 13 }} />}
            onClick={() => navigate({ to: "/settings" })}
          >
            代理设置
          </Button>
        </Box>
      </Box>

      {/* Network Config Summary Grid */}
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr", sm: "repeat(2, 1fr)", lg: "repeat(4, 1fr)" },
          gap: 2,
        }}
      >
        {[
          {
            label: "代理开关",
            value: proxyEnabled ? "已启用代理" : "直连模式",
            accent: proxyEnabled ? tokens.ok : tokens.textSecondary,
          },
          {
            label: "代理地址",
            value: proxyEnabled ? cfg?.proxy || "未填写" : "—",
            mono: true,
          },
          {
            label: "超时 / 重试",
            value: cfg ? `${cfg.timeout ?? 10}s · ${cfg.retry ?? 3} 次` : "—",
            mono: true,
          },
          {
            label: "本次检测统计",
            value:
              stats.tested > 0
                ? `正常 ${stats.passed} · 异常 ${stats.failed}`
                : wsQ.isSuccess
                  ? `WS 活跃 ${Object.keys(wsQ.data as Record<string, unknown>).length} 通道`
                  : "待检测",
            mono: true,
            accent: stats.tested > 0 ? (stats.failed === 0 ? tokens.ok : tokens.warn) : undefined,
          },
        ].map((card) => (
          <Paper key={card.label} sx={{ p: 2 }}>
            <Typography variant="caption" sx={{ color: "text.disabled", display: "block", mb: 0.75 }}>
              {card.label}
            </Typography>
            <Typography
              variant="subtitle1"
              className={card.mono ? "mono tabular-nums" : undefined}
              sx={{ fontWeight: 600, color: card.accent || "text.primary", wordBreak: "break-all" }}
            >
              {card.value}
            </Typography>
          </Paper>
        ))}
      </Box>

      {/* Quick Custom URL Probe */}
      <Paper sx={{ p: 2, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1.5 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexShrink: 0 }}>
          <GlobeIcon sx={{ fontSize: 15, color: "text.secondary" }} />
          <Typography variant="caption" sx={{ fontWeight: 600 }}>
            自定义网址快速测通
          </Typography>
        </Box>
        <TextField
          size="small"
          placeholder="输入任意测试网址，例如 https://javdb.com 或镜像域名..."
          value={customUrlInput}
          onChange={(e) => setCustomUrlInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") handleCheckCustomUrl();
          }}
          sx={{ flex: "1 1 280px" }}
          slotProps={{ input: { className: "mono" } }}
        />
        <Button
          variant="outlined"
          size="small"
          disabled={!customUrlInput.trim() || testingSites.has("__custom__")}
          onClick={handleCheckCustomUrl}
          sx={{ height: 34, px: 2 }}
        >
          {testingSites.has("__custom__") ? "测通中..." : "测试此网址"}
        </Button>
        {customResult && (
          <Box sx={{ display: "inline-flex", alignItems: "center", gap: 1, ml: { md: 1 } }}>
            <Box
              component="span"
              sx={{ width: 6, height: 6, borderRadius: "50%", bgcolor: customResult.ok ? tokens.ok : tokens.err }}
            />
            <Typography
              variant="caption"
              className="mono tabular-nums"
              sx={{ color: customResult.ok ? tokens.ok : tokens.err }}
            >
              {customResult.latency_ms != null ? `${customResult.latency_ms}ms · ` : ""}
              {customResult.message}
            </Typography>
          </Box>
        )}
      </Paper>

      {/* Full-Width Test Targets & Connectivity Table */}
      <Paper sx={{ overflow: "hidden" }}>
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
          <Box
            sx={{
              display: "inline-flex",
              flexWrap: "wrap",
              p: 0.35,
              borderRadius: 1.75,
              bgcolor: tokens.surfaceSubtle,
              border: `1px solid ${tokens.border}`,
              gap: 0.25,
            }}
          >
            {(
              [
                { id: "all", label: "全部", count: targets.length },
                { id: "core", label: "常用核心", count: targets.filter((t) => t.category === "core").length },
                { id: "general", label: "综合站点", count: targets.filter((t) => t.category === "general").length },
                {
                  id: "uncensored",
                  label: "无码与FC2",
                  count: targets.filter((t) => t.category === "uncensored").length,
                },
                { id: "studio", label: "片商官网", count: targets.filter((t) => t.category === "studio").length },
                { id: "failed", label: "仅异常", count: stats.failed },
              ] as const
            ).map((tab) => {
              const active = category === tab.id;
              return (
                <Button
                  key={tab.id}
                  size="small"
                  onClick={() => setCategory(tab.id)}
                  sx={{
                    px: 1.15,
                    py: 0.25,
                    minWidth: "auto",
                    borderRadius: 1.25,
                    fontSize: "0.75rem",
                    bgcolor: active ? tokens.active : "transparent",
                    color: active ? "text.primary" : "text.disabled",
                    fontWeight: active ? 600 : 450,
                  }}
                >
                  {tab.label}
                  <Box component="span" className="mono tabular-nums" sx={{ ml: 0.5, opacity: 0.7 }}>
                    {tab.count}
                  </Box>
                </Button>
              );
            })}
          </Box>

          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <TextField
              size="small"
              placeholder="搜索站点或网址..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              sx={{ width: { xs: 180, sm: 220 } }}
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
              variant="outlined"
              size="small"
              startIcon={<RefreshIcon sx={{ fontSize: 13 }} />}
              onClick={() => {
                configQ.refetch();
                targetsQ.refetch();
              }}
            >
              刷新
            </Button>
          </Box>
        </Box>

        <TableContainer sx={{ maxHeight: 460 }}>
          <Table size="small" stickyHeader aria-label="network test targets">
            <TableHead>
              <TableRow>
                <TableCell sx={{ width: 140 }}>站点</TableCell>
                <TableCell>测试网址</TableCell>
                <TableCell sx={{ width: 130, display: { xs: "none", md: "table-cell" } }}>代理提示</TableCell>
                <TableCell align="right" sx={{ width: 90 }}>
                  延迟
                </TableCell>
                <TableCell sx={{ width: 220 }}>连通状态</TableCell>
                <TableCell align="right" sx={{ width: 84 }}>
                  操作
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {targetsQ.isLoading ? (
                <TableRow>
                  <TableCell colSpan={6} align="center" sx={{ py: 6 }}>
                    <CircularProgress size={20} />
                  </TableCell>
                </TableRow>
              ) : filteredTargets.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} align="center" sx={{ py: 5 }}>
                    <Typography variant="caption" color="text.disabled">
                      没有匹配的测试站点
                    </Typography>
                  </TableCell>
                </TableRow>
              ) : (
                filteredTargets.map((target) => {
                  const res = resultsMap[target.name];
                  const isBusy = testingSites.has(target.name);
                  return (
                    <TableRow key={target.name} hover sx={{ "&:last-child td": { borderBottom: 0 } }}>
                      <TableCell>
                        <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
                          <Typography variant="body2" className="mono" sx={{ fontWeight: 600 }}>
                            {target.name}
                          </Typography>
                          {target.custom && (
                            <Chip
                              label="自定义"
                              size="small"
                              variant="outlined"
                              sx={{ height: 18, fontSize: "0.65rem" }}
                            />
                          )}
                        </Box>
                      </TableCell>
                      <TableCell sx={{ maxWidth: 340 }}>
                        <Link
                          href={target.url}
                          target="_blank"
                          rel="noreferrer"
                          underline="hover"
                          className="mono"
                          sx={{
                            fontSize: "0.75rem",
                            color: "text.secondary",
                            display: "block",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {target.url}
                        </Link>
                      </TableCell>
                      <TableCell sx={{ display: { xs: "none", md: "table-cell" } }}>
                        <Typography variant="caption" sx={{ color: "text.disabled" }}>
                          {target.note || "—"}
                        </Typography>
                      </TableCell>
                      <TableCell align="right">
                        <Typography
                          variant="caption"
                          className="mono tabular-nums"
                          sx={{
                            color:
                              res?.latency_ms != null
                                ? res.ok
                                  ? res.latency_ms < 800
                                    ? tokens.ok
                                    : tokens.warn
                                  : tokens.textMuted
                                : "text.disabled",
                          }}
                        >
                          {res?.latency_ms != null ? `${res.latency_ms} ms` : "—"}
                        </Typography>
                      </TableCell>
                      <TableCell>{renderResultStatus(target.name)}</TableCell>
                      <TableCell align="right">
                        <Button
                          variant="outlined"
                          size="small"
                          disabled={isBusy}
                          onClick={() => handleBatchCheck([target.name], target.name)}
                          sx={{ px: 1.25, py: 0.2, minWidth: "auto" }}
                        >
                          {isBusy ? "..." : "测通"}
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </TableContainer>
      </Paper>

      {/* Live Network Probe Console */}
      <Paper sx={{ display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <Box
          sx={{
            px: 2.25,
            py: 1.25,
            borderBottom: `1px solid ${tokens.border}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <Typography variant="subtitle2">实时探测日志流</Typography>
            <Typography variant="caption" className="mono tabular-nums" sx={{ color: "text.disabled" }}>
              ({netLogs.length})
            </Typography>
          </Box>
          <Button
            size="small"
            variant="text"
            startIcon={<TrashIcon sx={{ fontSize: 13 }} />}
            onClick={clearNetLogs}
            disabled={netLogs.length === 0}
          >
            清空
          </Button>
        </Box>
        <Box
          className="mono"
          sx={{
            p: 1.5,
            bgcolor: tokens.consoleBg,
            fontSize: "0.75rem",
            overflowY: "auto",
            maxHeight: 220,
            minHeight: 96,
            display: "flex",
            flexDirection: "column",
            gap: 0.5,
          }}
        >
          {netLogs.length === 0 ? (
            <Typography variant="caption" color="text.disabled" sx={{ m: "auto" }}>
              点击上方「检测核心站点」或单行「测通」后，探测结果将实时输出至此
            </Typography>
          ) : (
            netLogs.map((entry) => (
              <Box key={entry.id} sx={{ display: "flex", gap: 1.5 }}>
                <Box component="span" className="tabular-nums" sx={{ color: tokens.textMuted, flexShrink: 0 }}>
                  {entry.timestamp}
                </Box>
                <Box component="span" sx={{ color: tokens.text, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                  {entry.text}
                </Box>
              </Box>
            ))
          )}
        </Box>
      </Paper>
    </Box>
  );
}
