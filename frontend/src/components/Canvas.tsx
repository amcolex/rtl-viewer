/**
 * The main diagram canvas.
 *
 * Responsibilities:
 *   1. Watch the current Scope in the store
 *   2. Run ELK layout whenever the Scope changes
 *   3. Feed the laid-out nodes + edges into @xyflow/react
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
  MarkerType,
  type Node,
  type Edge,
  useReactFlow,
  ReactFlowProvider,
} from "@xyflow/react";
import { InstanceNode } from "./InstanceNode";
import { BoundaryPortNode } from "./BoundaryPortNode";
import { LogicRegionNode } from "./LogicRegionNode";
import { ElkEdge } from "./ElkEdge";
import {
  layoutScope,
  type LayoutedNode,
  type LayoutedEdge,
  type LayoutedGlobalLegend,
  legendLabelForGlobalSignal,
} from "@/layout/elk";
import { useViewer } from "@/state/store";
import type { NetClass } from "@/api/types";

const nodeTypes = {
  instance: InstanceNode,
  boundary: BoundaryPortNode,
  "logic-region": LogicRegionNode,
};

const edgeTypes = {
  elk: ElkEdge,
};

// Visual weighting per net class — clocks and resets fade into the background
// so the data flow pops.
const EDGE_STYLE_BY_CLASS: Record<NetClass, { stroke: string; strokeWidth: number; strokeDasharray?: string }> = {
  clock: { stroke: "var(--color-edge-clock)", strokeWidth: 1, strokeDasharray: "4 3" },
  reset: { stroke: "var(--color-edge-reset)", strokeWidth: 1, strokeDasharray: "2 3" },
  control: { stroke: "var(--color-edge-control)", strokeWidth: 1.2 },
  data: { stroke: "var(--color-edge-data)", strokeWidth: 1.4 },
};

function CanvasInner() {
  const scope = useViewer((s) => s.scope);
  const scopePath = useViewer((s) => s.scopePath);
  const selected = useViewer((s) => s.selected);
  const hoveredNetId = useViewer((s) => s.hoveredNetId);
  const edgeViewMode = useViewer((s) => s.edgeViewMode);
  const selectFn = useViewer((s) => s.select);
  const [nodes, setNodes] = useState<LayoutedNode[]>([]);
  const [edges, setEdges] = useState<LayoutedEdge[]>([]);
  const [globalLegend, setGlobalLegend] = useState<LayoutedGlobalLegend>({ clocks: [], resets: [] });
  const [ready, setReady] = useState(false);
  const { fitView } = useReactFlow();
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    setReady(false);
    if (!scope) {
      setNodes([]);
      setEdges([]);
      setGlobalLegend({ clocks: [], resets: [] });
      return;
    }
    (async () => {
      const {
        nodes: laidNodes,
        edges: laidEdges,
        globalLegend: laidLegend,
      } = await layoutScope(scope, edgeViewMode);
      if (cancelled) return;
      setNodes(laidNodes);
      setEdges(laidEdges);
      setGlobalLegend(laidLegend);
      requestAnimationFrame(() => {
        // Two RAFs + generous maxZoom so small scopes still fill the viewport
        // rather than being clamped to ReactFlow's default zoom ceiling.
        const opts = { padding: 0.08, duration: 0, maxZoom: 2.2 };
        fitView(opts);
        requestAnimationFrame(() => {
          fitView(opts);
          requestAnimationFrame(() => {
            if (!cancelled) setReady(true);
          });
        });
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [scope, edgeViewMode, fitView]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    root.setAttribute("data-layout-ready", ready ? "1" : "0");
  }, [ready]);

  const placeholder = useMemo(() => {
    if (
      scope &&
      scope.module.instances.length === 0 &&
      (scope.module.logic_regions?.length ?? 0) === 0
    ) {
      return (
        <div
          className="absolute inset-0 flex items-center justify-center pointer-events-none"
          data-testid="canvas-empty"
        >
          <div className="text-center">
            <div className="font-mono text-[13px] text-[var(--color-text-muted)]">
              Leaf module with no child instances or inline RTL at this scope.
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

  // Edges to highlight: those incident to the selected node, plus all
  // segments of the currently-hovered net (so a fan-out lights up as one
  // logical wire instead of just the segment under the cursor).
  const hotEdgeIds = useMemo(() => {
    const ids = new Set<string>();
    if (selected) {
      for (const e of edges) {
        if (e.source === selected || e.target === selected) ids.add(e.id);
      }
    }
    if (hoveredNetId) {
      for (const e of edges) {
        if (e.data.netId === hoveredNetId) ids.add(e.id);
      }
    }
    return ids;
  }, [edges, selected, hoveredNetId]);

  const hasFocus = !!selected || !!hoveredNetId;
  const xyflowEdges: Edge[] = useMemo(
    () =>
      edges.map((e) => {
        const base = EDGE_STYLE_BY_CLASS[e.data.classification];
        const isHot = hotEdgeIds.has(e.id);
        const kind = e.data.render_kind;
        const isGroup = kind === "group";
        const isBus = kind === "bus";

        // Color: groups go to accent (visually distinct from per-net flow);
        // buses keep their classification color so the data/control palette
        // remains the dominant grouping signal.
        const strokeColor = isHot
          ? "var(--color-edge-hot)"
          : isGroup
            ? "var(--color-accent)"
            : base.stroke;

        // Stroke widths: signal < bus < group, with a hot bump on each.
        let strokeWidth = base.strokeWidth;
        if (isGroup) strokeWidth = isHot ? 5.6 : 4.8;
        else if (isBus) strokeWidth = isHot ? 3.4 : 2.6;
        else if (isHot) strokeWidth = base.strokeWidth + 0.8;

        return {
          id: e.id,
          source: e.source,
          target: e.target,
          sourceHandle: e.sourceHandle,
          targetHandle: e.targetHandle,
          type: "elk",
          data: e.data,
          className: `rtl-edge rtl-edge-${e.data.classification} rtl-edge-${kind}${
            isHot ? " rtl-edge-hot" : ""
          }`,
          style: {
            stroke: strokeColor,
            strokeWidth,
            strokeDasharray: isHot || isGroup || isBus ? undefined : base.strokeDasharray,
            strokeOpacity: isGroup ? 0.94 : undefined,
            opacity: hasFocus && !isHot ? 0.3 : 1,
          },
          // Arrowheads are useful in dense RTL graphs as long as they follow the
          // real ELK-routed orthogonal path.
          markerEnd: {
            type: MarkerType.ArrowClosed,
            width: isHot ? 12 : 10,
            height: isHot ? 12 : 10,
            color: strokeColor,
          },
          interactionWidth: isGroup ? 24 : isBus ? 18 : 14,
          focusable: false,
        };
      }),
    [edges, hasFocus, hotEdgeIds],
  );

  const onPaneClick = useCallback(() => {
    selectFn(null);
  }, [selectFn]);

  const edgeCount = edges.length;
  const netCount = scope?.module.nets.length ?? 0;
  const logicRegionCount = scope?.module.logic_regions?.length ?? 0;
  const instanceCount = scope?.module.instances.length ?? 0;
  const showGlobalLegend = globalLegend.clocks.length > 0 || globalLegend.resets.length > 0;

  return (
    <div
      ref={rootRef}
      className="relative w-full h-full"
      data-testid="canvas-root"
      data-scope-path={scopePath.join(".")}
      data-layout-ready="0"
      data-net-count={netCount}
      data-edge-count={edgeCount}
      data-instance-count={instanceCount}
      data-logic-region-count={logicRegionCount}
    >
      <ReactFlow
        nodes={xyflowNodes}
        edges={xyflowEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onPaneClick={onPaneClick}
        minZoom={0.15}
        maxZoom={2.5}
        proOptions={{ hideAttribution: true }}
        panOnScroll
        panOnScrollSpeed={0.2}
        selectionOnDrag={false}
      >
        <Background color="#c7cdd6" gap={20} size={1} />
        <Controls showInteractive={false} />
        <MiniMap
          pannable
          zoomable
          nodeColor={(n) => {
            if (n.type === "boundary") return "#94a3b8";
            if (n.type === "logic-region") {
              const kind = (n.data as { region?: { kind?: string } } | undefined)
                ?.region?.kind;
              switch (kind) {
                case "always_ff":
                  return "#d97706";
                case "always_comb":
                  return "#059669";
                case "always_latch":
                  return "#dc2626";
                case "assign":
                  return "#0284c7";
                case "generate":
                  return "#7c3aed";
                default:
                  return "#64748b";
              }
            }
            return "#6366f1";
          }}
          maskColor="rgba(15,23,42,0.12)"
        />
      </ReactFlow>
      {showGlobalLegend && (
        <div className="rtl-global-legend" data-testid="global-legend">
          <div className="rtl-global-legend-title">Implicit globals</div>
          {globalLegend.clocks.length > 0 && (
            <div className="rtl-global-legend-section">
              <div className="rtl-global-legend-label">Clock domains</div>
              <div className="rtl-global-legend-list">
                {globalLegend.clocks.map((entry) => (
                  <div
                    key={entry.name}
                    className="rtl-global-legend-item rtl-global-legend-item-clock"
                    title={`${legendLabelForGlobalSignal(entry)}\n${entry.participantCount} nodes`}
                  >
                    <span className="rtl-global-legend-item-name">
                      {legendLabelForGlobalSignal(entry)}
                    </span>
                    <span className="rtl-global-legend-item-count">{entry.participantCount}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {globalLegend.resets.length > 0 && (
            <div className="rtl-global-legend-section">
              <div className="rtl-global-legend-label">Reset domains</div>
              <div className="rtl-global-legend-list">
                {globalLegend.resets.map((entry) => (
                  <div
                    key={entry.name}
                    className="rtl-global-legend-item rtl-global-legend-item-reset"
                    title={`${legendLabelForGlobalSignal(entry)}\n${entry.participantCount} nodes`}
                  >
                    <span className="rtl-global-legend-item-name">
                      {legendLabelForGlobalSignal(entry)}
                    </span>
                    <span className="rtl-global-legend-item-count">{entry.participantCount}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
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
