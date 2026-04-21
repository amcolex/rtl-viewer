/**
 * ELK layered layout for a Scope.
 *
 * The canvas is organized as three columns:
 *   1. Parent module INPUT boundary ports (leftmost, act as sources)
 *   2. Instance blocks (middle, laid out by ELK)
 *   3. Parent module OUTPUT boundary ports (rightmost, act as sinks)
 *
 * Between them, we render fan-out edges: one edge per (driver, load) pair
 * on every scope-local net (see `backend/rtlviewer/ir.py` → Net). Clock and
 * reset nets are tagged with a `clock` / `reset` class so the renderer can
 * mute them and keep data flow visually dominant.
 *
 * ELK's own orthogonal edge routing is enabled so the layered algorithm
 * picks the column structure and cross-minimization for us; xyflow then
 * reuses the per-edge geometry we pass through unchanged for node positions.
 */
import ELK, { type ElkNode, type ElkExtendedEdge, type ElkPoint } from "elkjs/lib/elk.bundled.js";
import type {
  Scope,
  Instance,
  LogicRegion,
  Port,
  Net,
  NetClass,
  Direction,
} from "@/api/types";

const LAYOUT_OPTIONS: Record<string, string> = {
  "elk.algorithm": "layered",
  "elk.direction": "RIGHT",
  "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
  "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
  "elk.layered.cycleBreaking.strategy": "GREEDY",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.layered.spacing.nodeNodeBetweenLayers": "90",
  "elk.spacing.nodeNode": "36",
  "elk.spacing.edgeNode": "20",
  "elk.spacing.portPort": "12",
  "elk.portConstraints": "FIXED_SIDE",
  "elk.layered.mergeEdges": "true",
  "elk.randomSeed": "1",
};

const elk = new ELK();

// ----------------------------------------------------------------------------
// Output shape — consumed by <Canvas> and handed to xyflow.
// ----------------------------------------------------------------------------
export type LayoutedNode =
  | {
      id: string;
      type: "instance";
      position: { x: number; y: number };
      width: number;
      height: number;
      data: {
        instance: Instance;
        width: number;
        height: number;
      };
    }
  | {
      id: string;
      type: "logic-region";
      position: { x: number; y: number };
      width: number;
      height: number;
      data: {
        region: LogicRegion;
        width: number;
        height: number;
      };
    }
  | {
      id: string;
      type: "boundary";
      position: { x: number; y: number };
      width: number;
      height: number;
      data: {
        portName: string;
        portType: string;
        width: number;
        height: number;
        bitWidth: number | null;
        // "input" = parent module input (drives inward), appears on the LEFT.
        // "output" = parent module output (receives), appears on the RIGHT.
        side: "input" | "output";
      };
    };

export interface LayoutedEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle: string;
  targetHandle: string;
  data: {
    netId: string;
    netName: string;
    classification: NetClass;
    width: number | null;
    routePoints: Array<{ x: number; y: number }>;
  };
}

export interface LayoutedGraph {
  nodes: LayoutedNode[];
  edges: LayoutedEdge[];
  bounds: { width: number; height: number };
}

// ----------------------------------------------------------------------------
// Instance-block sizing heuristic. Must match what <InstanceNode> actually
// renders; if this drifts the layout auditor (design.md §12) will fail.
// ----------------------------------------------------------------------------
const TITLE_HEIGHT = 56;
const PORT_ROW_HEIGHT = 22;
const PORT_PADDING_Y = 14;
const COLUMN_GUTTER = 32;
const SIDE_PADDING = 16;
const MIN_WIDTH = 220;
const MAX_WIDTH = 560;
const MONO_CHAR_PX = 6.9;

function rowWidthPx(p: Port): number {
  const text = `${p.name}  ${p.type}`;
  return text.length * MONO_CHAR_PX + 20;
}

