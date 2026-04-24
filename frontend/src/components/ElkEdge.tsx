import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { BaseEdge, type EdgeProps } from "@xyflow/react";
import { useViewer } from "@/state/store";

interface RoutePoint {
  x: number;
  y: number;
}

interface ElkEdgeData {
  netId?: string;
  routePoints?: RoutePoint[];
  label?: string | null;
  render_kind?: "signal" | "bus" | "group";
  member_signals?: string[];
  netName?: string;
  width?: number | null;
}

function pathFromPoints(points: RoutePoint[]): string {
  if (points.length === 0) return "";

  let path = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length; i += 1) {
    path += ` L ${points[i].x} ${points[i].y}`;
  }
  return path;
}

function midpointForLabel(points: RoutePoint[]): RoutePoint | null {
  if (points.length < 2) return null;
  let totalLength = 0;
  for (let i = 1; i < points.length; i += 1) {
    totalLength += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  if (totalLength <= 0) return points[Math.floor(points.length / 2)] ?? null;

  const target = totalLength / 2;
  let traversed = 0;
  for (let i = 1; i < points.length; i += 1) {
    const start = points[i - 1];
    const end = points[i];
    const segment = Math.hypot(end.x - start.x, end.y - start.y);
    if (traversed + segment >= target) {
      const ratio = (target - traversed) / segment;
      return {
        x: start.x + (end.x - start.x) * ratio,
        y: start.y + (end.y - start.y) * ratio,
      };
    }
    traversed += segment;
  }
  return points[points.length - 1] ?? null;
}

export function ElkEdge({
  sourceX,
  sourceY,
  targetX,
  targetY,
  data,
  markerEnd,
  interactionWidth,
  style,
}: EdgeProps) {
  const edgeData = (data as ElkEdgeData | undefined) ?? {};
  const routePoints = edgeData.routePoints ?? [];
  const path =
    routePoints.length >= 2
      ? pathFromPoints(routePoints)
      : `M ${sourceX} ${sourceY} L ${targetX} ${targetY}`;
  const labelPoint =
    midpointForLabel(routePoints.length >= 2 ? routePoints : [
      { x: sourceX, y: sourceY },
      { x: targetX, y: targetY },
    ]);
  const kind = edgeData.render_kind ?? "signal";
  const showLabel = kind === "group" && !!edgeData.label && !!labelPoint;

  const memberSignals = edgeData.member_signals ?? [];
  const hasTooltip =
    (kind === "group" && memberSignals.length > 0) ||
    (kind === "bus" && (edgeData.netName || edgeData.width));
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null);
  const setHoveredNetId = useViewer((s) => s.setHoveredNetId);
  const netId = edgeData.netId ?? null;

  // Clear the hovered net id when this edge unmounts (scope change, layout
  // refresh) so a stale id doesn't keep edges highlighted on the next render.
  useEffect(() => {
    return () => {
      if (netId) setHoveredNetId(null);
    };
  }, [netId, setHoveredNetId]);

  return (
    <>
      <BaseEdge
        path={path}
        markerEnd={markerEnd}
        interactionWidth={interactionWidth ?? 14}
        style={style}
        label={showLabel ? edgeData.label : undefined}
        labelX={showLabel ? labelPoint.x : undefined}
        labelY={showLabel ? labelPoint.y - 10 : undefined}
        labelStyle={{
          fill: "var(--color-text-muted)",
          fontSize: 10,
          fontFamily:
            'ui-monospace, SFMono-Regular, SF Mono, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
        }}
        labelShowBg={showLabel}
        labelBgStyle={{
          fill: "var(--color-surface-raised)",
          fillOpacity: 0.95,
          stroke: "var(--color-border)",
          strokeWidth: 1,
        }}
        labelBgPadding={[5, 2]}
        labelBgBorderRadius={4}
      />
      <path
        d={path}
        fill="none"
        stroke="transparent"
        strokeWidth={kind === "group" ? 24 : kind === "bus" ? 20 : 16}
        style={{
          cursor: hasTooltip ? "help" : "pointer",
          pointerEvents: "stroke",
        }}
        onMouseEnter={(e) => {
          if (netId) setHoveredNetId(netId);
          if (hasTooltip) setHoverPos({ x: e.clientX, y: e.clientY });
        }}
        onMouseMove={(e) => {
          if (hasTooltip) setHoverPos({ x: e.clientX, y: e.clientY });
        }}
        onMouseLeave={() => {
          if (netId) setHoveredNetId(null);
          setHoverPos(null);
        }}
      />
      {hasTooltip && hoverPos && createPortal(
        <EdgeTooltip
          x={hoverPos.x}
          y={hoverPos.y}
          kind={kind}
          netName={edgeData.netName ?? edgeData.label ?? ""}
          width={edgeData.width ?? null}
          memberSignals={memberSignals}
        />,
        document.body,
      )}
    </>
  );
}

