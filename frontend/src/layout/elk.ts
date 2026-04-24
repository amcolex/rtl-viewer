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
} from "@/api/types";
import type { EdgeViewMode } from "@/state/store";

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

export type ResetStyle = "async" | "sync" | "unknown";

export interface GlobalSignalRef {
  name: string;
  kind: "clock" | "reset";
  resetStyle?: ResetStyle;
}

export interface GlobalSignalSummary {
  clocks: GlobalSignalRef[];
  resets: GlobalSignalRef[];
}

export interface GlobalSignalLegendEntry extends GlobalSignalRef {
  participantCount: number;
}

export interface LayoutedGlobalLegend {
  clocks: GlobalSignalLegendEntry[];
  resets: GlobalSignalLegendEntry[];
}

export interface PortDisplayGroup {
  handleId: string;
  kind: "signal" | "bus";
  direction: "input" | "output";
  memberNames: string[];
  typeLabel: string | null;
  tooltip: string;
  rowUnits: number;
}

interface BoundaryDisplayNodeSpec {
  id: string;
  handleId: string;
  portName: string;
  portType: string;
  bitWidth: number | null;
  side: "input" | "output";
  isBundle: boolean;
  memberCount: number;
  memberNames: string[];
}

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
        globalSignals: GlobalSignalSummary;
        portGroups: {
          inputs: PortDisplayGroup[];
          outputs: PortDisplayGroup[];
        };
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
        globalSignals: GlobalSignalSummary;
        portGroups: {
          inputs: PortDisplayGroup[];
          outputs: PortDisplayGroup[];
        };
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
        handleId: string;
        isBundle: boolean;
        memberCount: number;
        memberNames: string[];
      };
    };

export type EdgeRenderKind = "signal" | "bus" | "group";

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
    render_kind: EdgeRenderKind;
    label: string | null;
    member_signals: string[];
    reverse_member_count: number;
    routePoints: Array<{ x: number; y: number }>;
  };
}

