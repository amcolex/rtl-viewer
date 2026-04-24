/**
 * LogicRegionNode — renders a chunk of inline RTL (an `always_*` block, a
 * continuous `assign`, a `generate` block) as a first-class node on the
 * canvas.
 *
 * Each kind gets its own color stripe so a user can skim the diagram and
 * instantly tell storage (orange stripe = flip-flop), combinational
 * (green), wire (sky), or structural (violet) elements apart from plain
 * module instances (indigo).
 *
 * Port layout mirrors <InstanceNode> (reads on the left, writes on the
 * right) so ELK edge routing is symmetric across node types.
 */
import { memo } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import {
  FunctionSquare,
  Zap,
  Clock,
  ArrowRightLeft,
  Braces,
  AlertTriangle,
} from "lucide-react";
import type { LogicRegion, LogicRegionKind } from "@/api/types";
import { cn } from "@/lib/cn";
import type { GlobalSignalSummary, PortDisplayGroup } from "@/layout/elk";
import { badgeLabelForGlobalSignals, tooltipForGlobalSignals } from "@/layout/elk";
import { useViewer } from "@/state/store";

export interface LogicRegionNodeData extends Record<string, unknown> {
  region: LogicRegion;
  width: number;
  height: number;
  globalSignals: GlobalSignalSummary;
  portGroups: {
    inputs: PortDisplayGroup[];
    outputs: PortDisplayGroup[];
  };
}

const PORT_ROW_HEIGHT = 22;
const HEADER_HEIGHT = 44;
const PORT_TOP_PAD = 12;

function KindIcon({ kind }: { kind: LogicRegionKind }) {
  if (kind === "always_ff") return <Clock size={14} />;
  if (kind === "always_comb") return <FunctionSquare size={14} />;
  if (kind === "always_latch") return <AlertTriangle size={14} />;
  if (kind === "always") return <Zap size={14} />;
  if (kind === "assign") return <ArrowRightLeft size={14} />;
  if (kind === "generate") return <Braces size={14} />;
  return <FunctionSquare size={14} />;
}

function kindLabel(kind: LogicRegionKind): string {
  // Display names: `always_ff` -> `ALWAYS_FF`, but keep them short.
  return kind.toUpperCase();
}

function portDotColor(direction: "input" | "output"): string {
  return direction === "input" ? "var(--color-port-in)" : "var(--color-port-out)";
}

function renderPortGroup(group: PortDisplayGroup, side: "input" | "output") {
  const handleType = side === "input" ? "target" : "source";
  const handlePosition = side === "input" ? Position.Left : Position.Right;
  const handleStyle =
    side === "input"
      ? { top: "50%", left: -4, backgroundColor: portDotColor(side), opacity: 0.95 }
      : { top: "50%", right: -4, backgroundColor: portDotColor(side), opacity: 0.95 };

  if (group.kind === "signal") {
    return (
      <div
        key={group.handleId}
        className={cn(
          "relative flex items-center gap-1.5 text-[11px] font-mono min-w-0",
          side === "output" && "justify-end w-full",
        )}
        style={{ height: PORT_ROW_HEIGHT }}
        title={group.tooltip}
      >
        {side === "input" && (
          <Handle
            id={group.handleId}
            type={handleType}
            position={handlePosition}
            style={handleStyle}
            className={cn("rtl-port-handle !rounded-sm")}
          />
        )}
        <span className="shrink-0 text-[var(--color-text)]">{group.memberNames[0]}</span>
        {side === "output" && (
          <Handle
            id={group.handleId}
            type={handleType}
            position={handlePosition}
            style={handleStyle}
            className={cn("rtl-port-handle !rounded-sm")}
          />
        )}
      </div>
    );
  }

  return (
    <div
      key={group.handleId}
      className={cn(
        "rtl-bus-port-group relative flex min-w-0 items-center",
        side === "input" ? "justify-start" : "justify-end",
      )}
      style={{ height: group.rowUnits * PORT_ROW_HEIGHT }}
      title={group.tooltip}
    >
      {side === "input" && (
        <Handle
          id={group.handleId}
          type={handleType}
          position={handlePosition}
          style={handleStyle}
          className={cn("rtl-port-handle !rounded-sm")}
        />
      )}
      {side === "input" && (
        <span className="rtl-bus-marker rtl-bus-marker-left" aria-hidden="true" />
      )}
      <div
        className={cn(
          "rtl-bus-port-members",
          side === "input" ? "items-start text-left" : "items-end text-right",
        )}
      >
        {group.memberNames.map((name) => (
          <span key={name} className="rtl-bus-port-member">
            {name}
          </span>
        ))}
      </div>
      {side === "output" && (
        <span className="rtl-bus-marker rtl-bus-marker-right" aria-hidden="true" />
      )}
      {side === "output" && (
        <Handle
          id={group.handleId}
          type={handleType}
          position={handlePosition}
          style={handleStyle}
          className={cn("rtl-port-handle !rounded-sm")}
        />
      )}
    </div>
  );
}

