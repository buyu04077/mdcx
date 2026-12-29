import {
  Alert,
  Box,
  Breadcrumbs,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControlLabel,
  IconButton,
  InputAdornment,
  Link,
  MenuItem,
  Paper,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { useTheme as useMuiTheme } from "@mui/material/styles";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AxiosError } from "axios";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { apiFetchLocalImageUrl, apiScrapeSingle } from "@/api/studioApi";
import {
  apiCreateDirectory,
  apiCreateWebDavProfile,
  apiDeleteFiles,
  apiDeleteWebDavProfile,
  apiDownloadFile,
  apiListFilesUnified,
  apiListStorageRoots,
  apiMoveFiles,
  apiReadTextFile,
  apiRenameFile,
  apiSaveTextFile,
  apiTestWebDavConnection,
  apiUpdateScrapeDirs,
  apiUpdateWebDavProfile,
  apiUploadFile,
  type UnifiedFileItem,
  type UpdateScrapeDirsBody,
  type WebDavProfilePublic,
  type WebDavTestResponse,
} from "@/api/webdavApi";
import { getCurrentConfigQueryKey } from "@/client/@tanstack/react-query.gen";
import { FileBrowser } from "@/components/FileBrowser";
import {
  CloseIcon,
  CloudIcon,
  DownloadIcon,
  EditIcon,
  EyeIcon,
  EyeOffIcon,
  FileIcon,
  FilmIcon,
  FolderIcon,
  FolderPlusIcon,
  GlobeIcon,
  ImageIcon,
  MoveIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  ServerIcon,
  TrashIcon,
  UploadIcon,
} from "@/components/ObsidianIcons";
import { OBSIDIAN_TOKENS } from "@/contexts/ThemeProvider";
import { useToast } from "@/contexts/ToastProvider";
import { useTheme } from "@/hooks/useTheme";
import { useScrapeStore } from "@/store/scrapeStore";

export const Route = createFileRoute("/files")({
  component: FilesPage,
});

const VIDEO_EXTS = new Set([
  ".mp4",
  ".mkv",
  ".avi",
  ".wmv",
  ".mov",
  ".rmvb",
  ".flv",
  ".ts",
  ".m2ts",
  ".iso",
  ".strm",
  ".webm",
  ".m4v",
  ".mpg",
  ".mpeg",
]);
const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"]);
const TEXT_EXTS = new Set([".nfo", ".txt", ".srt", ".ass", ".ssa", ".vtt", ".xml", ".json", ".log", ".ini", ".md"]);

type FilterKind = "all" | "dir" | "video" | "text" | "image";

function getExt(name: string): string {
  const idx = name.lastIndexOf(".");
  return idx >= 0 ? name.slice(idx).toLowerCase() : "";
}

