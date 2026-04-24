/**
 * Thin wrapper around fetch() for the RTL Viewer API.
 *
 * Two transport modes:
 *   1. **Server**: in dev (`pixi run dev*`) and prod-deploy, the frontend
 *      talks to `/api/v1/...` via fetch. Vite proxies /api in dev.
 *   2. **Static bundle**: when generated via `rtlviewer export`, the host
 *      HTML inlines the entire project as `window.__RTLVIEWER_DATA__`
 *      before the bundle loads. We detect that and serve all reads from
 *      memory — no network at all, so the bundle works on file:// and
 *      offline.
 */
import type { ProjectSummary, Scope } from "./types";

const BASE = "/api/v1";

export interface SourceResponse {
  file: string;
  contents: string;
  line_count: number;
}

interface InlineData {
  summary: ProjectSummary;
  scopes: Record<string, Scope>;
  sources: Record<string, SourceResponse> | null;
}

declare global {
  interface Window {
    __RTLVIEWER_DATA__?: InlineData;
  }
}

function inlineData(): InlineData | null {
  if (typeof window === "undefined") return null;
  return window.__RTLVIEWER_DATA__ ?? null;
}

function scopeKey(path: string[]): string {
  return path.join(".");
}

async function j<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(
      `GET ${url} -> ${res.status} ${res.statusText}${body ? `: ${body}` : ""}`,
    );
  }
  return res.json() as Promise<T>;
}

export function getProject(): Promise<ProjectSummary> {
  const inline = inlineData();
  if (inline) return Promise.resolve(inline.summary);
  return j<ProjectSummary>(`${BASE}/project`);
}

export function getScope(path: string[]): Promise<Scope> {
  const inline = inlineData();
  if (inline) {
    const scope = inline.scopes[scopeKey(path)];
    if (scope) return Promise.resolve(scope);
    return Promise.reject(
      new Error(`scope not found in static bundle: ${scopeKey(path)}`),
    );
  }
  const qs = path.map((p) => `path=${encodeURIComponent(p)}`).join("&");
  return j<Scope>(`${BASE}/project/scope?${qs}`);
}

export function getSource(file: string): Promise<SourceResponse> {
  const inline = inlineData();
  if (inline) {
    const src = inline.sources?.[file];
    if (src) return Promise.resolve(src);
    return Promise.reject(
      new Error(`source not bundled: ${file}`),
    );
  }
  return j<SourceResponse>(`${BASE}/project/source?file=${encodeURIComponent(file)}`);
}
