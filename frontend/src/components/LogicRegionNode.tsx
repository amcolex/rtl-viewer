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
import type { LogicRegion, LogicRegionKind, Port } from "@/api/types";
import { cn } from "@/lib/cn";
import { useViewer } from "@/state/store";

export interface LogicRegionNodeData extends Record<string, unknown> {
  region: LogicRegion;
  width: number;
  height: number;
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

function portDotColor(p: Port): string {
  if (p.direction === "input") return "var(--color-port-in)";
  if (p.direction === "output") return "var(--color-port-out)";
  return "var(--color-port-inout)";
}

const LogicRegionNodeInner = ({ data, selected, id }: NodeProps) => {
  const { region, width, height } = data as LogicRegionNodeData;
  const selectFn = useViewer((s) => s.select);

  const inputs = region.ports.filter((p) => p.direction === "input");
  const outputs = region.ports.filter((p) => p.direction !== "input");

  const writeList = outputs.map((p) => p.name).join(", ");
  const kindClass = `rtl-kind-${region.kind}`;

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
      </div>

      {/* Port body — same two-column layout as InstanceNode so ELK port
          placement is symmetric. */}
      <div
        className="relative flex-1 flex"
        style={{ paddingTop: PORT_TOP_PAD, paddingBottom: PORT_TOP_PAD }}
      >
        {/* Reads (left column) */}
        <div className="flex-1 min-w-0 flex flex-col gap-0 pl-3 pr-1">
          {inputs.map((p) => (
            <div
              key={p.name}
              className="relative flex items-center gap-1.5 text-[11px] font-mono min-w-0"
              style={{ height: PORT_ROW_HEIGHT }}
              data-testid={`region-read-${p.name}`}
              title={`${p.name} : ${p.type}${p.width ? ` [${p.width}b]` : ""}`}
            >
              <Handle
                id={p.name}
                type="target"
                position={Position.Left}
                style={{
                  top: "50%",
                  left: -4,
                  backgroundColor: portDotColor(p),
                  opacity: 0.95,
                }}
                className={cn("rtl-port-handle !rounded-sm")}
              />
              <span className="shrink-0 text-[var(--color-text)]">{p.name}</span>
            </div>
          ))}
        </div>

        {/* Writes (right column) */}
        <div className="flex-1 min-w-0 flex flex-col gap-0 pr-3 pl-1 items-end">
          {outputs.map((p) => (
            <div
              key={p.name}
              className="relative flex items-center gap-1.5 text-[11px] font-mono justify-end min-w-0 w-full"
              style={{ height: PORT_ROW_HEIGHT }}
              data-testid={`region-write-${p.name}`}
              title={`${p.name} : ${p.type}${p.width ? ` [${p.width}b]` : ""}`}
            >
              <span className="shrink-0 text-[var(--color-text)]">{p.name}</span>
              <Handle
                id={p.name}
                type="source"
                position={Position.Right}
                style={{
                  top: "50%",
                  right: -4,
                  backgroundColor: portDotColor(p),
                  opacity: 0.95,
                }}
                className={cn("rtl-port-handle !rounded-sm")}
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export const LogicRegionNode = memo(LogicRegionNodeInner);