function sizeForInstance(inst: Instance): { width: number; height: number } {
  const ins = inst.ports.filter((p) => p.direction === "input");
  const outs = inst.ports.filter((p) => p.direction !== "input");
  const rows = Math.max(ins.length, outs.length);
  const height = TITLE_HEIGHT + PORT_PADDING_Y * 2 + rows * PORT_ROW_HEIGHT;

  const leftMax = ins.reduce((m, p) => Math.max(m, rowWidthPx(p)), 0);
  const rightMax = outs.reduce((m, p) => Math.max(m, rowWidthPx(p)), 0);
  const headerMin = (inst.name.length + inst.module.length + 8) * MONO_CHAR_PX + 40;

  const desired = Math.max(leftMax + rightMax + COLUMN_GUTTER + SIDE_PADDING, headerMin);
  const width = Math.min(Math.max(desired, MIN_WIDTH), MAX_WIDTH);
  return { width, height };
}

// ----------------------------------------------------------------------------
// Logic-region node sizing. Ports are NAME-only (no SV type) so it runs
// narrower than an instance — easier to pack lots of regions on-screen.
// Must match <LogicRegionNode>'s HEADER_HEIGHT / PORT_ROW_HEIGHT / PORT_TOP_PAD.
// ----------------------------------------------------------------------------
const LR_HEADER_HEIGHT = 44;
const LR_PORT_ROW_HEIGHT = 22;
const LR_PORT_PADDING_Y = 12;
const LR_SIDE_PADDING = 20;
const LR_COLUMN_GUTTER = 20;
const LR_MIN_WIDTH = 180;
const LR_MAX_WIDTH = 360;

function lrPortWidthPx(p: Port): number {
  // LogicRegionNode shows just the signal name + one-char arrow → tighter.
  return p.name.length * MONO_CHAR_PX + 16;
}

function sizeForLogicRegion(r: LogicRegion): { width: number; height: number } {
  const ins = r.ports.filter((p) => p.direction === "input");
  const outs = r.ports.filter((p) => p.direction !== "input");
  const rows = Math.max(ins.length, outs.length, 1);
  const height = LR_HEADER_HEIGHT + LR_PORT_PADDING_Y * 2 + rows * LR_PORT_ROW_HEIGHT;

  const leftMax = ins.reduce((m, p) => Math.max(m, lrPortWidthPx(p)), 0);
  const rightMax = outs.reduce((m, p) => Math.max(m, lrPortWidthPx(p)), 0);
  // Header text: "ALWAYS_FF" chip + 3 writes summary.
  const headerMin = (r.kind.length + r.label.length + 6) * MONO_CHAR_PX + 40;

  const desired = Math.max(
    leftMax + rightMax + LR_COLUMN_GUTTER + LR_SIDE_PADDING,
    headerMin,
  );
  const width = Math.min(Math.max(desired, LR_MIN_WIDTH), LR_MAX_WIDTH);
  return { width, height };
}

function elkPortsForLogicRegion(r: LogicRegion): NonNullable<ElkNode["ports"]> {
  const ins: Port[] = [];
  const outs: Port[] = [];
  for (const p of r.ports) {
    if (p.direction === "input") ins.push(p);
    else outs.push(p);
  }
  const ports: NonNullable<ElkNode["ports"]> = [];
  ins.forEach((p, idx) => {
    ports.push({
      id: `${r.id}::${p.name}`,
      layoutOptions: {
        "port.side": "WEST",
        "port.index": String(ins.length - idx),
      },
      y:
        LR_HEADER_HEIGHT +
        LR_PORT_PADDING_Y +
        idx * LR_PORT_ROW_HEIGHT +
        LR_PORT_ROW_HEIGHT / 2,
      width: 0,
      height: 0,
    });
  });
  outs.forEach((p, idx) => {
    ports.push({
      id: `${r.id}::${p.name}`,
      layoutOptions: {
        "port.side": "EAST",
        "port.index": String(idx),
      },
      y:
        LR_HEADER_HEIGHT +
        LR_PORT_PADDING_Y +
        idx * LR_PORT_ROW_HEIGHT +
        LR_PORT_ROW_HEIGHT / 2,
      width: 0,
      height: 0,
    });
  });
  return ports;
}

