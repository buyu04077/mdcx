import {
  Box,
  Button,
  Chip,
  FormControl,
  FormControlLabel,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Switch,
  Typography,
} from "@mui/material";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AxiosError } from "axios";
import { useEffect, useState } from "react";
import { apiGetSchedulerStatus, apiRunSchedulerNow, apiUpdateSchedulerConfig } from "@/api/studioApi";
import { PlayIcon, RefreshIcon } from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";

const INTERVAL_OPTIONS = [
  { label: "每 15 分钟", value: 15 },
  { label: "每 30 分钟", value: 30 },
  { label: "每 1 小时", value: 60 },
  { label: "每 2 小时", value: 120 },
  { label: "每 6 小时", value: 360 },
  { label: "每 12 小时", value: 720 },
  { label: "每 24 小时", value: 1440 },
];

export function SchedulerCard() {
  const { resolvedMode } = useTheme();
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const { showSuccess, showError } = useToast();
  const queryClient = useQueryClient();

  const statusQ = useQuery({
    queryKey: ["schedulerStatus"],
    queryFn: apiGetSchedulerStatus,
    retry: false,
    refetchInterval: 30000,
  });

  const [enabled, setEnabled] = useState(false);
  const [intervalMinutes, setIntervalMinutes] = useState(30);

  useEffect(() => {
    if (statusQ.data) {
      setEnabled(statusQ.data.enabled);
      setIntervalMinutes(statusQ.data.interval_minutes);
    }
  }, [statusQ.data]);

  const updateMut = useMutation({ mutationFn: apiUpdateSchedulerConfig });
  const runNowMut = useMutation({ mutationFn: apiRunSchedulerNow });

  const handleSave = async (nextEnabled: boolean, nextInterval: number) => {
    try {
      await updateMut.mutateAsync({ enabled: nextEnabled, interval_minutes: nextInterval });
      await queryClient.invalidateQueries({ queryKey: ["schedulerStatus"] });
      showSuccess(nextEnabled ? `已开启定时自动巡检（每 ${nextInterval} 分钟）` : "已关闭定时自动巡检");
    } catch (e) {
      const msg =
        e instanceof AxiosError
          ? (e.response?.data as { detail?: string } | undefined)?.detail || e.message
          : String(e);
      showError(`保存定时任务失败: ${msg}`);
    }
  };

  const handleRunNow = async () => {
    try {
      const res = await runNowMut.mutateAsync();
      await queryClient.invalidateQueries({ queryKey: ["schedulerStatus"] });
      showSuccess(res.message);
    } catch (e) {
      const msg =
        e instanceof AxiosError
          ? (e.response?.data as { detail?: string } | undefined)?.detail || e.message
          : String(e);
      showError(`立即巡检失败: ${msg}`);
    }
  };

  const s = statusQ.data;

  return (
    <Paper
      sx={{
        p: 2,
        borderRadius: "20px",
        border: `1px solid ${tokens.border}`,
        bgcolor: tokens.surface,
        display: "flex",
        flexDirection: "column",
        gap: 1.5,
      }}
    >
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 1 }}>
        <Box>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
              定时自动巡检（NAS 无人值守整理）
            </Typography>
            <Chip
              size="small"
              label={s?.enabled ? `运行中 · 每 ${s.interval_minutes}m` : "未启用"}
              color={s?.enabled ? "success" : "default"}
              variant={s?.enabled ? "filled" : "outlined"}
              sx={{ height: 20, fontSize: "0.68rem" }}
            />
          </Box>
          <Typography variant="caption" color="text.secondary">
            开启后后端按设定周期自动扫描所有待刮削目录并归档清空源目录，修改开关与间隔即时生效
          </Typography>
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <Button
            size="small"
            variant="outlined"
            startIcon={<PlayIcon sx={{ fontSize: 12 }} />}
            disabled={runNowMut.isPending || s?.is_scraping}
            onClick={handleRunNow}
          >
            立即巡检一次
          </Button>
          <Button
            size="small"
            variant="text"
            startIcon={<RefreshIcon sx={{ fontSize: 13 }} />}
            onClick={() => statusQ.refetch()}
          >
            刷新
          </Button>
        </Box>
      </Box>

      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr", sm: "1fr 220px" },
          gap: 1.5,
          alignItems: "center",
        }}
      >
        <FormControlLabel
          control={
            <Switch
              size="small"
              checked={enabled}
              disabled={updateMut.isPending}
              onChange={(_, checked) => {
                setEnabled(checked);
                handleSave(checked, intervalMinutes);
              }}
            />
          }
          label={
            <Typography variant="body2" sx={{ fontSize: "0.82rem", fontWeight: 500 }}>
              启用后台定时自动巡检刮削
            </Typography>
          }
        />

        <FormControl size="small" fullWidth>
          <InputLabel>巡检间隔</InputLabel>
          <Select
            label="巡检间隔"
            value={INTERVAL_OPTIONS.some((o) => o.value === intervalMinutes) ? intervalMinutes : 30}
            disabled={updateMut.isPending}
            onChange={(e) => {
              const nextVal = Number(e.target.value);
              setIntervalMinutes(nextVal);
              handleSave(enabled, nextVal);
            }}
          >
            {INTERVAL_OPTIONS.map((opt) => (
              <MenuItem key={opt.value} value={opt.value}>
                {opt.label}
              </MenuItem>
            ))}
          </Select>
        </FormControl>
      </Box>

      {s && (
        <Box
          sx={{
            px: 1.5,
            py: 0.9,
            borderRadius: 1.5,
            bgcolor: tokens.surfaceSubtle,
            border: `1px solid ${tokens.border}`,
            display: "flex",
            flexWrap: "wrap",
            gap: 2,
          }}
        >
          <Typography variant="caption" color="text.secondary" className="mono">
            下次触发: {s.next_run_at || "—"}
          </Typography>
          <Typography variant="caption" color="text.secondary" className="mono">
            上次运行: {s.last_run_at || "尚未运行"}
          </Typography>
          <Typography variant="caption" color="text.secondary" className="mono">
            累计巡检: {s.run_count} 次 ({s.last_status})
          </Typography>
        </Box>
      )}
    </Paper>
  );
}
