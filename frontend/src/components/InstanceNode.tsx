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
import type { Instance } from "@/api/types";
import { cn } from "@/lib/cn";
import type { GlobalSignalSummary, PortDisplayGroup } from "@/layout/elk";
import { badgeLabelForGlobalSignals, tooltipForGlobalSignals } from "@/layout/elk";
import { useViewer } from "@/state/store";

export interface InstanceNodeData extends Record<string, unknown> {
  instance: Instance;
  width: number;
  height: number;
  globalSignals: GlobalSignalSummary;
  portGroups: {
    inputs: PortDisplayGroup[];
    outputs: PortDisplayGroup[];
  };
}

const PORT_ROW_HEIGHT = 22;
const HEADER_HEIGHT = 56;
const PORT_TOP_PAD = 14;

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
        {side === "output" && group.typeLabel && (
          <span className="truncate text-[var(--color-text-dim)] italic text-right">
            {group.typeLabel}
          </span>
        )}
        <span className="shrink-0 text-[var(--color-text)]">{group.memberNames[0]}</span>
        {side === "input" && group.typeLabel && (
          <span className="truncate text-[var(--color-text-dim)] italic">{group.typeLabel}</span>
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

const InstanceNodeInner = ({ data, selected, id }: NodeProps) => {
  const { instance, width, height, globalSignals, portGroups } = data as InstanceNodeData;
  const descend = useViewer((s) => s.descend);
  const selectFn = useViewer((s) => s.select);

  const onDoubleClick = () => {
    if (!instance.is_leaf) {
      void descend(instance.name);
    }
  };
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
        {badges.length > 0 && (
          <div className="flex flex-col items-end gap-1 shrink-0">
            {badges.map((badge) => (
              <div key={badge.key} className={badge.className} title={badge.title}>
                {badge.label}
              </div>
            ))}
          </div>
        )}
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
          {portGroups.inputs.map((group) => renderPortGroup(group, "input"))}
        </div>

        {/* Outputs (right half) */}
        <div className="flex-1 min-w-0 flex flex-col gap-0 pr-3 pl-1 items-end">
          {portGroups.outputs.map((group) => renderPortGroup(group, "output"))}
        </div>
      </div>
    </div>
  );
};

export const InstanceNode = memo(InstanceNodeInner);