// ----------------------------------------------------------------------------
// Boundary-port node sizing: a small chip. Width grows with the label.
// ----------------------------------------------------------------------------
const BOUNDARY_HEIGHT = 34;
const BOUNDARY_MIN_WIDTH = 110;
const BOUNDARY_MAX_WIDTH = 240;

function sizeForBoundary(name: string, type: string): { width: number; height: number } {
  const text = `${name}  ${type}`;
  const w = Math.min(
    BOUNDARY_MAX_WIDTH,
    Math.max(BOUNDARY_MIN_WIDTH, text.length * MONO_CHAR_PX + 28),
  );
  return { width: w, height: BOUNDARY_HEIGHT };
}

// ----------------------------------------------------------------------------
// Port placement inside each ElkNode — matches the Handle positions in
// <InstanceNode> so xyflow's edge endpoints land on the visible dots.
// ----------------------------------------------------------------------------
function elkPortsForInstance(inst: Instance): NonNullable<ElkNode["ports"]> {
  const ins: Port[] = [];
  const outs: Port[] = [];
  for (const p of inst.ports) {
    if (p.direction === "input") ins.push(p);
    else outs.push(p);
  }
  const ports: NonNullable<ElkNode["ports"]> = [];
  ins.forEach((p, idx) => {
    ports.push({
      id: `${inst.id}::${p.name}`,
      layoutOptions: {
        "port.side": "WEST",
        "port.index": String(ins.length - idx), // top-down ordering
      },
      y: TITLE_HEIGHT + PORT_PADDING_Y + idx * PORT_ROW_HEIGHT + PORT_ROW_HEIGHT / 2,
      width: 0,
      height: 0,
    });
  });
  outs.forEach((p, idx) => {
    ports.push({
      id: `${inst.id}::${p.name}`,
      layoutOptions: {
        "port.side": "EAST",
        "port.index": String(idx),
      },
      y: TITLE_HEIGHT + PORT_PADDING_Y + idx * PORT_ROW_HEIGHT + PORT_ROW_HEIGHT / 2,
      width: 0,
      height: 0,
    });
  });
  return ports;
}

// Stable boundary-node id. `side` distinguishes the same port name being used
// on input vs output (rare but possible with inout — keep it unambiguous).
function boundaryNodeId(portName: string, side: "input" | "output"): string {
  return `__boundary__${side}__${portName}`;
}

// ----------------------------------------------------------------------------
// Edge synthesis: fan each net's drivers out to each of its loads.
// ----------------------------------------------------------------------------
interface RawEdge {
  id: string;
  sourceNode: string;
  sourcePort: string;
  targetNode: string;
  targetPort: string;
  netId: string;
  netName: string;
  classification: NetClass;
  width: number | null;
}

function samePoint(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
  return Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01;
}

function pushUniquePoint(
  out: Array<{ x: number; y: number }>,
  point: Pick<ElkPoint, "x" | "y">,
): void {
  const next = { x: point.x, y: point.y };
  const last = out.at(-1);
  if (!last || !samePoint(last, next)) out.push(next);
}

function routePointsForEdge(edge: ElkExtendedEdge | undefined): Array<{ x: number; y: number }> {
  if (!edge?.sections?.length) return [];

  const sectionById = new Map(edge.sections.map((section) => [section.id, section]));
  const ordered: NonNullable<ElkExtendedEdge["sections"]> = [];
  let current: NonNullable<ElkExtendedEdge["sections"]>[number] | undefined =
    edge.sections.find((section) => (section.incomingSections?.length ?? 0) === 0) ??
    edge.sections[0];
  const seen = new Set<string>();

  while (current && !seen.has(current.id)) {
    ordered.push(current);
    seen.add(current.id);
    const nextId: string | undefined = (current.outgoingSections ?? []).find(
      (id) => !seen.has(id),
    );
    current = nextId ? sectionById.get(nextId) : undefined;
  }

  if (ordered.length === 0) ordered.push(edge.sections[0]);

  const points: Array<{ x: number; y: number }> = [];
  for (const section of ordered) {
    pushUniquePoint(points, section.startPoint);
    for (const bendPoint of section.bendPoints ?? []) {
      pushUniquePoint(points, bendPoint);
    }
    pushUniquePoint(points, section.endPoint);
  }
  return points;
}

