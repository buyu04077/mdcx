import { Alert, Box, Button, Chip, CircularProgress, Paper, TextField, Typography } from "@mui/material";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AxiosError } from "axios";
import { useEffect, useState } from "react";
import { apiGetAuthPolicy, apiUpdateAuthPolicy, type AuthPolicyMode } from "@/api/studioApi";
import { client } from "@/client/client.gen";
import { CheckIcon, CopyIcon, KeyIcon, ShieldIcon, SparklesIcon } from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";

const CHANNEL_LABELS: Record<string, { label: string; color: "ok" | "accent" | "warn" }> = {
  lan_direct: { label: "家庭局域网直连 · 免密放行", color: "ok" },
  fnos_relay: { label: "飞牛客户端 / 中继入口 · 免密放行", color: "ok" },
  auth_disabled: { label: "未启用密钥保护 · 全通道放行", color: "warn" },
  wan_direct_ip: { label: "外网直连 · 已通过密钥校验", color: "accent" },
  wan_proxied_ip: { label: "外网反代 · 已通过密钥校验", color: "accent" },
  wan_public_host: { label: "公网域名 · 已通过密钥校验", color: "accent" },
  auth_always: { label: "全量密钥模式 · 已通过密钥校验", color: "accent" },
};

const MODE_OPTIONS: readonly { id: AuthPolicyMode; title: string; desc: string; badge?: string }[] = [
  {
    id: "lan_bypass",
    title: "内网 / 飞牛免密，外网需密钥",
    desc: "家庭局域网与飞牛客户端/FN Connect 直接免密进入；路由器端口映射、DDNS 或自建公网反代访问自动拦截验密",
    badge: "推荐",
  },
  {
    id: "always",
    title: "始终需要密钥（内外网全量加密）",
    desc: "无论局域网还是外网访问，打开工作台前均需输入访问密钥",
  },
  {
    id: "none",
    title: "完全关闭密钥（内外网全免密）",
    desc: "关闭所有页面与接口鉴权，仅建议完全不对外暴露的纯内网环境使用",
  },
];

function generateStrongKey(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return `mdcx-${Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("")}`;
}

