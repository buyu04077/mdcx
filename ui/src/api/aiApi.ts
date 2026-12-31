import { client } from "@/client/client.gen";

const API_SECURITY = [{ name: "X-API-KEY", type: "apiKey" as const }];
const JSON_HEADERS = { "Content-Type": "application/json" };

type Ok<T> = { 200: T };

export interface AiStatusResponse {
  llm_configured: boolean;
  llm_model: string;
  llm_url: string;
  llm_key_set?: boolean;
  llm_key_masked?: string;
  emby_configured: boolean;
  total_library_nfos: number;
  snapshots_count: number;
}

export interface TestLlmResponse {
  ok: boolean;
  elapsed_ms: number;
  message: string;
}

export type AuditIssueCode =
  | "english_pollution"
  | "japanese_residual"
  | "junk_or_missing"
  | "suspected_mismatch"
  | "tag_bloat";

export interface AuditItemDto {
  nfo_path: string;
  source: "vault" | "legacy";
  number: string;
  title: string;
  actor: string;
  release: string;
  series: string;
  tag_count: number;
  outline_len: number;
  issues: AuditIssueCode[];
  reasons: string[];
  severity: "high" | "medium" | "low";
  health_score: number;
}

export interface AiQualityAuditResponse {
  total_scanned: number;
  problem_count: number;
  healthy_count: number;
  counts_by_issue: Record<string, number>;
  items: AuditItemDto[];
}

export interface PolishFieldsSnapshot {
  title: string;
  outline: string;
  tag: string;
  series: string;
  tagline: string;
}

export interface PolishDiffItemDto {
  nfo_path: string;
  number: string;
  actor: string;
  release: string;
  ok: boolean;
  error: string;
  before: PolishFieldsSnapshot;
  after: PolishFieldsSnapshot;
  changed_fields: string[];
}

export interface PolishPreviewResponse {
  total: number;
  succeeded: number;
  failed: number;
  warning: string;
  items: PolishDiffItemDto[];
}

export interface PolishApplyResponse {
  updated: number;
  snapshot_batch_id: string;
  emby_refreshed: boolean;
  emby_message: string;
  errors: string[];
  message: string;
}

export interface RollbackSnapshotDto {
  batch_id: string;
  kind: string;
  label: string;
  created_at: string;
  count: number;
}

export interface RollbackResponse {
  restored: number;
  emby_refreshed: boolean;
  errors: string[];
  message: string;
}

export interface ActorVariantCount {
  name: string;
  count: number;
}

export interface ActorAliasGroupDto {
  group_id: string;
  target_name: string;
  variants: ActorVariantCount[];
  affected_movies: number;
  source: "local" | "ai";
  reason: string;
}

export interface ActorAliasScanResponse {
  total_movies: number;
  total_unique_actors: number;
  split_groups_count: number;
  ai_used: boolean;
  ai_message: string;
  groups: ActorAliasGroupDto[];
}

export interface ActorAliasApplyResponse {
  updated_nfos: number;
  snapshot_batch_id: string;
  emby_refreshed: boolean;
  emby_message: string;
  errors: string[];
  message: string;
}

export interface AiSearchItemDto {
  nfo_path: string;
  folder_path: string;
  source: "vault" | "legacy";
  number: string;
  title: string;
  originaltitle: string;
  actor: string;
  release: string;
  year: string;
  studio: string;
  series: string;
  tag: string;
  outline: string;
  tagline: string;
  has_sub: boolean;
  poster_path: string;
  thumb_path: string;
  match_score: number;
  match_reason: string;
}

export interface AiSemanticSearchResponse {
  query: string;
  ai_used: boolean;
  note: string;
  expanded_keywords: string[];
  total_library: number;
  items: AiSearchItemDto[];
}

export interface AiSimilarResponse {
  anchor_number: string;
  anchor_title: string;
  items: AiSearchItemDto[];
}

export interface ThemeCollectionMovieDto {
  number: string;
  title: string;
  actor: string;
  release: string;
  nfo_path: string;
  emby_id: string;
}

export interface ThemeCollectionProposalDto {
  theme_id: string;
  name: string;
  description: string;
  badge: string;
  source: "ai" | "local";
  total_count: number;
  emby_matched_count: number;
  items: ThemeCollectionMovieDto[];
}

export interface ThemeCollectionsResponse {
  emby_connected: boolean;
  emby_message: string;
  ai_used: boolean;
  ai_message: string;
  total_library: number;
  themes: ThemeCollectionProposalDto[];
}

export interface TasteMetricItem {
  name: string;
  weight: number;
}

export interface TasteRadarResponse {
  emby_connected: boolean;
  emby_message: string;
  signal_mode: "emby_behavior" | "library_collection";
  ai_used: boolean;
  total_library: number;
  favorite_count: number;
  played_count: number;
  unwatched_count: number;
  sub_preference_pct: number;
  persona_title: string;
  persona_summary: string;
  top_actors: TasteMetricItem[];
  top_tags: TasteMetricItem[];
  top_studios: TasteMetricItem[];
  top_years: TasteMetricItem[];
  unwatched_gems: AiSearchItemDto[];
}

