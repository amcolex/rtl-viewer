import { useEffect } from "react";
import { Cpu, FileCode, AlertCircle } from "lucide-react";
import { Canvas } from "@/components/Canvas";
import { HierarchyPanel } from "@/components/HierarchyPanel";
import { Breadcrumb } from "@/components/Breadcrumb";
import { useViewer } from "@/state/store";

export default function App() {
  const loading = useViewer((s) => s.loading);
  const error = useViewer((s) => s.error);
  const project = useViewer((s) => s.project);
  const scope = useViewer((s) => s.scope);
  const edgeViewMode = useViewer((s) => s.edgeViewMode);
  const loadProject = useViewer((s) => s.loadProject);
  const setEdgeViewMode = useViewer((s) => s.setEdgeViewMode);

  useEffect(() => {
    void loadProject();
  }, [loadProject]);

  return (
    <div
      className="grid h-screen w-screen text-[var(--color-text)]"
      style={{
        gridTemplateColumns: "260px 1fr",
        gridTemplateRows: "44px 1fr",
      }}
    >
      {/* Header */}
      <header
        className="col-span-2 flex items-center justify-between border-b border-[var(--color-border)] bg-[var(--color-surface-sunken)] px-4"
        data-testid="app-header"
      >
        <div className="flex items-center gap-3">
          <Cpu size={16} className="text-[var(--color-accent)]" />
          <span className="font-mono text-[13px] font-semibold">RTL Viewer</span>
          {project && (
            <>
              <span className="text-[var(--color-border-strong)]">/</span>
              <span className="font-mono text-[12px] text-[var(--color-text-muted)]">
                {project.name}
              </span>
            </>
          )}
        </div>
        <div className="flex items-center gap-4">
          {scope && (
            <div className="flex items-center rounded-md border border-[var(--color-border)] bg-[var(--color-surface-raised)] p-0.5">
              {[
                { id: "buses" as const, label: "BUSES" },
                { id: "signals" as const, label: "Signals" },
              ].map((option) => {
                const active = edgeViewMode === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => setEdgeViewMode(option.id)}
                    className="rounded px-2.5 py-1 font-mono text-[11px] transition-colors"
                    style={{
                      background: active ? "var(--color-accent)" : "transparent",
                      color: active ? "white" : "var(--color-text-muted)",
                    }}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          )}
          {scope && <Breadcrumb />}
          {loading && (
            <span className="font-mono text-[11px] text-[var(--color-text-muted)]">
              loading…
            </span>
          )}
        </div>
      </header>

      {/* Left: hierarchy */}
      <aside
        className="border-r border-[var(--color-border)] bg-[var(--color-surface-sunken)] overflow-hidden"
        data-testid="sidebar"
      >
        <HierarchyPanel />
      </aside>

      {/* Main: canvas */}
      <main className="relative">
        {error ? (
          <div className="absolute inset-0 flex items-center justify-center">
            <div className="flex items-start gap-3 rounded-md border border-red-300 bg-red-50 px-4 py-3 max-w-lg">
              <AlertCircle className="text-red-600 mt-0.5" size={18} />
              <div className="font-mono text-[12px]">
                <div className="font-semibold text-red-700 mb-1">
                  Failed to load project
                </div>
                <div className="text-[var(--color-text-muted)]">{error}</div>
                <div className="mt-2 text-[var(--color-text-dim)] flex items-center gap-1">
                  <FileCode size={12} />
                  Is the backend running? `pixi run dev-be`
                </div>
              </div>
            </div>
          </div>
        ) : (
          <Canvas />
        )}
      </main>
    </div>
  );
}
