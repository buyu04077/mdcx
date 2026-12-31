import { client } from "@/client/client.gen";

const API_SECURITY = [{ name: "X-API-KEY", type: "apiKey" as const }];
const JSON_HEADERS = { "Content-Type": "application/json" };

type Ok<T> = { 200: T };

export interface ScrapeStatusResponse {
  running: boolean;
  remain_count: number;
  success_count: number;
  failed_count: number;
}

export interface ScrapeSnapshotResponse {
  running: boolean;
  progress: number;
  status_text: string;
  current_file_path?: string;
  result_text?: string;
  queue: {
    status: "succ" | "fail";
    show_data: Record<string, unknown> | null;
    real_number: string;
    timestamp?: string;
  }[];
  logs: {
    type: string;
    data: { name: string; data: string | object | null };
    timestamp: string;
  }[];
  failed_lines: string[];
}

export interface SuccessListResponse {
  items: string[];
  total: number;
}

export interface FailedListItem {
  path: string;
  reason: string;
}

export interface FailedListResponse {
  items: FailedListItem[];
  total: number;
}

export interface NfoData {
  nfo_path: string;
  number: string;
  title: string;
  originaltitle: string;
  actor: string;
  year: string;
  release: string;
  runtime: string;
  studio: string;
  series: string;
  tag: string;
  outline: string;
  originalplot: string;
}

export interface CookieCheckItem {
  service: "javdb" | "javbus" | "theporndb";
  configured: boolean;
  ok: boolean;
  message: string;
}

export interface CookieCheckResponse {
  results: CookieCheckItem[];
}

export interface EmbyConnectionPayload {
  server_type?: "emby" | "jellyfin";
  emby_url?: string;
  api_key?: string;
  user_id?: string;
}

export interface EmbyTestResponse {
  ok: boolean;
  server_name?: string;
  version?: string;
  total_actors?: number;
  missing_photo_actors?: number;
  message: string;
}

export interface ConfigListResponse {
  current: string;
  configs: string[];
}

export interface SchedulerStatusResponse {
  enabled: boolean;
  interval_minutes: number;
  is_scraping: boolean;
  last_run_at: string | null;
  next_run_at: string | null;
  last_status: string;
  run_count: number;
}

export interface HistorySummaryResponse {
  total_runs: number;
  total_items: number;
  success_items: number;
  failed_items: number;
}

export interface HistoryRunItem {
  id: number;
  trigger_mode: string;
  storage_type: string;
  source_paths: string[];
  success_folder: string;
  failed_folder: string;
  started_at: string;
  finished_at: string | null;
  duration_sec: number;
  status: string;
  total_count: number;
  success_count: number;
  failed_count: number;
}

export interface HistoryRecordItem {
  id: number;
  run_id: number;
  number: string;
  title: string;
  original_title: string;
  actor: string;
  release_date: string;
  runtime: string;
  studio: string;
  series: string;
  definition: string;
  website: string;
  tags: string;
  file_path: string;
  output_path: string;
  poster_path: string;
  thumb_path: string;
  poster_url: string;
  thumb_url: string;
  outline: string;
  status: "succ" | "fail";
  error_reason: string;
  created_at: string;
}