function endpointNodeId(e: Net["endpoints"][number]): string {
  if (e.boundary) {
    // drivers on boundary live on the INPUT column; loads on the OUTPUT column.
    const side = e.direction === "driver" ? "input" : "output";
    return boundaryNodeId(e.port, side);
  }
  if (e.logic_region_id) return e.logic_region_id;
  return e.instance_id!;
}

function synthesizeEdges(nets: Net[], topInstanceId: string): RawEdge[] {
  const edges: RawEdge[] = [];
  for (const net of nets) {
    const drivers = net.endpoints.filter((e) => e.direction === "driver");
    const loads = net.endpoints.filter(
      (e) => e.direction === "load" || e.direction === "bidir",
    );
    for (const d of drivers) {
      const sourceNode = endpointNodeId(d);
      const sourcePort = d.port;
      for (const l of loads) {
        const targetNode = endpointNodeId(l);
        const targetPort = l.port;
        // Guard against self-loops on the same port (shouldn't happen, but
        // drop defensively — bidir ports occasionally report a net where
        // driver == load).
        if (sourceNode === targetNode && sourcePort === targetPort) continue;
        edges.push({
          id: `${net.id}::${sourceNode}.${sourcePort}->${targetNode}.${targetPort}`,
          sourceNode,
          sourcePort,
          targetNode,
          targetPort,
          netId: net.id,
          netName: net.name,
          classification: net.classification,
          width: net.width,
        });
      }
    }
  }
  // Deterministic order for stable rendering and snapshots.
  edges.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  // `topInstanceId` is reserved for future cross-scope features.
  void topInstanceId;
  return edges;
}

