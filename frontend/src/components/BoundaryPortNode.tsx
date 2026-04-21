/**
 * Boundary port node — renders one of the parent module's ports as a compact
 * chip on the far left (inputs) or far right (outputs) of the canvas.
 *
 * These aren't "real" blocks; they're anchors so edges crossing the scope
 * boundary have somewhere to terminate. The visual language intentionally
 * differs from <InstanceNode> so the two are easy to tell apart at a glance.
 */
import { memo } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { ArrowRight, ArrowLeft } from "lucide-react";
import { cn } from "@/lib/cn";

export interface BoundaryPortNodeData extends Record<string, unknown> {
  portName: string;
  portType: string;
  width: number;
  height: number;
  bitWidth: number | null;
  side: "input" | "output";
}

const BoundaryPortNodeInner = ({ data }: NodeProps) => {
  const { portName, portType, width, height, bitWidth, side } =
    data as BoundaryPortNodeData;
  const isInput = side === "input";

  return (
    <div
      className={cn(
        "relative flex items-center gap-1.5 rounded-md border font-mono text-[11px]",
        "border-[var(--color-border)] bg-[var(--color-surface-sunken)] text-[var(--color-text)]",
        "shadow-[0_2px_8px_rgba(0,0,0,0.25)]",
        isInput ? "pl-2 pr-3 justify-start" : "pl-3 pr-2 justify-end",
      )}
      style={{ width, height }}
      title={`${portName} : ${portType}${bitWidth ? ` [${bitWidth}b]` : ""}`}
      data-testid={`boundary-port-${portName}`}
      data-boundary-side={side}
    >
      {isInput ? (
        <>
          <ArrowRight
            size={11}
            className="text-[var(--color-port-in)] shrink-0"
          />
          <span className="text-[var(--color-text)] shrink-0">{portName}</span>
          <span className="text-[var(--color-text-dim)] italic truncate">
            {portType}
          </span>
          <Handle
            id={portName}
            type="source"
            position={Position.Right}
            className={cn("!rounded-sm !w-2 !h-2 bg-[var(--color-port-in)]")}
          />
        </>
      ) : (
        <>
          <span className="text-[var(--color-text-dim)] italic truncate text-right">
            {portType}
          </span>
          <span className="text-[var(--color-text)] shrink-0">{portName}</span>
          <ArrowLeft
            size={11}
            className="text-[var(--color-port-out)] shrink-0"
          />
          <Handle
            id={portName}
            type="target"
            position={Position.Left}
            className={cn("!rounded-sm !w-2 !h-2 bg-[var(--color-port-out)]")}
          />
        </>
      )}
    </div>
  );
};

export const BoundaryPortNode = memo(BoundaryPortNodeInner);
