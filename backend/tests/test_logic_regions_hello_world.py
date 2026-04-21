"""M2 logic-region tests against the hello_world fixture.

Pins the structural invariants we care about for inline RTL extraction:
  * `always_ff`, `always_comb`, and `assign` blocks each produce a
    LogicRegion at the scope they live in
  * Each region's reads/writes map back to scope-local signals and
    produce load/driver endpoints on the correct nets
  * LogicRegion endpoints bridge signals that would otherwise be dangling
    (e.g. `in_a_ready` had only a boundary load at M1; now it has a
    driver from the `assign in_a_ready` region)
"""
from __future__ import annotations

from pathlib import Path

import pytest

from rtlviewer.elab import elaborate, load_manifest
from rtlviewer.ir import LogicRegion, Net, NetEndpoint

REPO_ROOT = Path(__file__).resolve().parents[2]
MANIFEST = REPO_ROOT / "examples" / "hello_world" / "hello_top.f"


@pytest.fixture(scope="module")
def ep():
    sources = load_manifest(MANIFEST)
    return elaborate(
        sources,
        "hello_top",
        project_id="hello",
        project_root=REPO_ROOT,
    )


def _net(nets: list[Net], name: str) -> Net:
    for n in nets:
        if n.name == name:
            return n
    raise AssertionError(f"no net named {name!r}; have {[n.name for n in nets]}")


def _region(regions: list[LogicRegion], label: str) -> LogicRegion:
    for r in regions:
        if r.label == label:
            return r
    raise AssertionError(
        f"no region with label {label!r}; have {[r.label for r in regions]}"
    )


def _ep_holders(endpoints: list[NetEndpoint]) -> set[tuple[str, str]]:
    """(holder, direction) — ignores port name for higher-level assertions."""
    out: set[tuple[str, str]] = set()
    for e in endpoints:
        if e.boundary:
            holder = "<boundary>"
        elif e.logic_region_id:
            holder = "logic/" + e.logic_region_id.split("/logic/", 1)[-1]
        else:
            holder = (e.instance_id or "").split("/")[-1]
        out.add((holder, e.direction))
    return out


def test_top_scope_has_expected_logic_regions(ep):
    scope = ep.scope_at(["hello_top"])
    regions = scope.module.logic_regions
    assert len(regions) == 11, (
        f"expected 11 inline-RTL regions in hello_top (4 always_* + 7 assign), "
        f"got {len(regions)}: {[r.kind + ' ' + r.label for r in regions]}"
    )
    kinds = sorted([r.kind for r in regions])
    assert kinds == sorted(
        ["always_comb"] * 2
        + ["always_ff"] * 2
        + ["assign"] * 7
    )


def test_logic_region_ids_are_scope_qualified_and_unique(ep):
    for path in (["hello_top"], ["hello_top", "u_proc"]):
        scope = ep.scope_at(path)
        ids = [r.id for r in scope.module.logic_regions]
        assert len(ids) == len(set(ids)), f"duplicate region ids at {path}"
        prefix = "/".join(path)
        for rid in ids:
            assert rid.startswith(f"{prefix}/logic/"), (
                f"region id {rid!r} not scope-qualified under {prefix}"
            )


def test_always_ff_gate_state_region_has_expected_shape(ep):
    scope = ep.scope_at(["hello_top"])
    r = _region(scope.module.logic_regions, "always_ff gate_state")
    reads = {p.name for p in r.ports if p.direction == "input"}
    writes = {p.name for p in r.ports if p.direction == "output"}
    assert writes == {"gate_state"}
    # `clk` / `rst` always appear on a sequential; `enable` is the only other
    # RHS-level reference from the FSM body.
    assert reads == {"clk", "rst", "enable"}


def test_assign_in_a_ready_has_expected_reads_and_write(ep):
    scope = ep.scope_at(["hello_top"])
    r = _region(scope.module.logic_regions, "assign in_a_ready")
    reads = {p.name for p in r.ports if p.direction == "input"}
    writes = {p.name for p in r.ports if p.direction == "output"}
    assert writes == {"in_a_ready"}
    # assign in_a_ready = (gate_state == GATE_RUN) && !fifo_a_full;
    # `GATE_RUN` is a package enum constant (not local) so it's filtered out.
    assert reads == {"gate_state", "fifo_a_full"}


