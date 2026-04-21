"""pyslang-based elaboration: SystemVerilog source files -> IR.

Public entrypoints:
    load_manifest(path)        -> list[Path]
    elaborate(sources, top)    -> ElaboratedProject

An ElaboratedProject holds the compiled pyslang Compilation (for later lazy
queries, e.g. logic-region extraction in M2) plus pre-computed IR views:
    - hierarchy: HierarchyNode tree
    - modules:   dict[scope_id -> Module] for every instance in the design

The hero-path rendering flow:
    manifest.f --> elaborate(...) --> ElaboratedProject
    then for each scope the viewer requests:
        ep.scope_at(["hello_top"])       -> Scope (Module body)
        ep.scope_at(["hello_top","u_proc"]) -> Scope
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

import pyslang

from rtlviewer.ir import (
    Direction,
    HierarchyNode,
    Instance,
    Module,
    Parameter,
    Port,
    ProjectSummary,
    Scope,
    SourceLoc,
)


# ----------------------------------------------------------------------------
# Manifest handling
# ----------------------------------------------------------------------------
def load_manifest(manifest: Path) -> list[Path]:
    """Parse a Verilog `.f` filelist. Relative paths are resolved against the
    manifest's directory; lines starting with `#` are comments.
    """
    manifest = Path(manifest).resolve()
    base = manifest.parent
    sources: list[Path] = []
    for raw in manifest.read_text().splitlines():
        s = raw.split("#", 1)[0].strip()
        if not s:
            continue
        p = (base / s).resolve()
        if not p.exists():
            raise FileNotFoundError(f"{manifest}: source not found: {p}")
        sources.append(p)
    return sources


# ----------------------------------------------------------------------------
# pyslang helpers
# ----------------------------------------------------------------------------
_DIR_MAP: dict[pyslang.ArgumentDirection, Direction] = {
    pyslang.ArgumentDirection.In: "input",
    pyslang.ArgumentDirection.Out: "output",
    pyslang.ArgumentDirection.InOut: "inout",
    pyslang.ArgumentDirection.Ref: "inout",  # approximate, refined later
}


def _direction(d: pyslang.ArgumentDirection) -> Direction:
    return _DIR_MAP.get(d, "inout")


def _type_string(t: object) -> str:
    """Pretty-print a slang Type symbol. `str(type)` in pyslang already yields
    a readable SV type expression (e.g. 'logic[15:0]', 'hello_pkg::sample_t').
    """
    return str(t)


def _type_width(t: object) -> int | None:
    """Best-effort total-bit-width extraction. Returns None if unknown."""
    bw = getattr(t, "bitWidth", None)
    if isinstance(bw, int) and bw > 0:
        return bw
    # fall back to selectableWidth if present
    sw = getattr(t, "selectableWidth", None)
    if isinstance(sw, int) and sw > 0:
        return sw
    return None


# ----------------------------------------------------------------------------
# AST -> IR
# ----------------------------------------------------------------------------
class _Elaborator:
    def __init__(self, compilation: pyslang.Compilation, project_root: Path):
        self.comp = compilation
        self.sm = compilation.sourceManager
        self.root = project_root
        self._module_cache: dict[str, Module] = {}  # keyed by Instance.id

    # ---- location helpers ----------------------------------------------------
    def _loc(self, sloc: pyslang.SourceLocation) -> SourceLoc | None:
        fn = self.sm.getFileName(sloc)
        if not fn:
            return None
        try:
            p = Path(fn).resolve()
            rel = p.relative_to(self.root) if p.is_relative_to(self.root) else p
        except (ValueError, OSError):
            rel = Path(fn)
        return SourceLoc(
            file=str(rel),
            line=self.sm.getLineNumber(sloc) or 1,
            col=self.sm.getColumnNumber(sloc) or None,
        )

    # ---- port extraction -----------------------------------------------------
    def _module_ports(self, body: pyslang.InstanceBodySymbol) -> list[Port]:
        out: list[Port] = []
        for m in body:
            if isinstance(m, pyslang.PortSymbol):
                t = m.type
                out.append(
                    Port(
                        name=m.name,
                        direction=_direction(m.direction),
                        type=_type_string(t),
                        width=_type_width(t),
                        loc=self._loc(m.location),
                    )
                )
        return out

    # ---- instance extraction -------------------------------------------------
    def _child_instances(
        self, body: pyslang.InstanceBodySymbol, parent_id: str, parent_hpath: str
    ) -> list[Instance]:
        out: list[Instance] = []
        for m in body:
            if not isinstance(m, pyslang.InstanceSymbol):
                continue
            inst_id = f"{parent_id}/{m.name}"
            hpath = f"{parent_hpath}.{m.name}"
            child_body = m.body
            has_children = any(isinstance(x, pyslang.InstanceSymbol) for x in child_body)
            out.append(
                Instance(
                    id=inst_id,
                    name=m.name,
                    module=m.definition.name,
                    hierarchical_path=hpath,
                    is_leaf=not has_children,
                    ports=self._module_ports(child_body),
                    parameters=self._instance_parameters(child_body),
                    loc=self._loc(m.location),
                )
            )
        return out

    def _instance_parameters(self, body: pyslang.InstanceBodySymbol) -> list[Parameter]:
        out: list[Parameter] = []
        for m in body:
            if isinstance(m, pyslang.ParameterSymbol):
                val = getattr(m, "value", None)
                out.append(Parameter(name=m.name, value=str(val) if val is not None else "?"))
        return out

    # ---- module assembly (memoized by instance-id) ---------------------------
    def module_for(self, inst: pyslang.InstanceSymbol, inst_id: str, hpath: str) -> Module:
        if inst_id in self._module_cache:
            return self._module_cache[inst_id]
        body = inst.body
        mod = Module(
            name=inst.definition.name,
            ports=self._module_ports(body),
            instances=self._child_instances(body, parent_id=inst_id, parent_hpath=hpath),
            loc=self._loc(inst.definition.location),
        )
        self._module_cache[inst_id] = mod
        return mod

    # ---- hierarchy tree ------------------------------------------------------
    def hierarchy(self, top: pyslang.InstanceSymbol) -> HierarchyNode:
        def walk(inst: pyslang.InstanceSymbol, inst_id: str) -> HierarchyNode:
            node = HierarchyNode(id=inst_id, name=inst.name, module=inst.definition.name)
            for m in inst.body:
                if isinstance(m, pyslang.InstanceSymbol):
                    node.children.append(walk(m, f"{inst_id}/{m.name}"))
            return node

        return walk(top, top.name)


# ----------------------------------------------------------------------------
# Public API
# ----------------------------------------------------------------------------
@dataclass
class ElaboratedProject:
    """A fully-elaborated design, ready for scope queries."""

    project_id: str
    project_name: str
    project_root: Path
    top_name: str
    source_files: list[Path]
    compilation: pyslang.Compilation
    _elaborator: _Elaborator
    _top_inst: pyslang.InstanceSymbol

    # ---- summary ------------------------------------------------------------
    def summary(self) -> ProjectSummary:
        rel_sources = [
            str(p.relative_to(self.project_root))
            if p.is_relative_to(self.project_root)
            else str(p)
            for p in self.source_files
        ]
        return ProjectSummary(
            id=self.project_id,
            name=self.project_name,
            top=self.top_name,
            source_files=rel_sources,
            hierarchy=self._elaborator.hierarchy(self._top_inst),
        )

    # ---- scope query --------------------------------------------------------
    def scope_at(self, path: list[str]) -> Scope:
        """Return the Module at the given hierarchical path.

        `path` is a list of instance names starting with the top. E.g.
        ["hello_top"] or ["hello_top", "u_proc"].
        """
        if not path:
            raise ValueError("scope path cannot be empty")
        if path[0] != self.top_name:
            raise ValueError(f"scope path must start with top '{self.top_name}'")

        inst = self._top_inst
        inst_id = inst.name
        hpath = inst.name
        for seg in path[1:]:
            child = next(
                (m for m in inst.body if isinstance(m, pyslang.InstanceSymbol) and m.name == seg),
                None,
            )
            if child is None:
                raise KeyError(f"no instance named '{seg}' under '{hpath}'")
            inst = child
            inst_id = f"{inst_id}/{seg}"
            hpath = f"{hpath}.{seg}"

        module = self._elaborator.module_for(inst, inst_id, hpath)
        return Scope(project_id=self.project_id, scope_path=list(path), module=module)


def elaborate(
    sources: Iterable[Path],
    top: str,
    *,
    project_id: str,
    project_name: str | None = None,
    project_root: Path | None = None,
) -> ElaboratedProject:
    """Parse + elaborate `sources` with `top` as the top module."""
    sources = [Path(p).resolve() for p in sources]
    if project_root is None:
        project_root = Path.cwd().resolve()
    else:
        project_root = Path(project_root).resolve()
    project_name = project_name or top

    opts = pyslang.CompilationOptions()
    opts.topModules = {top}
    comp = pyslang.Compilation(pyslang.Bag([opts]))
    for src in sources:
        comp.addSyntaxTree(pyslang.SyntaxTree.fromFile(str(src)))

    # Force diagnostics (errors bubble up loudly; warnings captured but non-fatal)
    diags = comp.getAllDiagnostics()
    errors = [d for d in diags if d.isError()]
    if errors:
        engine = pyslang.DiagnosticEngine(comp.sourceManager)
        client = pyslang.TextDiagnosticClient()
        engine.addClient(client)
        for d in errors:
            engine.issue(d)
        raise RuntimeError(f"elaboration failed:\n{client.getString()}")

    root_sym = comp.getRoot()
    top_insts = [i for i in root_sym.topInstances if i.name == top]
    if not top_insts:
        raise KeyError(
            f"top module '{top}' not found; available: "
            f"{', '.join(i.name for i in root_sym.topInstances)}"
        )

    elab = _Elaborator(comp, project_root)
    return ElaboratedProject(
        project_id=project_id,
        project_name=project_name,
        project_root=project_root,
        top_name=top,
        source_files=sources,
        compilation=comp,
        _elaborator=elab,
        _top_inst=top_insts[0],
    )
