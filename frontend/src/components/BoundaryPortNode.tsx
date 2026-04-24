/**
 * Boundary port node — renders one of the parent module's ports as a compact
 * chip on the far left (inputs) or far right (outputs) of the canvas.
 *
 * Deliberately minimal chrome: no arrow glyphs, no descend affordance. The
 * point is to anchor edges that cross the scope boundary; the port dot +
 * side placement (left = input coming INTO this scope, right = output
 * leaving it) already convey direction unambiguously.
 */
import { memo } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { cn } from "@/lib/cn";

export interface BoundaryPortNodeData extends Record<string, unknown> {
  portName: string;
  portType: string;
  width: number;
  height: number;
  bitWidth: number | null;
  side: "input" | "output";
  handleId: string;
  isBundle: boolean;
  memberCount: number;
  memberNames: string[];
}

const BoundaryPortNodeInner = ({ data, selected }: NodeProps) => {
  const { portName, portType, width, height, bitWidth, side, handleId, isBundle, memberCount, memberNames } =
    data as BoundaryPortNodeData;
  const isInput = side === "input";
  const handleColor = isInput ? "var(--color-port-in)" : "var(--color-port-out)";
  const title = isBundle
    ? `${portName}\n${memberNames.join("\n")}`
    : `${portName} : ${portType}${bitWidth ? ` [${bitWidth}b]` : ""}`;

  return (
    <div
      className={cn(
        "relative flex items-center gap-1.5 rounded-md border font-mono text-[11px]",
        "rtl-kind-boundary bg-[var(--rtl-kind-bg)] text-[var(--color-text)]",
        "border-[var(--color-border)] shadow-[0_1px_2px_rgba(15,23,42,0.06)]",
        isInput ? "pl-2.5 pr-3 justify-start" : "pl-3 pr-2.5 justify-end",
        selected && "rtl-node-selected",
      )}
      style={{ width, height }}
      title={title}
      data-testid={`boundary-port-${portName}`}
      data-boundary-side={side}
      data-boundary-bundle={isBundle ? "1" : "0"}
    >
      {isInput ? (
        <>
          <span className="text-[var(--color-text)] shrink-0 font-semibold">
            {portName}
          </span>
          <span className="text-[var(--color-text-dim)] italic truncate">
            {isBundle ? `${memberCount} sig` : portType}
          </span>
          <Handle
            id={handleId}
            type="source"
            position={Position.Right}
            style={{ top: "50%", backgroundColor: handleColor, opacity: 0.95 }}
            className={cn("rtl-port-handle !rounded-sm !w-2 !h-2")}
          />
        </>
      ) : (
        <>
          <span className="text-[var(--color-text-dim)] italic truncate text-right">
            {isBundle ? `${memberCount} sig` : portType}
          </span>
          <span className="text-[var(--color-text)] shrink-0 font-semibold">
            {portName}
          </span>
          <Handle
            id={handleId}
            type="target"
            position={Position.Left}
            style={{ top: "50%", backgroundColor: handleColor, opacity: 0.95 }}
            className={cn("rtl-port-handle !rounded-sm !w-2 !h-2")}
          />
        </>
      )}
    </div>
  );
};

export const BoundaryPortNode = memo(BoundaryPortNodeInner);
