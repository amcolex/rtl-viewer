/**
 * TypeScript mirror of `backend/rtlviewer/ir.py`.
 *
 * Keep this in lockstep with the Pydantic schema. In a later milestone we'll
 * auto-generate this from the OpenAPI spec; for M0/M1 hand-rolling is fine.
 */

export type Direction = "input" | "output" | "inout";

export interface SourceLoc {
  file: string;
  line: number;
  col: number | null;
}

export interface Port {
  name: string;
  direction: Direction;
  type: string;
  width: number | null;
  loc: SourceLoc | null;
}

export interface Parameter {
  name: string;
  value: string;
}

export interface Instance {
  id: string;
  name: string;
  module: string;
  hierarchical_path: string;
  is_leaf: boolean;
  ports: Port[];
  parameters: Parameter[];
  loc: SourceLoc | null;
}

export type NetClass = "clock" | "reset" | "control" | "data";
export type EndpointRole = "driver" | "load" | "bidir";

export interface NetEndpoint {
  instance_id: string | null;
  logic_region_id: string | null;
  boundary: boolean;
  port: string;
  bit_range: [number, number] | null;
  direction: EndpointRole;
}

export interface Net {
  id: string;
  name: string;
  width: number | null;
  type: string | null;
  classification: NetClass;
  endpoints: NetEndpoint[];
}

export type LogicRegionKind =
  | "always_ff"
  | "always_comb"
  | "always_latch"
  | "always"
  | "initial"
  | "final"
  | "assign"
  | "generate";

export interface LogicRegion {
  id: string;
  kind: LogicRegionKind;
  label: string;
  ports: Port[];
  loc: SourceLoc | null;
}

export interface Module {
  name: string;
  ports: Port[];
  instances: Instance[];
  logic_regions: LogicRegion[];
  nets: Net[];
  loc: SourceLoc | null;
}

export interface Scope {
  project_id: string;
  scope_path: string[];
  module: Module;
}

export interface HierarchyNode {
  id: string;
  name: string;
  module: string;
  children: HierarchyNode[];
}

export interface ProjectSummary {
  id: string;
  name: string;
  top: string;
  source_files: string[];
  hierarchy: HierarchyNode;
}
