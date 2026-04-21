/**
 * The main diagram canvas.
 *
 * Responsibilities:
 *   1. Watch the current Scope in the store
 *   2. Run ELK layout whenever the Scope changes
 *   3. Feed the laid-out nodes into @xyflow/react
 *   4. Signal "layout is ready and settled" via `data-layout-ready="1"` on
 *      the canvas root, which the Playwright testkit waits on before
 *      screenshotting (design.md §12).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  type Node,
  useReactFlow,
  ReactFlowProvider,
} from "@xyflow/react";
import { InstanceNode } from "./InstanceNode";
import { layoutScope, type LayoutedNode } from "@/layout/elk";
import { useViewer } from "@/state/store";

const nodeTypes = {
  instance: InstanceNode,
};

function CanvasInner() {
  const scope = useViewer((s) => s.scope);
  const scopePath = useViewer((s) => s.scopePath);
  const [nodes, setNodes] = useState<LayoutedNode[]>([]);
  const [ready, setReady] = useState(false);
  const { fitView } = useReactFlow();
  const rootRef = useRef<HTMLDivElement | null>(null);

  // Re-layout whenever the scope changes.
  useEffect(() => {
    let cancelled = false;
    setReady(false);
    if (!scope) {
      setNodes([]);
      return;
    }
    (async () => {
      const { nodes: laid } = await layoutScope(scope);
      if (cancelled) return;
      setNodes(laid);
      // Wait a tick so React paints the new nodes, then fit.
      requestAnimationFrame(() => {
        fitView({ padding: 0.15, duration: 0 });
        // One more RAF to make sure the DOM is settled.
        requestAnimationFrame(() => {
          if (!cancelled) setReady(true);
        });
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [scope, fitView]);

  // Reflect layout-ready on the DOM so Playwright can block on it.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    root.setAttribute("data-layout-ready", ready ? "1" : "0");
  }, [ready]);

  const placeholder = useMemo(() => {
    if (scope && scope.module.instances.length === 0) {
      return (
        <div
          className="absolute inset-0 flex items-center justify-center pointer-events-none"
          data-testid="canvas-empty"
        >
          <div className="text-center">
            <div className="font-mono text-[13px] text-[var(--color-text-muted)]">
              Leaf module — no child instances at this scope.
            </div>
            <div className="font-mono text-[11px] text-[var(--color-text-dim)] mt-1">
              Inline RTL rendering lands in the next milestone.
            </div>
          </div>
        </div>
      );
    }
    return null;
  }, [scope]);

  const xyflowNodes: Node[] = useMemo(
    () =>
      nodes.map((n) => ({
        id: n.id,
        type: n.type,
        position: n.position,
        data: n.data,
        width: n.width,
        height: n.height,
        draggable: true,
        selectable: true,
      })),
    [nodes],
  );

  const onPaneClick = useCallback(() => {
    useViewer.getState().select(null);
  }, []);

  return (
    <div
      ref={rootRef}
      className="relative w-full h-full"
      data-testid="canvas-root"
      data-scope-path={scopePath.join(".")}
      data-layout-ready="0"
    >
      <ReactFlow
        nodes={xyflowNodes}
        edges={[]}
        nodeTypes={nodeTypes}
        onPaneClick={onPaneClick}
        minZoom={0.15}
        maxZoom={2.5}
        proOptions={{ hideAttribution: true }}
        panOnScroll
        selectionOnDrag={false}
      >
        <Background color="#1f232c" gap={20} size={1} />
        <Controls showInteractive={false} />
        <MiniMap
          pannable
          zoomable
          nodeColor={() => "#3a3f4c"}
          maskColor="rgba(11,13,18,0.8)"
        />
      </ReactFlow>
      {placeholder}
    </div>
  );
}

export function Canvas() {
  return (
    <ReactFlowProvider>
      <CanvasInner />
    </ReactFlowProvider>
  );
}