export async function apiGetAiStatus(): Promise<AiStatusResponse> {
  const { data } = await client.get<Ok<AiStatusResponse>, unknown, true>({
    url: "/api/v1/studio/ai/status",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiUpdateAiLlmConfig(body: {
  llm_url: string;
  llm_model: string;
  llm_key?: string;
  clear_key?: boolean;
}): Promise<AiStatusResponse> {
  const { data } = await client.put<Ok<AiStatusResponse>, unknown, true>({
    url: "/api/v1/studio/ai/llm-config",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiTestAiLlm(body?: {
  llm_url?: string;
  llm_model?: string;
  llm_key?: string;
}): Promise<TestLlmResponse> {
  const { data } = await client.post<Ok<TestLlmResponse>, unknown, true>({
    url: "/api/v1/studio/ai/test-llm",
    body: body ?? {},
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiAuditAiNfoQuality(): Promise<AiQualityAuditResponse> {
  const { data } = await client.post<Ok<AiQualityAuditResponse>, unknown, true>({
    url: "/api/v1/studio/ai/audit",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiPreviewAiPolish(body: {
  nfo_paths: string[];
  title_style?: "concise" | "faithful";
  tag_mode?: "standardize" | "dedup_only";
}): Promise<PolishPreviewResponse> {
  const { data } = await client.post<Ok<PolishPreviewResponse>, unknown, true>({
    url: "/api/v1/studio/ai/polish-preview",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiApplyAiPolish(body: {
  items: {
    nfo_path: string;
    title?: string;
    outline?: string;
    tag?: string;
    series?: string;
    tagline?: string;
  }[];
  refresh_emby?: boolean;
}): Promise<PolishApplyResponse> {
  const { data } = await client.post<Ok<PolishApplyResponse>, unknown, true>({
    url: "/api/v1/studio/ai/polish-apply",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiListAiSnapshots(): Promise<RollbackSnapshotDto[]> {
  const { data } = await client.get<Ok<RollbackSnapshotDto[]>, unknown, true>({
    url: "/api/v1/studio/ai/snapshots",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiRollbackAiSnapshot(batch_id: string, refresh_emby = true): Promise<RollbackResponse> {
  const { data } = await client.post<Ok<RollbackResponse>, unknown, true>({
    url: "/api/v1/studio/ai/rollback",
    body: { batch_id, refresh_emby },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiScanActorAliases(use_ai = false): Promise<ActorAliasScanResponse> {
  const { data } = await client.post<Ok<ActorAliasScanResponse>, unknown, true>({
    url: "/api/v1/studio/ai/actors/scan",
    body: { use_ai },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiApplyActorAliases(
  groups: { target_name: string; aliases: string[] }[],
  refresh_emby = true,
): Promise<ActorAliasApplyResponse> {
  const { data } = await client.post<Ok<ActorAliasApplyResponse>, unknown, true>({
    url: "/api/v1/studio/ai/actors/apply",
    body: { groups, refresh_emby },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiAiSemanticSearch(body: {
  query: string;
  limit?: number;
  use_ai?: boolean;
}): Promise<AiSemanticSearchResponse> {
  const { data } = await client.post<Ok<AiSemanticSearchResponse>, unknown, true>({
    url: "/api/v1/studio/ai/search",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiAiFindSimilarWorks(body: {
  nfo_path?: string;
  number?: string;
  limit?: number;
}): Promise<AiSimilarResponse> {
  const { data } = await client.post<Ok<AiSimilarResponse>, unknown, true>({
    url: "/api/v1/studio/ai/similar",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiProposeAiThemeCollections(body?: {
  min_items?: number;
  use_ai?: boolean;
}): Promise<ThemeCollectionsResponse> {
  const { data } = await client.post<Ok<ThemeCollectionsResponse>, unknown, true>({
    url: "/api/v1/studio/ai/theme-collections",
    body: body ?? { min_items: 2, use_ai: true },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiApplyAiThemeCollections(
  themes: { name: string; items: ThemeCollectionMovieDto[] }[],
  refresh_emby = true,
): Promise<{ message: string; created_collections: number; updated_collections: number; errors: string[] }> {
  const { data } = await client.post<
    Ok<{ message: string; created_collections: number; updated_collections: number; errors: string[] }>,
    unknown,
    true
  >({
    url: "/api/v1/studio/ai/theme-collections/apply",
    body: { themes, refresh_emby },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiBuildAiTasteRadar(use_ai = true): Promise<TasteRadarResponse> {
  const { data } = await client.post<Ok<TasteRadarResponse>, unknown, true>({
    url: "/api/v1/studio/ai/taste-radar",
    body: { use_ai },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}