const TOOLTIP_OFFSET_X = 14;
const TOOLTIP_OFFSET_Y = 14;
const TOOLTIP_MARGIN = 8;
const COLUMN_GAP = 16;
const COLUMN_MIN_WIDTH = 180;
const ROW_HEIGHT_PX = 16.5;
const HEADER_BLOCK_PX = 22;
const PADDING_BLOCK_PX = 18;

function pickColumnCount(itemCount: number, viewportH: number): number {
  if (itemCount <= 1) return 1;
  // Cap rows-per-column by available viewport height (minus header/padding/margins).
  const maxRowsByHeight = Math.max(
    6,
    Math.floor((viewportH - HEADER_BLOCK_PX - PADDING_BLOCK_PX - TOOLTIP_MARGIN * 2) / ROW_HEIGHT_PX),
  );
  // Soft cap so columns don't get too tall to read comfortably.
  const targetRowsPerColumn = Math.min(maxRowsByHeight, 28);
  return Math.max(1, Math.ceil(itemCount / targetRowsPerColumn));
}

function EdgeTooltip({
  x,
  y,
  kind,
  netName,
  width,
  memberSignals,
}: {
  x: number;
  y: number;
  kind: "signal" | "bus" | "group";
  netName: string;
  width: number | null;
  memberSignals: string[];
}) {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1920;
  const vh = typeof window !== "undefined" ? window.innerHeight : 1080;

  const isGroup = kind === "group";
  const widthLabel =
    width !== null && width > 1 ? `[${width - 1}:0]` : width === 1 ? "[0]" : "";
  const headerKind = isGroup ? "group" : "bus";
  const headerSummary = isGroup
    ? `${memberSignals.length} signal${memberSignals.length === 1 ? "" : "s"}`
    : widthLabel
      ? `${widthLabel} · ${width} bit${width === 1 ? "" : "s"}`
      : "";

  const itemCount = isGroup ? memberSignals.length : 1;
  const columns = isGroup ? pickColumnCount(itemCount, vh) : 1;
  const rowsPerColumn = Math.ceil(itemCount / columns);
  const estHeight =
    HEADER_BLOCK_PX + PADDING_BLOCK_PX + rowsPerColumn * ROW_HEIGHT_PX;
  const estWidth =
    columns * COLUMN_MIN_WIDTH + (columns - 1) * COLUMN_GAP + 24;
  const maxWidth = Math.min(vw - TOOLTIP_MARGIN * 2, estWidth);

  // Place above cursor when there isn't room below — keeps the whole list
  // visible even when the user hovers near the bottom of the viewport.
  const fitsBelow = y + TOOLTIP_OFFSET_Y + estHeight + TOOLTIP_MARGIN <= vh;
  const top = fitsBelow
    ? y + TOOLTIP_OFFSET_Y
    : Math.max(TOOLTIP_MARGIN, y - TOOLTIP_OFFSET_Y - estHeight);
  const left = Math.max(
    TOOLTIP_MARGIN,
    Math.min(x + TOOLTIP_OFFSET_X, vw - maxWidth - TOOLTIP_MARGIN),
  );

  return (
    <div
      style={{
        position: "fixed",
        left,
        top,
        zIndex: 10000,
        maxWidth,
        background: "var(--color-surface-raised)",
        border: "1px solid var(--color-border)",
        borderRadius: 6,
        boxShadow: "0 4px 16px rgba(0, 0, 0, 0.12)",
        padding: "8px 10px",
        pointerEvents: "none",
        fontFamily:
          'ui-monospace, SFMono-Regular, SF Mono, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
        fontSize: 11,
        lineHeight: 1.5,
        color: "var(--color-text)",
      }}
    >
      <div
        style={{
          fontSize: 10,
          textTransform: "uppercase",
          letterSpacing: 0.4,
          color: "var(--color-text-dim)",
          marginBottom: 4,
        }}
      >
        {headerKind}
        {headerSummary ? ` · ${headerSummary}` : ""}
      </div>
      {isGroup ? (
        <ul
          style={{
            margin: 0,
            padding: 0,
            listStyle: "none",
            columnCount: columns,
            columnGap: COLUMN_GAP,
          }}
        >
          {memberSignals.map((name) => (
            <li
              key={name}
              style={{
                whiteSpace: "nowrap",
                breakInside: "avoid",
              }}
            >
              {name}
            </li>
          ))}
        </ul>
      ) : (
        <div style={{ whiteSpace: "nowrap" }}>
          {netName}
          {widthLabel ? ` ${widthLabel}` : ""}
        </div>
      )}
    </div>
  );
}
