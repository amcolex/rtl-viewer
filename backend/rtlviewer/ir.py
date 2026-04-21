"""Internal Representation (IR) for elaborated RTL designs.

This is the tool-agnostic contract between the elaboration backend (pyslang
today, potentially others later — Yosys-derived IR for gates view, etc.) and
the frontend renderer. See docs/design.md §6 for the full schema; this M0/M1
cut is intentionally narrow: instance-only block view, no nets, no
logic-regions, no gate-level. Those fields will be added without breaking
changes (Pydantic v2 default-valued optional fields).
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

Direction = Literal["input", "output", "inout"]


class SourceLoc(BaseModel):
    """Pointer into a source file. Used for jump-to-source in the viewer."""

    file: str  # path relative to the project root
    line: int = Field(ge=1)
    col: int | None = Field(default=None, ge=1)


class Port(BaseModel):
    """A module port. Used both on `Module.ports` (boundary) and `Instance.ports`."""

    name: str
    direction: Direction
    type: str  # pretty-printed SV type, e.g. "logic", "logic[15:0]", "hello_pkg::sample_t"
    width: int | None = None  # total bit-width if resolvable
    loc: SourceLoc | None = None


class Parameter(BaseModel):
    name: str
    value: str  # pretty-printed value


class Instance(BaseModel):
    """An instantiation of a module inside a parent scope."""

    id: str  # stable, hierarchy-rooted id, e.g. "hello_top/u_proc/u_mul"
    name: str  # local name, e.g. "u_mul"
    module: str  # name of the instantiated definition, e.g. "multiplier"
    hierarchical_path: str  # dotted, e.g. "hello_top.u_proc.u_mul"
    is_leaf: bool  # true if the instantiated module has no child instances
    ports: list[Port] = Field(default_factory=list)
    parameters: list[Parameter] = Field(default_factory=list)
    loc: SourceLoc | None = None


NetClass = Literal["clock", "reset", "control", "data"]
EndpointRole = Literal["driver", "load", "bidir"]


class NetEndpoint(BaseModel):
    """One "pin" on a net. Either a port on a child instance, a port on the
    parent module's boundary (`boundary=True`), or a read/write on a
    logic-region (inline `always_*` / `assign` / generate block).

    Exactly one of `instance_id`, `logic_region_id`, or `boundary=True`
    is expected to be set per endpoint.
    """

    instance_id: str | None = None
    logic_region_id: str | None = None
    boundary: bool = False
    port: str  # the local port name (or signal name, for logic regions)
    bit_range: tuple[int, int] | None = None
    direction: EndpointRole


class Net(BaseModel):
    """A named connection within a single scope's module body.

    Nets are scope-local: only endpoints that live at *this* scope are
    included. Signals used by inline RTL inside a child instance are not
    visible from here.
    """

    id: str
    name: str
    width: int | None = None
    type: str | None = None  # pretty-printed type of the backing symbol
    classification: NetClass = "data"
    endpoints: list[NetEndpoint] = Field(default_factory=list)


LogicRegionKind = Literal[
    "always_ff",
    "always_comb",
    "always_latch",
    "always",
    "initial",
    "final",
    "assign",
    "generate",
]


class LogicRegion(BaseModel):
    """A chunk of inline RTL at a given scope — an `always_*` block, a
    continuous `assign`, a `generate` block, etc.

    Rendered on the canvas as a λ-styled node alongside InstanceNode, with
    reads on the left (as input ports) and writes on the right (outputs).
    Every read/write symbol also produces a NetEndpoint on the owning net
    so the same orthogonal edges that connect instances now stitch
    instance ports to inline logic, bridging signals that would otherwise
    dangle (see docs/design.md §4).
    """

    id: str  # e.g. "hello_top/logic/always_ff_0"
    kind: LogicRegionKind
    label: str  # synthesized human label, e.g. "always_ff gate_state_q"
    ports: list[Port] = Field(default_factory=list)  # direction=input=read, output=write
    loc: SourceLoc | None = None


class Module(BaseModel):
    """A module definition, rendered at a specific elaboration point.

    Because SV parameters can differ between instantiations of the same
    module, a `Module` record is always scoped to a particular `Instance` in
    the hierarchy — not to the definition in isolation.
    """

    name: str
    ports: list[Port] = Field(default_factory=list)
    instances: list[Instance] = Field(default_factory=list)
    logic_regions: list[LogicRegion] = Field(default_factory=list)
    nets: list[Net] = Field(default_factory=list)
    loc: SourceLoc | None = None


class Scope(BaseModel):
    """The viewer's main GET result: the module body at a given scope path."""

    project_id: str
    scope_path: list[str]  # e.g. ["hello_top"] or ["hello_top", "u_proc"]
    module: Module


class ProjectSummary(BaseModel):
    id: str
    name: str
    top: str
    source_files: list[str]
    hierarchy: "HierarchyNode"


class HierarchyNode(BaseModel):
    """Tree view of the elaborated hierarchy — for the sidebar."""

    id: str  # same id scheme as Instance.id
    name: str  # instance name (or "top" for the root)
    module: str  # definition name
    children: list["HierarchyNode"] = Field(default_factory=list)


# Resolve forward refs
ProjectSummary.model_rebuild()
HierarchyNode.model_rebuild()
