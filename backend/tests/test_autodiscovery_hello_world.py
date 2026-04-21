"""Autodiscovery tests against the hello_world fixture.

These pin the new "start from a top file and walk the dependency graph"
path without relying on repo-external RTL. The fixture already has a
hand-written `.f`; autodiscovery should recover the same compile set
modulo independent-leaf ordering.
"""
from __future__ import annotations

from pathlib import Path

from rtlviewer.elab import discover_sources, elaborate, load_manifest

REPO_ROOT = Path(__file__).resolve().parents[2]
TOP_FILE = REPO_ROOT / "examples" / "hello_world" / "rtl" / "hello_top.sv"
MANIFEST = REPO_ROOT / "examples" / "hello_world" / "hello_top.f"


def test_discover_sources_finds_expected_compile_set():
    discovered = discover_sources(TOP_FILE)
    expected = set(load_manifest(MANIFEST))

    assert discovered.top_name == "hello_top"
    assert discovered.scan_root == TOP_FILE.parent
    assert set(discovered.source_files) == expected
    assert discovered.source_files[0].name == "hello_pkg.sv"
    assert discovered.source_files[-1] == TOP_FILE


def test_discovered_sources_elaborate_cleanly():
    discovered = discover_sources(TOP_FILE)
    ep = elaborate(
        discovered.source_files,
        top=discovered.top_name,
        project_id="hello-auto",
        project_root=REPO_ROOT,
        include_dirs=discovered.include_dirs,
    )

    summary = ep.summary()
    assert summary.top == "hello_top"
    assert summary.hierarchy.name == "hello_top"
    assert [child.name for child in summary.hierarchy.children] == [
        "u_fifo_a",
        "u_fifo_b",
        "u_arb",
        "u_proc",
    ]