export async function apiStartScrape(useRemain = false): Promise<{ message: string }> {
  const { data } = await client.post<Ok<{ message: string }>, unknown, true>({
    url: "/api/v1/legacy/scrape",
    body: { use_remain: useRemain },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiStopScrape(): Promise<{ message: string }> {
  const { data } = await client.post<Ok<{ message: string }>, unknown, true>({
    url: "/api/v1/legacy/scrape/stop",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiGetScrapeStatus(): Promise<ScrapeStatusResponse> {
  const { data } = await client.get<Ok<ScrapeStatusResponse>, unknown, true>({
    url: "/api/v1/legacy/scrape/status",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiGetScrapeSnapshot(): Promise<ScrapeSnapshotResponse> {
  const { data } = await client.get<Ok<ScrapeSnapshotResponse>, unknown, true>({
    url: "/api/v1/legacy/scrape/snapshot",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiScrapeSingle(body: {
  path: string;
  url?: string;
  number?: string;
}): Promise<{ message: string }> {
  const { data } = await client.post<Ok<{ message: string }>, unknown, true>({
    url: "/api/v1/legacy/scrape/single",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiGetSuccessList(): Promise<SuccessListResponse> {
  const { data } = await client.get<Ok<SuccessListResponse>, unknown, true>({
    url: "/api/v1/legacy/lists/success",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiUpdateSuccessList(items: string[]): Promise<SuccessListResponse> {
  const { data } = await client.put<Ok<SuccessListResponse>, unknown, true>({
    url: "/api/v1/legacy/lists/success",
    body: { items },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiClearSuccessList(): Promise<{ message: string }> {
  const { data } = await client.delete<Ok<{ message: string }>, unknown, true>({
    url: "/api/v1/legacy/lists/success",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiGetFailedList(): Promise<FailedListResponse> {
  const { data } = await client.get<Ok<FailedListResponse>, unknown, true>({
    url: "/api/v1/legacy/lists/failed",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiRetryFailedList(): Promise<{ message: string }> {
  const { data } = await client.post<Ok<{ message: string }>, unknown, true>({
    url: "/api/v1/legacy/lists/failed/retry",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiReadNfo(path: string): Promise<NfoData> {
  const { data } = await client.get<Ok<NfoData>, unknown, true>({
    url: "/api/v1/legacy/nfo",
    query: { path },
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiSaveNfo(body: NfoData): Promise<NfoData> {
  const { data } = await client.put<Ok<NfoData>, unknown, true>({
    url: "/api/v1/legacy/nfo",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiFetchLocalImageUrl(path: string): Promise<string> {
  const { data } = await client.get<Ok<Blob>, unknown, true>({
    url: "/api/v1/files/image",
    query: { path },
    responseType: "blob",
    security: API_SECURITY,
    throwOnError: true,
  });
  return URL.createObjectURL(data);
}

export async function apiCheckCookies(): Promise<CookieCheckResponse> {
  const { data } = await client.post<Ok<CookieCheckResponse>, unknown, true>({
    url: "/api/v1/legacy/cookies",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiListConfigs(): Promise<ConfigListResponse> {
  const { data } = await client.get<Ok<ConfigListResponse>, unknown, true>({
    url: "/api/v1/config/list",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiFindMissingNumbers(body?: {
  actors_name?: string;
  local_library?: string[];
}): Promise<{ message: string }> {
  const { data } = await client.post<Ok<{ message: string }>, unknown, true>({
    url: "/api/v1/legacy/missing",
    body: body ?? {},
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiCleanFiles(): Promise<{ message: string }> {
  const { data } = await client.post<Ok<{ message: string }>, unknown, true>({
    url: "/api/v1/legacy/clean",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiMoveVideos(body?: { source_dir?: string; target_dir?: string }): Promise<{ message: string }> {
  const { data } = await client.post<Ok<{ message: string }>, unknown, true>({
    url: "/api/v1/legacy/move-videos",
    body: body ?? {},
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiMaintainMediaAssets(body: {
  kind: "extras" | "extrafanart_copy" | "theme_videos";
  action: "add" | "del";
}): Promise<{ message: string }> {
  const { data } = await client.post<Ok<{ message: string }>, unknown, true>({
    url: "/api/v1/legacy/media-assets",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiGetActorsList(mode: 0 | 1 | 2): Promise<{ message: string }> {
  const { data } = await client.get<Ok<{ message: string }>, unknown, true>({
    url: "/api/v1/legacy/actors",
    query: { mode },
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiCompleteActorInfo(): Promise<{ message: string }> {
  const { data } = await client.post<Ok<{ message: string }>, unknown, true>({
    url: "/api/v1/legacy/actors/info",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiCompleteActorPhoto(): Promise<{ message: string }> {
  const { data } = await client.post<Ok<{ message: string }>, unknown, true>({
    url: "/api/v1/legacy/actors/photo",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiTestEmbyConnection(body?: EmbyConnectionPayload): Promise<EmbyTestResponse> {
  const { data } = await client.post<Ok<EmbyTestResponse>, unknown, true>({
    url: "/api/v1/legacy/emby/test",
    body: body ?? {},
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiRefreshEmbyLibrary(body?: EmbyConnectionPayload): Promise<{ ok: boolean; message: string }> {
  const { data } = await client.post<Ok<{ ok: boolean; message: string }>, unknown, true>({
    url: "/api/v1/legacy/emby/refresh",
    body: body ?? {},
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiKodiActors(add: boolean): Promise<{ message: string }> {
  const { data } = await client.post<Ok<{ message: string }>, unknown, true>({
    url: "/api/v1/legacy/actors/kodi",
    body: { add },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

// ==================== P1: Web 定时巡检调度器 ====================

export async function apiGetSchedulerStatus(): Promise<SchedulerStatusResponse> {
  const { data } = await client.get<Ok<SchedulerStatusResponse>, unknown, true>({
    url: "/api/v1/scheduler/status",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiUpdateSchedulerConfig(body: {
  enabled: boolean;
  interval_minutes: number;
}): Promise<SchedulerStatusResponse> {
  const { data } = await client.put<Ok<SchedulerStatusResponse>, unknown, true>({
    url: "/api/v1/scheduler/config",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiRunSchedulerNow(): Promise<{ message: string; status: SchedulerStatusResponse }> {
  const { data } = await client.post<Ok<{ message: string; status: SchedulerStatusResponse }>, unknown, true>({
    url: "/api/v1/scheduler/run-now",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

// ==================== P2: SQLite 任务历史持久化 ====================

export async function apiGetHistorySummary(): Promise<HistorySummaryResponse> {
  const { data } = await client.get<Ok<HistorySummaryResponse>, unknown, true>({
    url: "/api/v1/history/summary",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiListHistoryRuns(limit = 30, offset = 0): Promise<{ runs: HistoryRunItem[]; total: number }> {
  const { data } = await client.get<Ok<{ runs: HistoryRunItem[]; total: number }>, unknown, true>({
    url: "/api/v1/history/runs",
    query: { limit, offset },
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiListHistoryItems(params?: {
  run_id?: number;
  status?: "succ" | "fail";
  q?: string;
  limit?: number;
  offset?: number;
}): Promise<{ items: HistoryRecordItem[]; total: number }> {
  const { data } = await client.get<Ok<{ items: HistoryRecordItem[]; total: number }>, unknown, true>({
    url: "/api/v1/history/items",
    query: params,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiDeleteHistoryRun(runId: number): Promise<{ message: string }> {
  const { data } = await client.delete<Ok<{ message: string }>, unknown, true>({
    url: `/api/v1/history/runs/${runId}`,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiClearHistory(): Promise<{ message: string }> {
  const { data } = await client.delete<Ok<{ message: string }>, unknown, true>({
    url: "/api/v1/history/clear",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

// ==================== 配置导入与导出（旧 Docker 迁移 / 完整备份） ====================

export interface ConfigExportResponse {
  filename: string;
  content_text: string;
  saved_path: string;
  host_hint: string;
  summary: {
    profile_name: string;
    mode: "config" | "bundle";
    webdav_count: number;
    has_vpn: boolean;
  };
}

export interface ConfigBackupItem {
  name: string;
  path: string;
  size: number;
  modified_at: string;
  location: "backups" | "data";
}

export interface ConfigBackupsResponse {
  backups_dir: string;
  items: ConfigBackupItem[];
}

export interface ConfigImportPayload {
  content?: string;
  source_path?: string;
  filename?: string;
  target_mode: "overwrite" | "new_profile";
  profile_name?: string;
  keep_local_paths: boolean;
  clear_external_proxy: boolean;
  import_webdav: boolean;
  import_vpn: boolean;
}

export interface ConfigImportResponse {
  detected_format: "config_json" | "config_ini" | "bundle";
  active_profile: string;
  kept_local_paths: boolean;
  cleared_external_proxy: boolean;
  webdav_imported: number;
  vpn_restored: boolean;
  warnings: string[];
  message: string;
}

export async function apiExportConfig(params: {
  mode: "config" | "bundle";
  include_webdav?: boolean;
  include_vpn?: boolean;
  save_to_nas?: boolean;
}): Promise<ConfigExportResponse> {
  const { data } = await client.get<Ok<ConfigExportResponse>, unknown, true>({
    url: "/api/v1/config/export",
    query: params,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiListConfigBackups(): Promise<ConfigBackupsResponse> {
  const { data } = await client.get<Ok<ConfigBackupsResponse>, unknown, true>({
    url: "/api/v1/config/backups",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiImportConfig(body: ConfigImportPayload): Promise<ConfigImportResponse> {
  const { data } = await client.post<Ok<ConfigImportResponse>, unknown, true>({
    url: "/api/v1/config/import",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

// ==================== 阶段 2: 刮削前预演 & 人工校对台 ====================

export interface PreviewScrapeItem {
  path: string;
  name: string;
  rel_dir: string;
  size_bytes: number;
  size_mb: number;
  number: string;
  has_sub: boolean;
  mosaic_hint: string;
  resolution_hint: string;
  too_small: boolean;
  duplicate_in_library: boolean;
  library_matches: string[];
  duplicate_in_batch: boolean;
  recommended_in_batch?: boolean;
  selected: boolean;
  warnings: string[];
}

export interface PreviewScrapeResponse {
  source_dirs: string[];
  success_folder: string;
  min_file_size_mb: number;
  total_found: number;
  duplicate_in_library: number;
  duplicate_in_batch: number;
  missing_number: number;
  too_small_count: number;
  items: PreviewScrapeItem[];
}

export async function apiPreviewScrape(): Promise<PreviewScrapeResponse> {
  const { data } = await client.post<Ok<PreviewScrapeResponse>, unknown, true>({
    url: "/api/v1/studio/preview-scrape",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiExecutePreviewScrape(
  items: { path: string; number: string; original_number: string; url?: string }[],
): Promise<{ message: string; count: number; mode: string }> {
  const { data } = await client.post<Ok<{ message: string; count: number; mode: string }>, unknown, true>({
    url: "/api/v1/studio/execute-preview",
    body: { items },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

// ==================== 阶段 3: 媒体库体检与洗版中心 ====================

export interface AuditCopyItem {
  path: string;
  name: string;
  rel_dir: string;
  size_bytes: number;
  size_mb: number;
  resolution_hint: string;
  has_sub: boolean;
  mosaic_hint: string;
  has_nfo: boolean;
  has_poster: boolean;
  quality_score: number;
  recommended_keep: boolean;
}

export interface AuditDuplicateGroup {
  number: string;
  count: number;
  reclaimable_mb: number;
  copies: AuditCopyItem[];
}

export interface AuditMissingItem {
  path: string;
  name: string;
  rel_dir: string;
  number: string;
  size_mb: number;
  issues: string[];
}

export interface AuditOrphanItem {
  path: string;
  name: string;
  kind: "empty_dir" | "orphan_file";
  size_mb: number;
  reason: string;
}

export interface LibraryAuditResponse {
  target_dir: string;
  total_videos: number;
  duplicate_groups: AuditDuplicateGroup[];
  total_duplicate_files: number;
  reclaimable_mb: number;
  missing_items: AuditMissingItem[];
  orphan_items: AuditOrphanItem[];
}

export async function apiAuditLibrary(target_dir = ""): Promise<LibraryAuditResponse> {
  const { data } = await client.post<Ok<LibraryAuditResponse>, unknown, true>({
    url: "/api/v1/studio/library-audit",
    body: { target_dir },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiDeleteLibraryItems(
  paths: string[],
  delete_sidecars = true,
): Promise<{ deleted: number; freed_mb: number; errors: string[]; message: string }> {
  const { data } = await client.post<
    Ok<{ deleted: number; freed_mb: number; errors: string[]; message: string }>,
    unknown,
    true
  >({
    url: "/api/v1/studio/library-delete",
    body: { paths, delete_sidecars },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiBatchRescrapeLibrary(
  items: { path: string; number: string; original_number: string }[],
): Promise<{ message: string; count: number; mode: string }> {
  const { data } = await client.post<Ok<{ message: string; count: number; mode: string }>, unknown, true>({
    url: "/api/v1/studio/batch-rescrape",
    body: { items },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

// ==================== 阶段4: 多源聚合挑片 & 手动换封面器 ====================

export interface MultiSourceCandidate {
  site: string;
  ok: boolean;
  elapsed_ms: number;
  error: string;
  detail_url: string;
  number: string;
  title: string;
  originaltitle: string;
  actor: string;
  release: string;
  year: string;
  runtime: string;
  studio: string;
  series: string;
  tag: string;
  outline: string;
  originalplot: string;
  poster: string;
  thumb: string;
  extrafanart: string[];
}

export interface CoverCandidate {
  url: string;
  site: string;
  kind: "poster" | "thumb" | "fanart";
  label: string;
}

export interface MultiSourceSearchResponse {
  number: string;
  queried_sites: string[];
  available_sites: string[];
  succeeded_count: number;
  candidates: MultiSourceCandidate[];
  cover_candidates: CoverCandidate[];
}

export interface ApplySourceFields {
  number?: string;
  title?: string;
  originaltitle?: string;
  actor?: string;
  year?: string;
  release?: string;
  runtime?: string;
  studio?: string;
  series?: string;
  tag?: string;
  outline?: string;
  originalplot?: string;
}

export interface ApplySourcePayload {
  video_path: string;
  fields?: ApplySourceFields;
  poster_url?: string;
  thumb_url?: string;
  sync_fanart_from_thumb?: boolean;
  refresh_emby?: boolean;
}

export interface ApplySourceResponse {
  nfo_updated: boolean;
  nfo_path: string;
  written_images: string[];
  emby_refreshed: boolean;
  emby_message: string;
  message: string;
}

export async function apiSearchMultiSources(body: {
  number: string;
  sites?: string[];
  timeout_sec?: number;
}): Promise<MultiSourceSearchResponse> {
  const { data } = await client.post<Ok<MultiSourceSearchResponse>, unknown, true>({
    url: "/api/v1/studio/search-sources",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiFetchProxyImageUrl(url: string): Promise<string> {
  const { data } = await client.get<Ok<Blob>, unknown, true>({
    url: "/api/v1/studio/image-proxy",
    query: { url },
    responseType: "blob",
    security: API_SECURITY,
    throwOnError: true,
  });
  return URL.createObjectURL(data);
}

export async function apiApplyMultiSource(body: ApplySourcePayload): Promise<ApplySourceResponse> {
  const { data } = await client.post<Ok<ApplySourceResponse>, unknown, true>({
    url: "/api/v1/studio/apply-source",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

// ==================== 阶段5: Emby / Jellyfin 演员收藏雷达 ====================

export interface ActorRadarSummaryItem {
  name: string;
  emby_id: string;
  has_photo: boolean;
  owned_count: number;
  sample_numbers: string[];
  javdb_url: string;
  source: "emby" | "local" | "both";
}

export interface ActorRadarActorsResponse {
  emby_connected: boolean;
  emby_message: string;
  scanned_local_movies: number;
  total_actors: number;
  actors: ActorRadarSummaryItem[];
}

export interface ActorFilmItem {
  number: string;
  title: string;
  release: string;
  url: string;
  owned: boolean;
  has_magnet: boolean;
  has_sub: boolean;
}

export interface ActorMissingRadarResponse {
  actor_name: string;
  resolved_name: string;
  javdb_url: string;
  total_known: number;
  owned_count: number;
  missing_count: number;
  pages_fetched: number;
  truncated: boolean;
  owned_numbers: string[];
  missing_items: ActorFilmItem[];
  owned_items: ActorFilmItem[];
  warning: string;
}

export async function apiGetActorRadarActors(): Promise<ActorRadarActorsResponse> {
  const { data } = await client.get<Ok<ActorRadarActorsResponse>, unknown, true>({
    url: "/api/v1/studio/actor-radar/actors",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiQueryActorMissingRadar(body: {
  actor_name: string;
  emby_id?: string;
  max_pages?: number;
}): Promise<ActorMissingRadarResponse> {
  const { data } = await client.post<Ok<ActorMissingRadarResponse>, unknown, true>({
    url: "/api/v1/studio/actor-radar/missing",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

// ==================== Emby / Jellyfin 智能合集引擎 ====================

export interface CollectionMovieItem {
  key: string;
  number: string;
  title: string;
  originaltitle: string;
  raw_series: string;
  studio: string;
  actor: string;
  release: string;
  nfo_path: string;
  emby_id: string;
  in_emby_collection: boolean;
}

export interface CollectionCandidateGroup {
  id: string;
  name: string;
  normalized_key: string;
  source: "nfo_series" | "number_prefix" | "title_cluster" | "ai_cluster";
  source_label: string;
  merged_variants: string[];
  existing_emby_id: string;
  existing_emby_name: string;
  status: "need_create" | "need_update" | "synced" | "local_only";
  total_count: number;
  emby_matched_count: number;
  already_in_emby_count: number;
  missing_in_emby_count: number;
  local_nfo_count: number;
  items: CollectionMovieItem[];
}

export interface CollectionScanResponse {
  emby_connected: boolean;
  emby_message: string;
  llm_configured: boolean;
  ai_used: boolean;
  ai_message: string;
  scanned_local_nfos: number;
  scanned_emby_movies: number;
  existing_emby_collections: number;
  unassigned_movies_count: number;
  candidate_groups: CollectionCandidateGroup[];
}

export interface CollectionApplyResponse {
  created_collections: number;
  updated_collections: number;
  added_emby_items: number;
  updated_nfos: number;
  emby_refreshed: boolean;
  errors: string[];
  message: string;
}

export async function apiScanEmbyCollections(body?: {
  min_items?: number;
  include_nfo_series?: boolean;
  include_number_prefix?: boolean;
  include_title_cluster?: boolean;
  use_ai_cluster?: boolean;
  target_dir?: string;
}): Promise<CollectionScanResponse> {
  const { data } = await client.post<Ok<CollectionScanResponse>, unknown, true>({
    url: "/api/v1/studio/collections/scan",
    body: body ?? {},
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiApplyEmbyCollections(body: {
  collections: {
    name: string;
    existing_emby_id?: string;
    items: { number: string; emby_id: string; nfo_path: string }[];
  }[];
  sync_emby: boolean;
  write_nfo: boolean;
  refresh_emby?: boolean;
}): Promise<CollectionApplyResponse> {
  const { data } = await client.post<Ok<CollectionApplyResponse>, unknown, true>({
    url: "/api/v1/studio/collections/apply",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

// ==================== 独立元数据仓库 (.strm 影子库) ====================

export interface VaultPathMapping {
  source_prefix: string;
  target_prefix: string;
}

export interface VaultConfigData {
  vault_dir: string;
  video_dirs: string[];
  path_mappings: VaultPathMapping[];
  generate_offline_strm: boolean;
  placeholder_target: string;
  sync_subtitles: boolean;
  organize_by_actor: boolean;
  split_scrape_enabled: boolean;
  video_output_dir: string;
  rename_flat_video: boolean;
}

export interface VaultConfigResponse {
  config: VaultConfigData;
  effective_vault_dir: string;
  vault_exists: boolean;
}

export interface VaultItemInfo {
  number: string;
  canonical_number: string;
  title: string;
  originaltitle: string;
  actor: string;
  release: string;
  year: string;
  studio: string;
  series: string;
  tag: string;
  outline: string;
  folder_path: string;
  nfo_path: string;
  strm_path: string;
  strm_target: string;
  poster_path: string;
  thumb_path: string;
  has_poster: boolean;
  has_thumb: boolean;
  has_fanart: boolean;
  has_sub: boolean;
  status: "linked" | "metadata_only" | "placeholder" | "broken";
}

export interface VaultItemsResponse {
  effective_vault_dir: string;
  vault_exists: boolean;
  total: number;
  linked_count: number;
  metadata_only_count: number;
  placeholder_count: number;
  broken_count: number;
  vault_size_mb: number;
  items: VaultItemInfo[];
}

export interface ArchiveNumberResult {
  number: string;
  ok: boolean;
  status: "created" | "skipped" | "failed";
  title: string;
  actor: string;
  folder_path: string;
  error: string;
}

export interface ArchiveNumbersResponse {
  total: number;
  created: number;
  skipped: number;
  failed: number;
  emby_refreshed: boolean;
  results: ArchiveNumberResult[];
  message: string;
}

export interface BindMatchPreviewItem {
  number: string;
  video_path: string;
  strm_target: string;
  vault_folder: string;
  action: "bind_new" | "update_target" | "already_linked" | "unmatched_video";
  has_sub: boolean;
  size_mb: number;
}

export interface BindVideosResponse {
  dry_run: boolean;
  scanned_videos: number;
  bind_new_count: number;
  update_target_count: number;
  already_linked_count: number;
  unmatched_count: number;
  written_strms: number;
  copied_subs: number;
  archived_new: number;
  emby_refreshed: boolean;
  items: BindMatchPreviewItem[];
  errors: string[];
  message: string;
}

export interface RewritePrefixResponse {
  dry_run: boolean;
  matched_count: number;
  updated_count: number;
  samples: { file: string; before: string; after: string }[];
  message: string;
}

export interface MigrateLegacyResponse {
  dry_run: boolean;
  source_dir: string;
  effective_vault_dir: string;
  total_candidates: number;
  migrated_count: number;
  skipped_count: number;
  estimated_sidecar_mb: number;
  emby_refreshed: boolean;
  sample_numbers: string[];
  errors: string[];
  message: string;
}

export async function apiGetVaultConfig(): Promise<VaultConfigResponse> {
  const { data } = await client.get<Ok<VaultConfigResponse>, unknown, true>({
    url: "/api/v1/studio/vault/config",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiUpdateVaultConfig(body: VaultConfigData): Promise<VaultConfigResponse> {
  const { data } = await client.put<Ok<VaultConfigResponse>, unknown, true>({
    url: "/api/v1/studio/vault/config",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiListVaultItems(): Promise<VaultItemsResponse> {
  const { data } = await client.get<Ok<VaultItemsResponse>, unknown, true>({
    url: "/api/v1/studio/vault/items",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiArchiveNumbersToVault(body: {
  numbers: string[];
  download_images?: boolean;
  overwrite?: boolean;
  generate_placeholder_strm?: boolean | null;
  refresh_emby?: boolean;
}): Promise<ArchiveNumbersResponse> {
  const { data } = await client.post<Ok<ArchiveNumbersResponse>, unknown, true>({
    url: "/api/v1/studio/vault/archive-numbers",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiBindVideosToVault(body: {
  video_dirs?: string[];
  dry_run?: boolean;
  auto_archive_unmatched?: boolean;
  sync_subtitles?: boolean | null;
  refresh_emby?: boolean;
}): Promise<BindVideosResponse> {
  const { data } = await client.post<Ok<BindVideosResponse>, unknown, true>({
    url: "/api/v1/studio/vault/bind-videos",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiRewriteVaultStrmPrefix(body: {
  old_prefix: string;
  new_prefix: string;
  dry_run?: boolean;
}): Promise<RewritePrefixResponse> {
  const { data } = await client.post<Ok<RewritePrefixResponse>, unknown, true>({
    url: "/api/v1/studio/vault/rewrite-prefix",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiMigrateLegacyToVault(body: {
  source_dir?: string;
  dry_run?: boolean;
  overwrite?: boolean;
  refresh_emby?: boolean;
}): Promise<MigrateLegacyResponse> {
  const { data } = await client.post<Ok<MigrateLegacyResponse>, unknown, true>({
    url: "/api/v1/studio/vault/migrate-legacy",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiDeleteVaultItems(
  folder_paths: string[],
): Promise<{ deleted: number; errors: string[]; message: string }> {
  const { data } = await client.delete<Ok<{ deleted: number; errors: string[]; message: string }>, unknown, true>({
    url: "/api/v1/studio/vault/items",
    body: { folder_paths },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export interface FlattenVideoPreviewItem {
  number: string;
  source_path: string;
  dest_path: string;
  will_move_or_rename: boolean;
}

export interface FlattenVideosResponse {
  dry_run: boolean;
  target_dir: string;
  total_videos: number;
  moved_count: number;
  unchanged_count: number;
  cleaned_sidecar_files: number;
  removed_empty_dirs: number;
  skipped_unmigrated_dirs: string[];
  rebound_strms: number;
  emby_refreshed: boolean;
  samples: FlattenVideoPreviewItem[];
  errors: string[];
  message: string;
}

export async function apiFlattenVaultVideos(body: {
  target_dir?: string;
  dry_run?: boolean;
  rename_by_number?: boolean;
  clean_legacy_sidecars?: boolean;
  rebind_vault_strms?: boolean;
  refresh_emby?: boolean;
}): Promise<FlattenVideosResponse> {
  const { data } = await client.post<Ok<FlattenVideosResponse>, unknown, true>({
    url: "/api/v1/studio/vault/flatten-videos",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export interface LibraryPreviewItem extends VaultItemInfo {
  source: "vault" | "legacy";
  library_status: "linked" | "metadata_only" | "placeholder" | "broken" | "legacy";
}

export interface LibraryPreviewResponse {
  total: number;
  filtered_total: number;
  offset: number;
  limit: number;
  has_more: boolean;
  vault_count: number;
  legacy_count: number;
  linked_count: number;
  metadata_only_count: number;
  broken_count: number;
  effective_vault_dir: string;
  items: LibraryPreviewItem[];
}

export async function apiGetUnifiedLibraryPreview(params?: {
  q?: string;
  status?: "all" | "linked" | "metadata_only" | "legacy" | "broken" | "placeholder";
  offset?: number;
  limit?: number;
  refresh?: boolean;
}): Promise<LibraryPreviewResponse> {
  const { data } = await client.get<Ok<LibraryPreviewResponse>, unknown, true>({
    url: "/api/v1/studio/vault/library-preview",
    query: {
      q: params?.q ?? "",
      status: params?.status ?? "all",
      offset: params?.offset ?? 0,
      limit: params?.limit ?? 40,
      refresh: params?.refresh ?? false,
    },
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

// ==================== 智能内外网访问安全策略 ====================

export type AuthPolicyMode = "lan_bypass" | "always" | "none";

export interface AuthPolicyResponse {
  mode: AuthPolicyMode;
  has_api_key: boolean;
  key_masked: string;
  trusted_relay_domains: string[];
  current_exempt: boolean;
  current_channel: string;
  client_ip: string;
  request_host: string;
}

export async function apiGetAuthPolicy(): Promise<AuthPolicyResponse> {
  const { data } = await client.get<Ok<AuthPolicyResponse>, unknown, true>({
    url: "/api/v1/studio/auth-policy",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiUpdateAuthPolicy(body: {
  mode?: AuthPolicyMode;
  api_key?: string;
  trusted_relay_domains?: string[];
}): Promise<AuthPolicyResponse> {
  const { data } = await client.put<Ok<AuthPolicyResponse>, unknown, true>({
    url: "/api/v1/studio/auth-policy",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}
