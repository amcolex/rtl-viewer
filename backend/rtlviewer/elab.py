"""pyslang-based elaboration: SystemVerilog source files -> IR.

Public entrypoints:
    load_manifest(path)        -> list[Path]
    discover_sources(path)     -> DiscoveredSources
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

from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

import pyslang

from rtlviewer.ir import (
    Direction,
    EndpointRole,
    HierarchyNode,
    Instance,
    LogicRegion,
    LogicRegionKind,
    Module,
    Net,
    NetClass,
    NetEndpoint,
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
# Automatic source discovery
# ----------------------------------------------------------------------------
COMPILE_EXTENSIONS = {".sv", ".v"}
HEADER_EXTENSIONS = {".svh", ".vh"}
_INSTANTIABLE_KINDS = {
    pyslang.SyntaxKind.ModuleDeclaration,
    pyslang.SyntaxKind.InterfaceDeclaration,
    pyslang.SyntaxKind.ProgramDeclaration,
}


@dataclass(frozen=True)
class DiscoveredSources:
    """Autodiscovered compile set rooted at a top file."""

    top_file: Path
    top_name: str
    scan_root: Path
    source_files: list[Path]
    include_dirs: list[Path]


@dataclass
class _SourceUnitInfo:
    path: Path
    instantiable_units: list[str]
    packages: list[str]
    package_refs: list[str]
    instantiations: list[str]


def _text(node: object | None) -> str:
    if node is None:
        return ""
    value_text = getattr(node, "valueText", None)
    if isinstance(value_text, str) and value_text:
        return value_text
    return str(node).strip()


def _append_unique(out: list[str], value: str) -> None:
    if value and value not in out:
        out.append(value)


def _scan_source_unit(path: Path, sm: pyslang.SourceManager) -> _SourceUnitInfo:
    """Collect file-local definitions and dependency references via syntax-only parse."""
    tree = pyslang.SyntaxTree.fromFile(str(path), sm)
    instantiable_units: list[str] = []
    packages: list[str] = []

    for member in tree.root.members:
        if not isinstance(member, pyslang.ModuleDeclarationSyntax):
            continue
        name = _text(member.header.name)
        if not name:
            continue
        if member.kind == pyslang.SyntaxKind.PackageDeclaration:
            _append_unique(packages, name)
        elif member.kind in _INSTANTIABLE_KINDS:
            _append_unique(instantiable_units, name)

    package_refs: list[str] = []
    instantiations: list[str] = []

    def _walk(node: object) -> None:
        if isinstance(node, pyslang.PackageImportItemSyntax):
            _append_unique(package_refs, _text(node.package))
        elif isinstance(node, pyslang.ScopedNameSyntax):
            _append_unique(package_refs, _text(node.left))
        elif isinstance(node, pyslang.HierarchyInstantiationSyntax):
            _append_unique(instantiations, _text(node.type))

    tree.root.visit(_walk)
    return _SourceUnitInfo(
        path=path,
        instantiable_units=instantiable_units,
        packages=packages,
        package_refs=package_refs,
        instantiations=instantiations,
    )


def discover_sources(
    top_file: Path,
    *,
    top_name: str | None = None,
    scan_root: Path | None = None,
) -> DiscoveredSources:
    """Discover a compile set by recursively walking package and instantiation
    dependencies starting from `top_file`.

    The search space is intentionally bounded to `scan_root` (default:
    `top_file.parent`) and its subdirectories, which matches the common
    "project keeps all RTL under one subtree" layout.
    """
    top_file = Path(top_file).resolve()
    if not top_file.exists():
        raise FileNotFoundError(top_file)

    scan_root = (top_file.parent if scan_root is None else Path(scan_root)).resolve()
    if not top_file.is_relative_to(scan_root):
        raise ValueError(f"top file {top_file} is not under scan root {scan_root}")

    compile_candidates = sorted(
        p.resolve()
        for p in scan_root.rglob("*")
        if p.is_file() and p.suffix.lower() in COMPILE_EXTENSIONS
    )
    if top_file not in compile_candidates:
        raise FileNotFoundError(f"top file {top_file} not found in compile candidate set")

    include_dirs = sorted(
        {
            p.parent.resolve()
            for p in scan_root.rglob("*")
            if p.is_file() and p.suffix.lower() in (COMPILE_EXTENSIONS | HEADER_EXTENSIONS)
        }
    )

    sm = pyslang.SourceManager()
    for inc in include_dirs:
        sm.addUserDirectories(str(inc))

    infos = {src: _scan_source_unit(src, sm) for src in compile_candidates}
    top_info = infos[top_file]

    if top_name is None:
        if len(top_info.instantiable_units) != 1:
            raise ValueError(
                f"could not infer unique top from {top_file}; found "
                f"{top_info.instantiable_units or 'no instantiable units'}"
            )
        top_name = top_info.instantiable_units[0]
    elif top_name not in top_info.instantiable_units:
        raise ValueError(
            f"top {top_name!r} not declared in {top_file}; found {top_info.instantiable_units}"
        )

    units_by_name: dict[str, list[_SourceUnitInfo]] = {}
    packages_by_name: dict[str, list[_SourceUnitInfo]] = {}
    for info in infos.values():
        for unit in info.instantiable_units:
            units_by_name.setdefault(unit, []).append(info)
        for pkg in info.packages:
            packages_by_name.setdefault(pkg, []).append(info)

    def _providers(
        index: dict[str, list[_SourceUnitInfo]],
        name: str,
        *,
        kind: str,
    ) -> list[_SourceUnitInfo]:
        providers = index.get(name, [])
        uniq = list({info.path: info for info in providers}.values())
        if len(uniq) <= 1:
            return uniq
        if kind == "instantiable unit" and name == top_name:
            return [top_info]
        choices = ", ".join(str(info.path.relative_to(scan_root)) for info in uniq)
        raise ValueError(f"ambiguous {kind} {name!r} under {scan_root}: {choices}")

    ordered_sources: list[Path] = []
    seen_paths: set[Path] = set()

    def _visit(info: _SourceUnitInfo) -> None:
        if info.path in seen_paths:
            return
        seen_paths.add(info.path)

        for pkg in info.package_refs:
            for dep in _providers(packages_by_name, pkg, kind="package"):
                _visit(dep)

        for unit in info.instantiations:
            for dep in _providers(units_by_name, unit, kind="instantiable unit"):
                if dep.path != info.path:
                    _visit(dep)

        ordered_sources.append(info.path)

    _visit(top_info)
    return DiscoveredSources(
        top_file=top_file,
        top_name=top_name,
        scan_root=scan_root,
        source_files=ordered_sources,
        include_dirs=include_dirs,
    )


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


def _classify_net(name: str) -> NetClass:
    """Tag a net with a visual class based on conventional naming.

    This is intentionally heuristic — real designs have conventions but no
    formal markers. The viewer uses these tags for muted styling (clocks &
    resets fade into the background so data flow pops).
    """
    ln = name.lower()
    # clocks
    if ln in ("clk", "clock") or ln.endswith("_clk") or ln.endswith("_clock"):
        return "clock"
    # resets (incl. active-low)
    if (
        ln in ("rst", "reset", "rstn", "resetn", "rst_n", "reset_n", "aresetn", "areset_n")
        or ln.endswith("_rst")
        or ln.endswith("_reset")
        or ln.endswith("_rstn")
        or ln.endswith("_resetn")
        or ln.endswith("_rst_n")
        or ln.endswith("_reset_n")
    ):
        return "reset"
    return "data"


_PROC_KIND_MAP: dict[object, LogicRegionKind] = {
    pyslang.ProceduralBlockKind.AlwaysFF: "always_ff",
    pyslang.ProceduralBlockKind.AlwaysComb: "always_comb",
    pyslang.ProceduralBlockKind.AlwaysLatch: "always_latch",
    pyslang.ProceduralBlockKind.Always: "always",
    pyslang.ProceduralBlockKind.Initial: "initial",
    pyslang.ProceduralBlockKind.Final: "final",
}


def _proc_kind(k: object) -> LogicRegionKind:
    return _PROC_KIND_MAP.get(k, "always")


def _lhs_symbol(lhs: object) -> object | None:
    """Best-effort: walk into an assignment LHS and return the named signal
    symbol being written. Handles bit/part-selects by descending into .value."""
    cur = lhs
    seen = 0
    while cur is not None and seen < 8:  # defensive recursion bound
        if isinstance(cur, pyslang.NamedValueExpression):
            return cur.symbol
        # lvalue references (e.g. `x[3:0]`) expose `.value` or `.operand`
        nxt = getattr(cur, "value", None) or getattr(cur, "operand", None)
        if nxt is cur or nxt is None:
            break
        cur = nxt
        seen += 1
    return None


def _endpoint_role(
    d: pyslang.ArgumentDirection, *, on_parent_boundary: bool
) -> EndpointRole:
    """Map a port's SV direction to its role on the net.

    On a child instance:
        input  -> load        (instance consumes the net)
        output -> driver      (instance produces the net)
    On the parent-module boundary the semantics invert: an input port is
    where data *enters* the scope (a driver), and an output port is where it
    *leaves* (a load).
    """
    if d in (pyslang.ArgumentDirection.InOut, pyslang.ArgumentDirection.Ref):
        return "bidir"
    is_input = d == pyslang.ArgumentDirection.In
    if on_parent_boundary:
        return "driver" if is_input else "load"
    return "load" if is_input else "driver"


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
    def _module_ports(self, members: list) -> list[Port]:
        out: list[Port] = []
        for m in members:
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
        self, members: list, parent_id: str, parent_hpath: str
    ) -> list[Instance]:
        out: list[Instance] = []
        for m in members:
            if not isinstance(m, pyslang.InstanceSymbol):
                continue
            inst_id = f"{parent_id}/{m.name}"
            hpath = f"{parent_hpath}.{m.name}"
            child_members = list(m.body)
            has_children = any(isinstance(x, pyslang.InstanceSymbol) for x in child_members)
            out.append(
                Instance(
                    id=inst_id,
                    name=m.name,
                    module=m.definition.name,
                    hierarchical_path=hpath,
                    is_leaf=not has_children,
                    ports=self._module_ports(child_members),
                    parameters=self._instance_parameters(child_members),
                    loc=self._loc(m.location),
                )
            )
        return out

    def _instance_parameters(self, members: list) -> list[Parameter]:
        out: list[Parameter] = []
        for m in members:
            if isinstance(m, pyslang.ParameterSymbol):
                val = getattr(m, "value", None)
                out.append(Parameter(name=m.name, value=str(val) if val is not None else "?"))
        return out

    # ---- logic-region extraction --------------------------------------------
    def _logic_port(self, sym: object, direction: Direction) -> Port:
        t = getattr(sym, "type", None)
        return Port(
            name=getattr(sym, "name", "?"),
            direction=direction,
            type=_type_string(t) if t is not None else "logic",
            width=_type_width(t) if t is not None else None,
        )

    def _collect_proc_block_refs(
        self, body: object, local_ids: set[int]
    ) -> tuple[list[object], list[object]]:
        """Walk a procedural-block body and return (reads, writes) — lists of
        pyslang symbols that live at the current scope. Self-reads (i.e.
        a signal that's both read and written in the same block) are kept
        as writes only, since we display them as a single output port.
        """
        reads: list[object] = []
        writes: list[object] = []

        def _walk(n: object) -> None:
            if isinstance(n, pyslang.AssignmentExpression):
                sym = _lhs_symbol(n.left)
                if sym is not None and id(sym) in local_ids:
                    writes.append(sym)
            elif isinstance(n, pyslang.NamedValueExpression):
                sym = n.symbol
                if id(sym) in local_ids:
                    reads.append(sym)

        body.visit(_walk)

        write_ids = {id(s) for s in writes}
        seen: set[int] = set()
        ded_reads: list[object] = []
        for s in reads:
            if id(s) in write_ids or id(s) in seen:
                continue
            seen.add(id(s))
            ded_reads.append(s)
        seen_w: set[int] = set()
        ded_writes: list[object] = []
        for s in writes:
            if id(s) in seen_w:
                continue
            seen_w.add(id(s))
            ded_writes.append(s)
        return ded_reads, ded_writes

    def _extract_logic_regions(
        self, members: list, parent_id: str, local_ids: set[int]
    ) -> tuple[list[LogicRegion], list[tuple[str, list[object], list[object]]]]:
        """Synthesize one LogicRegion per inline RTL construct at this scope.

        Returns (regions, raw_refs). `raw_refs` is a parallel list of
        (region_id, read_symbols, write_symbols) that `_extract_nets` uses to
        tack LogicRegion endpoints onto the same nets it builds from port
        connections — this is what stitches dangling signals together.
        """
        regions: list[LogicRegion] = []
        raw_refs: list[tuple[str, list[object], list[object]]] = []
        proc_counts: dict[str, int] = {}
        assign_idx = 0

        for m in members:
            if isinstance(m, pyslang.ProceduralBlockSymbol):
                kind = _proc_kind(m.procedureKind)
                ded_reads, ded_writes = self._collect_proc_block_refs(m.body, local_ids)
                if not ded_reads and not ded_writes:
                    continue  # nothing we can attach to any net — skip

                cnt = proc_counts.get(kind, 0)
                proc_counts[kind] = cnt + 1
                region_id = f"{parent_id}/logic/{kind}_{cnt}"
                primary = ", ".join(getattr(s, "name", "?") for s in ded_writes[:3])
                if len(ded_writes) > 3:
                    primary += f", +{len(ded_writes) - 3}"
                label = f"{kind} {primary}" if primary else kind

                ports: list[Port] = []
                ports.extend(self._logic_port(s, "input") for s in ded_reads)
                ports.extend(self._logic_port(s, "output") for s in ded_writes)

                regions.append(
                    LogicRegion(
                        id=region_id,
                        kind=kind,
                        label=label,
                        ports=ports,
                        loc=self._loc(m.location),
                    )
                )
                raw_refs.append((region_id, ded_reads, ded_writes))

            elif isinstance(m, pyslang.ContinuousAssignSymbol):
                assign = m.assignment
                if not isinstance(assign, pyslang.AssignmentExpression):
                    continue
                write_sym = _lhs_symbol(assign.left)
                if write_sym is None or id(write_sym) not in local_ids:
                    continue

                rhs_reads: list[object] = []

                def _walk(n: object, _acc: list = rhs_reads) -> None:
                    if isinstance(n, pyslang.NamedValueExpression):
                        sym = n.symbol
                        if id(sym) in local_ids:
                            _acc.append(sym)

                assign.right.visit(_walk)

                seen: set[int] = set()
                ded_reads: list[object] = []
                for s in rhs_reads:
                    if id(s) == id(write_sym) or id(s) in seen:
                        continue
                    seen.add(id(s))
                    ded_reads.append(s)

                region_id = f"{parent_id}/logic/assign_{assign_idx}"
                assign_idx += 1
                label = f"assign {getattr(write_sym, 'name', '?')}"
                ports = [self._logic_port(s, "input") for s in ded_reads]
                ports.append(self._logic_port(write_sym, "output"))

                regions.append(
                    LogicRegion(
                        id=region_id,
                        kind="assign",
                        label=label,
                        ports=ports,
                        loc=self._loc(m.location),
                    )
                )
                raw_refs.append((region_id, ded_reads, [write_sym]))

        paired = sorted(zip(regions, raw_refs, strict=True), key=lambda x: x[0].id)
        regions = [p[0] for p in paired]
        raw_refs = [p[1] for p in paired]
        return regions, raw_refs

    # ---- net extraction ------------------------------------------------------
    def _extract_nets(
        self,
        members: list,
        parent_id: str,
        *,
        logic_region_refs: list[tuple[str, list[object], list[object]]] | None = None,
    ) -> list[Net]:
        """Infer the set of nets local to this scope by walking:

          * the parent module's own ports (-> boundary endpoints)
          * each child instance's portConnections, collecting every
            NamedValue reference as an endpoint on that signal's net.

        The grouping key is the identity of the backing slang Symbol
        (NetSymbol / VariableSymbol / etc.) — since visit() gives us the
        same Python object for the same signal, id() is a safe dict key for
        this compilation.
        """
        # Build the set of symbol-ids that *live* at this scope. Only
        # references to these qualify as "local nets" — hierarchical
        # references to symbols inside a child instance are skipped (for
        # now; a future pass will render those as cross-scope probes).
        #
        # NOTE: pyslang's Scope wrappers have `id()` that is only stable
        # while the wrapper is alive. We therefore rely on `members` being
        # already materialized as a list (strong refs held) so wrappers
        # don't get collected between loops.
        local_ids: set[int] = set()
        for m in members:
            if isinstance(m, (pyslang.NetSymbol, pyslang.VariableSymbol)):
                local_ids.add(id(m))
            elif isinstance(m, pyslang.PortSymbol):
                inner = getattr(m, "internalSymbol", None)
                if inner is not None:
                    local_ids.add(id(inner))

        nets: dict[int, Net] = {}

        def get_net(sym: object) -> Net:
            key = id(sym)
            net = nets.get(key)
            if net is not None:
                return net
            name = getattr(sym, "name", None) or "<anon>"
            t = getattr(sym, "type", None)
            net = Net(
                id=f"{parent_id}#{name}",
                name=name,
                width=_type_width(t) if t is not None else None,
                type=_type_string(t) if t is not None else None,
                classification=_classify_net(name),
                endpoints=[],
            )
            nets[key] = net
            return net

        # Parent boundary: each port of the parent module is a boundary
        # endpoint on its backing internal net.
        for m in members:
            if isinstance(m, pyslang.PortSymbol):
                inner = getattr(m, "internalSymbol", None)
                if inner is None:
                    continue
                net = get_net(inner)
                net.endpoints.append(
                    NetEndpoint(
                        instance_id=None,
                        boundary=True,
                        port=m.name,
                        direction=_endpoint_role(m.direction, on_parent_boundary=True),
                    )
                )

        # Child instances: walk every port-connection expression and record
        # each referenced signal as an endpoint on its net.
        for m in members:
            if not isinstance(m, pyslang.InstanceSymbol):
                continue
            child_id = f"{parent_id}/{m.name}"
            for pc in m.portConnections:
                expr = pc.expression
                if expr is None:
                    continue
                # visit() recursively walks the expression tree; we harvest
                # every NamedValueExpression we encounter so even compound
                # expressions like "a && !b" or slices like "c[7:0]" produce
                # endpoints on both `a` and `b`.
                refs: list[object] = []

                def _collect(node: object, _refs: list = refs) -> None:
                    if isinstance(node, pyslang.NamedValueExpression):
                        sym = node.symbol
                        if id(sym) not in local_ids:
                            return  # cross-hierarchy or package-scope ref
                        _refs.append(sym)

                expr.visit(_collect)

                role = _endpoint_role(pc.port.direction, on_parent_boundary=False)
                for sym in refs:
                    net = get_net(sym)
                    net.endpoints.append(
                        NetEndpoint(
                            instance_id=child_id,
                            boundary=False,
                            port=pc.port.name,
                            direction=role,
                        )
                    )

        # Logic-region endpoints: each write becomes a driver, each read a
        # load, on the signal's net. These are what turn dangling signals
        # into visible edges between inline-RTL nodes and instance blocks.
        for region_id, reads, writes in logic_region_refs or []:
            for sym in writes:
                net = get_net(sym)
                net.endpoints.append(
                    NetEndpoint(
                        logic_region_id=region_id,
                        boundary=False,
                        port=getattr(sym, "name", "?"),
                        direction="driver",
                    )
                )
            for sym in reads:
                net = get_net(sym)
                net.endpoints.append(
                    NetEndpoint(
                        logic_region_id=region_id,
                        boundary=False,
                        port=getattr(sym, "name", "?"),
                        direction="load",
                    )
                )

        # Deterministic order: by net id. Drop nets with zero endpoints just
        # to be safe (shouldn't happen, but defensive).
        out = [n for n in nets.values() if n.endpoints]
        out.sort(key=lambda n: n.id)
        # Deduplicate endpoint lists deterministically, too.
        for n in out:
            seen: set[tuple] = set()
            uniq: list[NetEndpoint] = []
            for e in n.endpoints:
                k = (e.instance_id, e.logic_region_id, e.boundary, e.port, e.direction)
                if k in seen:
                    continue
                seen.add(k)
                uniq.append(e)
            uniq.sort(
                key=lambda e: (
                    0 if e.boundary else (1 if e.instance_id else 2),
                    e.instance_id or e.logic_region_id or "",
                    e.port,
                )
            )
            n.endpoints = uniq
        return out

    # ---- module assembly (memoized by instance-id) ---------------------------
    def module_for(self, inst: pyslang.InstanceSymbol, inst_id: str, hpath: str) -> Module:
        if inst_id in self._module_cache:
            return self._module_cache[inst_id]
        # Materialize body ONCE — each Python wrapper yielded by iteration
        # is ephemeral and `id()` stability requires strong refs.
        members = list(inst.body)

        # Compute local_ids once; shared between logic-region and net extraction.
        local_ids: set[int] = set()
        for m in members:
            if isinstance(m, (pyslang.NetSymbol, pyslang.VariableSymbol)):
                local_ids.add(id(m))
            elif isinstance(m, pyslang.PortSymbol):
                inner = getattr(m, "internalSymbol", None)
                if inner is not None:
                    local_ids.add(id(inner))

        logic_regions, lr_refs = self._extract_logic_regions(
            members, parent_id=inst_id, local_ids=local_ids
        )
        nets = self._extract_nets(
            members, parent_id=inst_id, logic_region_refs=lr_refs
        )
        mod = Module(
            name=inst.definition.name,
            ports=self._module_ports(members),
            instances=self._child_instances(members, parent_id=inst_id, parent_hpath=hpath),
            logic_regions=logic_regions,
            nets=nets,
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
    include_dirs: Iterable[Path] | None = None,
) -> ElaboratedProject:
    """Parse + elaborate `sources` with `top` as the top module."""
    sources = [Path(p).resolve() for p in sources]
    include_dirs = sorted(
        {
            Path(p).resolve()
            for p in (
                include_dirs
                if include_dirs is not None
                else {src.parent for src in sources}
            )
        }
    )
    project_root = (
        Path.cwd().resolve() if project_root is None else Path(project_root).resolve()
    )
    project_name = project_name or top

    opts = pyslang.CompilationOptions()
    opts.topModules = {top}
    # Real-world RTL frequently forward-references internal signals before
    # their declaration later in the module body; allow that style so
    # autodiscovery can elaborate existing codebases without a hand-edited
    # compatibility manifest.
    opts.flags |= pyslang.CompilationFlags.AllowUseBeforeDeclare
    comp = pyslang.Compilation(pyslang.Bag([opts]))
    sm = pyslang.SourceManager()
    for inc in include_dirs:
        sm.addUserDirectories(str(inc))
    for src in sources:
        comp.addSyntaxTree(pyslang.SyntaxTree.fromFile(str(src), sm))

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