export interface LayoutedGraph {
  nodes: LayoutedNode[];
  edges: LayoutedEdge[];
  bounds: { width: number; height: number };
  globalLegend: LayoutedGlobalLegend;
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

function rowWidthPx(text: string): number {
  return text.length * MONO_CHAR_PX + 20;
}

function groupRowHeight(group: PortDisplayGroup): number {
  return group.rowUnits * PORT_ROW_HEIGHT;
}

function stackedHeight(groups: PortDisplayGroup[]): number {
  return groups.reduce((sum, group) => sum + groupRowHeight(group), 0);
}

function instanceGroupWidthPx(group: PortDisplayGroup): number {
  if (group.kind === "signal") {
    return rowWidthPx(`${group.memberNames[0]}  ${group.typeLabel ?? ""}`);
  }
  const longest = group.memberNames.reduce((m, name) => Math.max(m, name.length), 0);
  const summary = `${group.memberNames.length} sig`;
  return Math.max(longest * MONO_CHAR_PX + 34, summary.length * MONO_CHAR_PX + 34);
}

function logicGroupWidthPx(group: PortDisplayGroup): number {
  if (group.kind === "signal") return group.memberNames[0].length * MONO_CHAR_PX + 16;
  const longest = group.memberNames.reduce((m, name) => Math.max(m, name.length), 0);
  return longest * MONO_CHAR_PX + 28;
}

function sizeForInstance(
  inst: Instance,
  groups: { inputs: PortDisplayGroup[]; outputs: PortDisplayGroup[] },
): { width: number; height: number } {
  const height =
    TITLE_HEIGHT +
    PORT_PADDING_Y * 2 +
    Math.max(stackedHeight(groups.inputs), stackedHeight(groups.outputs), PORT_ROW_HEIGHT);

  const leftMax = groups.inputs.reduce((m, group) => Math.max(m, instanceGroupWidthPx(group)), 0);
  const rightMax = groups.outputs.reduce((m, group) => Math.max(m, instanceGroupWidthPx(group)), 0);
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

function sizeForLogicRegion(
  r: LogicRegion,
  groups: { inputs: PortDisplayGroup[]; outputs: PortDisplayGroup[] },
): { width: number; height: number } {
  const height =
    LR_HEADER_HEIGHT +
    LR_PORT_PADDING_Y * 2 +
    Math.max(stackedHeight(groups.inputs), stackedHeight(groups.outputs), LR_PORT_ROW_HEIGHT);

  const leftMax = groups.inputs.reduce((m, group) => Math.max(m, logicGroupWidthPx(group)), 0);
  const rightMax = groups.outputs.reduce((m, group) => Math.max(m, logicGroupWidthPx(group)), 0);
  // Header text: "ALWAYS_FF" chip + 3 writes summary.
  const headerMin = (r.kind.length + r.label.length + 6) * MONO_CHAR_PX + 40;

  const desired = Math.max(
    leftMax + rightMax + LR_COLUMN_GUTTER + LR_SIDE_PADDING,
    headerMin,
  );
  const width = Math.min(Math.max(desired, LR_MIN_WIDTH), LR_MAX_WIDTH);
  return { width, height };
}

function elkPortsForLogicRegion(
  r: LogicRegion,
  groups: { inputs: PortDisplayGroup[]; outputs: PortDisplayGroup[] },
): NonNullable<ElkNode["ports"]> {
  const ports: NonNullable<ElkNode["ports"]> = [];
  let inOffset = 0;
  groups.inputs.forEach((group, idx) => {
    const height = groupRowHeight(group);
    ports.push({
      id: `${r.id}::${group.handleId}`,
      layoutOptions: {
        "port.side": "WEST",
        "port.index": String(groups.inputs.length - idx),
      },
      y: LR_HEADER_HEIGHT + LR_PORT_PADDING_Y + inOffset + height / 2,
      width: 0,
      height: 0,
    });
    inOffset += height;
  });
  let outOffset = 0;
  groups.outputs.forEach((group, idx) => {
    const height = groupRowHeight(group);
    ports.push({
      id: `${r.id}::${group.handleId}`,
      layoutOptions: {
        "port.side": "EAST",
        "port.index": String(idx),
      },
      y: LR_HEADER_HEIGHT + LR_PORT_PADDING_Y + outOffset + height / 2,
      width: 0,
      height: 0,
    });
    outOffset += height;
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
function elkPortsForInstance(
  inst: Instance,
  groups: { inputs: PortDisplayGroup[]; outputs: PortDisplayGroup[] },
): NonNullable<ElkNode["ports"]> {
  const ports: NonNullable<ElkNode["ports"]> = [];
  let inOffset = 0;
  groups.inputs.forEach((group, idx) => {
    const height = groupRowHeight(group);
    ports.push({
      id: `${inst.id}::${group.handleId}`,
      layoutOptions: {
        "port.side": "WEST",
        "port.index": String(groups.inputs.length - idx), // top-down ordering
      },
      y: TITLE_HEIGHT + PORT_PADDING_Y + inOffset + height / 2,
      width: 0,
      height: 0,
    });
    inOffset += height;
  });
  let outOffset = 0;
  groups.outputs.forEach((group, idx) => {
    const height = groupRowHeight(group);
    ports.push({
      id: `${inst.id}::${group.handleId}`,
      layoutOptions: {
        "port.side": "EAST",
        "port.index": String(idx),
      },
      y: TITLE_HEIGHT + PORT_PADDING_Y + outOffset + height / 2,
      width: 0,
      height: 0,
    });
    outOffset += height;
  });
  return ports;
}

// Stable boundary-node id. `side` distinguishes the same port name being used
// on input vs output (rare but possible with inout — keep it unambiguous).
function boundaryNodeId(portName: string, side: "input" | "output"): string {
  return `__boundary__${side}__${portName}`;
}

function boundaryBundleNodeId(anchor: string, side: "input" | "output"): string {
  return `__boundary_bundle__${side}__${anchor}`;
}

function bundleHandleId(bundleKey: string, direction: "input" | "output"): string {
  return `__bundle_handle__${direction}__${bundleKey}`;
}

function parseBoundaryNodeId(
  nodeId: string,
): { kind: "port" | "bundle"; side: "input" | "output"; name: string } | null {
  const portMatch = nodeId.match(/^__boundary__(input|output)__(.+)$/);
  if (portMatch) {
    return {
      kind: "port",
      side: portMatch[1] as "input" | "output",
      name: portMatch[2],
    };
  }
  const bundleMatch = nodeId.match(/^__boundary_bundle__(input|output)__(.+)$/);
  if (bundleMatch) {
    return {
      kind: "bundle",
      side: bundleMatch[1] as "input" | "output",
      name: bundleMatch[2],
    };
  }
  return null;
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
  renderKind: EdgeRenderKind;
  label: string | null;
  memberSignals: string[];
  sourceMemberPorts: string[];
  targetMemberPorts: string[];
  reverseMemberCount: number;
}

function unorderedPairKey(a: string, b: string): string {
  return a < b ? `${a}::${b}` : `${b}::${a}`;
}

function bundleClassification(members: RawEdge[]): NetClass {
  if (members.some((m) => m.classification === "data")) return "data";
  if (members.some((m) => m.classification === "control")) return "control";
  if (members.some((m) => m.classification === "reset")) return "reset";
  return "clock";
}

function inferResetStyle(name: string): ResetStyle {
  const lower = name.toLowerCase();
  if (
    /(arst|areset|async[_]?reset|async[_]?rst|por|preset)/.test(lower)
  ) {
    return "async";
  }
  if (/(srst|sreset|sync[_]?reset|sync[_]?rst)/.test(lower)) {
    return "sync";
  }
  return "unknown";
}

function resetStyleLabel(style: ResetStyle): string {
  if (style === "async") return "ARST";
  if (style === "sync") return "SRST";
  return "RST";
}

export function badgeLabelForGlobalSignals(
  kind: "clock" | "reset",
  signals: GlobalSignalRef[],
): string {
  if (signals.length === 0) return "";
  if (kind === "clock") {
    return signals.length === 1 ? `CLK ${signals[0].name}` : `${signals.length} CLK`;
  }
  const uniqueStyles = new Set(signals.map((signal) => signal.resetStyle ?? "unknown"));
  const styleLabel =
    uniqueStyles.size === 1 ? resetStyleLabel(signals[0].resetStyle ?? "unknown") : "RST";
  return signals.length === 1 ? `${styleLabel} ${signals[0].name}` : `${signals.length} ${styleLabel}`;
}

export function tooltipForGlobalSignals(
  kind: "clock" | "reset",
  signals: GlobalSignalRef[],
): string {
  return signals
    .map((signal) =>
      kind === "clock"
        ? `CLK ${signal.name}`
        : `${resetStyleLabel(signal.resetStyle ?? "unknown")} ${signal.name}`,
    )
    .join("\n");
}

export function legendLabelForGlobalSignal(entry: GlobalSignalLegendEntry): string {
  if (entry.kind === "clock") return `CLK ${entry.name}`;
  return `${resetStyleLabel(entry.resetStyle ?? "unknown")} ${entry.name}`;
}

function collectGlobalSignals(
  nets: Net[],
): { byNode: Map<string, GlobalSignalSummary>; legend: LayoutedGlobalLegend } {
  const byNode = new Map<
    string,
    { clocks: Map<string, GlobalSignalRef>; resets: Map<string, GlobalSignalRef> }
  >();
  const clockParticipants = new Map<string, Set<string>>();
  const resetParticipants = new Map<string, { entry: GlobalSignalRef; nodes: Set<string> }>();
  for (const net of nets) {
    if (net.classification !== "clock" && net.classification !== "reset") continue;
    const participants = new Set<string>();
    for (const endpoint of net.endpoints) {
      if (endpoint.boundary) continue;
      const nodeId = endpointNodeId(endpoint);
      participants.add(nodeId);
      const acc = byNode.get(nodeId) ?? {
        clocks: new Map<string, GlobalSignalRef>(),
        resets: new Map<string, GlobalSignalRef>(),
      };
      if (net.classification === "clock") {
        acc.clocks.set(net.name, { name: net.name, kind: "clock" });
      } else {
        acc.resets.set(net.name, {
          name: net.name,
          kind: "reset",
          resetStyle: inferResetStyle(net.name),
        });
      }
      byNode.set(nodeId, acc);
    }
    if (net.classification === "clock") {
      const acc = clockParticipants.get(net.name) ?? new Set<string>();
      participants.forEach((nodeId) => acc.add(nodeId));
      clockParticipants.set(net.name, acc);
    } else {
      const acc = resetParticipants.get(net.name) ?? {
        entry: {
          name: net.name,
          kind: "reset",
          resetStyle: inferResetStyle(net.name),
        },
        nodes: new Set<string>(),
      };
      participants.forEach((nodeId) => acc.nodes.add(nodeId));
      resetParticipants.set(net.name, acc);
    }
  }

  return {
    byNode: new Map(
      [...byNode.entries()].map(([nodeId, summary]) => [
        nodeId,
        {
          clocks: [...summary.clocks.values()].sort((a, b) => a.name.localeCompare(b.name)),
          resets: [...summary.resets.values()].sort((a, b) => a.name.localeCompare(b.name)),
        },
      ]),
    ),
    legend: {
      clocks: [...clockParticipants.entries()]
        .map(([name, nodes]) => ({
          name,
          kind: "clock" as const,
          participantCount: nodes.size,
        }))
        .sort((a, b) => b.participantCount - a.participantCount || a.name.localeCompare(b.name)),
      resets: [...resetParticipants.values()]
        .map(({ entry, nodes }) => ({
          ...entry,
          participantCount: nodes.size,
        }))
        .sort((a, b) => b.participantCount - a.participantCount || a.name.localeCompare(b.name)),
    },
  };
}

function pickDominantDirection(
  members: RawEdge[],
  forwardBias: (member: RawEdge) => boolean = () => false,
): {
  sourceNode: string;
  targetNode: string;
  forwardMembers: RawEdge[];
  reverseMemberCount: number;
} | null {
  const directionCounts = new Map<string, number>();
  for (const member of members) {
    const dirKey = `${member.sourceNode}->${member.targetNode}`;
    directionCounts.set(dirKey, (directionCounts.get(dirKey) ?? 0) + 1 + (forwardBias(member) ? 0.1 : 0));
  }
  const canonicalDirection = [...directionCounts.entries()]
    .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))[0]?.[0];
  if (!canonicalDirection) return null;
  const [sourceNode, targetNode] = canonicalDirection.split("->");
  const forwardMembers = members.filter(
    (member) => member.sourceNode === sourceNode && member.targetNode === targetNode,
  );
  return {
    sourceNode,
    targetNode,
    forwardMembers,
    reverseMemberCount: members.length - forwardMembers.length,
  };
}

function uniqueSorted(items: string[]): string[] {
  return [...new Set(items)].sort((a, b) => a.localeCompare(b));
}

function naiveBundleLabel(memberCount: number): string {
  return memberCount === 1 ? "1 signal" : `${memberCount} signals`;
}

function bundleNaiveEdges(rawEdges: RawEdge[]): RawEdge[] {
  const passthrough: RawEdge[] = [];
  const candidates = new Map<string, RawEdge[]>();

  for (const edge of rawEdges) {
    if (edge.classification === "clock" || edge.classification === "reset") {
      passthrough.push(edge);
      continue;
    }
    const key = unorderedPairKey(edge.sourceNode, edge.targetNode);
    const members = candidates.get(key);
    if (members) members.push(edge);
    else candidates.set(key, [edge]);
  }

  const bundled: RawEdge[] = [];
  const sortedGroups = [...candidates.entries()].sort(([a], [b]) => a.localeCompare(b));
  for (const [key, members] of sortedGroups) {
    if (members.length < 2) {
      bundled.push(...members);
      continue;
    }

    const direction = pickDominantDirection(members);
    if (!direction || direction.forwardMembers.length === 0) {
      bundled.push(...members);
      continue;
    }

    const label = naiveBundleLabel(members.length);
    const sourceHandleId = bundleHandleId(`${key}:${direction.sourceNode}`, "output");
    const targetHandleId = bundleHandleId(`${key}:${direction.targetNode}`, "input");

    bundled.push({
      id: `naive-bundle:${key}`,
      sourceNode: direction.sourceNode,
      sourcePort: sourceHandleId,
      targetNode: direction.targetNode,
      targetPort: targetHandleId,
      netId: `naive-bundle:${key}`,
      netName: label,
      classification: bundleClassification(members),
      width: null,
      renderKind: "group",
      label,
      memberSignals: uniqueSorted(members.map((member) => member.netName)),
      sourceMemberPorts: uniqueSorted(direction.forwardMembers.map((member) => member.sourcePort)),
      targetMemberPorts: uniqueSorted(direction.forwardMembers.map((member) => member.targetPort)),
      reverseMemberCount: direction.reverseMemberCount,
    });
  }

  return [...passthrough, ...bundled].sort((a, b) => a.id.localeCompare(b.id));
}

function boundaryBundleLabel(memberNames: string[]): string {
  return memberNames.length === 1 ? "1 signal" : `${memberNames.length} signals`;
}

function collapseBoundaryBundles(
  edges: RawEdge[],
  ports: Port[],
  edgeViewMode: EdgeViewMode,
): { edges: RawEdge[]; boundaryNodes: BoundaryDisplayNodeSpec[] } {
  const portByKey = new Map(
    ports.map((port) => [
      `${port.direction === "input" ? "input" : "output"}:${port.name}`,
      port,
    ]),
  );
  const boundaryNodes = new Map<string, BoundaryDisplayNodeSpec>();
  const passthrough: RawEdge[] = [];
  const candidates = new Map<string, RawEdge[]>();

  const registerBoundaryPortNode = (nodeId: string): void => {
    const parsed = parseBoundaryNodeId(nodeId);
    if (!parsed || parsed.kind !== "port") return;
    const port = portByKey.get(`${parsed.side}:${parsed.name}`);
    if (!port) return;
    boundaryNodes.set(nodeId, {
      id: nodeId,
      handleId: parsed.name,
      portName: port.name,
      portType: port.type,
      bitWidth: port.width,
      side: parsed.side,
      isBundle: false,
      memberCount: 1,
      memberNames: [port.name],
    });
  };

  for (const edge of edges) {
    const sourceBoundary = parseBoundaryNodeId(edge.sourceNode);
    const targetBoundary = parseBoundaryNodeId(edge.targetNode);
    if (edgeViewMode === "signals" || (!sourceBoundary && !targetBoundary)) {
      passthrough.push(edge);
      if (sourceBoundary?.kind === "port") registerBoundaryPortNode(edge.sourceNode);
      if (targetBoundary?.kind === "port") registerBoundaryPortNode(edge.targetNode);
      continue;
    }
    if (sourceBoundary?.kind === "bundle" || targetBoundary?.kind === "bundle") {
      passthrough.push(edge);
      continue;
    }
    if (sourceBoundary && !targetBoundary) {
      const key = `input::${edge.targetNode}`;
      const acc = candidates.get(key);
      if (acc) acc.push(edge);
      else candidates.set(key, [edge]);
      continue;
    }
    if (targetBoundary && !sourceBoundary) {
      const key = `output::${edge.sourceNode}`;
      const acc = candidates.get(key);
      if (acc) acc.push(edge);
      else candidates.set(key, [edge]);
      continue;
    }
    passthrough.push(edge);
  }

  const bundled: RawEdge[] = [];
  for (const [key, members] of [...candidates.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (members.length < 2) {
      passthrough.push(...members);
      for (const member of members) {
        if (parseBoundaryNodeId(member.sourceNode)?.kind === "port") registerBoundaryPortNode(member.sourceNode);
        if (parseBoundaryNodeId(member.targetNode)?.kind === "port") registerBoundaryPortNode(member.targetNode);
      }
      continue;
    }

    const [side, interiorNode] = key.split("::") as ["input" | "output", string];
    const memberNames = uniqueSorted(
      members.flatMap((member) =>
        member.memberSignals.length > 0 ? member.memberSignals : [member.netName],
      ),
    );
    const label = boundaryBundleLabel(memberNames);
    const bundleNode = boundaryBundleNodeId(interiorNode, side);
    const interiorHandleId = bundleHandleId(`${key}:${interiorNode}`, side === "input" ? "input" : "output");

    boundaryNodes.set(bundleNode, {
      id: bundleNode,
      handleId: "bundle",
      portName: label,
      portType: "page bus",
      bitWidth: null,
      side,
      isBundle: true,
      memberCount: memberNames.length,
      memberNames,
    });
    bundled.push({
      id: `boundary-bundle:${key}`,
      sourceNode: side === "input" ? bundleNode : interiorNode,
      sourcePort: side === "input" ? "bundle" : interiorHandleId,
      targetNode: side === "input" ? interiorNode : bundleNode,
      targetPort: side === "input" ? interiorHandleId : "bundle",
      netId: `boundary-bundle:${key}`,
      netName: label,
      classification: bundleClassification(members),
      width: null,
      renderKind: "group",
      label,
      memberSignals: memberNames,
      sourceMemberPorts:
        side === "input" ? ["bundle"] : uniqueSorted(members.map((member) => member.sourcePort)),
      targetMemberPorts:
        side === "input" ? uniqueSorted(members.map((member) => member.targetPort)) : ["bundle"],
      reverseMemberCount: 0,
    });
  }

  return {
    edges: [...passthrough, ...bundled].sort((a, b) => a.id.localeCompare(b.id)),
    boundaryNodes: [...boundaryNodes.values()].sort((a, b) => a.id.localeCompare(b.id)),
  };
}

function sortNamesByPortOrder(names: string[], orderByName: Map<string, number>): string[] {
  return [...names].sort(
    (a, b) => (orderByName.get(a) ?? Number.MAX_SAFE_INTEGER) - (orderByName.get(b) ?? Number.MAX_SAFE_INTEGER) || a.localeCompare(b),
  );
}

function buildPortGroups(
  nodeId: string,
  ports: Port[],
  edges: RawEdge[],
  edgeViewMode: EdgeViewMode,
  { includeTypes }: { includeTypes: boolean },
): { inputs: PortDisplayGroup[]; outputs: PortDisplayGroup[] } {
  if (edgeViewMode === "signals") {
    const inputs = ports
      .filter((port) => port.direction === "input")
      .map((port) => ({
        handleId: port.name,
        kind: "signal" as const,
        direction: "input" as const,
        memberNames: [port.name],
        typeLabel: includeTypes ? port.type : null,
        tooltip: includeTypes
          ? `${port.name} : ${port.type}${port.width ? ` [${port.width}b]` : ""}`
          : port.name,
        rowUnits: 1,
      }));
    const outputs = ports
      .filter((port) => port.direction !== "input")
      .map((port) => ({
        handleId: port.name,
        kind: "signal" as const,
        direction: "output" as const,
        memberNames: [port.name],
        typeLabel: includeTypes ? port.type : null,
        tooltip: includeTypes
          ? `${port.name} : ${port.type}${port.width ? ` [${port.width}b]` : ""}`
          : port.name,
        rowUnits: 1,
      }));
    return { inputs, outputs };
  }

  const orderByName = new Map(ports.map((port, idx) => [port.name, idx]));
  const portByName = new Map(ports.map((port) => [port.name, port]));
  const groups = new Map<
    string,
    PortDisplayGroup & {
      sortKey: number;
    }
  >();

  for (const edge of edges) {
    const isSource = edge.sourceNode === nodeId;
    const isTarget = edge.targetNode === nodeId;
    if (!isSource && !isTarget) continue;
    const addGroup = (direction: "input" | "output", handleId: string, rawNames: string[]): void => {
      const memberNames = sortNamesByPortOrder(rawNames, orderByName).filter((name) => name !== "bundle");
      if (memberNames.length === 0) return;

      if (edge.renderKind === "group") {
        const groupKey = `bus:${direction}:${edge.id}`;
        groups.set(groupKey, {
          handleId,
          kind: "bus",
          direction,
          memberNames,
          typeLabel: `${memberNames.length} sig`,
          tooltip: memberNames.join("\n"),
          rowUnits: memberNames.length,
          sortKey: Math.min(
            ...memberNames.map((name) => orderByName.get(name) ?? Number.MAX_SAFE_INTEGER),
          ),
        });
        return;
      }

      const name = memberNames[0];
      const port = portByName.get(name);
      const groupKey = `sig:${direction}:${name}`;
      if (!groups.has(groupKey)) {
        groups.set(groupKey, {
          handleId,
          kind: "signal",
          direction,
          memberNames: [name],
          typeLabel: includeTypes ? port?.type ?? null : null,
          tooltip: includeTypes
            ? `${name} : ${port?.type ?? ""}${port?.width ? ` [${port.width}b]` : ""}`
            : name,
          rowUnits: 1,
          sortKey: orderByName.get(name) ?? Number.MAX_SAFE_INTEGER,
        });
      }
    };

    if (isSource) addGroup("output", edge.sourcePort, edge.sourceMemberPorts);
    if (isTarget) addGroup("input", edge.targetPort, edge.targetMemberPorts);
  }

  const ordered = [...groups.values()].sort((a, b) => a.sortKey - b.sortKey || a.handleId.localeCompare(b.handleId));
  return {
    inputs: ordered.filter((group) => group.direction === "input").map(({ sortKey, ...group }) => group),
    outputs: ordered.filter((group) => group.direction === "output").map(({ sortKey, ...group }) => group),
  };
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
    const renderKind: EdgeRenderKind =
      net.width !== null && net.width > 1 ? "bus" : "signal";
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
          renderKind,
          label: null,
          memberSignals: [],
          sourceMemberPorts: [sourcePort],
          targetMemberPorts: [targetPort],
          reverseMemberCount: 0,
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
export async function layoutScope(scope: Scope, edgeViewMode: EdgeViewMode = "signals"): Promise<LayoutedGraph> {
  const mod = scope.module;
  const instances = mod.instances;
  const logicRegions = mod.logic_regions ?? [];
  const nets = mod.nets;
  const { byNode: globalSignalsByNode, legend: globalLegend } = collectGlobalSignals(nets);

  // Synthesize edges first so we know which boundary ports actually have
  // something to connect to. Boundary ports with zero edges at this scope
  // typically mean the signal is used only by inline RTL we don't render,
  // or is a genuinely floating signal — either way, no sense pinning a
  // chip with nowhere to land.
  const rawEdges = synthesizeEdges(nets, instances[0]?.id ?? "__root__").filter(
    (edge) => edge.classification !== "clock" && edge.classification !== "reset",
  );
  const modeEdges = edgeViewMode === "buses" ? bundleNaiveEdges(rawEdges) : rawEdges;
  const { edges: displayEdges, boundaryNodes } = collapseBoundaryBundles(
    modeEdges,
    mod.ports,
    edgeViewMode,
  );
  const instancePortGroups = new Map(
    instances.map((inst) => [
      inst.id,
      buildPortGroups(inst.id, inst.ports, displayEdges, edgeViewMode, { includeTypes: true }),
    ]),
  );
  const logicRegionPortGroups = new Map(
    logicRegions.map((region) => [
      region.id,
      buildPortGroups(region.id, region.ports, displayEdges, edgeViewMode, { includeTypes: false }),
    ]),
  );

  // ELK node set: instances + logic-regions + boundary pseudo-nodes.
  const elkNodes: ElkNode[] = instances.map((inst) => {
    const portGroups = instancePortGroups.get(inst.id) ?? { inputs: [], outputs: [] };
    const { width, height } = sizeForInstance(inst, portGroups);
    return {
      id: inst.id,
      width,
      height,
      layoutOptions: { portConstraints: "FIXED_POS" },
      ports: elkPortsForInstance(inst, portGroups),
    };
  });

  for (const r of logicRegions) {
    const portGroups = logicRegionPortGroups.get(r.id) ?? { inputs: [], outputs: [] };
    const { width, height } = sizeForLogicRegion(r, portGroups);
    elkNodes.push({
      id: r.id,
      width,
      height,
      layoutOptions: { portConstraints: "FIXED_POS" },
      ports: elkPortsForLogicRegion(r, portGroups),
    });
  }

  for (const spec of boundaryNodes) {
    const { width, height } = sizeForBoundary(spec.portName, spec.portType);
    elkNodes.push({
      id: spec.id,
      width,
      height,
      layoutOptions: {
        portConstraints: "FIXED_SIDE",
        // Pin boundaries to the first/last layer. Without this, ELK will
        // occasionally place a boundary-input mid-graph if it has a short
        // path; the `layerConstraint` forces the column we want.
        "elk.layered.layering.layerConstraint":
          spec.side === "input" ? "FIRST_SEPARATE" : "LAST_SEPARATE",
      },
      ports: [
        {
          id: `${spec.id}::${spec.handleId}`,
          layoutOptions: {
            "port.side": spec.side === "input" ? "EAST" : "WEST",
          },
          width: 0,
          height: 0,
        },
      ],
    });
  }

  // Map edges to ELK's port-referencing form. `rawEdges` was computed above
  // so we could prune unused boundary ports.
  const elkEdges: ElkExtendedEdge[] = displayEdges.map((e) => ({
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
      data: {
        instance: inst,
        width: w,
        height: h,
        globalSignals: globalSignalsByNode.get(inst.id) ?? { clocks: [], resets: [] },
        portGroups: instancePortGroups.get(inst.id) ?? { inputs: [], outputs: [] },
      },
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
      data: {
        region: r,
        width: w,
        height: h,
        globalSignals: globalSignalsByNode.get(r.id) ?? { clocks: [], resets: [] },
        portGroups: logicRegionPortGroups.get(r.id) ?? { inputs: [], outputs: [] },
      },
    });
  }

  for (const spec of boundaryNodes) {
    const c = nodeById.get(spec.id);
    if (!c) continue;
    const w = c.width ?? 120;
    const h = c.height ?? BOUNDARY_HEIGHT;
    outNodes.push({
      id: spec.id,
      type: "boundary",
      position: { x: c.x ?? 0, y: c.y ?? 0 },
      width: w,
      height: h,
      data: {
        portName: spec.portName,
        portType: spec.portType,
        width: w,
        height: h,
        bitWidth: spec.bitWidth,
        side: spec.side,
        handleId: spec.handleId,
        isBundle: spec.isBundle,
        memberCount: spec.memberCount,
        memberNames: spec.memberNames,
      },
    });
  }

  const outEdges: LayoutedEdge[] = displayEdges.map((e) => ({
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
      render_kind: e.renderKind,
      label: e.label,
      member_signals: e.memberSignals,
      reverse_member_count: e.reverseMemberCount,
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
    globalLegend,
  };
}
