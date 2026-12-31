import { Alert, Box, Button, Paper, TextField, Typography } from "@mui/material";
import { createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { client } from "@/client/client.gen";
import { getWebSocketConnections } from "@/client/sdk.gen";
import { KeyIcon } from "@/components/ObsidianIcons";

export const Route = createFileRoute("/auth")({
  component: Auth,
});

function Auth() {
  const { history } = useRouter();
  const navigate = useNavigate();
  const [inputValue, setInputValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // 若服务端已关闭访问密钥（内网免密模式），访问 /auth 自动直达工作台
  useEffect(() => {
    client.setConfig({ baseURL: import.meta.env.PROD ? "" : import.meta.env.PUBLIC_DEV_API_URL, auth: undefined });
    getWebSocketConnections({ throwOnError: true })
      .then(() => {
        navigate({ to: "/", replace: true });
      })
      .catch(() => {});
  }, [navigate]);

  const handleSave = async () => {
    if (!inputValue.trim()) return;
    setLoading(true);
    setError(null);

    try {
      const key = inputValue.trim();
      client.setConfig({ baseURL: import.meta.env.PROD ? "" : import.meta.env.PUBLIC_DEV_API_URL, auth: key });
      await getWebSocketConnections({ throwOnError: true });
      localStorage.setItem("apiKey", key);
      history.canGoBack() ? history.back() : navigate({ to: "/" });
    } catch (e) {
      localStorage.removeItem("apiKey");
      client.setConfig({ baseURL: import.meta.env.PROD ? "" : import.meta.env.PUBLIC_DEV_API_URL, auth: undefined });
      setError("API Key 无效或无法连接到 MDCx 服务端，请检查后重试。");
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Box
      sx={{
        minHeight: "100dvh",
        bgcolor: "background.default",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        p: 2.5,
      }}
    >
      <Paper
        sx={{
          width: "100%",
          maxWidth: 400,
          p: 3,
          borderRadius: "22px",
          display: "flex",
          flexDirection: "column",
          gap: 2.25,
        }}
      >
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
            <Box
              sx={{
                width: 36,
                height: 36,
                borderRadius: "12px",
                background: "linear-gradient(135deg, #1d4ed8 0%, #3b82f6 100%)",
                color: "#ffffff",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontWeight: 800,
                fontSize: "0.95rem",
                boxShadow: "0 6px 16px rgba(37, 99, 235, 0.25)",
              }}
            >
              M
            </Box>
            <Box>
              <Typography variant="h6" sx={{ fontWeight: 800, lineHeight: 1.2 }}>
                登录 MDCx
              </Typography>
              <Typography variant="caption" color="text.secondary">
                飞牛 NAS 媒体刮削与私有代理中心
              </Typography>
            </Box>
          </Box>
          <Typography variant="caption" sx={{ color: "text.secondary", lineHeight: 1.6, mt: 0.5 }}>
            当前服务端启用了访问密钥保护，请输入环境变量 <Box component="code" className="mono">MDCX_API_KEY</Box>{" "}
            对应的密钥（清空该环境变量重启即可关闭登录密钥）。
          </Typography>
        </Box>

        {error && <Alert severity="error">{error}</Alert>}

        <TextField
          label="访问密钥 (API Key)"
          type="password"
          variant="outlined"
          size="small"
          fullWidth
          autoFocus
          value={inputValue}
          onChange={(e) => setInputValue(e.target.value)}
          disabled={loading}
          slotProps={{ input: { className: "mono" } }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              handleSave();
            }
          }}
        />

        <Button
          variant="contained"
          fullWidth
          startIcon={<KeyIcon sx={{ fontSize: 15 }} />}
          onClick={handleSave}
          disabled={loading || !inputValue.trim()}
          sx={{ py: 1.1, borderRadius: "14px", fontWeight: 700 }}
        >
          {loading ? "正在验证..." : "验证并进入工作台"}
        </Button>
      </Paper>
    </Box>
  );
}
