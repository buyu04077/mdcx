import { AxiosError } from "axios";
import { client } from "@/client/client.gen";

const API_SECURITY = [{ name: "X-API-KEY", type: "apiKey" as const }];
const JSON_HEADERS = { "Content-Type": "application/json" };

type Ok<T> = { 200: T };

export type VpnRoutingMode = "global" | "smart";
export type VpnChannelGroup = "PROXY" | "JP_PROXY";

export interface VpnUserInfo {
  upload: number;
  download: number;
  total: number;
  expire: number | null;
}

export interface VpnNodeItem {
  name: string;
  protocol: string;
  region: string;
  region_label: string;
  is_info: boolean;
  delay_ms: number | null;
  selected: boolean;
  selected_jp?: boolean;
}

export interface VpnStatusResponse {
  core_installed: boolean;
  running: boolean;
  enabled: boolean;
  routing_mode: VpnRoutingMode;
  proxy_mode: "builtin" | "manual" | "direct";
  effective_proxy: string | null;
  local_only: boolean;
  mixed_port: number;
  subscription_url: string;
  subscription_name: string;
  selected_node: string;
  jp_selected_node: string;
  jp_domain_count: number;
  format: string;
  node_count: number;
  nodes: VpnNodeItem[];
  userinfo: VpnUserInfo | null;
  updated_at: string | null;
  last_error: string;
  best_node?: string;
  best_delay_ms?: number;
  best_jp_node?: string;
  best_jp_delay_ms?: number;
}

export interface VpnDelayResponse {
  delays: Record<string, number | null>;
  tested: number;
}

export function getVpnErrorMessage(err: unknown): string {
  if (err instanceof AxiosError) {
    const detail = (err.response?.data as { detail?: string } | undefined)?.detail;
    return detail || err.message;
  }
  return String(err);
}

export async function apiGetVpnStatus(): Promise<VpnStatusResponse> {
  const { data } = await client.get<Ok<VpnStatusResponse>, unknown, true>({
    url: "/api/v1/vpn/status",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiImportVpnSubscription(body: {
  source: string;
  auto_enable?: boolean;
  auto_select_fastest?: boolean;
}): Promise<VpnStatusResponse> {
  const { data } = await client.post<Ok<VpnStatusResponse>, unknown, true>({
    url: "/api/v1/vpn/import",
    body,
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiRefreshVpnSubscription(): Promise<VpnStatusResponse> {
  const { data } = await client.post<Ok<VpnStatusResponse>, unknown, true>({
    url: "/api/v1/vpn/refresh",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiToggleVpn(enabled: boolean): Promise<VpnStatusResponse> {
  const { data } = await client.post<Ok<VpnStatusResponse>, unknown, true>({
    url: "/api/v1/vpn/toggle",
    body: { enabled },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiSetVpnRoutingMode(
  routing_mode: VpnRoutingMode,
  auto_pick_nodes = true,
): Promise<VpnStatusResponse> {
  const { data } = await client.post<Ok<VpnStatusResponse>, unknown, true>({
    url: "/api/v1/vpn/routing",
    body: { routing_mode, auto_pick_nodes },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiSelectVpnNode(node: string, group: VpnChannelGroup = "PROXY"): Promise<VpnStatusResponse> {
  const { data } = await client.post<Ok<VpnStatusResponse>, unknown, true>({
    url: "/api/v1/vpn/select",
    body: { node, group },
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiTestVpnDelay(body?: {
  node?: string;
  test_url?: string;
  timeout_ms?: number;
}): Promise<VpnDelayResponse> {
  const { data } = await client.post<Ok<VpnDelayResponse>, unknown, true>({
    url: "/api/v1/vpn/test",
    body: body ?? {},
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiSelectFastestVpnNode(body?: {
  region?: string;
  group?: VpnChannelGroup;
  test_url?: string;
  timeout_ms?: number;
}): Promise<VpnStatusResponse> {
  const { data } = await client.post<Ok<VpnStatusResponse>, unknown, true>({
    url: "/api/v1/vpn/select-fastest",
    body: body ?? {},
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiSmartPairVpnNodes(body?: {
  test_url?: string;
  timeout_ms?: number;
}): Promise<VpnStatusResponse> {
  const { data } = await client.post<Ok<VpnStatusResponse>, unknown, true>({
    url: "/api/v1/vpn/smart-pair",
    body: body ?? {},
    headers: JSON_HEADERS,
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}

export async function apiClearVpnSubscription(): Promise<VpnStatusResponse> {
  const { data } = await client.delete<Ok<VpnStatusResponse>, unknown, true>({
    url: "/api/v1/vpn/subscription",
    responseType: "json",
    security: API_SECURITY,
    throwOnError: true,
  });
  return data;
}
