/**
 * ELK layered layout for a Scope.
 *
 * We target `elk.layered` with port-based routing ("NORTH, SOUTH, EAST, WEST"
 * port sides determined by direction: inputs → WEST, outputs → EAST, clock/rst
 * synthesized inputs → NORTH). For M0 we only lay out instance blocks; nets
 * come in a later milestone.
 *
 * The returned shape is what `<Canvas>` passes directly to @xyflow/react.
 */
import ELK, { type ElkNode, type ElkExtendedEdge } from "elkjs/lib/elk.bundled.js";
import type { Scope, Instance, Port } from "@/api/types";

// ELK options are deterministic when `randomizationSeed` is set.
const LAYOUT_OPTIONS: Record<string, string> = {
  "elk.algorithm": "layered",
  "elk.direction": "RIGHT",
  "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
  "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
  "elk.layered.cycleBreaking.strategy": "GREEDY",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.layered.spacing.nodeNodeBetweenLayers": "80",
  "elk.spacing.nodeNode": "40",
  "elk.spacing.portPort": "12",
  "elk.portConstraints": "FIXED_SIDE",
  "elk.randomSeed": "1",
};

const elk = new ELK();

export interface LayoutedNode {
  id: string;
  type: "instance";
  position: { x: number; y: number };
  data: {
    instance: Instance;
    width: number;
    height: number;
  };
  width: number;
  height: number;
}

export interface LayoutedGraph {
  nodes: LayoutedNode[];
  edges: never[]; // will hold LayoutedEdge in M2+
  bounds: { width: number; height: number };
}

// -------------------------------------------------------------------------
// Sizing heuristic. Must match the DOM the <InstanceNode> actually renders,
// otherwise labels clip and ports misalign. Any change here must be checked
// against the layout auditor (design.md §12).
//
// A block has two columns (inputs left / outputs right) that must not
// collide. We independently measure each column's longest row and sum them
// with padding and a safety gap.
// -------------------------------------------------------------------------
const TITLE_HEIGHT = 56;
const PORT_ROW_HEIGHT = 22;
const PORT_PADDING_Y = 14;
const COLUMN_GUTTER = 32;    // minimum horizontal space between the two columns
const SIDE_PADDING = 16;     // left padding of left column + right padding of right column
const MIN_WIDTH = 220;
const MAX_WIDTH = 560;       // generous cap — real RTL often has long type names
const MONO_CHAR_PX = 6.9;    // 11px JetBrains-ish mono: ~6.9px/char empirically

function rowWidthPx(p: Port): number {
  // "arrow name  type" — two chars of padding + name + space + italic type.
  // Width is approximated in mono-char units.
  const text = `${p.name}  ${p.type}`;
  return text.length * MONO_CHAR_PX + 20; // 20px for arrow + gaps
}

function sizeFor(inst: Instance): { width: number; height: number } {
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

function elkPortsFor(inst: Instance): ElkNode["ports"] {
  // Partition by direction and allocate a deterministic index so
  // positioning stays stable across renders.
  const ins: Port[] = [];
  const outs: Port[] = [];
  for (const p of inst.ports) {
    if (p.direction === "input") ins.push(p);
    else outs.push(p);
  }
  return [
    ...ins.map((p) => ({
      id: `${inst.id}::${p.name}`,
      layoutOptions: { "port.side": "WEST" },
    })),
    ...outs.map((p) => ({
      id: `${inst.id}::${p.name}`,
      layoutOptions: {
        "port.side":
          p.direction === "output" ? "EAST" : "EAST",
      },
    })),
  ];
}

export async function layoutScope(scope: Scope): Promise<LayoutedGraph> {
  const instances = scope.module.instances;
  const elkGraph: ElkNode = {
    id: "root",
    layoutOptions: LAYOUT_OPTIONS,
    children: instances.map((inst) => {
      const { width, height } = sizeFor(inst);
      return {
        id: inst.id,
        width,
        height,
        layoutOptions: {
          "portConstraints": "FIXED_SIDE",
        },
        ports: elkPortsFor(inst),
      };
    }),
    edges: [] as ElkExtendedEdge[],
  };

  const laid = await elk.layout(elkGraph);

  const nodes: LayoutedNode[] = (laid.children ?? []).map((c) => {
    const inst = instances.find((i) => i.id === c.id)!;
    const width = c.width ?? 220;
    const height = c.height ?? 120;
    return {
      id: c.id!,
      type: "instance",
      position: { x: c.x ?? 0, y: c.y ?? 0 },
      data: { instance: inst, width, height },
      width,
      height,
    };
  });

  return {
    nodes,
    edges: [],
    bounds: {
      width: laid.width ?? 0,
      height: laid.height ?? 0,
    },
  };
}