export function SecuritySettingsCard() {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const { showSuccess, showError } = useToast();
  const queryClient = useQueryClient();

  const policyQ = useQuery({
    queryKey: ["authPolicy"],
    queryFn: apiGetAuthPolicy,
    retry: false,
  });
  const saveMut = useMutation({ mutationFn: apiUpdateAuthPolicy });

  const [mode, setMode] = useState<AuthPolicyMode>("lan_bypass");
  const [newKey, setNewKey] = useState("");
  const [domainsText, setDomainsText] = useState("fnos.net, 5ddd.com, fnnas.com");

  useEffect(() => {
    if (policyQ.data) {
      setMode(policyQ.data.mode);
      setDomainsText(policyQ.data.trusted_relay_domains.join(", "));
    }
  }, [policyQ.data]);

  if (policyQ.isLoading) {
    return (
      <Box sx={{ py: 8, display: "flex", justifyContent: "center" }}>
        <CircularProgress size={22} />
      </Box>
    );
  }

  const data = policyQ.data;
  const channelMeta = CHANNEL_LABELS[data?.current_channel || ""] || {
    label: data?.current_exempt ? "当前通道免密放行" : "当前通道密钥校验",
    color: "accent" as const,
  };
  const channelColor =
    channelMeta.color === "ok" ? tokens.ok : channelMeta.color === "warn" ? tokens.warn : tokens.accent;

  const needsKey = mode === "lan_bypass" || mode === "always";
  const missingKeyOnSave = needsKey && !data?.has_api_key && !newKey.trim();

  const handleSave = async () => {
    if (missingKeyOnSave) {
      showError("请先填写一个外网访问密钥（或点「随机生成」自动生成）");
      return;
    }
    const domains = domainsText
      .split(/[\r\n,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      const res = await saveMut.mutateAsync({
        mode,
        ...(newKey.trim() ? { api_key: newKey.trim() } : {}),
        trusted_relay_domains: domains,
      });
      // 若本次新设了密钥，同步写入当前浏览器本地存储，避免外网或全量模式下被自己踢出
      if (newKey.trim()) {
        localStorage.setItem("apiKey", newKey.trim());
        client.setConfig({
          baseURL: import.meta.env.PROD ? "" : import.meta.env.PUBLIC_DEV_API_URL,
          auth: newKey.trim(),
        });
      }
      setNewKey("");
      queryClient.setQueryData(["authPolicy"], res);
      showSuccess("访问安全策略已即时生效（无需重启容器）");
    } catch (err) {
      const detail =
        err instanceof AxiosError
          ? (err.response?.data as { detail?: string } | undefined)?.detail || err.message
          : String(err);
      showError(`保存安全策略失败：${detail}`);
    }
  };

  const handleGenerate = () => {
    const k = generateStrongKey();
    setNewKey(k);
    navigator.clipboard?.writeText(k).catch(() => {});
    showSuccess("已生成随机强密钥并复制到剪贴板，点击保存即可生效");
  };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
      {/* Live Channel Diagnostics Banner */}
      <Paper sx={{ p: 2, borderRadius: "20px", display: "flex", flexDirection: "column", gap: 1 }}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 1 }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <ShieldIcon sx={{ fontSize: 18, color: channelColor }} />
            <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>
              当前访问通道识别
            </Typography>
          </Box>
          <Chip
            size="small"
            label={channelMeta.label}
            sx={{
              height: 24,
              fontSize: "0.7rem",
              fontWeight: 700,
              bgcolor: channelMeta.color === "ok" ? "rgba(5, 150, 105, 0.12)" : tokens.active,
              color: channelColor,
            }}
          />
        </Box>
        {data && (
          <Typography variant="caption" className="mono" color="text.secondary">
            来源 IP：{data.client_ip || "未知"} · Host：{data.request_host || "未知"} · 外网密钥：
            {data.has_api_key ? `已设置 (${data.key_masked})` : "尚未设置"}
          </Typography>
        )}
      </Paper>

      {/* Mode Selection Card */}
      <Paper sx={{ p: 2, borderRadius: "20px", display: "flex", flexDirection: "column", gap: 1.25 }}>
        <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
          鉴权分流模式
        </Typography>

        <Box sx={{ display: "flex", flexDirection: "column", gap: 0.9 }}>
          {MODE_OPTIONS.map((opt) => {
            const selected = mode === opt.id;
            return (
              <Box
                key={opt.id}
                onClick={() => setMode(opt.id)}
                sx={{
                  p: 1.5,
                  borderRadius: "15px",
                  cursor: "pointer",
                  border: selected ? `1.5px solid ${tokens.accent}` : `1px solid ${tokens.border}`,
                  bgcolor: selected ? tokens.active : tokens.surfaceSubtle,
                  display: "flex",
                  flexDirection: "column",
                  gap: 0.4,
                }}
              >
                <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                  <Typography variant="body2" sx={{ fontWeight: 700, color: selected ? tokens.accent : "text.primary" }}>
                    {opt.title}
                  </Typography>
                  {opt.badge && (
                    <Chip
                      size="small"
                      label={opt.badge}
                      sx={{
                        height: 20,
                        fontSize: "0.66rem",
                        fontWeight: 700,
                        bgcolor: "rgba(5, 150, 105, 0.12)",
                        color: tokens.ok,
                      }}
                    />
                  )}
                </Box>
                <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.5 }}>
                  {opt.desc}
                </Typography>
              </Box>
            );
          })}
        </Box>
      </Paper>

      {/* WAN Key & Trusted Relay Domains */}
      {needsKey && (
        <Paper sx={{ p: 2, borderRadius: "20px", display: "flex", flexDirection: "column", gap: 1.4 }}>
          <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 1 }}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.85 }}>
              <KeyIcon sx={{ fontSize: 16, color: tokens.accent }} />
              <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                {mode === "lan_bypass" ? "外网访问密钥" : "全局访问密钥"}
              </Typography>
            </Box>
            <Button
              size="small"
              variant="outlined"
              startIcon={<SparklesIcon sx={{ fontSize: 13 }} />}
              onClick={handleGenerate}
              sx={{ borderRadius: 999, fontSize: "0.72rem" }}
            >
              随机生成强密钥
            </Button>
          </Box>

          {missingKeyOnSave && (
            <Alert severity="warning" sx={{ borderRadius: "12px" }}>
              当前尚未设置外网密钥：在填写并保存密钥之前，系统会暂时放行外网访问。建议立即填写或点右上角「随机生成强密钥」。
            </Alert>
          )}

          <Box sx={{ display: "flex", gap: 0.75, alignItems: "center" }}>
            <TextField
              size="small"
              fullWidth
              label={data?.has_api_key ? `输入新密钥以替换当前密钥 (${data.key_masked})` : "设置外网访问密钥"}
              placeholder={data?.has_api_key ? "留空则继续沿用当前密钥" : "例如：my-nas-secret-2026"}
              value={newKey}
              onChange={(e) => setNewKey(e.target.value)}
              slotProps={{ input: { className: "mono" } }}
            />
            {newKey.trim() && (
              <Button
                size="small"
                variant="outlined"
                startIcon={<CopyIcon sx={{ fontSize: 13 }} />}
                onClick={() => {
                  navigator.clipboard?.writeText(newKey.trim()).catch(() => {});
                  showSuccess("已复制新密钥");
                }}
                sx={{ borderRadius: 999, flexShrink: 0 }}
              >
                复制
              </Button>
            )}
          </Box>

          {mode === "lan_bypass" && (
            <TextField
              size="small"
              fullWidth
              label="信任的飞牛中继域名（逗号分隔，仅限本机隧道来源生效）"
              helperText="通过飞牛桌面/飞牛手机 App（FN Connect）进入时免密钥；外部公网直连即使伪造该 Host 也会因来源 IP 为公网而被直接拦截"
              value={domainsText}
              onChange={(e) => setDomainsText(e.target.value)}
              slotProps={{ input: { className: "mono", sx: { fontSize: "0.78rem" } } }}
            />
          )}
        </Paper>
      )}

      <Button
        variant="contained"
        fullWidth
        startIcon={saveMut.isPending ? <CircularProgress size={14} color="inherit" /> : <CheckIcon sx={{ fontSize: 15 }} />}
        onClick={handleSave}
        disabled={saveMut.isPending}
        sx={{
          py: 1.15,
          borderRadius: "15px",
          fontWeight: 700,
          color: "#ffffff",
          "&:hover": { color: "#ffffff" },
        }}
      >
        {saveMut.isPending ? "保存中..." : "保存访问安全策略（即时生效）"}
      </Button>
    </Box>
  );
}
