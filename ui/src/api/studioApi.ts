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

export interface ConfigListResponse {
  current: string;
  configs: string[];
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