function formatSize(bytes?: number | null): string {
  if (bytes === undefined || bytes === null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDate(raw?: string | null): string {
  if (!raw) return "—";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function extractHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function getErrDetail(err: unknown): string {
  if (err instanceof AxiosError) {
    return (err.response?.data as { detail?: string } | undefined)?.detail || err.message;
  }
  return String(err);
}

function parseBreadcrumbs(path: string) {
  if (path.startsWith("webdav://")) {
    const rest = path.slice("webdav://".length);
    const slashIdx = rest.indexOf("/");
    const profileId = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
    const subPath = slashIdx === -1 ? "" : rest.slice(slashIdx + 1);
    const parts = subPath.split("/").filter(Boolean);
    return {
      rootLabel: `webdav://${profileId}`,
      rootTarget: `webdav://${profileId}/`,
      segments: parts.map((seg, i) => ({
        label: seg,
        target: `webdav://${profileId}/${parts.slice(0, i + 1).join("/")}`,
      })),
    };
  }
  const norm = path.replace(/\\/g, "/");
  const isWinDrive = /^[a-zA-Z]:/.test(norm);
  const parts = norm.split("/").filter(Boolean);
  if (isWinDrive && parts.length > 0) {
    const drive = parts[0];
    return {
      rootLabel: drive,
      rootTarget: `${drive}/`,
      segments: parts.slice(1).map((seg, i) => ({
        label: seg,
        target: `${drive}/${parts.slice(1, i + 2).join("/")}`,
      })),
    };
  }
  const isAbs = norm.startsWith("/");
  return {
    rootLabel: "root",
    rootTarget: isAbs ? "/" : ".",
    segments: parts.map((seg, i) => ({
      label: seg,
      target: `${isAbs ? "/" : ""}${parts.slice(0, i + 1).join("/")}`,
    })),
  };
}

interface ProfileFormState {
  editingId: string | null;
  id: string;
  name: string;
  url: string;
  username: string;
  password: string;
  root_path: string;
  verify_ssl: boolean;
  timeout: number;
  auth_type: "auto" | "basic" | "digest";
  enabled: boolean;
}

const EMPTY_PROFILE_FORM: ProfileFormState = {
  editingId: null,
  id: "",
  name: "",
  url: "",
  username: "",
  password: "",
  root_path: "/",
  verify_ssl: true,
  timeout: 30,
  auth_type: "auto",
  enabled: true,
};

function FilesPage() {
  const { resolvedMode } = useTheme();
  const muiTheme = useMuiTheme();
  const isMobile = useMediaQuery(muiTheme.breakpoints.down("md"));
  const tokens = OBSIDIAN_TOKENS[resolvedMode];
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showSuccess, showError, showInfo } = useToast();
  const privacyNonce = useScrapeStore((s) => s.privacyNonce);
  const setRunning = useScrapeStore((s) => s.setRunning);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const rootsQ = useQuery({
    queryKey: ["storageRoots"],
    queryFn: apiListStorageRoots,
    retry: false,
  });

  const [currentPath, setCurrentPath] = useState<string>("");
  const [pathInput, setPathInput] = useState<string>("");
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState<FilterKind>("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());

  // 默认定位到当前 media_path（若已配置为 webdav://）或首个可用 WebDAV / 本地根目录
  useEffect(() => {
    if (currentPath || !rootsQ.data) return;
    const { current_media_path, webdav_roots, local_roots } = rootsQ.data;
    if (current_media_path?.startsWith("webdav://")) {
      setCurrentPath(current_media_path);
      return;
    }
    const enabledWd = webdav_roots.find((r) => r.enabled);
    if (enabledWd) {
      setCurrentPath(enabledWd.path);
      return;
    }
    if (local_roots.length > 0) {
      setCurrentPath(local_roots[0].path);
    } else {
      setCurrentPath(".");
    }
  }, [currentPath, rootsQ.data]);

  useEffect(() => {
    setPathInput(currentPath);
    setSelected(new Set());
  }, [currentPath]);

  const listQ = useQuery({
    queryKey: ["filesList", currentPath],
    queryFn: () => apiListFilesUnified(currentPath),
    enabled: Boolean(currentPath),
    retry: false,
  });

  // WebDAV Profile Dialog state
  const [profileDialogOpen, setProfileDialogOpen] = useState(false);
  const [profileForm, setProfileForm] = useState<ProfileFormState>(EMPTY_PROFILE_FORM);
  const [testResult, setTestResult] = useState<WebDavTestResponse | null>(null);

  // Operations dialogs
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [mkdirName, setMkdirName] = useState("");

  const [renameTarget, setRenameTarget] = useState<UnifiedFileItem | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const [moveSources, setMoveSources] = useState<string[]>([]);
  const [moveDest, setMoveDest] = useState("");

  const [deleteTargets, setDeleteTargets] = useState<string[]>([]);

  // Text / NFO editor dialog
  const [textModalOpen, setTextModalOpen] = useState(false);
  const [textPath, setTextPath] = useState("");
  const [textName, setTextName] = useState("");
  const [textContent, setTextContent] = useState("");
  const [textLoading, setTextLoading] = useState(false);

  // Privacy-locked image preview dialog
  const [previewItem, setPreviewItem] = useState<UnifiedFileItem | null>(null);
  const [previewRevealed, setPreviewRevealed] = useState(false);
  const [previewBlobUrl, setPreviewBlobUrl] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);

  // Global H key immediately re-locks image preview
  useEffect(() => {
    if (privacyNonce > 0) {
      setPreviewRevealed(false);
    }
  }, [privacyNonce]);

  useEffect(() => {
    if (!previewItem || !previewRevealed) {
      setPreviewBlobUrl((old) => {
        if (old) URL.revokeObjectURL(old);
        return "";
      });
      return;
    }
    let active = true;
    let created = "";
    setPreviewLoading(true);
    apiFetchLocalImageUrl(previewItem.path)
      .then((blobUrl) => {
        if (active) {
          created = blobUrl;
          setPreviewBlobUrl(blobUrl);
        } else {
          URL.revokeObjectURL(blobUrl);
        }
      })
      .catch((e) => {
        if (active) showError(`加载图片预览失败: ${getErrDetail(e)}`);
      })
      .finally(() => {
        if (active) setPreviewLoading(false);
      });
    return () => {
      active = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [previewItem, previewRevealed, showError]);

  // Mutations
  const createProfileMut = useMutation({ mutationFn: apiCreateWebDavProfile });
  const updateProfileMut = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Parameters<typeof apiUpdateWebDavProfile>[1] }) =>
      apiUpdateWebDavProfile(id, body),
  });
  const deleteProfileMut = useMutation({ mutationFn: apiDeleteWebDavProfile });
  const testConnMut = useMutation({ mutationFn: apiTestWebDavConnection });
  const mkdirMut = useMutation({
    mutationFn: ({ parent, name }: { parent: string; name: string }) => apiCreateDirectory(parent, name),
  });
  const renameMut = useMutation({
    mutationFn: ({ path, newName }: { path: string; newName: string }) => apiRenameFile(path, newName),
  });
  const moveMut = useMutation({
    mutationFn: ({ sources, dest }: { sources: string[]; dest: string }) => apiMoveFiles(sources, dest, true),
  });
  const deleteMut = useMutation({ mutationFn: apiDeleteFiles });
  const saveTextMut = useMutation({
    mutationFn: ({ path, content }: { path: string; content: string }) => apiSaveTextFile(path, content),
  });
  const updateScrapeDirsMut = useMutation({ mutationFn: apiUpdateScrapeDirs });
  const scrapeSingleMut = useMutation({ mutationFn: apiScrapeSingle });
  const uploadMut = useMutation({
    mutationFn: async (files: FileList) => {
      for (const file of Array.from(files)) {
        await apiUploadFile(currentPath, file);
      }
      return files.length;
    },
  });

  const refreshAll = () => {
    queryClient.invalidateQueries({ queryKey: ["filesList", currentPath] });
    queryClient.invalidateQueries({ queryKey: ["storageRoots"] });
  };

  const items = listQ.data?.items || [];
  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      const ext = getExt(item.name);
      if (kindFilter === "dir" && item.type !== "directory") return false;
      if (kindFilter === "video" && (item.type !== "file" || !VIDEO_EXTS.has(ext))) return false;
      if (kindFilter === "text" && (item.type !== "file" || !TEXT_EXTS.has(ext))) return false;
      if (kindFilter === "image" && (item.type !== "file" || !IMAGE_EXTS.has(ext))) return false;
      if (q && !item.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [items, search, kindFilter]);

  const isWebDav = currentPath.startsWith("webdav://");
  const breadcrumbs = useMemo(() => parseBreadcrumbs(currentPath || "."), [currentPath]);
  const normPathKey = (p?: string | null) => (p || "").replace(/\\/g, "/").replace(/\/+$/, "");
  const curKey = normPathKey(currentPath);
  const currentMediaPaths = rootsQ.data?.current_media_paths || [];
  const isInMediaPaths = Boolean(curKey && currentMediaPaths.some((p) => normPathKey(p) === curKey));
  const isCurrentSuccessDir = Boolean(curKey && normPathKey(rootsQ.data?.current_success_folder) === curKey);

  const selectedDirPaths = useMemo(
    () => items.filter((i) => i.type === "directory" && selected.has(i.path)).map((i) => i.path),
    [items, selected],
  );

  // Handlers
  const openCreateProfile = () => {
    setProfileForm(EMPTY_PROFILE_FORM);
    setTestResult(null);
    setProfileDialogOpen(true);
  };

  const openEditProfile = (p: WebDavProfilePublic) => {
    setProfileForm({
      editingId: p.id,
      id: p.id,
      name: p.name,
      url: p.url,
      username: p.username,
      password: "",
      root_path: p.root_path || "/",
      verify_ssl: p.verify_ssl,
      timeout: p.timeout,
      auth_type: p.auth_type,
      enabled: p.enabled,
    });
    setTestResult(null);
    setProfileDialogOpen(true);
  };

  const handleTestFormConnection = async () => {
    setTestResult(null);
    try {
      const res = await testConnMut.mutateAsync({
        profile_id: profileForm.editingId || undefined,
        url: profileForm.url.trim(),
        username: profileForm.username,
        password: profileForm.editingId && !profileForm.password ? undefined : profileForm.password,
        root_path: profileForm.root_path || "/",
        verify_ssl: profileForm.verify_ssl,
        timeout: profileForm.timeout,
        auth_type: profileForm.auth_type,
      });
      setTestResult(res);
    } catch (e) {
      showError(`测试连接失败: ${getErrDetail(e)}`);
    }
  };

  const handleSaveProfile = async () => {
    if (!profileForm.name.trim() || !profileForm.url.trim()) {
      showError("请填写存储源名称与 WebDAV 地址");
      return;
    }
    try {
      if (profileForm.editingId) {
        await updateProfileMut.mutateAsync({
          id: profileForm.editingId,
          body: {
            name: profileForm.name.trim(),
            url: profileForm.url.trim(),
            username: profileForm.username,
            password: profileForm.password ? profileForm.password : null,
            root_path: profileForm.root_path || "/",
            verify_ssl: profileForm.verify_ssl,
            timeout: profileForm.timeout,
            auth_type: profileForm.auth_type,
            enabled: profileForm.enabled,
          },
        });
        showSuccess(`已更新 WebDAV 源「${profileForm.name}」`);
      } else {
        const created = await createProfileMut.mutateAsync({
          id: profileForm.id.trim() || null,
          name: profileForm.name.trim(),
          url: profileForm.url.trim(),
          username: profileForm.username,
          password: profileForm.password,
          root_path: profileForm.root_path || "/",
          verify_ssl: profileForm.verify_ssl,
          timeout: profileForm.timeout,
          auth_type: profileForm.auth_type,
          enabled: profileForm.enabled,
        });
        showSuccess(`已添加 WebDAV 源「${created.name}」`);
        setCurrentPath(`webdav://${created.id}/`);
      }
      setProfileDialogOpen(false);
      queryClient.invalidateQueries({ queryKey: ["storageRoots"] });
    } catch (e) {
      showError(`保存 WebDAV 源失败: ${getErrDetail(e)}`);
    }
  };

  const handleQuickTestProfile = async (p: WebDavProfilePublic) => {
    showInfo(`正在测通「${p.name}」...`);
    try {
      const res = await testConnMut.mutateAsync({ profile_id: p.id });
      if (res.ok) {
        showSuccess(`${p.name}: ${res.message}（${res.latency_ms} ms）`);
      } else {
        showError(`${p.name}: ${res.message}`);
      }
    } catch (e) {
      showError(`${p.name} 测通失败: ${getErrDetail(e)}`);
    }
  };

  const handleDeleteProfile = async (p: WebDavProfilePublic) => {
    try {
      await deleteProfileMut.mutateAsync(p.id);
      showSuccess(`已删除 WebDAV 源「${p.name}」`);
      if (currentPath.startsWith(`webdav://${p.id}`)) {
        const fallback = rootsQ.data?.local_roots[0]?.path || ".";
        setCurrentPath(fallback);
      }
      queryClient.invalidateQueries({ queryKey: ["storageRoots"] });
    } catch (e) {
      showError(`删除失败: ${getErrDetail(e)}`);
    }
  };

  const handleMkdir = async () => {
    if (!mkdirName.trim()) return;
    try {
      await mkdirMut.mutateAsync({ parent: currentPath, name: mkdirName.trim() });
      showSuccess(`已创建文件夹「${mkdirName.trim()}」`);
      setMkdirOpen(false);
      setMkdirName("");
      refreshAll();
    } catch (e) {
      showError(`创建失败: ${getErrDetail(e)}`);
    }
  };

  const handleRename = async () => {
    if (!renameTarget || !renameValue.trim()) return;
    try {
      await renameMut.mutateAsync({ path: renameTarget.path, newName: renameValue.trim() });
      showSuccess(`已重命名为「${renameValue.trim()}」`);
      setRenameTarget(null);
      refreshAll();
    } catch (e) {
      showError(`重命名失败: ${getErrDetail(e)}`);
    }
  };

  const handleMoveConfirm = async () => {
    if (moveSources.length === 0 || !moveDest.trim()) return;
    try {
      const res = await moveMut.mutateAsync({ sources: moveSources, dest: moveDest.trim() });
      showSuccess(res.message);
      setMoveSources([]);
      setSelected(new Set());
      refreshAll();
    } catch (e) {
      showError(`移动失败: ${getErrDetail(e)}`);
    }
  };

  const handleDeleteConfirm = async () => {
    if (deleteTargets.length === 0) return;
    try {
      const res = await deleteMut.mutateAsync(deleteTargets);
      showSuccess(res.message);
      setDeleteTargets([]);
      setSelected(new Set());
      refreshAll();
    } catch (e) {
      showError(`删除失败: ${getErrDetail(e)}`);
    }
  };

  const handleOpenText = async (item: UnifiedFileItem) => {
    setTextModalOpen(true);
    setTextPath(item.path);
    setTextName(item.name);
    setTextContent("");
    setTextLoading(true);
    try {
      const res = await apiReadTextFile(item.path);
      setTextContent(res.content);
    } catch (e) {
      showError(`读取文件失败: ${getErrDetail(e)}`);
      setTextModalOpen(false);
    } finally {
      setTextLoading(false);
    }
  };

  const handleSaveText = async () => {
    try {
      await saveTextMut.mutateAsync({ path: textPath, content: textContent });
      showSuccess(`已保存「${textName}」`);
      setTextModalOpen(false);
      refreshAll();
    } catch (e) {
      showError(`保存失败: ${getErrDetail(e)}`);
    }
  };

  const handleUpdateScrapeDirs = async (body: UpdateScrapeDirsBody, successFallback: string) => {
    try {
      const res = await updateScrapeDirsMut.mutateAsync(body);
      showSuccess(res.message || successFallback);
      queryClient.invalidateQueries({ queryKey: ["storageRoots"] });
      queryClient.invalidateQueries({ queryKey: getCurrentConfigQueryKey() });
    } catch (e) {
      showError(`更新目录配置失败: ${getErrDetail(e)}`);
    }
  };

  const handleSingleScrape = async (item: UnifiedFileItem) => {
    showInfo(`正在启动单文件刮削: ${item.name}...`);
    try {
      await scrapeSingleMut.mutateAsync({ path: item.path });
      setRunning(true);
      showSuccess(`已开始远程/单文件刮削「${item.name}」，可前往工作台或实时日志查看进度`);
    } catch (e) {
      showError(`启动单文件刮削失败: ${getErrDetail(e)}`);
    }
  };

  const handleUploadChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    showInfo(`正在上传 ${files.length} 个文件...`);
    try {
      const count = await uploadMut.mutateAsync(files);
      showSuccess(`已成功上传 ${count} 个文件`);
      refreshAll();
    } catch (err) {
      showError(`上传失败: ${getErrDetail(err)}`);
    } finally {
      e.target.value = "";
    }
  };

  const toggleSelect = (p: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  };

  const allSelected = filteredItems.length > 0 && filteredItems.every((i) => selected.has(i.path));
  const toggleSelectAll = () => {
    if (allSelected) {
      setSelected(new Set());
    } else {
      setSelected(new Set(filteredItems.map((i) => i.path)));
    }
  };

  const localRoots = rootsQ.data?.local_roots || [];
  const webdavProfiles = rootsQ.data?.webdav_profiles || [];

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2, height: "100%" }}>
      {/* Header */}
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 1.5 }}>
        <Box>
          <Typography variant="h6" sx={{ fontWeight: 600, fontSize: "1.05rem", letterSpacing: "-0.015em" }}>
            文件管理 · NAS WebDAV 远程存储
          </Typography>
          <Typography variant="caption" color="text.secondary">
            原生接入 NAS WebDAV，支持服务端零流量移动/重命名、在线编辑 NFO 与直接远程刮削整理
          </Typography>
        </Box>
        <Box sx={{ display: "flex", gap: 1 }}>
          <Button
            variant="outlined"
            size="small"
            startIcon={<PlusIcon sx={{ fontSize: 15 }} />}
            onClick={openCreateProfile}
          >
            添加 WebDAV 源
          </Button>
          <Button variant="outlined" size="small" onClick={() => navigate({ to: "/" })}>
            前往工作台
          </Button>
        </Box>
      </Box>

      {/* Main Two-Pane Layout */}
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr", md: "260px minmax(0, 1fr)" },
          gap: 2,
          alignItems: "start",
        }}
      >
        {/* Left Rail: Storage Sources */}
        <Paper sx={{ p: 1.5, display: "flex", flexDirection: "column", gap: 1.5 }}>
          <Box>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", px: 0.75, mb: 0.75 }}>
              <Typography variant="caption" sx={{ fontWeight: 600, color: "text.secondary", letterSpacing: "0.04em" }}>
                WEBDAV NAS 源 ({webdavProfiles.length})
              </Typography>
              <Tooltip title="新增 NAS WebDAV 源">
                <IconButton size="small" onClick={openCreateProfile}>
                  <PlusIcon sx={{ fontSize: 14 }} />
                </IconButton>
              </Tooltip>
            </Box>

            {webdavProfiles.length === 0 ? (
              <Box
                sx={{
                  p: 1.5,
                  borderRadius: 1.5,
                  border: `1px dashed ${tokens.borderStrong}`,
                  textAlign: "center",
                }}
              >
                <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 1 }}>
                  尚未配置 NAS WebDAV 源
                </Typography>
                <Button
                  size="small"
                  variant="contained"
                  onClick={openCreateProfile}
                  startIcon={<PlusIcon sx={{ fontSize: 14 }} />}
                >
                  立即接入 NAS
                </Button>
              </Box>
            ) : (
              <Box sx={{ display: "flex", flexDirection: "column", gap: 0.75 }}>
                {webdavProfiles.map((p) => {
                  const active = currentPath.startsWith(`webdav://${p.id}/`) || currentPath === `webdav://${p.id}`;
                  return (
                    <Box
                      key={p.id}
                      onClick={() => {
                        if (p.enabled) setCurrentPath(`webdav://${p.id}/`);
                      }}
                      sx={{
                        p: 1,
                        borderRadius: 1.5,
                        cursor: p.enabled ? "pointer" : "not-allowed",
                        opacity: p.enabled ? 1 : 0.55,
                        border: `1px solid ${active ? tokens.borderStrong : tokens.border}`,
                        bgcolor: active ? tokens.active : "transparent",
                        transition: "border-color 140ms, background-color 140ms",
                        "&:hover": {
                          borderColor: tokens.borderStrong,
                          bgcolor: active ? tokens.active : tokens.hover,
                        },
                      }}
                    >
                      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 0.5 }}>
                        <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
                          <CloudIcon
                            sx={{ fontSize: 15, color: active ? tokens.accent : "text.secondary", flexShrink: 0 }}
                          />
                          <Typography variant="body2" noWrap sx={{ fontWeight: 500, fontSize: "0.82rem" }}>
                            {p.name}
                          </Typography>
                        </Box>
                        <Box sx={{ display: "flex", alignItems: "center" }} onClick={(e) => e.stopPropagation()}>
                          <Tooltip title="测通">
                            <IconButton size="small" onClick={() => handleQuickTestProfile(p)}>
                              <GlobeIcon sx={{ fontSize: 13 }} />
                            </IconButton>
                          </Tooltip>
                          <Tooltip title="编辑">
                            <IconButton size="small" onClick={() => openEditProfile(p)}>
                              <EditIcon sx={{ fontSize: 13 }} />
                            </IconButton>
                          </Tooltip>
                          <Tooltip title="删除">
                            <IconButton size="small" onClick={() => handleDeleteProfile(p)}>
                              <TrashIcon sx={{ fontSize: 13 }} />
                            </IconButton>
                          </Tooltip>
                        </Box>
                      </Box>
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        noWrap
                        className="mono"
                        sx={{ display: "block", fontSize: "0.7rem", mt: 0.25 }}
                      >
                        {extractHost(p.url)}
                        {p.root_path && p.root_path !== "/" ? p.root_path : ""}
                      </Typography>
                    </Box>
                  );
                })}
              </Box>
            )}
          </Box>

          <Divider />

          <Box>
            <Typography
              variant="caption"
              sx={{
                fontWeight: 600,
                color: "text.secondary",
                letterSpacing: "0.04em",
                px: 0.75,
                display: "block",
                mb: 0.75,
              }}
            >
              本地安全目录 ({localRoots.length})
            </Typography>
            <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5 }}>
              {localRoots.map((r) => {
                const active = !isWebDav && currentPath.replace(/\\/g, "/").startsWith(r.path.replace(/\\/g, "/"));
                return (
                  <Box
                    key={r.id}
                    onClick={() => setCurrentPath(r.path)}
                    sx={{
                      px: 1,
                      py: 0.85,
                      borderRadius: 1.5,
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      gap: 0.75,
                      border: `1px solid ${active ? tokens.borderStrong : "transparent"}`,
                      bgcolor: active ? tokens.active : "transparent",
                      "&:hover": { bgcolor: active ? tokens.active : tokens.hover },
                    }}
                  >
                    <ServerIcon
                      sx={{ fontSize: 15, color: active ? tokens.accent : "text.secondary", flexShrink: 0 }}
                    />
                    <Box sx={{ minWidth: 0 }}>
                      <Typography variant="body2" noWrap sx={{ fontSize: "0.8rem", fontWeight: active ? 600 : 400 }}>
                        {r.name}
                      </Typography>
                      <Typography
                        variant="caption"
                        color="text.disabled"
                        noWrap
                        className="mono"
                        sx={{ display: "block", fontSize: "0.68rem" }}
                      >
                        {r.path}
                      </Typography>
                    </Box>
                  </Box>
                );
              })}
            </Box>
          </Box>
        </Paper>

        {/* Right Workspace: File Manager */}
        <Paper sx={{ p: 2, display: "flex", flexDirection: "column", gap: 1.5, minWidth: 0 }}>
          {/* Path & Scrape Target Bar */}
          <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1 }}>
            <Chip
              size="small"
              icon={isWebDav ? <CloudIcon sx={{ fontSize: 13 }} /> : <ServerIcon sx={{ fontSize: 13 }} />}
              label={isWebDav ? "WebDAV 远程" : "本地存储"}
              color={isWebDav ? "primary" : "default"}
              variant={isWebDav ? "filled" : "outlined"}
              sx={{ height: 24, fontSize: "0.72rem" }}
            />
            <Box
              component="form"
              onSubmit={(e) => {
                e.preventDefault();
                if (pathInput.trim()) setCurrentPath(pathInput.trim());
              }}
              sx={{ display: "flex", flex: 1, minWidth: 220, gap: 0.75 }}
            >
              <TextField
                size="small"
                fullWidth
                value={pathInput}
                onChange={(e) => setPathInput(e.target.value)}
                placeholder="输入本地路径或 webdav://<源ID>/路径"
                slotProps={{ input: { className: "mono", sx: { fontSize: "0.78rem" } } }}
              />
              <Button type="submit" variant="outlined" size="small">
                前往
              </Button>
            </Box>
            <Tooltip title="刷新当前目录">
              <IconButton size="small" onClick={() => listQ.refetch()}>
                <RefreshIcon sx={{ fontSize: 16 }} />
              </IconButton>
            </Tooltip>
          </Box>

          {/* Directory Role Quick-Assign Bar */}
          <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 0.75 }}>
            {isInMediaPaths ? (
              <Chip
                size="small"
                label="已在待刮削目录"
                color="success"
                variant="outlined"
                onDelete={() => handleUpdateScrapeDirs({ remove_media_paths: [currentPath] }, "已从待刮削目录移除")}
                sx={{ height: 26, fontSize: "0.72rem" }}
              />
            ) : (
              <Button
                variant="contained"
                size="small"
                disabled={!currentPath || updateScrapeDirsMut.isPending}
                onClick={() => handleUpdateScrapeDirs({ add_media_paths: [currentPath] }, "已加入待刮削目录")}
                startIcon={<PlusIcon sx={{ fontSize: 13 }} />}
                sx={{ height: 26, fontSize: "0.73rem" }}
              >
                加入刮削目录
              </Button>
            )}

            {isCurrentSuccessDir ? (
              <Chip
                size="small"
                label="当前成功目录"
                color="primary"
                variant="filled"
                sx={{ height: 26, fontSize: "0.72rem" }}
              />
            ) : (
              <Button
                variant="outlined"
                size="small"
                disabled={!currentPath || updateScrapeDirsMut.isPending}
                onClick={() => handleUpdateScrapeDirs({ success_output_folder: currentPath }, "已设为整理成功目录")}
                sx={{ height: 26, fontSize: "0.73rem" }}
              >
                设为成功目录
              </Button>
            )}

            <Typography variant="caption" color="text.disabled" className="mono" sx={{ ml: "auto" }}>
              已选刮削源 {currentMediaPaths.length} 个
            </Typography>
          </Box>

          {/* Breadcrumb Bar */}
          <Box
            sx={{
              px: 1.25,
              py: 0.65,
              borderRadius: 1.5,
              bgcolor: tokens.surfaceSubtle,
              border: `1px solid ${tokens.border}`,
              overflowX: "auto",
            }}
          >
            <Breadcrumbs sx={{ fontSize: "0.75rem", flexWrap: "nowrap" }}>
              <Link
                underline="hover"
                color={breadcrumbs.segments.length === 0 ? "text.primary" : "text.secondary"}
                href="#"
                className="mono"
                onClick={(e) => {
                  e.preventDefault();
                  setCurrentPath(breadcrumbs.rootTarget);
                }}
              >
                {breadcrumbs.rootLabel}
              </Link>
              {breadcrumbs.segments.map((seg, i) => (
                <Link
                  key={seg.target}
                  underline="hover"
                  color={i === breadcrumbs.segments.length - 1 ? "text.primary" : "text.secondary"}
                  href="#"
                  className="mono"
                  onClick={(e) => {
                    e.preventDefault();
                    setCurrentPath(seg.target);
                  }}
                >
                  {seg.label}
                </Link>
              ))}
            </Breadcrumbs>
          </Box>

          {/* Action Toolbar */}
          <Box
            sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 1 }}
          >
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, flexWrap: "wrap" }}>
              <TextField
                size="small"
                placeholder="筛选文件名..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                sx={{ width: 185 }}
                slotProps={{
                  input: {
                    startAdornment: (
                      <InputAdornment position="start">
                        <SearchIcon sx={{ fontSize: 14, color: "text.disabled" }} />
                      </InputAdornment>
                    ),
                  },
                }}
              />
              {(
                [
                  ["all", "全部"],
                  ["dir", "目录"],
                  ["video", "视频"],
                  ["text", "NFO/文本"],
                  ["image", "图片"],
                ] as const
              ).map(([k, label]) => (
                <Chip
                  key={k}
                  size="small"
                  label={label}
                  variant={kindFilter === k ? "filled" : "outlined"}
                  color={kindFilter === k ? "primary" : "default"}
                  onClick={() => setKindFilter(k)}
                  sx={{ height: 24, fontSize: "0.72rem" }}
                />
              ))}
            </Box>

            <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, flexWrap: "wrap" }}>
              <input ref={fileInputRef} type="file" multiple hidden onChange={handleUploadChange} />
              <Button
                size="small"
                variant="outlined"
                startIcon={<FolderPlusIcon sx={{ fontSize: 15 }} />}
                onClick={() => {
                  setMkdirName("");
                  setMkdirOpen(true);
                }}
              >
                新建文件夹
              </Button>
              <Button
                size="small"
                variant="outlined"
                disabled={uploadMut.isPending}
                startIcon={<UploadIcon sx={{ fontSize: 15 }} />}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploadMut.isPending ? "上传中..." : "上传文件"}
              </Button>
              {selected.size > 0 && (
                <>
                  {selectedDirPaths.length > 0 && (
                    <Button
                      size="small"
                      variant="contained"
                      disabled={updateScrapeDirsMut.isPending}
                      startIcon={<PlusIcon sx={{ fontSize: 13 }} />}
                      onClick={() => {
                        handleUpdateScrapeDirs(
                          { add_media_paths: selectedDirPaths },
                          `已批量加入 ${selectedDirPaths.length} 个待刮削目录`,
                        );
                        setSelected(new Set());
                      }}
                    >
                      批量加入刮削 ({selectedDirPaths.length})
                    </Button>
                  )}
                  <Button
                    size="small"
                    variant="outlined"
                    startIcon={<MoveIcon sx={{ fontSize: 14 }} />}
                    onClick={() => {
                      setMoveSources(Array.from(selected));
                      setMoveDest(currentPath);
                    }}
                  >
                    移动 ({selected.size})
                  </Button>
                  <Button
                    size="small"
                    variant="outlined"
                    color="error"
                    startIcon={<TrashIcon sx={{ fontSize: 14 }} />}
                    onClick={() => setDeleteTargets(Array.from(selected))}
                  >
                    删除 ({selected.size})
                  </Button>
                </>
              )}
            </Box>
          </Box>

          {/* Status / Error */}
          {listQ.isLoading && (
            <Box sx={{ display: "flex", justifyContent: "center", py: 6 }}>
              <CircularProgress size={22} />
            </Box>
          )}

          {listQ.error && (
            <Alert
              severity="error"
              action={
                <Button size="small" color="inherit" onClick={() => listQ.refetch()}>
                  重试
                </Button>
              }
            >
              {getErrDetail(listQ.error)}
            </Alert>
          )}

          {/* File Table (Desktop) / Compact Touch Cards (Mobile) */}
          {!listQ.isLoading && !listQ.error && isMobile ? (
            <Box
              sx={{
                border: `1px solid ${tokens.border}`,
                borderRadius: 1.5,
                maxHeight: "calc(100dvh - 340px)",
                minHeight: 220,
                overflowY: "auto",
                p: 1,
                display: "flex",
                flexDirection: "column",
                gap: 0.85,
              }}
            >
              {filteredItems.length === 0 ? (
                <Typography variant="caption" color="text.disabled" sx={{ py: 5, textAlign: "center" }}>
                  {items.length === 0 ? "当前目录为空" : "没有匹配当前筛选条件的文件"}
                </Typography>
              ) : (
                filteredItems.map((item) => {
                  const ext = getExt(item.name);
                  const isDir = item.type === "directory";
                  const isVideo = !isDir && VIDEO_EXTS.has(ext);
                  const isImage = !isDir && IMAGE_EXTS.has(ext);
                  const isText = !isDir && TEXT_EXTS.has(ext);
                  const checked = selected.has(item.path);
                  return (
                    <Box
                      key={item.path}
                      sx={{
                        p: 1.1,
                        borderRadius: 1.5,
                        border: `1px solid ${checked ? tokens.borderStrong : tokens.border}`,
                        bgcolor: checked ? tokens.active : tokens.surfaceSubtle,
                        display: "flex",
                        flexDirection: "column",
                        gap: 0.6,
                      }}
                    >
                      <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
                        <Checkbox
                          size="small"
                          checked={checked}
                          onChange={() => toggleSelect(item.path)}
                          sx={{ p: 0.35 }}
                        />
                        <Box
                          onClick={() => {
                            if (isDir) setCurrentPath(item.path);
                            else if (isText) handleOpenText(item);
                            else if (isImage) {
                              setPreviewItem(item);
                              setPreviewRevealed(false);
                            }
                          }}
                          sx={{
                            display: "flex",
                            alignItems: "center",
                            gap: 0.85,
                            flex: 1,
                            minWidth: 0,
                            cursor: isDir || isText || isImage ? "pointer" : "default",
                          }}
                        >
                          {isDir ? (
                            <FolderIcon sx={{ fontSize: 17, color: tokens.accent, flexShrink: 0 }} />
                          ) : isVideo ? (
                            <FilmIcon sx={{ fontSize: 17, color: tokens.ok, flexShrink: 0 }} />
                          ) : isImage ? (
                            <ImageIcon sx={{ fontSize: 17, color: tokens.warn, flexShrink: 0 }} />
                          ) : (
                            <FileIcon sx={{ fontSize: 17, color: "text.secondary", flexShrink: 0 }} />
                          )}
                          <Typography
                            variant="body2"
                            noWrap
                            className={isDir ? undefined : "mono"}
                            sx={{ fontSize: "0.82rem", fontWeight: isDir ? 600 : 450 }}
                          >
                            {item.name}
                          </Typography>
                        </Box>
                      </Box>

                      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", pl: 3.5 }}>
                        <Typography variant="caption" color="text.disabled" className="mono">
                          {isDir ? "文件夹" : formatSize(item.size)}
                        </Typography>
                        <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.35 }}>
                          {isVideo && (
                            <IconButton size="small" color="primary" onClick={() => handleSingleScrape(item)}>
                              <PlayIcon sx={{ fontSize: 14 }} />
                            </IconButton>
                          )}
                          {isText && (
                            <IconButton size="small" onClick={() => handleOpenText(item)}>
                              <EditIcon sx={{ fontSize: 14 }} />
                            </IconButton>
                          )}
                          {isImage && (
                            <IconButton
                              size="small"
                              onClick={() => {
                                setPreviewItem(item);
                                setPreviewRevealed(false);
                              }}
                            >
                              <EyeIcon sx={{ fontSize: 14 }} />
                            </IconButton>
                          )}
                          <IconButton
                            size="small"
                            onClick={() => {
                              setRenameTarget(item);
                              setRenameValue(item.name);
                            }}
                          >
                            <EditIcon sx={{ fontSize: 14 }} />
                          </IconButton>
                          <IconButton
                            size="small"
                            onClick={() => {
                              setMoveSources([item.path]);
                              setMoveDest(currentPath);
                            }}
                          >
                            <MoveIcon sx={{ fontSize: 14 }} />
                          </IconButton>
                          <IconButton size="small" color="error" onClick={() => setDeleteTargets([item.path])}>
                            <TrashIcon sx={{ fontSize: 14 }} />
                          </IconButton>
                        </Box>
                      </Box>
                    </Box>
                  );
                })
              )}
            </Box>
          ) : !listQ.isLoading && !listQ.error && (
            <TableContainer
              sx={{
                border: `1px solid ${tokens.border}`,
                borderRadius: 1.5,
                maxHeight: "calc(100vh - 330px)",
                overflowX: "hidden",
              }}
            >
              <Table
                size="small"
                stickyHeader
                sx={{
                  tableLayout: "fixed",
                  width: "100%",
                  "& .MuiTableCell-root": { py: 0.85, px: 1.25 },
                }}
              >
                <TableHead>
                  <TableRow>
                    <TableCell padding="checkbox" sx={{ width: 42, px: "6px !important" }}>
                      <Checkbox
                        size="small"
                        checked={allSelected}
                        indeterminate={selected.size > 0 && !allSelected}
                        onChange={toggleSelectAll}
                      />
                    </TableCell>
                    <TableCell>名称</TableCell>
                    <TableCell align="right" sx={{ width: 84 }}>
                      大小
                    </TableCell>
                    <TableCell sx={{ width: 138 }}>修改时间</TableCell>
                    <TableCell align="right" sx={{ width: 156 }}>
                      操作
                    </TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {filteredItems.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={5} align="center" sx={{ py: 5 }}>
                        <Typography variant="caption" color="text.disabled">
                          {items.length === 0 ? "当前目录为空" : "没有匹配当前筛选条件的文件"}
                        </Typography>
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredItems.map((item) => {
                      const ext = getExt(item.name);
                      const isDir = item.type === "directory";
                      const isVideo = !isDir && VIDEO_EXTS.has(ext);
                      const isImage = !isDir && IMAGE_EXTS.has(ext);
                      const isText = !isDir && TEXT_EXTS.has(ext);
                      const checked = selected.has(item.path);

                      return (
                        <TableRow key={item.path} hover selected={checked}>
                          <TableCell padding="checkbox" sx={{ px: "6px !important" }}>
                            <Checkbox size="small" checked={checked} onChange={() => toggleSelect(item.path)} />
                          </TableCell>
                          <TableCell sx={{ overflow: "hidden" }}>
                            <Box
                              onClick={() => {
                                if (isDir) setCurrentPath(item.path);
                                else if (isText) handleOpenText(item);
                                else if (isImage) {
                                  setPreviewItem(item);
                                  setPreviewRevealed(false);
                                }
                              }}
                              sx={{
                                display: "flex",
                                alignItems: "center",
                                gap: 1,
                                cursor: isDir || isText || isImage ? "pointer" : "default",
                                minWidth: 0,
                              }}
                            >
                              {isDir ? (
                                <FolderIcon sx={{ fontSize: 16, color: tokens.accent, flexShrink: 0 }} />
                              ) : isVideo ? (
                                <FilmIcon sx={{ fontSize: 16, color: tokens.ok, flexShrink: 0 }} />
                              ) : isImage ? (
                                <ImageIcon sx={{ fontSize: 16, color: tokens.warn, flexShrink: 0 }} />
                              ) : (
                                <FileIcon sx={{ fontSize: 16, color: "text.secondary", flexShrink: 0 }} />
                              )}
                              <Typography
                                variant="body2"
                                noWrap
                                className={isDir ? undefined : "mono"}
                                sx={{
                                  fontSize: "0.8rem",
                                  fontWeight: isDir ? 500 : 400,
                                  "&:hover": isDir || isText || isImage ? { color: tokens.accent } : undefined,
                                }}
                              >
                                {item.name}
                              </Typography>
                            </Box>
                          </TableCell>
                          <TableCell align="right">
                            <Typography variant="caption" color="text.secondary" className="mono">
                              {isDir ? "—" : formatSize(item.size)}
                            </Typography>
                          </TableCell>
                          <TableCell>
                            <Typography variant="caption" color="text.secondary" className="mono">
                              {formatDate(item.last_modified)}
                            </Typography>
                          </TableCell>
                          <TableCell align="right">
                            <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.25 }}>
                              {isVideo && (
                                <Tooltip title="立即单文件刮削此视频">
                                  <IconButton size="small" color="primary" onClick={() => handleSingleScrape(item)}>
                                    <PlayIcon sx={{ fontSize: 13 }} />
                                  </IconButton>
                                </Tooltip>
                              )}
                              {isText && (
                                <Tooltip title="在线编辑 NFO/文本">
                                  <IconButton size="small" onClick={() => handleOpenText(item)}>
                                    <EditIcon sx={{ fontSize: 14 }} />
                                  </IconButton>
                                </Tooltip>
                              )}
                              {isImage && (
                                <Tooltip title="安全预览（默认隐藏）">
                                  <IconButton
                                    size="small"
                                    onClick={() => {
                                      setPreviewItem(item);
                                      setPreviewRevealed(false);
                                    }}
                                  >
                                    <EyeIcon sx={{ fontSize: 14 }} />
                                  </IconButton>
                                </Tooltip>
                              )}
                              <Tooltip title="重命名">
                                <IconButton
                                  size="small"
                                  onClick={() => {
                                    setRenameTarget(item);
                                    setRenameValue(item.name);
                                  }}
                                >
                                  <EditIcon sx={{ fontSize: 14 }} />
                                </IconButton>
                              </Tooltip>
                              <Tooltip title="移动到...">
                                <IconButton
                                  size="small"
                                  onClick={() => {
                                    setMoveSources([item.path]);
                                    setMoveDest(currentPath);
                                  }}
                                >
                                  <MoveIcon sx={{ fontSize: 14 }} />
                                </IconButton>
                              </Tooltip>
                              {!isDir && (
                                <Tooltip title="下载到本地">
                                  <IconButton
                                    size="small"
                                    onClick={() =>
                                      apiDownloadFile(item.path, item.name).catch((e) =>
                                        showError(`下载失败: ${getErrDetail(e)}`),
                                      )
                                    }
                                  >
                                    <DownloadIcon sx={{ fontSize: 14 }} />
                                  </IconButton>
                                </Tooltip>
                              )}
                              <Tooltip title="删除">
                                <IconButton size="small" color="error" onClick={() => setDeleteTargets([item.path])}>
                                  <TrashIcon sx={{ fontSize: 14 }} />
                                </IconButton>
                              </Tooltip>
                            </Box>
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
            </TableContainer>
          )}

          {/* Footer stats */}
          {!listQ.isLoading && !listQ.error && (
            <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <Typography variant="caption" color="text.secondary" className="mono">
                共 {filteredItems.length} 项
                {listQ.data && listQ.data.total > items.length
                  ? `（总计 ${listQ.data.total} 项，已截断显示前 1000 项）`
                  : ""}
              </Typography>
              {isWebDav && (
                <Typography variant="caption" color="text.disabled">
                  提示：同 WebDAV 源内移动/重命名/刮削整理均通过 NAS 服务端原生 MOVE 执行，不消耗本地带宽
                </Typography>
              )}
            </Box>
          )}
        </Paper>
      </Box>

      {/* Dialog 1: Create / Edit WebDAV Profile */}
      <Dialog open={profileDialogOpen} onClose={() => setProfileDialogOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          {profileForm.editingId ? "编辑 WebDAV NAS 存储源" : "添加 WebDAV NAS 存储源"}
          <IconButton size="small" onClick={() => setProfileDialogOpen(false)}>
            <CloseIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ display: "flex", flexDirection: "column", gap: 1.75, pt: "12px !important" }}>
          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1.5 }}>
            <TextField
              size="small"
              label="存储源名称 *"
              placeholder="如：群晖 NAS 媒体库"
              value={profileForm.name}
              onChange={(e) => setProfileForm((f) => ({ ...f, name: e.target.value }))}
            />
            <TextField
              size="small"
              label="自定义 ID（可选）"
              placeholder="如：synology-nas（留空自动生成）"
              disabled={Boolean(profileForm.editingId)}
              value={profileForm.id}
              onChange={(e) => setProfileForm((f) => ({ ...f, id: e.target.value }))}
              slotProps={{ input: { className: "mono" } }}
            />
          </Box>

          <TextField
            size="small"
            label="WebDAV 服务地址 *"
            placeholder="https://nas.example.com:5006 或 http://192.168.1.10:5005/dav"
            value={profileForm.url}
            onChange={(e) => setProfileForm((f) => ({ ...f, url: e.target.value }))}
            slotProps={{ input: { className: "mono" } }}
          />

          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1.5 }}>
            <TextField
              size="small"
              label="用户名"
              value={profileForm.username}
              onChange={(e) => setProfileForm((f) => ({ ...f, username: e.target.value }))}
            />
            <TextField
              size="small"
              type="password"
              label="密码"
              placeholder={profileForm.editingId ? "留空则保持原密码不变" : "WebDAV 登录密码"}
              value={profileForm.password}
              onChange={(e) => setProfileForm((f) => ({ ...f, password: e.target.value }))}
            />
          </Box>

          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 130px 110px" }, gap: 1.5 }}>
            <TextField
              size="small"
              label="逻辑根目录"
              placeholder="/"
              value={profileForm.root_path}
              onChange={(e) => setProfileForm((f) => ({ ...f, root_path: e.target.value }))}
              slotProps={{ input: { className: "mono" } }}
            />
            <TextField
              select
              size="small"
              label="认证方式"
              value={profileForm.auth_type}
              onChange={(e) =>
                setProfileForm((f) => ({ ...f, auth_type: e.target.value as "auto" | "basic" | "digest" }))
              }
            >
              <MenuItem value="auto">自动探测</MenuItem>
              <MenuItem value="basic">Basic</MenuItem>
              <MenuItem value="digest">Digest</MenuItem>
            </TextField>
            <TextField
              size="small"
              type="number"
              label="超时 (秒)"
              value={profileForm.timeout}
              onChange={(e) => setProfileForm((f) => ({ ...f, timeout: Number(e.target.value) || 30 }))}
            />
          </Box>

          <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap" }}>
            <FormControlLabel
              control={
                <Switch
                  size="small"
                  checked={profileForm.verify_ssl}
                  onChange={(_, v) => setProfileForm((f) => ({ ...f, verify_ssl: v }))}
                />
              }
              label={<Typography variant="caption">校验 HTTPS 证书（自签名证书请关闭）</Typography>}
            />
            <FormControlLabel
              control={
                <Switch
                  size="small"
                  checked={profileForm.enabled}
                  onChange={(_, v) => setProfileForm((f) => ({ ...f, enabled: v }))}
                />
              }
              label={<Typography variant="caption">启用此存储源</Typography>}
            />
          </Box>

          {testResult && (
            <Alert severity={testResult.ok ? "success" : "error"} sx={{ py: 0.5 }}>
              <Typography variant="caption" sx={{ display: "block", fontWeight: 600 }}>
                {testResult.message}
              </Typography>
              <Typography variant="caption" className="mono" color="text.secondary">
                HTTP {testResult.status_code || "ERR"} · {testResult.latency_ms} ms
                {testResult.server ? ` · ${testResult.server}` : ""}
              </Typography>
            </Alert>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, justifyContent: "space-between" }}>
          <Button
            variant="outlined"
            size="small"
            disabled={testConnMut.isPending || !profileForm.url.trim()}
            onClick={handleTestFormConnection}
            startIcon={<GlobeIcon sx={{ fontSize: 15 }} />}
          >
            {testConnMut.isPending ? "测通中..." : "测试连接"}
          </Button>
          <Box sx={{ display: "flex", gap: 1 }}>
            <Button size="small" onClick={() => setProfileDialogOpen(false)}>
              取消
            </Button>
            <Button
              variant="contained"
              size="small"
              disabled={createProfileMut.isPending || updateProfileMut.isPending}
              onClick={handleSaveProfile}
            >
              保存
            </Button>
          </Box>
        </DialogActions>
      </Dialog>

      {/* Dialog 2: Mkdir */}
      <Dialog open={mkdirOpen} onClose={() => setMkdirOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle>新建文件夹</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            size="small"
            label="文件夹名称"
            value={mkdirName}
            onChange={(e) => setMkdirName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleMkdir();
            }}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button size="small" onClick={() => setMkdirOpen(false)}>
            取消
          </Button>
          <Button
            size="small"
            variant="contained"
            onClick={handleMkdir}
            disabled={!mkdirName.trim() || mkdirMut.isPending}
          >
            创建
          </Button>
        </DialogActions>
      </Dialog>

      {/* Dialog 3: Rename */}
      <Dialog open={Boolean(renameTarget)} onClose={() => setRenameTarget(null)} maxWidth="xs" fullWidth>
        <DialogTitle>重命名</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            size="small"
            label="新名称"
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleRename();
            }}
            slotProps={{ input: { className: "mono" } }}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button size="small" onClick={() => setRenameTarget(null)}>
            取消
          </Button>
          <Button
            size="small"
            variant="contained"
            onClick={handleRename}
            disabled={!renameValue.trim() || renameMut.isPending}
          >
            确认重命名
          </Button>
        </DialogActions>
      </Dialog>

      {/* Dialog 4: Move */}
      <Dialog open={moveSources.length > 0} onClose={() => setMoveSources([])} maxWidth="sm" fullWidth>
        <DialogTitle>移动 {moveSources.length} 项到目标目录</DialogTitle>
        <DialogContent sx={{ display: "flex", flexDirection: "column", gap: 1.5, pt: "10px !important" }}>
          <TextField
            size="small"
            fullWidth
            label="目标目录路径"
            value={moveDest}
            onChange={(e) => setMoveDest(e.target.value)}
            slotProps={{ input: { className: "mono" } }}
          />
          <FileBrowser
            initialPath={currentPath}
            selectionType="directory"
            showStorageSwitcher={false}
            onSelect={(paths) => {
              if (paths[0]) setMoveDest(paths[0]);
            }}
          />
        </DialogContent>
        <DialogActions>
          <Button size="small" onClick={() => setMoveSources([])}>
            取消
          </Button>
          <Button
            size="small"
            variant="contained"
            onClick={handleMoveConfirm}
            disabled={!moveDest.trim() || moveMut.isPending}
          >
            确认移动
          </Button>
        </DialogActions>
      </Dialog>

      {/* Dialog 5: Delete Confirmation */}
      <Dialog open={deleteTargets.length > 0} onClose={() => setDeleteTargets([])} maxWidth="xs" fullWidth>
        <DialogTitle>确认删除 {deleteTargets.length} 项？</DialogTitle>
        <DialogContent>
          <Alert severity="warning" sx={{ mb: 1.5 }}>
            此操作将直接从{isWebDav ? " NAS WebDAV 服务器" : "本地磁盘"}永久删除选中文件/目录，不可恢复。
          </Alert>
          <Box sx={{ maxHeight: 160, overflow: "auto", p: 1, bgcolor: tokens.surfaceSubtle, borderRadius: 1 }}>
            {deleteTargets.map((p) => (
              <Typography key={p} variant="caption" className="mono" sx={{ display: "block" }}>
                {p}
              </Typography>
            ))}
          </Box>
        </DialogContent>
        <DialogActions>
          <Button size="small" onClick={() => setDeleteTargets([])}>
            取消
          </Button>
          <Button
            size="small"
            variant="contained"
            color="error"
            onClick={handleDeleteConfirm}
            disabled={deleteMut.isPending}
          >
            永久删除
          </Button>
        </DialogActions>
      </Dialog>

      {/* Dialog 6: Text / NFO Editor */}
      <Dialog open={textModalOpen} onClose={() => setTextModalOpen(false)} maxWidth="md" fullWidth>
        <DialogTitle sx={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="subtitle2" noWrap>
              在线编辑 · {textName}
            </Typography>
            <Typography variant="caption" color="text.secondary" className="mono" noWrap sx={{ display: "block" }}>
              {textPath}
            </Typography>
          </Box>
          <IconButton size="small" onClick={() => setTextModalOpen(false)}>
            <CloseIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </DialogTitle>
        <DialogContent>
          {textLoading ? (
            <Box sx={{ display: "flex", justifyContent: "center", py: 6 }}>
              <CircularProgress size={22} />
            </Box>
          ) : (
            <TextField
              multiline
              fullWidth
              minRows={16}
              maxRows={24}
              value={textContent}
              onChange={(e) => setTextContent(e.target.value)}
              slotProps={{ input: { className: "mono", sx: { fontSize: "0.78rem", lineHeight: 1.55 } } }}
            />
          )}
        </DialogContent>
        <DialogActions>
          <Button size="small" onClick={() => setTextModalOpen(false)}>
            取消
          </Button>
          <Button
            size="small"
            variant="contained"
            onClick={handleSaveText}
            disabled={textLoading || saveTextMut.isPending}
          >
            保存更改
          </Button>
        </DialogActions>
      </Dialog>

      {/* Dialog 7: Privacy-Locked Image Preview */}
      <Dialog open={Boolean(previewItem)} onClose={() => setPreviewItem(null)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <Typography variant="subtitle2" noWrap className="mono">
            {previewItem?.name}
          </Typography>
          <IconButton size="small" onClick={() => setPreviewItem(null)}>
            <CloseIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </DialogTitle>
        <DialogContent>
          {!previewRevealed ? (
            <Box
              sx={{
                py: 6,
                px: 2,
                borderRadius: 1.5,
                border: `1px dashed ${tokens.borderStrong}`,
                bgcolor: tokens.surfaceSubtle,
                textAlign: "center",
              }}
            >
              <EyeOffIcon sx={{ fontSize: 28, color: "text.disabled", mb: 1 }} />
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                隐私锁已启用：图片默认不加载，按 H 键可随时一键隐藏
              </Typography>
              <Button
                size="small"
                variant="outlined"
                startIcon={<EyeIcon sx={{ fontSize: 15 }} />}
                onClick={() => setPreviewRevealed(true)}
              >
                临时显示图片
              </Button>
            </Box>
          ) : previewLoading ? (
            <Box sx={{ display: "flex", justifyContent: "center", py: 6 }}>
              <CircularProgress size={22} />
            </Box>
          ) : previewBlobUrl ? (
            <Box sx={{ textAlign: "center" }}>
              <Box
                component="img"
                src={previewBlobUrl}
                alt={previewItem?.name}
                sx={{ maxWidth: "100%", maxHeight: 440, borderRadius: 1.5, border: `1px solid ${tokens.border}` }}
              />
            </Box>
          ) : null}
        </DialogContent>
        <DialogActions>
          {previewRevealed && (
            <Button
              size="small"
              onClick={() => setPreviewRevealed(false)}
              startIcon={<EyeOffIcon sx={{ fontSize: 14 }} />}
            >
              隐藏图片
            </Button>
          )}
          <Button size="small" onClick={() => setPreviewItem(null)}>
            关闭
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
