"""M1 net-inference tests against the hello_world fixture.

These aren't snapshot tests (those live under tests/visual/ for IR JSON);
they pin the structural invariants we care about:

  * expected net classifications for clk / rst
  * the driver/load graph between known blocks
  * boundary endpoints map back to the module's own ports

If the fixture evolves, these numbers will tick — that's expected. The
goal is to catch *regressions* where the inference silently drops
endpoints or mis-classifies signals.
"""
from __future__ import annotations

from pathlib import Path

import pytest

from rtlviewer.elab import elaborate, load_manifest
from rtlviewer.ir import Net, NetEndpoint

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


def _ep_keys(endpoints: list[NetEndpoint]) -> set[tuple[str, str, str]]:
    """Reduce endpoints to a comparable form.

    (holder, port, direction) where holder is either the last segment of the
    instance id ('u_fifo_a'), a logic-region id ('logic/assign_0'), or
    '<boundary>'.
    """
    out: set[tuple[str, str, str]] = set()
    for e in endpoints:
        if e.boundary:
            holder = "<boundary>"
        elif e.logic_region_id:
            # region id is <scope>/logic/<kind>_<n>; keep only the tail.
            holder = "logic/" + e.logic_region_id.split("/logic/", 1)[-1]
        else:
            holder = (e.instance_id or "").split("/")[-1]
        out.add((holder, e.port, e.direction))
    return out


def test_top_scope_has_expected_net_count(ep):
    scope = ep.scope_at(["hello_top"])
    # If this number drifts, it's usually because inference got stricter /
    # looser about what counts as a "local net". Investigate before
    # updating. M2 added LogicRegion endpoints, surfacing a handful of
    # previously-dangling nets (e.g. any_fifo_full, gate_state).
    assert len(scope.module.nets) == 38


def test_clk_is_classified_and_fans_out_to_every_sequential_block(ep):
    scope = ep.scope_at(["hello_top"])
    clk = _net(scope.module.nets, "clk")
    assert clk.classification == "clock"
    assert clk.width == 1

    keys = _ep_keys(clk.endpoints)
    # Boundary drives clk in, and every sequential child consumes it.
    assert ("<boundary>", "clk", "driver") in keys
    for child in ("u_fifo_a", "u_fifo_b", "u_arb", "u_proc"):
        assert (child, "clk", "load") in keys, f"clk missing on {child}"


def test_rst_is_classified_reset(ep):
    scope = ep.scope_at(["hello_top"])
    rst = _net(scope.module.nets, "rst")
    assert rst.classification == "reset"


def test_arb_dout_connects_arbiter_to_processor(ep):
    """The arbiter's dat_out drives the processor's in_sample at top scope."""
    scope = ep.scope_at(["hello_top"])
    n = _net(scope.module.nets, "arb_dout")
    keys = _ep_keys(n.endpoints)
    assert ("u_arb", "dat_out", "driver") in keys
    assert ("u_proc", "in_sample", "load") in keys


def test_fifo_a_dout_feeds_arbiter_dat_a(ep):
    scope = ep.scope_at(["hello_top"])
    n = _net(scope.module.nets, "fifo_a_dout")
    keys = _ep_keys(n.endpoints)
    assert ("u_fifo_a", "dout", "driver") in keys
    assert ("u_arb", "dat_a", "load") in keys


def test_in_a_drives_fifo_a_din(ep):
    """Boundary input wired straight through to a child's input port."""
    scope = ep.scope_at(["hello_top"])
    n = _net(scope.module.nets, "in_a")
    keys = _ep_keys(n.endpoints)
    assert ("<boundary>", "in_a", "driver") in keys
    assert ("u_fifo_a", "din", "load") in keys


def test_processor_scope_has_nets(ep):
    scope = ep.scope_at(["hello_top", "u_proc"])
    names = {n.name for n in scope.module.nets}
    assert {"clk", "rst", "in_sample", "mul_product", "acc_sum"} <= names


def test_processor_in_sample_fans_out_to_mul_a_and_mul_b(ep):
    """pyslang should see `u_mul.a(in_sample)` and `u_mul.b(in_sample)` on
    the same multiplier instance — a single net with two load endpoints.
    """
    scope = ep.scope_at(["hello_top", "u_proc"])
    n = _net(scope.module.nets, "in_sample")
    keys = _ep_keys(n.endpoints)
    assert ("<boundary>", "in_sample", "driver") in keys
    assert ("u_mul", "a", "load") in keys
    assert ("u_mul", "b", "load") in keys


def test_net_endpoints_are_deduplicated(ep):
    """An endpoint identity (instance+port+dir) must not appear twice on
    the same net.
    """
    for path in (["hello_top"], ["hello_top", "u_proc"]):
        scope = ep.scope_at(path)
        for net in scope.module.nets:
            keys = _ep_keys(net.endpoints)
            assert len(keys) == len(net.endpoints), (
                f"duplicate endpoints on {net.name} at {'.'.join(path)}: "
                f"{net.endpoints}"
            )


def test_every_net_has_at_least_one_endpoint(ep):
    for path in (["hello_top"], ["hello_top", "u_proc"]):
        scope = ep.scope_at(path)
        for net in scope.module.nets:
            assert net.endpoints, f"empty net {net.name} at {'.'.join(path)}"


def test_net_ids_are_scope_qualified_and_unique(ep):
    for path in (["hello_top"], ["hello_top", "u_proc"]):
        scope = ep.scope_at(path)
        ids = [n.id for n in scope.module.nets]
        assert len(ids) == len(set(ids)), "duplicate net ids in scope"
        for n in scope.module.nets:
            assert n.id.startswith("/".join(path)), (
                f"net id {n.id!r} doesn't start with scope prefix"
            )
