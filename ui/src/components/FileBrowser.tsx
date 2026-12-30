import {
  Alert,
  Box,
  Breadcrumbs,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Link,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Paper,
  TextField,
  Typography,
} from "@mui/material";
import { useQuery } from "@tanstack/react-query";
import { AxiosError } from "axios";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { apiListFilesUnified, apiListStorageRoots, type UnifiedFileItem } from "@/api/webdavApi";
import { CloudIcon, FileIcon, FolderIcon, ServerIcon } from "@/components/ObsidianIcons";

interface FileBrowserProps {
  initialPath?: string;
  onSelect: (paths: string[]) => void;
  allowMultiple?: boolean;
  selectionType?: "file" | "directory" | "mixed";
  showPathInput?: boolean;
  showStorageSwitcher?: boolean;
}

function parseBreadcrumbs(path: string): {
  rootLabel: string;
  rootTarget: string;
  segments: { label: string; target: string }[];
} {
  if (path.startsWith("webdav://")) {
    const rest = path.slice("webdav://".length);
    const slashIdx = rest.indexOf("/");
    const profileId = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
    const subPath = slashIdx === -1 ? "" : rest.slice(slashIdx + 1);
    const parts = subPath.split("/").filter(Boolean);
    const rootTarget = `webdav://${profileId}/`;
    const segments = parts.map((seg, i) => ({
      label: seg,
      target: `webdav://${profileId}/${parts.slice(0, i + 1).join("/")}`,
    }));
    return { rootLabel: `webdav://${profileId}`, rootTarget, segments };
  }

  const normalized = path.replace(/\\/g, "/");
  const isAbs = normalized.startsWith("/");
  const isWinDrive = /^[a-zA-Z]:/.test(normalized);
  const parts = normalized.split("/").filter(Boolean);

  if (isWinDrive && parts.length > 0) {
    const drive = parts[0];
    const segments = parts.slice(1).map((seg, i) => ({
      label: seg,
      target: `${drive}/${parts.slice(1, i + 2).join("/")}`,
    }));
    return { rootLabel: drive, rootTarget: `${drive}/`, segments };
  }

  const segments = parts.map((seg, i) => ({
    label: seg,
    target: `${isAbs ? "/" : ""}${parts.slice(0, i + 1).join("/")}`,
  }));
  return { rootLabel: "root", rootTarget: isAbs ? "/" : ".", segments };
}

