import { client } from "@/client/client.gen";

const API_SECURITY = [{ name: "X-API-KEY", type: "apiKey" as const }];
const JSON_HEADERS = { "Content-Type": "application/json" };

type Ok<T> = { 200: T };
type Created<T> = { 201: T };

export interface WebDavProfilePublic {
  id: string;
  name: string;
  url: string;
  username: string;
  has_password: boolean;
  root_path: string;
  verify_ssl: boolean;
  timeout: number;
  auth_type: "auto" | "basic" | "digest";
  enabled: boolean;
}

export interface WebDavProfileCreateBody {
  id?: string | null;
  name: string;
  url: string;
  username?: string;
  password?: string;
  root_path?: string;
  verify_ssl?: boolean;
  timeout?: number;
  auth_type?: "auto" | "basic" | "digest";
  enabled?: boolean;
}

export interface WebDavProfileUpdateBody {
  name?: string;
  url?: string;
  username?: string;
  password?: string | null;
  root_path?: string;
  verify_ssl?: boolean;
  timeout?: number;
  auth_type?: "auto" | "basic" | "digest";
  enabled?: boolean;
}

export interface WebDavTestRequest {
  profile_id?: string | null;
  url?: string;
  username?: string;
  password?: string;
  root_path?: string;
  verify_ssl?: boolean;
  timeout?: number;
  auth_type?: "auto" | "basic" | "digest";
}

export interface WebDavTestResponse {
  ok: boolean;
  status_code: number;
  latency_ms: number;
  server: string;
  dav_header: string;
  item_count: number;
  message: string;
}

export interface StorageRootItem {
  id: string;
  name: string;
  kind: "local" | "webdav";
  path: string;
  url: string;
  enabled: boolean;
}

export interface StorageRootsResponse {
  local_roots: StorageRootItem[];
  webdav_roots: StorageRootItem[];
  webdav_profiles: WebDavProfilePublic[];
  current_media_path: string;
  current_media_paths: string[];
  current_success_folder: string;
  current_failed_folder: string;
  drain_source_dir: boolean;
  drain_leftover_action: "move_to_failed" | "delete";
}

export interface UpdateScrapeDirsBody {
  media_paths?: string[];
  add_media_paths?: string[];
  remove_media_paths?: string[];
  success_output_folder?: string;
  failed_output_folder?: string;
  drain_source_dir?: boolean;
  drain_leftover_action?: "move_to_failed" | "delete";
}

export interface ScrapeDirsResponse {
  message: string;
  media_paths: string[];
  success_output_folder: string;
  failed_output_folder: string;
  drain_source_dir: boolean;
  drain_leftover_action: "move_to_failed" | "delete";
}

export interface UnifiedFileItem {
  name: string;
  path: string;
  type: "file" | "directory";
  size?: number | null;
  last_modified?: string | null;
}

export interface UnifiedFileListResponse {
  items: UnifiedFileItem[];
  total: number;
}

export interface TextFileResponse {
  path: string;
  name: string;
  content: string;
  size: number;
}

// ==================== WebDAV 存储源管理 ====================

export async function apiListWebDavProfiles(): Promise<{ profiles: WebDavProfilePublic[]; total: number }> {
  const { data } = await client.get<Ok<{ profiles: WebDavProfilePublic[]; total: number }>, unknown, true>({
    url: "/api/v1/webdav/profiles",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiCreateWebDavProfile(body: WebDavProfileCreateBody): Promise<WebDavProfilePublic> {
  const { data } = await client.post<Created<WebDavProfilePublic>, unknown, true>({
    url: "/api/v1/webdav/profiles",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiUpdateWebDavProfile(
  profileId: string,
  body: WebDavProfileUpdateBody,
): Promise<WebDavProfilePublic> {
  const { data } = await client.put<Ok<WebDavProfilePublic>, unknown, true>({
    url: `/api/v1/webdav/profiles/${encodeURIComponent(profileId)}`,
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiDeleteWebDavProfile(profileId: string): Promise<{ message: string }> {
  const { data } = await client.delete<Ok<{ message: string }>, unknown, true>({
    url: `/api/v1/webdav/profiles/${encodeURIComponent(profileId)}`,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiTestWebDavConnection(body: WebDavTestRequest): Promise<WebDavTestResponse> {
  const { data } = await client.post<Ok<WebDavTestResponse>, unknown, true>({
    url: "/api/v1/webdav/test",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

// ==================== 统一文件管理（本地 + WebDAV） ====================

export async function apiListStorageRoots(): Promise<StorageRootsResponse> {
  const { data } = await client.get<Ok<StorageRootsResponse>, unknown, true>({
    url: "/api/v1/files/roots",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiListFilesUnified(path: string): Promise<UnifiedFileListResponse> {
  const { data } = await client.get<Ok<UnifiedFileListResponse>, unknown, true>({
    url: "/api/v1/files/list",
    query: { path },
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiCreateDirectory(parent: string, name: string): Promise<{ message: string; path: string }> {
  const { data } = await client.post<Ok<{ message: string; path: string }>, unknown, true>({
    url: "/api/v1/files/mkdir",
    body: { parent, name },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiRenameFile(path: string, newName: string): Promise<{ message: string; path: string }> {
  const { data } = await client.post<Ok<{ message: string; path: string }>, unknown, true>({
    url: "/api/v1/files/rename",
    body: { path, new_name: newName },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiMoveFiles(
  sources: string[],
  destinationDir: string,
  overwrite = true,
): Promise<{ message: string; moved: string[] }> {
  const { data } = await client.post<Ok<{ message: string; moved: string[] }>, unknown, true>({
    url: "/api/v1/files/move",
    body: { sources, destination_dir: destinationDir, overwrite },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiDeleteFiles(paths: string[]): Promise<{ message: string; deleted: number }> {
  const { data } = await client.post<Ok<{ message: string; deleted: number }>, unknown, true>({
    url: "/api/v1/files/delete",
    body: { paths },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiReadTextFile(path: string): Promise<TextFileResponse> {
  const { data } = await client.get<Ok<TextFileResponse>, unknown, true>({
    url: "/api/v1/files/text",
    query: { path },
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiSaveTextFile(path: string, content: string): Promise<{ message: string; size: number }> {
  const { data } = await client.put<Ok<{ message: string; size: number }>, unknown, true>({
    url: "/api/v1/files/text",
    body: { path, content },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiSetMediaPath(path: string): Promise<{ message: string; media_path: string }> {
  const { data } = await client.post<Ok<{ message: string; media_path: string }>, unknown, true>({
    url: "/api/v1/files/set-media-path",
    body: { path },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiUpdateScrapeDirs(body: UpdateScrapeDirsBody): Promise<ScrapeDirsResponse> {
  const { data } = await client.put<Ok<ScrapeDirsResponse>, unknown, true>({
    url: "/api/v1/files/scrape-dirs",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiUploadFile(
  dirPath: string,
  file: File,
): Promise<{ message: string; path: string; size: number }> {
  const { data } = await client.post<Ok<{ message: string; path: string; size: number }>, unknown, true>({
    url: "/api/v1/files/upload",
    query: { dir_path: dirPath, filename: file.name },
    body: file,
    headers: { "Content-Type": "application/octet-stream" },
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiDownloadFile(path: string, filename: string): Promise<void> {
  const { data } = await client.get<Ok<Blob>, unknown, true>({
    url: "/api/v1/files/download",
    query: { path },
    responseType: "blob",
    security: API_SECURITY,
    throwOnError: true,
  });
  const url = URL.createObjectURL(data);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
