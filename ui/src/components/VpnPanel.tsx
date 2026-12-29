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
  apiTestVpnDelay,
  apiToggleVpn,
  getVpnErrorMessage,
  type VpnNodeItem,
} from "@/api/vpnApi";
import {
  CheckIcon,
  GlobeIcon,
  LinkIcon,
  RefreshIcon,
  SearchIcon,
  ShieldIcon,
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
  JP: "🇯🇵 日本",
  HK: "🇭🇰 香港",
  TW: "🇹🇼 台湾",
  SG: "🇸🇬 新加坡",
  US: "🇺🇸 美国",
  KR: "🇰🇷 韩国",
  UK: "🇬🇧 英国",
  DE: "🇩🇪 德国",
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
          ? `导入成功（${data.node_count} 个节点），已生效：${data.selected_node}`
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
    onError: (err) => showError(`切换开关失败：${getVpnErrorMessage(err)}`),
  });

  const selectMut = useMutation({
    mutationFn: apiSelectVpnNode,
    onSuccess: (data) => {
      syncStatus(data);
      showSuccess(`已切换至节点：${data.selected_node}`);
    },
    onError: (err) => showError(`切换节点失败：${getVpnErrorMessage(err)}`),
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
    mutationFn: (region?: string) => apiSelectFastestVpnNode(region ? { region } : {}),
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

  const clearMut = useMutation({
    mutationFn: apiClearVpnSubscription,
    onSuccess: (data) => {
      syncStatus(data);
      setLocalDelays({});
      setShowImportBox(true);
      showSuccess("已清空内置代理订阅");
    },
    onError: (err) => showError(`清空失败：${getVpnErrorMessage(err)}`),
  });

  const status = vpnQ.data;
  const hasNodes = Boolean(status && status.node_count > 0);
  const importVisible = showImportBox || !hasNodes;

  const nodesWithDelay: VpnNodeItem[] = useMemo(() => {
    const raw = status?.nodes ?? [];
    return raw.map((n) => ({
      ...n,
      delay_ms: n.name in localDelays ? localDelays[n.name] : n.delay_ms,
    }));
  }, [status?.nodes, localDelays]);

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
      showError("请先开启内置代理开关再测速");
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

  const getDelayColor = (ms: number | null) => {
    if (ms === null || ms === undefined) return "text.disabled";
    if (ms <= 0) return tokens.err;
    if (ms < 180) return tokens.ok;
    if (ms < 450) return tokens.warn;
    return tokens.err;
  };

  const activeNodeObj = nodesWithDelay.find((n) => n.name === status?.selected_node);
  const usedBytes = (status?.userinfo?.upload ?? 0) + (status?.userinfo?.download ?? 0);
  const totalBytes = status?.userinfo?.total ?? 0;
  const usagePct = totalBytes > 0 ? Math.min(100, Math.round((usedBytes / totalBytes) * 100)) : 0;

  if (vpnQ.isLoading) {
    return (
      <Paper sx={{ p: 5, display: "flex", justifyContent: "center" }}>
        <CircularProgress size={24} />
      </Paper>
    );
  }

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {/* Top Status & Isolation Hero Card */}
      <Paper sx={{ p: { xs: 2, sm: 2.5 }, display: "flex", flexDirection: "column", gap: 1.75 }}>
        <Box
          sx={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1.5,
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, minWidth: 0, flex: "1 1 240px" }}>
            <Box
              sx={{
                width: 40,
                height: 40,
                borderRadius: 2,
                bgcolor: status?.running ? "rgba(16, 185, 129, 0.14)" : tokens.surfaceSubtle,
                border: `1px solid ${status?.running ? tokens.ok : tokens.border}`,
                color: status?.running ? tokens.ok : "text.secondary",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <ShieldIcon sx={{ fontSize: 20 }} />
            </Box>
            <Box sx={{ minWidth: 0 }}>
              <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
                  内置私有代理
                </Typography>
                <Chip
                  size="small"
                  label={
                    status?.running
                      ? "已生效 · 仅本应用可用"
                      : status?.proxy_mode === "manual"
                        ? "当前使用外部手动代理"
                        : "未开启（直连）"
                  }
                  sx={{
                    height: 20,
                    fontSize: "0.7rem",
                    fontWeight: 600,
                    bgcolor: status?.running ? "rgba(16, 185, 129, 0.14)" : tokens.surfaceSubtle,
                    color: status?.running ? tokens.ok : "text.secondary",
                    border: `1px solid ${status?.running ? "rgba(16, 185, 129, 0.35)" : tokens.border}`,
                  }}
                />
              </Box>
              <Typography variant="caption" sx={{ color: "text.secondary", display: "block", mt: 0.35 }}>
                {status?.running && status.selected_node
                  ? `当前节点：${status.selected_node}${activeNodeObj?.delay_ms ? ` · ${activeNodeObj.delay_ms}ms` : ""}`
                  : "粘贴机场一键导入链接即可直接选节点生效，无需部署第二套 Docker 代理容器"}
              </Typography>
            </Box>
          </Box>

          <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
            <FormControlLabel
              sx={{ mr: 0.5 }}
              control={
                <Switch
                  checked={Boolean(status?.enabled)}
                  disabled={toggleMut.isPending || !hasNodes}
                  onChange={(_, checked) => toggleMut.mutate(checked)}
                />
              }
              label={
                <Typography variant="body2" sx={{ fontWeight: 600, fontSize: "0.82rem" }}>
                  {toggleMut.isPending ? "切换中..." : status?.enabled ? "已开启" : "已关闭"}
                </Typography>
              }
            />
            {onGoConnectivity && (
              <Button
                size="small"
                variant="outlined"
                startIcon={<GlobeIcon sx={{ fontSize: 13 }} />}
                onClick={onGoConnectivity}
              >
                检测网站连通性
              </Button>
            )}
          </Box>
        </Box>

        {/* Privacy & LAN Isolation Badges */}
        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75 }}>
          <Chip
            size="small"
            variant="outlined"
            label={`🔒 仅容器内回环 127.0.0.1:${status?.mixed_port ?? 17890}（不对外开放端口）`}
            sx={{ height: 22, fontSize: "0.68rem", color: "text.secondary", borderColor: tokens.border }}
          />
          <Chip
            size="small"
            variant="outlined"
            label="🌐 外网全局走所选节点 · 局域网 Emby / WebDAV 自动直连"
            sx={{ height: 22, fontSize: "0.68rem", color: "text.secondary", borderColor: tokens.border }}
          />
        </Box>

        {status && !status.core_installed && (
          <Alert severity="warning" sx={{ py: 0.5 }}>
            <Typography variant="caption">
              当前为本地开发环境，未检测到 <code>mihomo</code> 内核文件（Docker / 飞牛 fnOS
              正式镜像已内置，部署后即开即用；本机开发也可将 <code>mihomo.exe</code> 放到工程 <code>bin/</code>{" "}
              目录）。你仍可先测试导入与节点解析。
            </Typography>
          </Alert>
        )}

        {status?.last_error && (
          <Alert severity="error" sx={{ py: 0.5 }}>
            <Typography variant="caption">{status.last_error}</Typography>
          </Alert>
        )}
      </Paper>

      {/* Subscription Summary Strip (when already imported) */}
      {hasNodes && status && (
        <Paper sx={{ p: { xs: 1.75, sm: 2 }, display: "flex", flexDirection: "column", gap: 1.25 }}>
          <Box
            sx={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 1.25,
            }}
          >
            <Box sx={{ minWidth: 0 }}>
              <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                  {status.subscription_name || "已导入订阅"}
                </Typography>
                <Chip
                  size="small"
                  className="mono"
                  label={`${status.node_count} 节点`}
                  variant="outlined"
                  sx={{ height: 20, fontSize: "0.68rem" }}
                />
                {status.updated_at && (
                  <Typography variant="caption" color="text.disabled" className="mono">
                    更新于 {status.updated_at.replace("T", " ")}
                  </Typography>
                )}
              </Box>
            </Box>

            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75 }}>
              {status.subscription_url && (
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<RefreshIcon sx={{ fontSize: 13 }} />}
                  disabled={refreshMut.isPending}
                  onClick={() => refreshMut.mutate()}
                >
                  {refreshMut.isPending ? "更新中..." : "更新订阅"}
                </Button>
              )}
              <Button
                size="small"
                variant="outlined"
                startIcon={<LinkIcon sx={{ fontSize: 13 }} />}
                onClick={() => {
                  setSourceInput(status.subscription_url || "");
                  setShowImportBox((v) => !v);
                }}
              >
                {showImportBox ? "收起链接" : "更换订阅"}
              </Button>
              <Tooltip title="清除订阅并关闭内置代理">
                <IconButton
                  size="small"
                  color="error"
                  disabled={clearMut.isPending}
                  onClick={() => clearMut.mutate()}
                >
                  <TrashIcon sx={{ fontSize: 15 }} />
                </IconButton>
              </Tooltip>
            </Box>
          </Box>

          {/* Traffic Bar if airport returned Subscription-Userinfo */}
          {status.userinfo && totalBytes > 0 && (
            <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5 }}>
              <Box sx={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 1 }}>
                <Typography variant="caption" className="mono" color="text.secondary">
                  流量已用 {formatBytes(usedBytes)} / {formatBytes(totalBytes)} ({usagePct}%)
                </Typography>
                <Typography variant="caption" className="mono" color="text.secondary">
                  到期：{formatExpire(status.userinfo.expire)}
                </Typography>
              </Box>
              <LinearProgress
                variant="determinate"
                value={usagePct}
                sx={{
                  height: 5,
                  borderRadius: 99,
                  bgcolor: tokens.surfaceSubtle,
                }}
              />
            </Box>
          )}
        </Paper>
      )}

      {/* One-Click Subscription Import Card */}
      <Collapse in={importVisible} unmountOnExit={false}>
        <Paper sx={{ p: { xs: 2, sm: 2.5 }, display: "flex", flexDirection: "column", gap: 1.5 }}>
          <Box>
            <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
              一键导入 VPN 订阅链接
            </Typography>
            <Typography variant="caption" color="text.secondary">
              直接粘贴机场提供的 Clash / Mihomo / V2Ray 通用一键导入链接（也支持直接粘贴单条 vless / vmess / trojan
              / hysteria2 分享链接）
            </Typography>
          </Box>

          <TextField
            fullWidth
            size="small"
            multiline
            minRows={2}
            maxRows={4}
            placeholder="https://example.com/api/v1/client/subscribe?token=xxxxxx"
            value={sourceInput}
            onChange={(e) => setSourceInput(e.target.value)}
            slotProps={{
              input: {
                className: "mono",
                sx: { fontSize: { xs: "16px", sm: "0.82rem" } },
              },
            }}
          />

          <Box
            sx={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 1.25,
            }}
          >
            <FormControlLabel
              control={
                <Switch
                  size="small"
                  checked={autoSelectFastest}
                  onChange={(_, checked) => setAutoSelectFastest(checked)}
                />
              }
              label={<Typography variant="caption">导入后自动测速并选中最快节点</Typography>}
            />

            <Box sx={{ display: "flex", gap: 1, width: { xs: "100%", sm: "auto" } }}>
              {hasNodes && (
                <Button
                  size="small"
                  variant="outlined"
                  onClick={() => setShowImportBox(false)}
                  sx={{ flex: { xs: 1, sm: "none" } }}
                >
                  取消
                </Button>
              )}
              <Button
                variant="contained"
                size="small"
                startIcon={
                  importMut.isPending ? <CircularProgress size={14} color="inherit" /> : <LinkIcon sx={{ fontSize: 14 }} />
                }
                disabled={importMut.isPending || !sourceInput.trim()}
                onClick={handleImport}
                sx={{ flex: { xs: 1, sm: "none" }, px: 2.25, minHeight: 38 }}
              >
                {importMut.isPending ? "正在导入..." : "一键导入并启用"}
              </Button>
            </Box>
          </Box>
        </Paper>
      </Collapse>

      {/* Node Selection & Speed Test Panel */}
      {hasNodes && (
        <Paper sx={{ p: { xs: 1.75, sm: 2.25 }, display: "flex", flexDirection: "column", gap: 1.75 }}>
          {/* Action Toolbar */}
          <Box
            sx={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 1.25,
            }}
          >
            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.85 }}>
              <Button
                size="small"
                variant="contained"
                startIcon={
                  testAllMut.isPending ? <CircularProgress size={13} color="inherit" /> : <ZapIcon sx={{ fontSize: 13 }} />
                }
                disabled={!status?.running || testAllMut.isPending}
                onClick={() => testAllMut.mutate()}
              >
                {testAllMut.isPending ? "测速中..." : "全部测速"}
              </Button>
              <Button
                size="small"
                variant="outlined"
                disabled={!status?.running || fastestMut.isPending}
                onClick={() => fastestMut.mutate(undefined)}
              >
                自动选最快
              </Button>
              {(regionCounts.JP ?? 0) > 0 && (
                <Button
                  size="small"
                  variant="outlined"
                  disabled={!status?.running || fastestMut.isPending}
                  onClick={() => fastestMut.mutate("JP")}
                >
                  最快日本（DMM）
                </Button>
              )}
              <Button
                size="small"
                variant="outlined"
                disabled={!status?.running || fastestMut.isPending}
                onClick={() => fastestMut.mutate("NON_JP")}
              >
                最快非日本（JavDB）
              </Button>
            </Box>

            <Box sx={{ display: "flex", alignItems: "center", gap: 1, width: { xs: "100%", md: "auto" } }}>
              <TextField
                size="small"
                placeholder="搜索节点名或协议..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                sx={{ flex: { xs: 1, md: "none" }, width: { md: 210 } }}
                slotProps={{
                  input: {
                    sx: { fontSize: { xs: "16px", sm: "0.82rem" } },
                    startAdornment: (
                      <InputAdornment position="start">
                        <SearchIcon sx={{ fontSize: 14, color: "text.disabled" }} />
                      </InputAdornment>
                    ),
                  },
                }}
              />
              <FormControlLabel
                sx={{ mr: 0, flexShrink: 0 }}
                control={
                  <Switch
                    size="small"
                    checked={hideInfoNodes}
                    onChange={(_, v) => setHideInfoNodes(v)}
                  />
                }
                label={<Typography variant="caption">隐藏提示行</Typography>}
              />
            </Box>
          </Box>

          {/* Region Filter Pills (Horizontal scroll on mobile) */}
          <Box
            sx={{
              display: "flex",
              gap: 0.75,
              overflowX: "auto",
              pb: 0.5,
              "&::-webkit-scrollbar": { height: 4 },
            }}
          >
            {REGION_ORDER.filter((code) => code === "ALL" || (regionCounts[code] ?? 0) > 0).map((code) => {
              const active = regionFilter === code;
              return (
                <Chip
                  key={code}
                  size="small"
                  label={`${REGION_LABELS[code]} (${regionCounts[code] ?? 0})`}
                  variant={active ? "filled" : "outlined"}
                  color={active ? "primary" : "default"}
                  onClick={() => setRegionFilter(code)}
                  sx={{ flexShrink: 0, height: 28, fontSize: "0.75rem", fontWeight: active ? 600 : 450 }}
                />
              );
            })}
          </Box>

          {/* Responsive Node Cards Grid (1 col mobile, 2 cols tablet, 3 cols desktop) */}
          {filteredNodes.length === 0 ? (
            <Box sx={{ py: 5, textAlign: "center" }}>
              <Typography variant="caption" color="text.disabled">
                当前筛选条件下没有匹配的节点
              </Typography>
            </Box>
          ) : (
            <Box
              sx={{
                display: "grid",
                gridTemplateColumns: {
                  xs: "1fr",
                  sm: "repeat(2, minmax(0, 1fr))",
                  lg: "repeat(3, minmax(0, 1fr))",
                },
                gap: 1.25,
              }}
            >
              {filteredNodes.map((node) => {
                const isSelected = node.selected || node.name === status?.selected_node;
                const isBusy = testingNode === node.name;
                return (
                  <Box
                    key={node.name}
                    onClick={() => {
                      if (!selectMut.isPending) selectMut.mutate(node.name);
                    }}
                    sx={{
                      p: 1.5,
                      borderRadius: 2,
                      cursor: "pointer",
                      border: `1.5px solid ${isSelected ? tokens.ok : tokens.border}`,
                      bgcolor: isSelected
                        ? resolvedMode === "dark"
                          ? "rgba(16, 185, 129, 0.08)"
                          : "rgba(5, 150, 105, 0.05)"
                        : tokens.surfaceSubtle,
                      display: "flex",
                      flexDirection: "column",
                      gap: 1,
                      minHeight: 74,
                      transition: "border-color 0.15s ease, background-color 0.15s ease",
                      "&:hover": {
                        borderColor: isSelected ? tokens.ok : tokens.borderStrong,
                      },
                    }}
                  >
                    <Box sx={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 1 }}>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
                        {isSelected ? (
                          <CheckIcon sx={{ fontSize: 15, color: tokens.ok, flexShrink: 0 }} />
                        ) : (
                          <Box
                            component="span"
                            sx={{
                              width: 7,
                              height: 7,
                              borderRadius: "50%",
                              bgcolor: tokens.borderStrong,
                              flexShrink: 0,
                              ml: 0.4,
                            }}
                          />
                        )}
                        <Typography
                          variant="body2"
                          sx={{
                            fontWeight: isSelected ? 700 : 500,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                          title={node.name}
                        >
                          {node.name}
                        </Typography>
                      </Box>

                      <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, flexShrink: 0 }}>
                        <Typography
                          variant="caption"
                          className="mono tabular-nums"
                          sx={{ fontWeight: 600, color: getDelayColor(node.delay_ms) }}
                        >
                          {isBusy
                            ? "..."
                            : node.delay_ms != null
                              ? node.delay_ms > 0
                                ? `${node.delay_ms}ms`
                                : "超时"
                              : "—"}
                        </Typography>
                        <Tooltip title="测速此节点">
                          <IconButton
                            size="small"
                            disabled={!status?.running || isBusy}
                            onClick={(e) => handleSingleTest(e, node.name)}
                            sx={{ p: 0.35 }}
                          >
                            {isBusy ? <CircularProgress size={12} /> : <ZapIcon sx={{ fontSize: 13 }} />}
                          </IconButton>
                        </Tooltip>
                      </Box>
                    </Box>

                    <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 0.6 }}>
                        <Chip
                          size="small"
                          label={node.protocol.toUpperCase()}
                          className="mono"
                          variant="outlined"
                          sx={{ height: 18, fontSize: "0.64rem" }}
                        />
                        <Typography variant="caption" color="text.disabled">
                          {node.region_label}
                        </Typography>
                      </Box>
                      {isSelected && (
                        <Typography variant="caption" sx={{ color: tokens.ok, fontWeight: 600, fontSize: "0.7rem" }}>
                          当前使用
                        </Typography>
                      )}
                    </Box>
                  </Box>
                );
              })}
            </Box>
          )}
        </Paper>
      )}
    </Box>
  );
}
