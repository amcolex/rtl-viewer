/**
 * Thin wrapper around fetch() for the RTL Viewer API.
 *
 * The frontend always talks to `/api/v1/...` — in dev that's proxied to the
 * FastAPI server by Vite (see vite.config.ts), and in production both are
 * served from the same origin.
 */
import type { ProjectSummary, Scope } from "./types";

const BASE = "/api/v1";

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
  return j<ProjectSummary>(`${BASE}/project`);
}

export function getScope(path: string[]): Promise<Scope> {
  const qs = path.map((p) => `path=${encodeURIComponent(p)}`).join("&");
  return j<Scope>(`${BASE}/project/scope?${qs}`);
}

export interface SourceResponse {
  file: string;
  contents: string;
  line_count: number;
}

export function getSource(file: string): Promise<SourceResponse> {
  return j<SourceResponse>(`${BASE}/project/source?file=${encodeURIComponent(file)}`);
}
