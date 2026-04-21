"""Smoke-test: can pyslang elaborate a design?

Invoked by `pixi run elab-hello` during M0 to verify the hello_world fixture
parses + elaborates cleanly. This script will be superseded by the full
elaboration driver in `rtlviewer.elab` once M1 lands.

Usage:
    python -m rtlviewer.testkit.elab_smoke <manifest.f> [--top <top>]

The manifest is a Verilog .f-style filelist (one path per line, '#' comments,
paths resolved relative to the manifest's directory).
"""
from __future__ import annotations

import sys
from pathlib import Path

import pyslang
import typer
from rich.console import Console
from rich.tree import Tree

console = Console()
err = Console(stderr=True)


def _read_filelist(manifest: Path) -> list[Path]:
    base = manifest.parent
    out: list[Path] = []
    for raw in manifest.read_text().splitlines():
        s = raw.split("#", 1)[0].strip()
        if not s:
            continue
        p = (base / s).resolve()
        if not p.exists():
            raise FileNotFoundError(f"{manifest}: source not found: {p}")
        out.append(p)
    return out


def _walk(inst: pyslang.InstanceSymbol, tree: Tree, seen: set[int]) -> None:
    """Recursively render the hierarchy under `inst` into a rich Tree."""
    body = inst.body
    # `InstanceBodySymbol` → iterate over child instances only
    for member in body:
        if isinstance(member, pyslang.InstanceSymbol):
            sub_label = f"[cyan]{member.name}[/cyan] : [bold]{member.definition.name}[/bold]"
            sub_tree = tree.add(sub_label)
            if id(member.body) not in seen:
                seen.add(id(member.body))
                _walk(member, sub_tree, seen)


def main(
    manifest: Path = typer.Argument(..., exists=True, readable=True),
    top: str = typer.Option(..., "--top", help="Name of the top module"),
) -> None:
    sources = _read_filelist(manifest)
    console.print(f"[dim]Manifest:[/dim] {manifest}")
    console.print(f"[dim]Sources ({len(sources)}):[/dim]")
    for s in sources:
        console.print(f"  • {s.relative_to(Path.cwd()) if s.is_relative_to(Path.cwd()) else s}")
    console.print(f"[dim]Top:[/dim] {top}\n")

    comp_opts = pyslang.CompilationOptions()
    comp_opts.topModules = {top}
    options = pyslang.Bag([comp_opts])

    comp = pyslang.Compilation(options)
    for src in sources:
        tree = pyslang.SyntaxTree.fromFile(str(src))
        comp.addSyntaxTree(tree)

    # Force elaboration by querying the root.
    root = comp.getRoot()

    # Report diagnostics via the engine with a sink so we can classify them.
    engine = pyslang.DiagnosticEngine(comp.sourceManager)
    client = pyslang.TextDiagnosticClient()
    engine.addClient(client)
    for diag in comp.getAllDiagnostics():
        engine.issue(diag)

    report = client.getString()
    if report.strip():
        console.print("[yellow]Diagnostics:[/yellow]")
        console.print(report)

    # Find & print the hierarchy
    top_insts = [i for i in root.topInstances if i.name == top]
    if not top_insts:
        err.print(f"[red]Top module '{top}' not found among top instances[/red]")
        names = ", ".join(i.name for i in root.topInstances)
        err.print(f"[red]  available: {names}[/red]")
        sys.exit(2)

    inst = top_insts[0]
    console.rule(f"Hierarchy under [bold]{inst.name}[/bold]")
    tree = Tree(f"[bold cyan]{inst.name}[/bold cyan] : [bold]{inst.definition.name}[/bold]")
    _walk(inst, tree, seen={id(inst.body)})
    console.print(tree)

    # Summary stats
    all_defs = {d.name for d in comp.getDefinitions()}
    console.print()
    console.print(f"[green]OK[/green] — elaborated [bold]{top}[/bold] cleanly")
    console.print(f"  definitions parsed: {len(all_defs)}")
    console.print(f"  top instances:      {len(list(root.topInstances))}")


if __name__ == "__main__":
    typer.run(main)
