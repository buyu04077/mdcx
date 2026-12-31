import {
  Box,
  Button,
  Chip,
  CircularProgress,
  InputAdornment,
  Paper,
  TextField,
  Typography,
} from "@mui/material";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { apiGetVpnStatus } from "@/api/vpnApi";
import { client } from "@/client/client.gen";
import { GlobeIcon, PlayIcon, RefreshIcon, SearchIcon, ShieldIcon, TrashIcon } from "@/components/ObsidianIcons";
import { VpnPanel } from "@/components/VpnPanel";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";
import { useScrapeStore } from "@/store/scrapeStore";

export const Route = createFileRoute("/network")({
  component: NetworkComponent,
});

type PageTab = "vpn" | "connectivity";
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

  const [activeTab, setActiveTab] = useState<PageTab>("vpn");

  const vpnQ = useQuery({ queryKey: ["vpnStatus"], queryFn: apiGetVpnStatus, retry: false });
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

  const checkMut = useMutation({ mutationFn: runNetworkCheck });

  const targets = targetsQ.data ?? [];
  const vpnStatus = vpnQ.data;
  const builtinActive = Boolean(vpnStatus?.running && vpnStatus?.enabled);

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

  const coreSiteNames = useMemo(() => targets.filter((t) => t.category === "core").map((t) => t.name), [targets]);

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
      showSuccess(`检测完成：正常 ${resp.passed} / 异常 ${resp.failed}`);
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
      if (first?.ok) showSuccess(`连接正常 (${first.latency_ms ?? "--"}ms)`);
      else if (first) showError(first.message);
    } catch (error) {
      showError(`检测失败: ${error}`);
    } finally {
      setTestingSites((prev) => {
        const next = new Set(prev);
        next.delete("__custom__");
        return next;
      });
    }
  };

  const renderResultStatus = (name: string) => {
    if (testingSites.has(name)) {
      return (
        <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.65, color: "text.secondary" }}>
          <CircularProgress size={11} thickness={5} />
          <Typography variant="caption">检测中...</Typography>
        </Box>
      );
    }
    const r = resultsMap[name];
    if (!r) {
      return (
        <Typography variant="caption" color="text.disabled">
          未检测
        </Typography>
      );
    }
    const color = r.ok ? tokens.ok : r.status === "blocked" || r.status === "region_limit" ? tokens.warn : tokens.err;
    return (
      <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.65, minWidth: 0 }}>
        <Box component="span" sx={{ width: 6, height: 6, borderRadius: "50%", bgcolor: color, flexShrink: 0 }} />
        <Typography variant="caption" noWrap sx={{ color, fontWeight: 600 }}>
          {r.message}
        </Typography>
      </Box>
    );
  };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
      {/* Level-2 Page Back Header */}
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <Button
            size="small"
            variant="outlined"
            onClick={() => (window.history.length > 1 ? window.history.back() : navigate({ to: "/settings" }))}
            sx={{ borderRadius: 999, minWidth: "auto", px: 1.35 }}
          >
            ‹ 返回
          </Button>
          <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
            内置私有代理与检测
          </Typography>
        </Box>
      </Box>

      {/* Clean 2-Tab Segment Control */}
      <Paper sx={{ p: 0.5, borderRadius: "16px", display: "grid", gridTemplateColumns: "1fr 1fr", gap: 0.5 }}>
        <Button
          size="small"
          variant={activeTab === "vpn" ? "contained" : "text"}
          startIcon={<ShieldIcon sx={{ fontSize: 15 }} />}
          onClick={() => setActiveTab("vpn")}
          sx={{
            py: 0.9,
            borderRadius: "12px",
            bgcolor: activeTab === "vpn" ? tokens.accent : "transparent",
            color: activeTab === "vpn" ? "#ffffff" : "text.secondary",
            fontWeight: 700,
            "&:hover": {
              bgcolor: activeTab === "vpn" ? tokens.accent : tokens.hover,
              color: activeTab === "vpn" ? "#ffffff" : tokens.accent,
            },
          }}
        >
          内置代理
          {builtinActive && (
            <Box
              component="span"
              sx={{
                width: 7,
                height: 7,
                borderRadius: "50%",
                bgcolor: activeTab === "vpn" ? "#6ee7b7" : tokens.ok,
                ml: 0.75,
              }}
            />
          )}
        </Button>
        <Button
          size="small"
          variant={activeTab === "connectivity" ? "contained" : "text"}
          startIcon={<GlobeIcon sx={{ fontSize: 15 }} />}
          onClick={() => setActiveTab("connectivity")}
          sx={{
            py: 0.9,
            borderRadius: "12px",
            bgcolor: activeTab === "connectivity" ? tokens.accent : "transparent",
            color: activeTab === "connectivity" ? "#ffffff" : "text.secondary",
            fontWeight: 700,
            "&:hover": {
              bgcolor: activeTab === "connectivity" ? tokens.accent : tokens.hover,
              color: activeTab === "connectivity" ? "#ffffff" : tokens.accent,
            },
          }}
        >
          站点测通 ({targets.length})
        </Button>
      </Paper>

      {activeTab === "vpn" && <VpnPanel onGoConnectivity={() => setActiveTab("connectivity")} />}

      {activeTab === "connectivity" && (
        <>
          {/* Smart Routing Live Banner inside Site Connectivity Tab */}
          {vpnQ.data?.running && vpnQ.data?.routing_mode === "smart" && (
            <Paper
              sx={{
                px: 1.75,
                py: 1.1,
                borderRadius: "16px",
                bgcolor: "rgba(5, 150, 105, 0.08)",
                border: `1px solid rgba(5, 150, 105, 0.25)`,
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 0.75,
              }}
            >
              <Chip
                size="small"
                label="智能分流生效中"
                sx={{
                  height: 22,
                  fontSize: "0.68rem",
                  fontWeight: 700,
                  bgcolor: tokens.ok,
                  color: "#ffffff",
                }}
              />
              <Typography variant="caption" color="text.secondary" sx={{ fontSize: "0.73rem" }}>
                日区(DMM/片商)：<strong>{vpnQ.data.jp_selected_node || "默认"}</strong> · 主通道(JavDB)：
                <strong>{vpnQ.data.selected_node || "默认"}</strong>
              </Typography>
            </Paper>
          )}

          {/* Quick Probe Actions */}
          <Paper sx={{ p: 2, borderRadius: "20px", display: "flex", flexDirection: "column", gap: 1.25 }}>
            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1, alignItems: "center" }}>
              <Button
                variant="contained"
                size="small"
                startIcon={<PlayIcon sx={{ fontSize: 12 }} />}
                disabled={checkMut.isPending || coreSiteNames.length === 0}
                onClick={() => handleBatchCheck(coreSiteNames, "核心站点")}
                sx={{ borderRadius: 999, px: 2 }}
              >
                检测核心 ({coreSiteNames.length})
              </Button>
              <Button
                variant="outlined"
                size="small"
                disabled={checkMut.isPending || targets.length === 0}
                onClick={() => handleBatchCheck(undefined, "全部站点")}
                sx={{ borderRadius: 999 }}
              >
                {checkMut.isPending ? "检测中..." : `全量 (${targets.length})`}
              </Button>
              <Button
                variant="text"
                size="small"
                startIcon={<RefreshIcon sx={{ fontSize: 13 }} />}
                onClick={() => {
                  targetsQ.refetch();
                  vpnQ.refetch();
                }}
                sx={{ ml: "auto" }}
              >
                刷新
              </Button>
            </Box>

            <Box sx={{ display: "flex", gap: 1 }}>
              <TextField
                size="small"
                fullWidth
                placeholder="自定义网址测通，如 https://javdb.com"
                value={customUrlInput}
                onChange={(e) => setCustomUrlInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleCheckCustomUrl();
                }}
                slotProps={{ input: { className: "mono" } }}
              />
              <Button
                variant="outlined"
                size="small"
                disabled={!customUrlInput.trim() || testingSites.has("__custom__")}
                onClick={handleCheckCustomUrl}
                sx={{ flexShrink: 0, px: 2 }}
              >
                测试
              </Button>
            </Box>

            {customResult && (
              <Typography
                variant="caption"
                className="mono"
                sx={{ color: customResult.ok ? tokens.ok : tokens.err, fontWeight: 600 }}
              >
                {customResult.ok ? "● " : "× "}
                {customResult.latency_ms != null ? `${customResult.latency_ms}ms · ` : ""}
                {customResult.message}
              </Typography>
            )}
          </Paper>

          {/* Clean Wrapping Category Chips (Zero Scrollbar!) */}
          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75 }}>
            {(
              [
                { id: "all", label: "全部", count: targets.length },
                { id: "core", label: "核心", count: targets.filter((t) => t.category === "core").length },
                { id: "general", label: "综合", count: targets.filter((t) => t.category === "general").length },
                { id: "uncensored", label: "无码/FC2", count: targets.filter((t) => t.category === "uncensored").length },
                { id: "studio", label: "片商", count: targets.filter((t) => t.category === "studio").length },
                { id: "failed", label: "异常", count: stats.failed },
              ] as const
            ).map((tab) => {
              const active = category === tab.id;
              return (
                <Chip
                  key={tab.id}
                  label={`${tab.label} ${tab.count}`}
                  onClick={() => setCategory(tab.id)}
                  sx={{
                    height: 28,
                    fontSize: "0.74rem",
                    fontWeight: active ? 700 : 500,
                    bgcolor: active ? tokens.accent : tokens.surface,
                    color: active ? "#ffffff" : "text.secondary",
                    border: `1px solid ${active ? tokens.accent : tokens.border}`,
                    "&:hover": { bgcolor: active ? tokens.accent : tokens.hover },
                  }}
                />
              );
            })}
          </Box>

          <TextField
            size="small"
            fullWidth
            placeholder="搜索站点名称或网址..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            slotProps={{
              input: {
                sx: { bgcolor: tokens.surface },
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchIcon sx={{ fontSize: 15, color: "text.disabled" }} />
                  </InputAdornment>
                ),
              },
            }}
          />

          {/* Unified Clean Site Cards */}
          {targetsQ.isLoading ? (
            <Paper sx={{ p: 5, display: "flex", justifyContent: "center" }}>
              <CircularProgress size={22} />
            </Paper>
          ) : (
            <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
              {filteredTargets.map((target) => {
                const res = resultsMap[target.name];
                const isBusy = testingSites.has(target.name);
                return (
                  <Paper
                    key={target.name}
                    sx={{
                      p: 1.5,
                      borderRadius: "16px",
                      display: "flex",
                      flexDirection: "column",
                      gap: 0.65,
                    }}
                  >
                    <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
                        <Typography variant="body2" className="mono" sx={{ fontWeight: 700 }}>
                          {target.name}
                        </Typography>
                        {target.note && (
                          <Typography variant="caption" color="text.disabled" noWrap>
                            · {target.note}
                          </Typography>
                        )}
                      </Box>
                      <Button
                        size="small"
                        variant="outlined"
                        disabled={isBusy}
                        onClick={() => handleBatchCheck([target.name], target.name)}
                        sx={{ borderRadius: 999, px: 1.5, py: 0.25, minWidth: "auto" }}
                      >
                        {isBusy ? "..." : "测通"}
                      </Button>
                    </Box>
                    <Typography variant="caption" className="mono" color="text.disabled" noWrap>
                      {target.url}
                    </Typography>
                    <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                      {renderResultStatus(target.name)}
                      <Typography variant="caption" className="mono tabular-nums" sx={{ fontWeight: 700, color: "text.secondary" }}>
                        {res?.latency_ms != null ? `${res.latency_ms}ms` : "—"}
                      </Typography>
                    </Box>
                  </Paper>
                );
              })}
            </Box>
          )}

          {/* Probe Log Card */}
          {netLogs.length > 0 && (
            <Paper sx={{ overflow: "hidden", borderRadius: "18px" }}>
              <Box
                sx={{
                  px: 2,
                  py: 1.25,
                  borderBottom: `1px solid ${tokens.border}`,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                  探测日志 ({netLogs.length})
                </Typography>
                <Button size="small" variant="text" startIcon={<TrashIcon sx={{ fontSize: 13 }} />} onClick={clearNetLogs}>
                  清空
                </Button>
              </Box>
              <Box
                className="mono"
                sx={{
                  p: 1.5,
                  bgcolor: tokens.consoleBg,
                  fontSize: "0.74rem",
                  maxHeight: 200,
                  overflowY: "auto",
                  display: "flex",
                  flexDirection: "column",
                  gap: 0.5,
                }}
              >
                {netLogs.map((entry) => (
                  <Box key={entry.id} sx={{ wordBreak: "break-word" }}>
                    <Box component="span" sx={{ color: tokens.textMuted, mr: 1 }}>
                      {entry.timestamp}
                    </Box>
                    {entry.text}
                  </Box>
                ))}
              </Box>
            </Paper>
          )}
        </>
      )}
    </Box>
  );
}
