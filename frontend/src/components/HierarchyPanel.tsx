/**
 * Left-side hierarchy panel — lists the elaborated design tree. Click any
 * node to jump to that scope.
 */
import { useMemo, useState } from "react";
import { ChevronRight, ChevronDown, Cpu, Box, Boxes } from "lucide-react";
import type { HierarchyNode } from "@/api/types";
import { useViewer } from "@/state/store";
import { cn } from "@/lib/cn";

function pathForId(root: HierarchyNode, id: string): string[] | null {
  if (root.id === id) return [root.name];
  for (const c of root.children) {
    const tail = pathForId(c, id);
    if (tail) return [root.name, ...tail];
  }
  return null;
}

function Row({ node, depth }: { node: HierarchyNode; depth: number }) {
  const project = useViewer((s) => s.project);
  const scopePath = useViewer((s) => s.scopePath);
  const enterScope = useViewer((s) => s.enterScope);
  const [open, setOpen] = useState(true);

  const hasChildren = node.children.length > 0;
  const isCurrent = useMemo(() => {
    if (!project) return false;
    const p = pathForId(project.hierarchy, node.id);
    if (!p) return false;
    return p.length === scopePath.length && p.every((s, i) => s === scopePath[i]);
  }, [project, node.id, scopePath]);

  const go = () => {
    if (!project) return;
    const p = pathForId(project.hierarchy, node.id);
    if (p) void enterScope(p);
  };

  return (
    <div>
      <div
        className={cn(
          "flex items-center gap-1 py-0.5 pr-2 cursor-pointer font-mono text-[12px] rounded",
          isCurrent
            ? "bg-[var(--color-accent-soft)] text-[var(--color-text)]"
            : "text-[var(--color-text-muted)] hover:bg-[var(--color-surface-raised)] hover:text-[var(--color-text)]",
        )}
        style={{ paddingLeft: 4 + depth * 14 }}
        onClick={go}
        data-testid={`hier-row-${node.name}`}
      >
        {hasChildren ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setOpen((v) => !v);
            }}
            className="shrink-0"
          >
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
        ) : (
          <span className="inline-block w-3" />
        )}
        {depth === 0 ? (
          <Cpu size={12} className="text-[var(--color-accent)] shrink-0" />
        ) : hasChildren ? (
          <Boxes size={12} className="text-[var(--color-accent)] shrink-0" />
        ) : (
          <Box size={12} className="text-[var(--color-text-dim)] shrink-0" />
        )}
        <span className="truncate">{node.name}</span>
        <span className="text-[var(--color-text-dim)] truncate">: {node.module}</span>
      </div>
      {hasChildren && open && (
        <div>
          {node.children.map((c) => (
            <Row key={c.id} node={c} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  );
}

export function HierarchyPanel() {
  const project = useViewer((s) => s.project);
  if (!project) return null;
  return (
    <div
      className="h-full overflow-auto py-2"
      data-testid="hierarchy-panel"
    >
      <div className="px-3 pb-2 text-[10px] uppercase tracking-wider text-[var(--color-text-dim)]">
        Hierarchy
      </div>
      <Row node={project.hierarchy} depth={0} />
    </div>
  );
}