export function FileBrowser({
  initialPath = ".",
  onSelect,
  allowMultiple = false,
  selectionType = "mixed",
  showPathInput = true,
  showStorageSwitcher = true,
}: FileBrowserProps) {
  const [path, setPath] = useState(initialPath || ".");
  const [pathInputValue, setPathInputValue] = useState(initialPath || ".");
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  useEffect(() => setPathInputValue(path), [path]);

  const rootsQ = useQuery({
    queryKey: ["storageRoots"],
    queryFn: apiListStorageRoots,
    retry: false,
    enabled: showStorageSwitcher,
  });

  const localRoots = rootsQ.data?.local_roots || [];
  const webdavRoots = (rootsQ.data?.webdav_roots || []).filter((r) => r.enabled);

  // 当默认初始路径为 "." 时，自动切换到首个已授权存储根路径，方便面包屑与存储源高亮对齐
  useEffect(() => {
    if (path === "." && localRoots.length > 0) {
      setPath(localRoots[0].path);
    }
  }, [path, localRoots]);

  const { data, error, isLoading, refetch } = useQuery({
    queryKey: ["filesList", path],
    queryFn: () => apiListFilesUnified(path),
    retry: false,
  });
  const items = data?.items || [];
  const total = data?.total;

  const isWebDav = path.startsWith("webdav://");
  const breadcrumbs = useMemo(() => parseBreadcrumbs(path), [path]);

  const isItemSelectable = (item: UnifiedFileItem) => {
    if (selectionType === "mixed") return true;
    return item.type === selectionType;
  };

  const handleItemClick = (item: UnifiedFileItem) => {
    if (item.type === "directory") {
      setPath(item.path);
      return;
    }

    if (isItemSelectable(item)) {
      if (allowMultiple) {
        handleToggleSelection(item.path);
      } else {
        setSelectedPaths(new Set([item.path]));
      }
    }
  };

  const handleToggleSelection = (itemPath: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(itemPath)) {
        next.delete(itemPath);
      } else {
        next.add(itemPath);
      }
      return next;
    });
  };

  const handleSelectAll = () => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      items.filter(isItemSelectable).forEach((item) => next.add(item.path));
      return next;
    });
  };

  const handleClearAll = () => setSelectedPaths(new Set());

  const handleConfirm = () => {
    if (!allowMultiple && selectionType === "directory") {
      onSelect([path]);
    } else {
      onSelect(Array.from(selectedPaths));
    }
  };

  const handlePathInputSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const newPath = pathInputValue.trim();
    if (newPath) {
      setPath(newPath);
    }
  };

  return (
    <Paper sx={{ p: 2, width: "100%" }}>
      {showStorageSwitcher && (localRoots.length > 0 || webdavRoots.length > 0) && (
        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75, mb: 1.5, alignItems: "center" }}>
          <Typography variant="caption" color="text.secondary" sx={{ mr: 0.5 }}>
            存储源:
          </Typography>
          {localRoots.map((root) => {
            const normPath = path.replace(/\\/g, "/").replace(/\/+$/, "");
            const normRoot = root.path.replace(/\\/g, "/").replace(/\/+$/, "");
            const active = !isWebDav && (normPath === normRoot || normPath.startsWith(`${normRoot}/`));
            return (
              <Chip
                key={root.id}
                size="small"
                icon={<ServerIcon sx={{ fontSize: 13 }} />}
                label={`本地 · ${root.name}`}
                variant={active ? "filled" : "outlined"}
                color={active ? "primary" : "default"}
                onClick={() => {
                  setSelectedPaths(new Set());
                  setPath(root.path);
                }}
                sx={{ fontSize: "0.72rem", height: 24 }}
              />
            );
          })}
          {webdavRoots.map((root) => {
            const active = path.startsWith(`webdav://${root.id}/`) || path === `webdav://${root.id}`;
            return (
              <Chip
                key={root.id}
                size="small"
                icon={<CloudIcon sx={{ fontSize: 13 }} />}
                label={`WebDAV · ${root.name}`}
                variant={active ? "filled" : "outlined"}
                color={active ? "primary" : "default"}
                onClick={() => {
                  setSelectedPaths(new Set());
                  setPath(root.path);
                }}
                sx={{ fontSize: "0.72rem", height: 24 }}
              />
            );
          })}
        </Box>
      )}

      {showPathInput && (
        <Box component="form" onSubmit={handlePathInputSubmit} sx={{ display: "flex", gap: 1, mb: 1.5 }}>
          <TextField
            fullWidth
            size="small"
            variant="outlined"
            value={pathInputValue}
            onChange={(e) => setPathInputValue(e.target.value)}
            placeholder="输入本地路径或 webdav://<源ID>/路径..."
            slotProps={{
              input: { className: "mono" },
            }}
          />
          <Button type="submit" variant="outlined" size="small" sx={{ px: 2 }}>
            前往
          </Button>
        </Box>
      )}

      <Box
        className="no-scrollbar"
        sx={{
          mb: 1.5,
          px: 1.25,
          py: 0.75,
          borderRadius: "12px",
          overflowX: "auto",
          bgcolor: (theme) => (theme.palette.mode === "dark" ? "#1c2536" : "#f1f5f9"),
          border: (theme) => `1px solid ${theme.palette.divider}`,
        }}
      >
        <Breadcrumbs aria-label="breadcrumb" sx={{ fontSize: "0.75rem", "& .MuiBreadcrumbs-ol": { flexWrap: "nowrap" } }}>
          <Link
            underline="hover"
            color={breadcrumbs.segments.length === 0 ? "text.primary" : "text.secondary"}
            href="#"
            className="mono"
            onClick={(e) => {
              e.preventDefault();
              setPath(breadcrumbs.rootTarget);
            }}
          >
            {breadcrumbs.rootLabel}
          </Link>
          {breadcrumbs.segments.map((seg, index) => (
            <Link
              underline="hover"
              color={index === breadcrumbs.segments.length - 1 ? "text.primary" : "text.secondary"}
              href="#"
              key={seg.target}
              className="mono"
              onClick={(e) => {
                e.preventDefault();
                setPath(seg.target);
              }}
            >
              {seg.label}
            </Link>
          ))}
        </Breadcrumbs>
      </Box>

      {isLoading && (
        <Box sx={{ display: "flex", justifyContent: "center", py: 5 }}>
          <CircularProgress size={22} />
        </Box>
      )}

      {error && (
        <Alert
          severity="error"
          sx={{ my: 1.5 }}
          action={
            <Button color="inherit" size="small" onClick={() => refetch()}>
              重试
            </Button>
          }
        >
          {error instanceof AxiosError
            ? (error.response?.data as { detail?: string } | undefined)?.detail || error.message
            : "获取目录列表失败，请检查服务器或 WebDAV 连接。"}
        </Alert>
      )}

      {Boolean(total && total > items.length) && (
        <Alert severity="warning" sx={{ mb: 1.5 }}>
          文件过多，仅显示前 1000 项，共 {total} 项。
        </Alert>
      )}

      {!isLoading && !error && (
        <List
          dense
          sx={{
            maxHeight: 320,
            overflow: "auto",
            border: (theme) => `1px solid ${theme.palette.divider}`,
            borderRadius: 1.5,
            py: 0.5,
          }}
        >
          {items.length === 0 ? (
            <Box sx={{ py: 4, px: 2, textAlign: "center" }}>
              <Typography variant="caption" color="text.disabled" sx={{ display: "block" }}>
                当前目录为空
              </Typography>
              {path === "/media" && (
                <Typography variant="caption" color="text.disabled" sx={{ display: "block", mt: 0.5, fontSize: "0.7rem" }}>
                  若已在飞牛应用中心授权其他文件夹，请重启一次 MDCx 后在上方「存储源」点击切换
                </Typography>
              )}
            </Box>
          ) : (
            items.map((item) => {
              const isSelected = selectedPaths.has(item.path);
              const selectable = isItemSelectable(item);
              return (
                <ListItem
                  key={item.path}
                  disablePadding
                  secondaryAction={
                    allowMultiple &&
                    selectable && (
                      <Checkbox
                        size="small"
                        edge="end"
                        onChange={() => handleToggleSelection(item.path)}
                        checked={isSelected}
                      />
                    )
                  }
                >
                  <ListItemButton
                    selected={isSelected}
                    onClick={() => handleItemClick(item)}
                    disabled={!selectable && item.type !== "directory"}
                    sx={{ mx: 0.5, py: 0.6 }}
                  >
                    <ListItemIcon sx={{ minWidth: 28, color: "text.secondary" }}>
                      {item.type === "directory" ? (
                        <FolderIcon sx={{ fontSize: 16 }} />
                      ) : (
                        <FileIcon sx={{ fontSize: 16 }} />
                      )}
                    </ListItemIcon>
                    <ListItemText
                      primary={item.name}
                      slotProps={{
                        primary: { className: "mono", sx: { fontSize: "0.78rem" } },
                      }}
                    />
                  </ListItemButton>
                </ListItem>
              );
            })
          )}
        </List>
      )}

      {!isLoading && !error && allowMultiple && selectedPaths.size > 0 && (
        <Box
          sx={{
            mt: 1.5,
            p: 1,
            borderRadius: 1.5,
            border: (theme) => `1px solid ${theme.palette.divider}`,
            bgcolor: (theme) => (theme.palette.mode === "dark" ? "#18181c" : "#f4f4f5"),
            display: "flex",
            flexWrap: "wrap",
            gap: 0.75,
            alignItems: "center",
          }}
        >
          <Typography variant="caption" color="text.secondary">
            已勾选 ({selectedPaths.size}):
          </Typography>
          {Array.from(selectedPaths).map((sel) => (
            <Chip
              key={sel}
              size="small"
              label={sel}
              onDelete={() => handleToggleSelection(sel)}
              sx={{ maxWidth: 280, fontFamily: "monospace", fontSize: "0.7rem", height: 22 }}
            />
          ))}
        </Box>
      )}

      {!isLoading && !error && (
        <Box
          sx={{
            mt: 2,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 1,
          }}
        >
          <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
            {allowMultiple && selectionType === "directory" && (
              <Button variant="outlined" size="small" onClick={() => handleToggleSelection(path)}>
                {selectedPaths.has(path) ? "取消选中当前目录" : "+ 选中当前目录"}
              </Button>
            )}
            {allowMultiple && (
              <>
                <Button
                  variant="outlined"
                  size="small"
                  onClick={handleSelectAll}
                  disabled={
                    items.filter(isItemSelectable).length === 0 ||
                    items.filter(isItemSelectable).every((item) => selectedPaths.has(item.path))
                  }
                >
                  全选当前层
                </Button>
                <Button variant="outlined" size="small" onClick={handleClearAll} disabled={selectedPaths.size === 0}>
                  清除
                </Button>
              </>
            )}
          </Box>
          <Button
            variant="contained"
            size="small"
            onClick={handleConfirm}
            disabled={selectedPaths.size === 0 && (allowMultiple || selectionType !== "directory")}
          >
            {`确认选择${selectedPaths.size > 0 ? ` (${selectedPaths.size})` : ""}`}
          </Button>
        </Box>
      )}
    </Paper>
  );
}