const LogicRegionNodeInner = ({ data, selected, id }: NodeProps) => {
  const { region, width, height, globalSignals, portGroups } = data as LogicRegionNodeData;
  const selectFn = useViewer((s) => s.select);
  const writeList = portGroups.outputs.flatMap((group) => group.memberNames).join(", ");
  const kindClass = `rtl-kind-${region.kind}`;
  const badges = [
    globalSignals.clocks.length > 0
      ? {
          key: "clock",
          className: "rtl-global-badge rtl-global-badge-clock",
          label: badgeLabelForGlobalSignals("clock", globalSignals.clocks),
          title: tooltipForGlobalSignals("clock", globalSignals.clocks),
        }
      : null,
    globalSignals.resets.length > 0
      ? {
          key: "reset",
          className: "rtl-global-badge rtl-global-badge-reset",
          label: badgeLabelForGlobalSignals("reset", globalSignals.resets),
          title: tooltipForGlobalSignals("reset", globalSignals.resets),
        }
      : null,
  ].filter((badge): badge is NonNullable<typeof badge> => badge !== null);

  return (
    <div
      className={cn(
        "rtl-node flex flex-col text-[var(--color-text)]",
        kindClass,
        selected && "rtl-node-selected",
      )}
      style={{ width, height }}
      onClick={() => selectFn(id)}
      data-testid={`logic-region-${region.kind}`}
      data-logic-region-id={region.id}
      data-logic-region-kind={region.kind}
    >
      <div className="rtl-node-stripe" />

      {/* Header */}
      <div
        className="rtl-node-header flex items-center gap-2 px-3 py-1.5"
        style={{ height: HEADER_HEIGHT, minHeight: HEADER_HEIGHT }}
      >
        <div className="shrink-0" style={{ color: "var(--rtl-kind-color)" }}>
          <KindIcon kind={region.kind} />
        </div>
        <div className="flex flex-col min-w-0 flex-1">
          <div className="rtl-kind-chip font-mono text-[10px] tracking-wide">
            {kindLabel(region.kind)}
          </div>
          <div
            className="font-mono text-[11px] text-[var(--color-text)] truncate font-semibold"
            title={writeList || region.label}
          >
            {writeList || "—"}
          </div>
        </div>
        {badges.length > 0 && (
          <div className="flex flex-col items-end gap-1 shrink-0">
            {badges.map((badge) => (
              <div key={badge.key} className={badge.className} title={badge.title}>
                {badge.label}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Port body — same two-column layout as InstanceNode so ELK port
          placement is symmetric. */}
      <div
        className="relative flex-1 flex"
        style={{ paddingTop: PORT_TOP_PAD, paddingBottom: PORT_TOP_PAD }}
      >
        {/* Reads (left column) */}
        <div className="flex-1 min-w-0 flex flex-col gap-0 pl-3 pr-1">
          {portGroups.inputs.map((group) => renderPortGroup(group, "input"))}
        </div>

        {/* Writes (right column) */}
        <div className="flex-1 min-w-0 flex flex-col gap-0 pr-3 pl-1 items-end">
          {portGroups.outputs.map((group) => renderPortGroup(group, "output"))}
        </div>
      </div>
    </div>
  );
};

export const LogicRegionNode = memo(LogicRegionNodeInner);
