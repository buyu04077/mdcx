import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Collapse,
  FormControlLabel,
  IconButton,
  InputAdornment,
  LinearProgress,
  Paper,
  Switch,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import {
  apiClearVpnSubscription,
  apiGetVpnStatus,
  apiImportVpnSubscription,
  apiRefreshVpnSubscription,
  apiSelectFastestVpnNode,
  apiSelectVpnNode,
  apiSetVpnRoutingMode,
  apiSmartPairVpnNodes,
  apiTestVpnDelay,
  apiToggleVpn,
  getVpnErrorMessage,
  type VpnChannelGroup,
  type VpnNodeItem,
} from "@/api/vpnApi";
import {
  CheckIcon,
  GlobeIcon,
  LinkIcon,
  SearchIcon,
  SparklesIcon,
  TrashIcon,
  ZapIcon,
} from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";

interface VpnPanelProps {
  onGoConnectivity?: () => void;
}

const REGION_ORDER = ["ALL", "JP", "HK", "TW", "SG", "US", "KR", "UK", "DE", "OTHER"] as const;
const REGION_LABELS: Record<string, string> = {
  ALL: "全部",
  JP: "JP 日本",
  HK: "HK 香港",
  TW: "TW 台湾",
  SG: "SG 新加坡",
  US: "US 美国",
  KR: "KR 韩国",
  UK: "UK 英国",
  DE: "DE 德国",
  OTHER: "其他",
};

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx >= 3 ? 2 : 1)} ${units[idx]}`;
}

function formatExpire(ts: number | null): string {
  if (!ts) return "长期 / 未知";
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return "未知";
  return d.toLocaleDateString("zh-CN");
}

export function VpnPanel({ onGoConnectivity }: VpnPanelProps) {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const { showSuccess, showError, showInfo } = useToast();
  const queryClient = useQueryClient();

  const vpnQ = useQuery({
    queryKey: ["vpnStatus"],
    queryFn: apiGetVpnStatus,
    retry: false,
    refetchInterval: 15000,
  });

  const [sourceInput, setSourceInput] = useState("");
  const [showImportBox, setShowImportBox] = useState(false);
  const [autoSelectFastest, setAutoSelectFastest] = useState(true);
  const [regionFilter, setRegionFilter] = useState<string>("ALL");
  const [search, setSearch] = useState("");
  const [hideInfoNodes, setHideInfoNodes] = useState(true);
  const [testingNode, setTestingNode] = useState<string | null>(null);
  const [localDelays, setLocalDelays] = useState<Record<string, number | null>>({});
  const [editingGroup, setEditingGroup] = useState<VpnChannelGroup>("PROXY");

  const syncStatus = (next: Awaited<ReturnType<typeof apiGetVpnStatus>>) => {
    queryClient.setQueryData(["vpnStatus"], next);
    queryClient.invalidateQueries({ queryKey: ["vpnStatus"] });
  };

  const importMut = useMutation({
    mutationFn: apiImportVpnSubscription,
    onSuccess: (data) => {
      syncStatus(data);
      setLocalDelays({});
      setShowImportBox(false);
      setSourceInput("");
      showSuccess(
        data.running
          ? `导入成功（${data.node_count} 节点），已生效：${data.selected_node}`
          : `已解析 ${data.node_count} 个节点`,
      );
    },
    onError: (err) => showError(`导入失败：${getVpnErrorMessage(err)}`),
  });

  const refreshMut = useMutation({
    mutationFn: apiRefreshVpnSubscription,
    onSuccess: (data) => {
      syncStatus(data);
      setLocalDelays({});
      showSuccess(`订阅已更新，共 ${data.node_count} 个节点`);
    },
    onError: (err) => showError(`更新订阅失败：${getVpnErrorMessage(err)}`),
  });

  const toggleMut = useMutation({
    mutationFn: apiToggleVpn,
    onSuccess: (data) => {
      syncStatus(data);
      showSuccess(data.enabled ? `内置代理已开启（${data.selected_node || "默认"}）` : "内置代理已关闭");
    },
    onError: (err) => {
      showError(`切换开关失败：${getVpnErrorMessage(err)}`);
      queryClient.invalidateQueries({ queryKey: ["vpnStatus"] });
    },
  });

  const routingMut = useMutation({
    mutationFn: (mode: "global" | "smart") => apiSetVpnRoutingMode(mode, true),
    onSuccess: (data) => {
      syncStatus(data);
      if (data.routing_mode === "smart") {
        showSuccess(`已开启智能刮削分流：日区(DMM) → ${data.jp_selected_node || "默认"} · 主通道(JavDB) → ${data.selected_node || "默认"}`);
      } else {
        setEditingGroup("PROXY");
        showSuccess(`已切回单节点全局转发：${data.selected_node || "默认"}`);
      }
    },
    onError: (err) => {
      showError(`切换分流模式失败：${getVpnErrorMessage(err)}`);
      queryClient.invalidateQueries({ queryKey: ["vpnStatus"] });
    },
  });

  const selectMut = useMutation({
    mutationFn: ({ node, group }: { node: string; group: VpnChannelGroup }) => apiSelectVpnNode(node, group),
    onSuccess: (data, vars) => {
      syncStatus(data);
      if (vars.group === "JP_PROXY") {
        showSuccess(`已切换日区(DMM/片商)节点：${data.jp_selected_node}`);
      } else {
        showSuccess(`已切换${data.routing_mode === "smart" ? "主通道(JavDB/通用)" : ""}节点：${data.selected_node}`);
      }
    },
    onError: (err) => {
      showError(`切换节点失败：${getVpnErrorMessage(err)}`);
      queryClient.invalidateQueries({ queryKey: ["vpnStatus"] });
    },
  });

  const testAllMut = useMutation({
    mutationFn: () => apiTestVpnDelay({}),
    onSuccess: (res) => {
      setLocalDelays((prev) => ({ ...prev, ...res.delays }));
      const okCount = Object.values(res.delays).filter((v) => typeof v === "number" && v > 0).length;
      showSuccess(`测速完成：${okCount} / ${res.tested} 个节点可用`);
      queryClient.invalidateQueries({ queryKey: ["vpnStatus"] });
    },
    onError: (err) => showError(`测速失败：${getVpnErrorMessage(err)}`),
  });

  const fastestMut = useMutation({
    mutationFn: ({ region, group }: { region?: string; group?: VpnChannelGroup }) =>
      apiSelectFastestVpnNode({ region, group }),
    onSuccess: (data) => {
      syncStatus(data);
      showSuccess(
        data.best_node
          ? `已切换至最快节点：${data.best_node}${data.best_delay_ms ? ` (${data.best_delay_ms}ms)` : ""}`
          : `已切换至：${data.selected_node}`,
      );
    },
    onError: (err) => showError(`自动选节点失败：${getVpnErrorMessage(err)}`),
  });

  const smartPairMut = useMutation({
    mutationFn: () => apiSmartPairVpnNodes(),
    onSuccess: (data) => {
      syncStatus(data);
      showSuccess(
        `双通道配对完成：主通道 ${data.best_node || data.selected_node}${data.best_delay_ms ? ` (${data.best_delay_ms}ms)` : ""} · 日区 ${data.best_jp_node || data.jp_selected_node}${data.best_jp_delay_ms ? ` (${data.best_jp_delay_ms}ms)` : ""}`,
      );
    },
    onError: (err) => showError(`智能双通道配对失败：${getVpnErrorMessage(err)}`),
  });

  const clearMut = useMutation({
    mutationFn: apiClearVpnSubscription,
    onSuccess: (data) => {
      syncStatus(data);
      setLocalDelays({});
      setEditingGroup("PROXY");
      setShowImportBox(true);
      showSuccess("已清空内置代理订阅");
    },
    onError: (err) => showError(`清空失败：${getVpnErrorMessage(err)}`),
  });

  const status = vpnQ.data;
  const hasNodes = Boolean(status && status.node_count > 0);
  const isSmart = status?.routing_mode === "smart";
  const activeChannel: VpnChannelGroup = isSmart ? editingGroup : "PROXY";
  const importVisible = showImportBox || !hasNodes;

  const nodesWithDelay: VpnNodeItem[] = useMemo(() => {
    const raw = status?.nodes ?? [];
    return raw.map((n) => ({
      ...n,
      delay_ms: n.name in localDelays ? localDelays[n.name] : n.delay_ms,
    }));
  }, [status?.nodes, localDelays]);

  const nodeDelayByName = useMemo(() => {
    const map: Record<string, number | null> = {};
    for (const n of nodesWithDelay) {
      map[n.name] = n.delay_ms;
    }
    return map;
  }, [nodesWithDelay]);

  const regionCounts = useMemo(() => {
    const map: Record<string, number> = { ALL: 0 };
    for (const n of nodesWithDelay) {
      if (hideInfoNodes && n.is_info) continue;
      map.ALL = (map.ALL || 0) + 1;
      map[n.region] = (map[n.region] || 0) + 1;
    }
    return map;
  }, [nodesWithDelay, hideInfoNodes]);

  const filteredNodes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return nodesWithDelay.filter((n) => {
      if (hideInfoNodes && n.is_info) return false;
      if (regionFilter !== "ALL" && n.region !== regionFilter) return false;
      if (!q) return true;
      return (
        n.name.toLowerCase().includes(q) ||
        n.protocol.toLowerCase().includes(q) ||
        n.region_label.toLowerCase().includes(q)
      );
    });
  }, [nodesWithDelay, hideInfoNodes, regionFilter, search]);

  const handleImport = () => {
    const text = sourceInput.trim();
    if (!text) {
      showError("请先粘贴机场一键导入链接或节点文本");
      return;
    }
    showInfo("正在拉取并解析订阅，请稍候...");
    importMut.mutate({
      source: text,
      auto_enable: true,
      auto_select_fastest: autoSelectFastest,
    });
  };

  const handleSingleTest = async (e: React.MouseEvent, nodeName: string) => {
    e.stopPropagation();
    if (!status?.running) {
      showError("请先开启内置代理后再测速");
      return;
    }
    setTestingNode(nodeName);
    try {
      const res = await apiTestVpnDelay({ node: nodeName });
      const ms = res.delays[nodeName] ?? null;
      setLocalDelays((prev) => ({ ...prev, [nodeName]: ms }));
      if (ms && ms > 0) {
        showSuccess(`${nodeName}：${ms} ms`);
      } else {
        showError(`${nodeName}：测速超时或不可用`);
      }
    } catch (err) {
      showError(`测速失败：${getVpnErrorMessage(err)}`);
    } finally {
      setTestingNode(null);
    }
  };

  const getDelayColor = (ms: number | null | undefined) => {
    if (ms === null || ms === undefined) return "text.disabled";
    if (ms <= 0) return tokens.err;
    if (ms < 180) return tokens.ok;
    if (ms < 450) return tokens.warn;
    return tokens.err;
  };

  const usedBytes = (status?.userinfo?.upload ?? 0) + (status?.userinfo?.download ?? 0);
  const totalBytes = status?.userinfo?.total ?? 0;
  const usagePct = totalBytes > 0 ? Math.min(100, Math.round((usedBytes / totalBytes) * 100)) : 0;

  if (vpnQ.isLoading) {
    return (
      <Paper sx={{ p: 5, display: "flex", justifyContent: "center", borderRadius: "20px" }}>
        <CircularProgress size={24} />
      </Paper>
    );
  }

  const mainNodeName = status?.selected_node || "未选择";
  const jpNodeName = status?.jp_selected_node || "未选择";
  const mainNodeDelay = status?.selected_node ? nodeDelayByName[status.selected_node] : null;
  const jpNodeDelay = status?.jp_selected_node ? nodeDelayByName[status.jp_selected_node] : null;

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1.75 }}>
      {/* 1. Scheme A: Clean White Hero VPN Card */}
      <Paper sx={{ p: 2.25, borderRadius: "22px", display: "flex", flexDirection: "column", gap: 1.5 }}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1.5 }}>
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 800, fontSize: "1rem" }}>
              内置私有 VPN
            </Typography>
            <Typography variant="caption" sx={{ color: tokens.ok, fontWeight: 600, display: "block", mt: 0.25 }}>
              仅本应用内部转发 · 局域网 Emby / WebDAV 自动直连
            </Typography>
          </Box>

          <Button
            size="small"
            variant="contained"
            disabled={toggleMut.isPending || !hasNodes}
            onClick={() => toggleMut.mutate(!status?.enabled)}
            sx={{
              borderRadius: 999,
              px: 2,
              py: 0.65,
              flexShrink: 0,
              fontWeight: 700,
              bgcolor: status?.enabled ? tokens.ok : tokens.surfaceSubtle,
              color: status?.enabled ? "#ffffff" : "text.secondary",
              "&:hover": {
                bgcolor: status?.enabled ? tokens.ok : tokens.borderStrong,
                color: status?.enabled ? "#ffffff" : "text.primary",
                opacity: 0.92,
              },
            }}
          >
            {toggleMut.isPending ? "切换中..." : status?.enabled ? "已开启" : "已关闭"}
          </Button>
        </Box>

        {/* Subscription Bar when already imported */}
        {hasNodes && status && (
          <>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
              <Box
                sx={{
                  flex: 1,
                  minWidth: 0,
                  px: 1.5,
                  py: 0.95,
                  borderRadius: "12px",
                  bgcolor: tokens.surfaceSubtle,
                  border: `1px solid ${tokens.border}`,
                }}
              >
                <Typography variant="caption" className="mono" noWrap sx={{ display: "block", color: "text.secondary" }}>
                  {status.subscription_url || `${status.subscription_name} (${status.node_count} 节点)`}
                </Typography>
              </Box>
              {status.subscription_url && (
                <Button
                  size="small"
                  variant="contained"
                  disabled={refreshMut.isPending}
                  onClick={() => refreshMut.mutate()}
                  sx={{ px: 1.75, py: 0.85, borderRadius: "12px", flexShrink: 0 }}
                >
                  {refreshMut.isPending ? "..." : "更新"}
                </Button>
              )}
              <Tooltip title="更换订阅链接">
                <IconButton
                  size="small"
                  onClick={() => {
                    setSourceInput(status.subscription_url || "");
                    setShowImportBox((v) => !v);
                  }}
                  sx={{ bgcolor: tokens.surfaceSubtle }}
                >
                  <LinkIcon sx={{ fontSize: 16 }} />
                </IconButton>
              </Tooltip>
              <Tooltip title="清空订阅">
                <IconButton
                  size="small"
                  color="error"
                  disabled={clearMut.isPending}
                  onClick={() => clearMut.mutate()}
                  sx={{ bgcolor: tokens.surfaceSubtle }}
                >
                  <TrashIcon sx={{ fontSize: 15 }} />
                </IconButton>
              </Tooltip>
            </Box>

            {status.userinfo && totalBytes > 0 && (
              <Box sx={{ display: "flex", flexDirection: "column", gap: 0.6 }}>
                <Box sx={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 1 }}>
                  <Typography variant="caption" className="mono" color="text.secondary">
                    已用 {formatBytes(usedBytes)} / {formatBytes(totalBytes)} ({usagePct}%)
                  </Typography>
                  <Typography variant="caption" className="mono" color="text.secondary">
                    {formatExpire(status.userinfo.expire)} 到期
                  </Typography>
                </Box>
                <LinearProgress
                  variant="determinate"
                  value={usagePct}
                  sx={{
                    height: 6,
                    borderRadius: 99,
                    bgcolor: tokens.surfaceSubtle,
                  }}
                />
              </Box>
            )}
          </>
        )}

        {/* Inline Collapsible Import Form */}
        <Collapse in={importVisible} unmountOnExit={false}>
          <Box
            sx={{
              pt: hasNodes ? 1.25 : 0,
              mt: hasNodes ? 0.5 : 0,
              borderTop: hasNodes ? `1px solid ${tokens.border}` : "none",
              display: "flex",
              flexDirection: "column",
              gap: 1.25,
            }}
          >
            <TextField
              fullWidth
              size="small"
              multiline
              minRows={2}
              maxRows={4}
              placeholder="粘贴机场一键导入链接（支持 Clash / Mihomo / V2Ray Base64 或单条节点链接）"
              value={sourceInput}
              onChange={(e) => setSourceInput(e.target.value)}
              slotProps={{ input: { className: "mono" } }}
            />
            <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
              <FormControlLabel
                control={
                  <Switch
                    size="small"
                    checked={autoSelectFastest}
                    onChange={(_, checked) => setAutoSelectFastest(checked)}
                  />
                }
                label={<Typography variant="caption">导入后自动选最快节点</Typography>}
              />
              <Box sx={{ display: "flex", gap: 1, width: { xs: "100%", sm: "auto" } }}>
                {hasNodes && (
                  <Button size="small" variant="outlined" onClick={() => setShowImportBox(false)} sx={{ flex: 1 }}>
                    取消
                  </Button>
                )}
                <Button
                  variant="contained"
                  size="small"
                  startIcon={
                    importMut.isPending ? (
                      <CircularProgress size={14} color="inherit" />
                    ) : (
                      <LinkIcon sx={{ fontSize: 14 }} />
                    )
                  }
                  disabled={importMut.isPending || !sourceInput.trim()}
                  onClick={handleImport}
                  sx={{ flex: 1, px: 2.25, py: 0.9, borderRadius: "12px" }}
                >
                  {importMut.isPending ? "导入中..." : "一键导入并启用"}
                </Button>
              </Box>
            </Box>
          </Box>
        </Collapse>

        {status && !status.core_installed && (
          <Alert severity="info" sx={{ py: 0.35, borderRadius: "12px" }}>
            <Typography variant="caption">
              本地开发未检测到 <code>mihomo</code> 内核（飞牛 `.fpk` / Docker 正式镜像已内置，上机后即开即用）。
            </Typography>
          </Alert>
        )}

        {status?.last_error && (
          <Alert severity="error" sx={{ py: 0.35, borderRadius: "12px" }}>
            <Typography variant="caption">{status.last_error}</Typography>
          </Alert>
        )}
      </Paper>

      {/* 2. Scheme A: Smart Scraping Split-Routing Card (DMM/Studios -> JP_PROXY, JavDB/GitHub -> PROXY) */}
      {hasNodes && status && (
        <Paper sx={{ p: 2, borderRadius: "20px", display: "flex", flexDirection: "column", gap: 1.35 }}>
          <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.85, minWidth: 0 }}>
              <Box
                sx={{
                  width: 30,
                  height: 30,
                  borderRadius: "10px",
                  bgcolor: isSmart ? tokens.active : tokens.surfaceSubtle,
                  color: isSmart ? tokens.accent : "text.secondary",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                <SparklesIcon sx={{ fontSize: 16 }} />
              </Box>
              <Box sx={{ minWidth: 0 }}>
                <Typography variant="subtitle2" sx={{ fontWeight: 700, lineHeight: 1.2 }}>
                  智能刮削分流
                </Typography>
                <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 0.15 }}>
                  {isSmart
                    ? `DMM / MGStage / ${status.jp_domain_count || 37} 个日区站走日区 · JavDB / GitHub 走主通道`
                    : "开启后 DMM/片商自动走日本节点，JavDB 走非日节点，无需手动来回切换"}
                </Typography>
              </Box>
            </Box>

            <Switch
              checked={isSmart}
              disabled={routingMut.isPending}
              onChange={(_, checked) => routingMut.mutate(checked ? "smart" : "global")}
            />
          </Box>

          {isSmart && (
            <>
              {/* Dual-Channel Bento Slots */}
              <Box sx={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 1 }}>
                {/* Main Channel Slot: PROXY */}
                <Box
                  onClick={() => {
                    setEditingGroup("PROXY");
                    if (regionFilter === "JP") setRegionFilter("ALL");
                  }}
                  sx={{
                    p: 1.35,
                    borderRadius: "14px",
                    cursor: "pointer",
                    border: editingGroup === "PROXY" ? `2px solid ${tokens.accent}` : `1px solid ${tokens.border}`,
                    bgcolor: editingGroup === "PROXY" ? tokens.active : tokens.surfaceSubtle,
                    display: "flex",
                    flexDirection: "column",
                    gap: 0.45,
                    minWidth: 0,
                  }}
                >
                  <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 0.5 }}>
                    <Typography variant="caption" sx={{ fontWeight: 700, color: tokens.accent, fontSize: "0.7rem" }}>
                      主通道 · JavDB
                    </Typography>
                    {editingGroup === "PROXY" && (
                      <Chip
                        size="small"
                        label="选点中"
                        sx={{
                          height: 18,
                          fontSize: "0.62rem",
                          fontWeight: 700,
                          bgcolor: tokens.accent,
                          color: "#ffffff",
                          "& .MuiChip-label": { px: 0.65 },
                        }}
                      />
                    )}
                  </Box>
                  <Typography variant="body2" noWrap sx={{ fontWeight: 700, fontSize: "0.8rem" }}>
                    {mainNodeName}
                  </Typography>
                  <Typography
                    variant="caption"
                    className="mono tabular-nums"
                    sx={{ fontSize: "0.7rem", fontWeight: 600, color: getDelayColor(mainNodeDelay) }}
                  >
                    {mainNodeDelay && mainNodeDelay > 0 ? `${mainNodeDelay}ms` : "点此切换主节点"}
                  </Typography>
                </Box>

                {/* Japan Channel Slot: JP_PROXY */}
                <Box
                  onClick={() => {
                    setEditingGroup("JP_PROXY");
                    if ((regionCounts.JP ?? 0) > 0) setRegionFilter("JP");
                  }}
                  sx={{
                    p: 1.35,
                    borderRadius: "14px",
                    cursor: "pointer",
                    border: editingGroup === "JP_PROXY" ? `2px solid ${tokens.ok}` : `1px solid ${tokens.border}`,
                    bgcolor:
                      editingGroup === "JP_PROXY" ? "rgba(5, 150, 105, 0.1)" : tokens.surfaceSubtle,
                    display: "flex",
                    flexDirection: "column",
                    gap: 0.45,
                    minWidth: 0,
                  }}
                >
                  <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 0.5 }}>
                    <Typography variant="caption" sx={{ fontWeight: 700, color: tokens.ok, fontSize: "0.7rem" }}>
                      日区 · DMM/片商
                    </Typography>
                    {editingGroup === "JP_PROXY" && (
                      <Chip
                        size="small"
                        label="选点中"
                        sx={{
                          height: 18,
                          fontSize: "0.62rem",
                          fontWeight: 700,
                          bgcolor: tokens.ok,
                          color: "#ffffff",
                          "& .MuiChip-label": { px: 0.65 },
                        }}
                      />
                    )}
                  </Box>
                  <Typography variant="body2" noWrap sx={{ fontWeight: 700, fontSize: "0.8rem" }}>
                    {jpNodeName}
                  </Typography>
                  <Typography
                    variant="caption"
                    className="mono tabular-nums"
                    sx={{ fontSize: "0.7rem", fontWeight: 600, color: getDelayColor(jpNodeDelay) }}
                  >
                    {jpNodeDelay && jpNodeDelay > 0 ? `${jpNodeDelay}ms` : "点此切换日区节点"}
                  </Typography>
                </Box>
              </Box>

              {/* One-Tap Smart Dual-Channel Auto-Pair */}
              <Button
                fullWidth
                size="small"
                variant="contained"
                disabled={!status.running || smartPairMut.isPending}
                startIcon={
                  smartPairMut.isPending ? (
                    <CircularProgress size={13} color="inherit" />
                  ) : (
                    <ZapIcon sx={{ fontSize: 14 }} />
                  )
                }
                onClick={() => smartPairMut.mutate()}
                sx={{ borderRadius: "12px", py: 0.85, fontWeight: 700 }}
              >
                {smartPairMut.isPending
                  ? "正在全量测速并配对双通道..."
                  : "一键双通道测速配对（最快非日 + 最快日本）"}
              </Button>
            </>
          )}
        </Paper>
      )}

      {/* 3. Scheme A: Clean Wrapping Filter Pills + Quick Speed Test (ZERO HORIZONTAL SCROLLBAR!) */}
      {hasNodes && (
        <>
          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.85, alignItems: "center" }}>
            {REGION_ORDER.filter((code) => code === "ALL" || (regionCounts[code] ?? 0) > 0).map((code) => {
              const active = regionFilter === code;
              return (
                <Chip
                  key={code}
                  label={`${REGION_LABELS[code]} (${regionCounts[code] ?? 0})`}
                  onClick={() => setRegionFilter(code)}
                  sx={{
                    height: 30,
                    px: 0.5,
                    fontSize: "0.75rem",
                    fontWeight: active ? 700 : 500,
                    bgcolor: active ? tokens.accent : tokens.surface,
                    color: active ? "#ffffff" : "text.secondary",
                    border: `1px solid ${active ? tokens.accent : tokens.border}`,
                    boxShadow: active ? "0 4px 12px rgba(37, 99, 235, 0.22)" : "none",
                    "&:hover": {
                      bgcolor: active ? tokens.accent : tokens.hover,
                    },
                  }}
                />
              );
            })}
          </Box>

          {/* Compact Action Strip + Search */}
          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.85, alignItems: "center" }}>
            <Button
              size="small"
              variant="contained"
              startIcon={
                testAllMut.isPending ? <CircularProgress size={13} color="inherit" /> : <ZapIcon sx={{ fontSize: 13 }} />
              }
              disabled={!status?.running || testAllMut.isPending}
              onClick={() => testAllMut.mutate()}
              sx={{ borderRadius: 999, px: 1.75 }}
            >
              {testAllMut.isPending ? "测速中..." : "全部测速"}
            </Button>
            <Button
              size="small"
              variant="outlined"
              disabled={!status?.running || fastestMut.isPending}
              onClick={() => fastestMut.mutate({ group: activeChannel })}
              sx={{ borderRadius: 999, bgcolor: tokens.surface }}
            >
              自动最快
            </Button>
            {(regionCounts.JP ?? 0) > 0 && (
              <Button
                size="small"
                variant="outlined"
                disabled={!status?.running || fastestMut.isPending}
                onClick={() => fastestMut.mutate({ region: "JP", group: isSmart ? "JP_PROXY" : "PROXY" })}
                sx={{ borderRadius: 999, bgcolor: tokens.surface }}
              >
                最快日本
              </Button>
            )}
            <Button
              size="small"
              variant="outlined"
              disabled={!status?.running || fastestMut.isPending}
              onClick={() => fastestMut.mutate({ region: "NON_JP", group: "PROXY" })}
              sx={{ borderRadius: 999, bgcolor: tokens.surface }}
            >
              最快非日本
            </Button>
            {onGoConnectivity && (
              <Button
                size="small"
                variant="text"
                startIcon={<GlobeIcon sx={{ fontSize: 13 }} />}
                onClick={onGoConnectivity}
                sx={{ ml: "auto", color: tokens.accent }}
              >
                测 66 站 ›
              </Button>
            )}
          </Box>

          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <TextField
              size="small"
              fullWidth
              placeholder="搜索节点名称或协议..."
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
            <FormControlLabel
              sx={{ mr: 0, flexShrink: 0 }}
              control={<Switch size="small" checked={hideInfoNodes} onChange={(_, v) => setHideInfoNodes(v)} />}
              label={<Typography variant="caption">过滤提示</Typography>}
            />
          </Box>

          {isSmart && (
            <Typography
              variant="caption"
              sx={{
                px: 1.25,
                py: 0.65,
                borderRadius: "10px",
                bgcolor: editingGroup === "JP_PROXY" ? "rgba(5, 150, 105, 0.1)" : tokens.active,
                color: editingGroup === "JP_PROXY" ? tokens.ok : tokens.accent,
                fontWeight: 600,
              }}
            >
              {editingGroup === "JP_PROXY"
                ? "当前点选下方节点 → 设为「日区通道 (DMM / MGStage / 片商)」"
                : "当前点选下方节点 → 设为「主通道 (JavDB / JavBus / GitHub)」"}
            </Typography>
          )}

          {/* Scheme A: Crisp White Rounded Node Cards */}
          {filteredNodes.length === 0 ? (
            <Paper sx={{ p: 4, textAlign: "center", borderRadius: "20px" }}>
              <Typography variant="caption" color="text.disabled">
                没有匹配的节点
              </Typography>
            </Paper>
          ) : (
            <Box sx={{ display: "flex", flexDirection: "column", gap: 1.15 }}>
              {filteredNodes.map((node) => {
                const isMainSelected = node.selected || node.name === status?.selected_node;
                const isJpSelected = isSmart && (Boolean(node.selected_jp) || node.name === status?.jp_selected_node);
                const isActiveTarget = activeChannel === "JP_PROXY" ? isJpSelected : isMainSelected;
                const highlightColor = activeChannel === "JP_PROXY" ? tokens.ok : tokens.accent;
                const isBusy = testingNode === node.name;
                return (
                  <Paper
                    key={node.name}
                    onClick={() => {
                      if (!selectMut.isPending) selectMut.mutate({ node: node.name, group: activeChannel });
                    }}
                    sx={{
                      p: 1.65,
                      borderRadius: "18px",
                      cursor: "pointer",
                      border: isActiveTarget ? `2px solid ${highlightColor}` : `1px solid ${tokens.border}`,
                      bgcolor: isActiveTarget
                        ? activeChannel === "JP_PROXY"
                          ? "rgba(5, 150, 105, 0.08)"
                          : tokens.active
                        : tokens.surface,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 1.5,
                      transition: "border-color 0.15s ease, background-color 0.15s ease",
                    }}
                  >
                    <Box sx={{ minWidth: 0, flex: 1 }}>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
                        {isActiveTarget && (
                          <CheckIcon sx={{ fontSize: 15, color: highlightColor, flexShrink: 0 }} />
                        )}
                        <Typography variant="body2" noWrap sx={{ fontWeight: 700, fontSize: "0.86rem" }}>
                          {node.name}
                        </Typography>
                      </Box>
                      <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 0.65, mt: 0.35 }}>
                        <Typography variant="caption" color="text.disabled">
                          <Box component="span" className="mono" sx={{ fontWeight: 600 }}>
                            {node.protocol.toUpperCase()}
                          </Box>
                          {" · "}
                          {node.region_label}
                        </Typography>
                        {isMainSelected && (
                          <Chip
                            size="small"
                            label={isSmart ? "主通道" : "当前使用"}
                            sx={{
                              height: 18,
                              fontSize: "0.64rem",
                              fontWeight: 700,
                              bgcolor: tokens.active,
                              color: tokens.accent,
                              "& .MuiChip-label": { px: 0.7 },
                            }}
                          />
                        )}
                        {isJpSelected && (
                          <Chip
                            size="small"
                            label="日区 DMM"
                            sx={{
                              height: 18,
                              fontSize: "0.64rem",
                              fontWeight: 700,
                              bgcolor: "rgba(5, 150, 105, 0.14)",
                              color: tokens.ok,
                              "& .MuiChip-label": { px: 0.7 },
                            }}
                          />
                        )}
                      </Box>
                    </Box>

                    <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, flexShrink: 0 }}>
                      <Typography
                        variant="caption"
                        className="mono tabular-nums"
                        sx={{ fontWeight: 800, fontSize: "0.78rem", color: getDelayColor(node.delay_ms) }}
                      >
                        {isBusy
                          ? "..."
                          : node.delay_ms != null
                            ? node.delay_ms > 0
                              ? `${node.delay_ms}ms`
                              : "超时"
                            : "—"}
                      </Typography>
                      <IconButton
                        size="small"
                        disabled={!status?.running || isBusy}
                        onClick={(e) => handleSingleTest(e, node.name)}
                        sx={{ p: 0.4 }}
                      >
                        {isBusy ? <CircularProgress size={12} /> : <ZapIcon sx={{ fontSize: 14 }} />}
                      </IconButton>
                    </Box>
                  </Paper>
                );
              })}
            </Box>
          )}
        </>
      )}
    </Box>
  );
}
