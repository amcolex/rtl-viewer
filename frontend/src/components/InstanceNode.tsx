/**
 * Renders a single instance block on the canvas.
 *
 * Visual language:
 *   - Left-side colored stripe (module kind = indigo) + tinted header.
 *   - Port rows are plain text + a color-coded dot (Handle). No redundant
 *     `→` glyphs: the dot color (blue = input, amber = output) and the
 *     edge's own arrowhead already carry direction.
 *
 * The DOM geometry is what the ELK layout sizer in `layout/elk.ts` expects;
 * changes here must be reflected there (and vice versa) or the layout
 * auditor will fail.
 */
import { memo } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { ChevronRight, Box, Boxes } from "lucide-react";
import type { Instance, Port } from "@/api/types";
import { cn } from "@/lib/cn";
import { useViewer } from "@/state/store";

export interface InstanceNodeData extends Record<string, unknown> {
  instance: Instance;
  width: number;
  height: number;
}

const PORT_ROW_HEIGHT = 22;
const HEADER_HEIGHT = 56;
const PORT_TOP_PAD = 14;

function portDotColor(p: Port): string {
  if (p.direction === "input") return "var(--color-port-in)";
  if (p.direction === "output") return "var(--color-port-out)";
  return "var(--color-port-inout)";
}

const InstanceNodeInner = ({ data, selected, id }: NodeProps) => {
  const { instance, width, height } = data as InstanceNodeData;
  const descend = useViewer((s) => s.descend);
  const selectFn = useViewer((s) => s.select);

  const inputs = instance.ports.filter((p) => p.direction === "input");
  const outputs = instance.ports.filter((p) => p.direction !== "input");

  const onDoubleClick = () => {
    if (!instance.is_leaf) {
      void descend(instance.name);
    }
  };

  return (
    <div
      className={cn(
        "rtl-node rtl-kind-module flex flex-col text-[var(--color-text)]",
        selected && "rtl-node-selected",
      )}
      style={{ width, height }}
      onClick={() => selectFn(id)}
      onDoubleClick={onDoubleClick}
      data-testid={`instance-node-${instance.name}`}
      data-instance-id={instance.id}
    >
      <div className="rtl-node-stripe" />

      {/* Header */}
      <div
        className="rtl-node-header flex items-start gap-2 px-3 py-2"
        style={{ height: HEADER_HEIGHT, minHeight: HEADER_HEIGHT }}
      >
        <div className="mt-0.5 text-[var(--color-kind-module)]">
          {instance.is_leaf ? <Box size={16} /> : <Boxes size={16} />}
        </div>
        <div className="flex flex-col min-w-0 flex-1">
          <div className="font-mono text-[13px] font-semibold text-[var(--color-text)] truncate">
            {instance.name}
          </div>
          <div className="font-mono text-[11px] text-[var(--color-text-muted)] truncate">
            {instance.module}
            {!instance.is_leaf && (
              <span className="ml-1 text-[var(--color-kind-module)]">…</span>
            )}
          </div>
        </div>
        {!instance.is_leaf && (
          <button
            type="button"
            className="text-[var(--color-text-muted)] hover:text-[var(--color-kind-module)] shrink-0"
            onClick={(e) => {
              e.stopPropagation();
              void descend(instance.name);
            }}
            title="Enter scope"
            data-testid={`descend-${instance.name}`}
          >
            <ChevronRight size={16} />
          </button>
        )}
      </div>

      {/* Port body: two equal columns with a hard gutter so labels can never
          collide. Long type names truncate; the full value lives in a title
          tooltip. */}
      <div
        className="relative flex-1 flex"
        style={{ paddingTop: PORT_TOP_PAD, paddingBottom: PORT_TOP_PAD }}
      >
        {/* Inputs (left half) */}
        <div className="flex-1 min-w-0 flex flex-col gap-0 pl-3 pr-1">
          {inputs.map((p) => (
            <div
              key={p.name}
              className="relative flex items-center gap-1.5 text-[11px] font-mono min-w-0"
              style={{ height: PORT_ROW_HEIGHT }}
              data-testid={`port-${p.name}`}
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
              <span className="truncate text-[var(--color-text-dim)] italic">
                {p.type}
              </span>
            </div>
          ))}
        </div>

        {/* Outputs (right half) */}
        <div className="flex-1 min-w-0 flex flex-col gap-0 pr-3 pl-1 items-end">
          {outputs.map((p) => (
            <div
              key={p.name}
              className="relative flex items-center gap-1.5 text-[11px] font-mono justify-end min-w-0 w-full"
              style={{ height: PORT_ROW_HEIGHT }}
              data-testid={`port-${p.name}`}
              title={`${p.name} : ${p.type}${p.width ? ` [${p.width}b]` : ""}`}
            >
              <span className="truncate text-[var(--color-text-dim)] italic text-right">
                {p.type}
              </span>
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

export const InstanceNode = memo(InstanceNodeInner);
