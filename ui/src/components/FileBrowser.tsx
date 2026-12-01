import {
  Alert,
  Box,
  Breadcrumbs,
  Button,
  Checkbox,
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
import { useEffect, useState } from "react";
import type { FileItem } from "@/client";
import { listFilesOptions } from "@/client/@tanstack/react-query.gen";
import { FileIcon, FolderIcon } from "@/components/ObsidianIcons";

interface FileBrowserProps {
  initialPath?: string;
  onSelect: (paths: string[]) => void;
  allowMultiple?: boolean;
  selectionType?: "file" | "directory" | "mixed";
  showPathInput?: boolean;
}

export function FileBrowser({
  initialPath = ".",
  onSelect,
  allowMultiple = false,
  selectionType = "mixed",
  showPathInput = true,
}: FileBrowserProps) {
  const [path, setPath] = useState(initialPath);
  const [pathInputValue, setPathInputValue] = useState(initialPath);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  useEffect(() => setPathInputValue(path), [path]);

  const { data, error, isLoading, refetch } = useQuery({ ...listFilesOptions({ query: { path } }), retry: false });
  const items = data?.items || [];
  const total = data?.total;

  const isItemSelectable = (item: FileItem) => {
    if (selectionType === "mixed") return true;
    return item.type === selectionType;
  };

  const handleItemClick = (item: FileItem) => {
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

  const handleBreadcrumbClick = (targetPath: string) => {
    setPath(targetPath === "$" ? initialPath : targetPath);
  };

  const pathSegments = path.split("/").filter(Boolean);
  const isAbsolute = path.startsWith("/");

  return (
    <Paper sx={{ p: 2, width: "100%" }}>
      {showPathInput && (
        <Box component="form" onSubmit={handlePathInputSubmit} sx={{ display: "flex", gap: 1, mb: 1.5 }}>
          <TextField
            fullWidth
            size="small"
            variant="outlined"
            value={pathInputValue}
            onChange={(e) => setPathInputValue(e.target.value)}
            placeholder="输入服务器路径..."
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
        sx={{
          mb: 1.5,
          px: 1.25,
          py: 0.75,
          borderRadius: 1.5,
          bgcolor: (theme) => (theme.palette.mode === "dark" ? "#18181c" : "#f4f4f5"),
          border: (theme) => `1px solid ${theme.palette.divider}`,
        }}
      >
        <Breadcrumbs aria-label="breadcrumb" sx={{ fontSize: "0.75rem" }}>
          <Link
            underline="hover"
            color="text.secondary"
            href="#"
            className="mono"
            onClick={(e) => {
              e.preventDefault();
              handleBreadcrumbClick("$");
            }}
          >
            root
          </Link>
          {pathSegments.map((segment, index) => {
            const target = `${isAbsolute ? "/" : ""}${pathSegments.slice(0, index + 1).join("/")}`;
            return (
              <Link
                underline="hover"
                color={index === pathSegments.length - 1 ? "text.primary" : "text.secondary"}
                href="#"
                key={target}
                className="mono"
                onClick={(e) => {
                  e.preventDefault();
                  handleBreadcrumbClick(target);
                }}
              >
                {segment}
              </Link>
            );
          })}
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
            ? error.response?.data?.detail || error.message
            : "获取目录列表失败，请检查服务器连接。"}
        </Alert>
      )}

      {total && total > items.length && (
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
            <Box sx={{ py: 4, textAlign: "center" }}>
              <Typography variant="caption" color="text.disabled">
                当前目录为空
              </Typography>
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

      {!isLoading && !error && (
        <Box sx={{ mt: 2, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <Box sx={{ display: "flex", gap: 1 }}>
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
                  全选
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
            {`确认选择${selectedPaths.size > 1 ? ` (${selectedPaths.size})` : ""}`}
          </Button>
        </Box>
      )}
    </Paper>
  );
}
