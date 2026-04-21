/**
 * LogicRegionNode — renders a chunk of inline RTL (an `always_*` block, a
 * continuous `assign`, a `generate` block) as a first-class node on the
 * canvas, with read signals as input ports on the left and write signals as
 * output ports on the right.
 *
 * Visually distinct from <InstanceNode>: a slanted left border plus a small
 * kind-chip in the header mark it as "not a module". Ports are styled
 * identically so ELK routing and edge geometry stay consistent between
 * instance and region nodes.
 */
import { memo } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { FunctionSquare, Zap, Clock, ArrowRightLeft, Braces } from "lucide-react";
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
  if (kind === "always_latch") return <Zap size={14} />;
  if (kind === "assign") return <ArrowRightLeft size={14} />;
  if (kind === "generate") return <Braces size={14} />;
  return <FunctionSquare size={14} />;
}

function portDotColor(p: Port): string {
  if (p.direction === "input") return "bg-[var(--color-port-in)]";
  if (p.direction === "output") return "bg-[var(--color-port-out)]";
  return "bg-[var(--color-port-inout)]";
}

const LogicRegionNodeInner = ({ data, selected, id }: NodeProps) => {
  const { region, width, height } = data as LogicRegionNodeData;
  const selectFn = useViewer((s) => s.select);

  const inputs = region.ports.filter((p) => p.direction === "input");
  const outputs = region.ports.filter((p) => p.direction !== "input");

  // Label subtext: the writes, i.e. what this block produces.
  const writeList = outputs.map((p) => p.name).join(", ");

  return (
    <div
      className={cn(
        "flex flex-col rounded-md bg-[var(--color-surface-raised)] text-[var(--color-text)]",
        "overflow-hidden rtl-logic-region",
        selected
          ? "border border-[var(--color-accent)] ring-1 ring-[var(--color-accent)]"
          : "border border-dashed border-[var(--color-border-strong)]",
      )}
      style={{ width, height }}
      onClick={() => selectFn(id)}
      data-testid={`logic-region-${region.kind}`}
      data-logic-region-id={region.id}
      data-logic-region-kind={region.kind}
    >
      {/* Header */}
      <div
        className="flex items-center gap-2 px-3 py-1.5 border-b border-[var(--color-border)] bg-[var(--color-surface-sunken)]"
        style={{ height: HEADER_HEIGHT, minHeight: HEADER_HEIGHT }}
      >
        <div className="text-[var(--color-logic-accent)] shrink-0">
          <KindIcon kind={region.kind} />
        </div>
        <div className="flex flex-col min-w-0 flex-1">
          <div className="font-mono text-[11px] font-semibold text-[var(--color-logic-accent)] uppercase tracking-wide">
            {region.kind.replace("_", " ")}
          </div>
          <div
            className="font-mono text-[11px] text-[var(--color-text-muted)] truncate"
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
          {inputs.map((p, idx) => (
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
                  top: HEADER_HEIGHT + PORT_TOP_PAD + idx * PORT_ROW_HEIGHT + PORT_ROW_HEIGHT / 2,
                  left: -4,
                }}
                className={cn("!rounded-sm", portDotColor(p))}
              />
              <span className="text-[var(--color-port-in)] text-[10px] shrink-0">→</span>
              <span className="shrink-0 text-[var(--color-text)]">{p.name}</span>
            </div>
          ))}
        </div>

        {/* Writes (right column) */}
        <div className="flex-1 min-w-0 flex flex-col gap-0 pr-3 pl-1 items-end">
          {outputs.map((p, idx) => (
            <div
              key={p.name}
              className="relative flex items-center gap-1.5 text-[11px] font-mono justify-end min-w-0 w-full"
              style={{ height: PORT_ROW_HEIGHT }}
              data-testid={`region-write-${p.name}`}
              title={`${p.name} : ${p.type}${p.width ? ` [${p.width}b]` : ""}`}
            >
              <span className="shrink-0 text-[var(--color-text)]">{p.name}</span>
              <span className="text-[var(--color-port-out)] text-[10px] shrink-0">→</span>
              <Handle
                id={p.name}
                type="source"
                position={Position.Right}
                style={{
                  top: HEADER_HEIGHT + PORT_TOP_PAD + idx * PORT_ROW_HEIGHT + PORT_ROW_HEIGHT / 2,
                  right: -4,
                }}
                className={cn("!rounded-sm", portDotColor(p))}
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export const LogicRegionNode = memo(LogicRegionNodeInner);
