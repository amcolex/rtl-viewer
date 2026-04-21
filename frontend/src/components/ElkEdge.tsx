import { BaseEdge, type EdgeProps } from "@xyflow/react";

interface RoutePoint {
  x: number;
  y: number;
}

interface ElkEdgeData {
  routePoints?: RoutePoint[];
}

function pathFromPoints(points: RoutePoint[]): string {
  if (points.length === 0) return "";

  let path = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length; i += 1) {
    path += ` L ${points[i].x} ${points[i].y}`;
  }
  return path;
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
  const routePoints = (data as ElkEdgeData | undefined)?.routePoints ?? [];
  const path =
    routePoints.length >= 2
      ? pathFromPoints(routePoints)
      : `M ${sourceX} ${sourceY} L ${targetX} ${targetY}`;

  return (
    <BaseEdge
      path={path}
      markerEnd={markerEnd}
      interactionWidth={interactionWidth ?? 14}
      style={style}
    />
  );
}
