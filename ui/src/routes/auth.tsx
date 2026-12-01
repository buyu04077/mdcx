import { Alert, Box, Button, Paper, TextField, Typography } from "@mui/material";
import { createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { client } from "@/client/client.gen";
import { getWebSocketConnections } from "@/client/sdk.gen";
import { KeyIcon } from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useTheme } from "@/hooks/useTheme";

export const Route = createFileRoute("/auth")({
  component: Auth,
});

function Auth() {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const { history } = useRouter();
  const navigate = useNavigate();
  const [inputValue, setInputValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSave = async () => {
    if (!inputValue.trim()) return;
    setLoading(true);
    setError(null);

    try {
      const key = inputValue.trim();
      client.setConfig({ baseURL: import.meta.env.PROD ? "" : import.meta.env.PUBLIC_DEV_API_URL, auth: key });
      await getWebSocketConnections();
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
        minHeight: "100vh",
        bgcolor: "background.default",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        p: 3,
      }}
    >
      <Paper sx={{ width: "100%", maxWidth: 400, p: 3.5, display: "flex", flexDirection: "column", gap: 2.5 }}>
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
            <Box
              sx={{
                width: 28,
                height: 28,
                borderRadius: 1.5,
                bgcolor: tokens.accent,
                color: tokens.accentFg,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontWeight: 700,
                fontSize: "0.85rem",
              }}
            >
              M
            </Box>
            <Typography variant="h5">连接 MDCx 服务端</Typography>
          </Box>
          <Typography variant="caption" sx={{ color: "text.disabled", lineHeight: 1.6 }}>
            请输入与服务端{" "}
            <Box component="code" className="mono">
              API_KEY
            </Box>{" "}
            环境变量一致的访问密钥以继续。
          </Typography>
        </Box>

        {error && <Alert severity="error">{error}</Alert>}

        <TextField
          label="API Key"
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
        >
          {loading ? "正在验证..." : "验证并进入工作台"}
        </Button>
      </Paper>
    </Box>
  );
}
