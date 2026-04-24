/**
 * Global viewer state (Zustand).
 *
 * M0/M1 surface:
 *   - project: the ProjectSummary once loaded
 *   - scopePath: current scope being rendered (e.g. ["hello_top", "u_proc"])
 *   - scope: the fetched Scope (module + instances) for scopePath
 *   - selected: currently selected instance id, or null
 *
 * Keep this tiny. Larger concerns (detail level, exploded regions, pinned
 * source file) land as those features appear in later milestones.
 */
import { create } from "zustand";
import { getProject, getScope } from "@/api/client";
import type { ProjectSummary, Scope } from "@/api/types";

export type EdgeViewMode = "signals" | "buses";

interface ViewerState {
  project: ProjectSummary | null;
  scopePath: string[];
  scope: Scope | null;
  selected: string | null;
  hoveredNetId: string | null;
  edgeViewMode: EdgeViewMode;
  loading: boolean;
  error: string | null;

  loadProject: () => Promise<void>;
  enterScope: (path: string[]) => Promise<void>;
  descend: (instanceName: string) => Promise<void>;
  ascendTo: (depth: number) => Promise<void>;
  select: (id: string | null) => void;
  setHoveredNetId: (id: string | null) => void;
  setEdgeViewMode: (mode: EdgeViewMode) => void;
}

export const useViewer = create<ViewerState>((set, get) => ({
  project: null,
  scopePath: [],
  scope: null,
  selected: null,
  hoveredNetId: null,
  edgeViewMode: "buses",
  loading: false,
  error: null,

  async loadProject() {
    set({ loading: true, error: null });
    try {
      const project = await getProject();
      const path = [project.top];
      const scope = await getScope(path);
      set({ project, scopePath: path, scope, loading: false });
    } catch (e) {
      set({ error: (e as Error).message, loading: false });
    }
  },

  async enterScope(path: string[]) {
    set({ loading: true, error: null });
    try {
      const scope = await getScope(path);
      set({ scope, scopePath: path, selected: null, loading: false });
    } catch (e) {
      set({ error: (e as Error).message, loading: false });
    }
  },

  async descend(instanceName: string) {
    const { scopePath } = get();
    await get().enterScope([...scopePath, instanceName]);
  },

  async ascendTo(depth: number) {
    const { scopePath } = get();
    if (depth < 1 || depth >= scopePath.length) return;
    await get().enterScope(scopePath.slice(0, depth));
  },

  select(id) {
    set({ selected: id });
  },

  setHoveredNetId(id) {
    if (get().hoveredNetId === id) return;
    set({ hoveredNetId: id });
  },

  setEdgeViewMode(mode) {
    set({ edgeViewMode: mode });
  },
}));