def test_in_a_ready_now_has_both_a_driver_and_a_load(ep):
    """Before M2, `in_a_ready` only had a boundary load (output port of the
    top module) — it was a dangling signal on the canvas. With LogicRegions,
    the `assign in_a_ready` region should drive it.
    """
    scope = ep.scope_at(["hello_top"])
    n = _net(scope.module.nets, "in_a_ready")
    holders = _ep_holders(n.endpoints)
    assert ("<boundary>", "load") in holders, (
        "in_a_ready should still terminate at the module output port"
    )
    driver = [h for h in holders if h[1] == "driver"]
    assert driver, (
        f"in_a_ready has no driver — M2 regression: {n.endpoints}"
    )
    assert any(h[0].startswith("logic/assign_") for h in driver), (
        f"in_a_ready driver should come from a logic region, got {driver}"
    )


def test_gate_state_is_purely_virtual_between_logic_regions(ep):
    """`gate_state` is a pure local signal — no instance port touches it.
    Both its driver (always_ff) and all its loads (always_comb + two assigns)
    must come from LogicRegions.
    """
    scope = ep.scope_at(["hello_top"])
    n = _net(scope.module.nets, "gate_state")
    for e in n.endpoints:
        assert e.logic_region_id is not None and not e.boundary, (
            f"gate_state endpoint leaked outside logic regions: {e}"
        )
    holders = _ep_holders(n.endpoints)
    drivers = [h for h in holders if h[1] == "driver"]
    loads = [h for h in holders if h[1] == "load"]
    assert len(drivers) == 1, f"gate_state should have a single driver: {holders}"
    assert drivers[0][0].startswith("logic/always_ff_")
    assert len(loads) >= 2, f"gate_state should be loaded by 2+ regions: {holders}"


def test_clk_loads_include_both_instances_and_logic_regions(ep):
    """clk must fan out to every sequential — instances AND the inline
    always_ff blocks at this scope.
    """
    scope = ep.scope_at(["hello_top"])
    n = _net(scope.module.nets, "clk")
    holders = _ep_holders(n.endpoints)
    # Boundary drives.
    assert ("<boundary>", "driver") in holders
    # Every child consumes.
    for inst in ("u_fifo_a", "u_fifo_b", "u_arb", "u_proc"):
        assert (inst, "load") in holders, f"clk missing on {inst}"
    # The top-level always_ff blocks must also appear as loads.
    ff_loads = [h for h in holders if h[0].startswith("logic/always_ff_")]
    assert len(ff_loads) == 2, f"expected 2 always_ff clk loads, got {ff_loads}"


def test_processor_scope_logic_regions(ep):
    scope = ep.scope_at(["hello_top", "u_proc"])
    regions = scope.module.logic_regions
    # 3 always_ff (FSM state, tag pipe, output register) + 1 assign (in_ready)
    assert len(regions) == 4
    kinds = sorted([r.kind for r in regions])
    assert kinds == sorted(["always_ff", "always_ff", "always_ff", "assign"])


def test_logic_region_ports_are_deduplicated(ep):
    """Each read/write should appear at most once on a region's port list,
    even when the source code references the same signal many times.
    """
    for path in (["hello_top"], ["hello_top", "u_proc"]):
        scope = ep.scope_at(path)
        for r in scope.module.logic_regions:
            names_in = [p.name for p in r.ports if p.direction == "input"]
            names_out = [p.name for p in r.ports if p.direction == "output"]
            assert len(names_in) == len(set(names_in)), (
                f"{r.id}: duplicate read ports {names_in}"
            )
            assert len(names_out) == len(set(names_out)), (
                f"{r.id}: duplicate write ports {names_out}"
            )
            # And no signal should be BOTH a read and a write on the same
            # region — self-reads collapse into writes only.
            overlap = set(names_in) & set(names_out)
            assert not overlap, f"{r.id}: read/write overlap {overlap}"