// ----------------------------------------------------------------------------
// Main entrypoint.
// ----------------------------------------------------------------------------
export async function layoutScope(scope: Scope): Promise<LayoutedGraph> {
  const mod = scope.module;
  const instances = mod.instances;
  const logicRegions = mod.logic_regions ?? [];
  const nets = mod.nets;

  // Synthesize edges first so we know which boundary ports actually have
  // something to connect to. Boundary ports with zero edges at this scope
  // typically mean the signal is used only by inline RTL we don't render,
  // or is a genuinely floating signal — either way, no sense pinning a
  // chip with nowhere to land.
  const rawEdges = synthesizeEdges(nets, instances[0]?.id ?? "__root__");

  const boundaryPortsWithEdges = new Set<string>();
  for (const e of rawEdges) {
    if (e.sourceNode.startsWith("__boundary__"))
      boundaryPortsWithEdges.add(`input:${e.sourcePort}`);
    if (e.targetNode.startsWith("__boundary__"))
      boundaryPortsWithEdges.add(`output:${e.targetPort}`);
  }

  const boundaryPorts: Port[] = mod.ports.filter((p) => {
    const side = p.direction === "input" ? "input" : "output";
    return boundaryPortsWithEdges.has(`${side}:${p.name}`);
  });

  const portDirToSide = (d: Direction): "input" | "output" =>
    d === "input" ? "input" : "output";

  // ELK node set: instances + logic-regions + boundary pseudo-nodes.
  const elkNodes: ElkNode[] = instances.map((inst) => {
    const { width, height } = sizeForInstance(inst);
    return {
      id: inst.id,
      width,
      height,
      layoutOptions: { portConstraints: "FIXED_POS" },
      ports: elkPortsForInstance(inst),
    };
  });

  for (const r of logicRegions) {
    const { width, height } = sizeForLogicRegion(r);
    elkNodes.push({
      id: r.id,
      width,
      height,
      layoutOptions: { portConstraints: "FIXED_POS" },
      ports: elkPortsForLogicRegion(r),
    });
  }

  for (const p of boundaryPorts) {
    const side = portDirToSide(p.direction);
    const { width, height } = sizeForBoundary(p.name, p.type);
    const nodeId = boundaryNodeId(p.name, side);
    elkNodes.push({
      id: nodeId,
      width,
      height,
      layoutOptions: {
        portConstraints: "FIXED_SIDE",
        // Pin boundaries to the first/last layer. Without this, ELK will
        // occasionally place a boundary-input mid-graph if it has a short
        // path; the `layerConstraint` forces the column we want.
        "elk.layered.layering.layerConstraint":
          side === "input" ? "FIRST_SEPARATE" : "LAST_SEPARATE",
      },
      ports: [
        {
          id: `${nodeId}::${p.name}`,
          layoutOptions: {
            "port.side": side === "input" ? "EAST" : "WEST",
          },
          width: 0,
          height: 0,
        },
      ],
    });
  }

  // Map edges to ELK's port-referencing form. `rawEdges` was computed above
  // so we could prune unused boundary ports.
  const elkEdges: ElkExtendedEdge[] = rawEdges.map((e) => ({
    id: e.id,
    sources: [`${e.sourceNode}::${e.sourcePort}`],
    targets: [`${e.targetNode}::${e.targetPort}`],
  }));

  const elkGraph: ElkNode = {
    id: "root",
    layoutOptions: LAYOUT_OPTIONS,
    children: elkNodes,
    edges: elkEdges,
  };

  const laid = await elk.layout(elkGraph);

  const nodeById = new Map<string, ElkNode>();
  for (const c of laid.children ?? []) nodeById.set(c.id!, c);
  const laidEdgeById = new Map<string, ElkExtendedEdge>();
  for (const edge of laid.edges ?? []) {
    laidEdgeById.set(edge.id!, edge as ElkExtendedEdge);
  }

  const outNodes: LayoutedNode[] = [];

  for (const inst of instances) {
    const c = nodeById.get(inst.id);
    if (!c) continue;
    const w = c.width ?? 220;
    const h = c.height ?? 120;
    outNodes.push({
      id: inst.id,
      type: "instance",
      position: { x: c.x ?? 0, y: c.y ?? 0 },
      width: w,
      height: h,
      data: { instance: inst, width: w, height: h },
    });
  }

  for (const r of logicRegions) {
    const c = nodeById.get(r.id);
    if (!c) continue;
    const w = c.width ?? 200;
    const h = c.height ?? 100;
    outNodes.push({
      id: r.id,
      type: "logic-region",
      position: { x: c.x ?? 0, y: c.y ?? 0 },
      width: w,
      height: h,
      data: { region: r, width: w, height: h },
    });
  }

  for (const p of boundaryPorts) {
    const side = portDirToSide(p.direction);
    const nodeId = boundaryNodeId(p.name, side);
    const c = nodeById.get(nodeId);
    if (!c) continue;
    const w = c.width ?? 120;
    const h = c.height ?? BOUNDARY_HEIGHT;
    outNodes.push({
      id: nodeId,
      type: "boundary",
      position: { x: c.x ?? 0, y: c.y ?? 0 },
      width: w,
      height: h,
      data: {
        portName: p.name,
        portType: p.type,
        width: w,
        height: h,
        bitWidth: p.width,
        side,
      },
    });
  }

  const outEdges: LayoutedEdge[] = rawEdges.map((e) => ({
    id: e.id,
    source: e.sourceNode,
    target: e.targetNode,
    sourceHandle: e.sourcePort,
    targetHandle: e.targetPort,
    data: {
      netId: e.netId,
      netName: e.netName,
      classification: e.classification,
      width: e.width,
      routePoints: routePointsForEdge(laidEdgeById.get(e.id)),
    },
  }));

  return {
    nodes: outNodes,
    edges: outEdges,
    bounds: {
      width: laid.width ?? 0,
      height: laid.height ?? 0,
    },
  };
}
