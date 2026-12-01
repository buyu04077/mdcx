import { Box, Tooltip, Typography } from "@mui/material";
import { useTheme as useMuiTheme } from "@mui/material/styles";
import { useWebSocketContext } from "@/contexts/WebSocketProvider";

interface WebSocketStatusProps {
  compact?: boolean;
}

export const WebSocketStatus = ({ compact = false }: WebSocketStatusProps) => {
  const { isConnected, error } = useWebSocketContext();
  const theme = useMuiTheme();

  const color = isConnected
    ? theme.palette.success.main
    : error
      ? theme.palette.error.main
      : theme.palette.warning.main;

  const label = isConnected ? "引擎在线" : error ? "连接断开" : "正在连接";

  const content = (
    <Box
      sx={{
        display: "inline-flex",
        alignItems: "center",
        gap: 1,
        px: compact ? 0.5 : 1.25,
        py: 0.5,
        borderRadius: 1.5,
        border: compact ? "none" : `1px solid ${theme.palette.divider}`,
        bgcolor: compact ? "transparent" : theme.palette.mode === "dark" ? "#18181c" : "#f4f4f5",
      }}
    >
      <Box
        component="span"
        className={isConnected ? "obsidian-pulse" : undefined}
        sx={{
          width: 7,
          height: 7,
          borderRadius: "50%",
          bgcolor: color,
          flexShrink: 0,
        }}
      />
      {!compact && (
        <Typography variant="caption" sx={{ color: "text.secondary", fontWeight: 500, whiteSpace: "nowrap" }}>
          {label}
        </Typography>
      )}
    </Box>
  );

  return error ? <Tooltip title={error}>{content}</Tooltip> : content;
};
