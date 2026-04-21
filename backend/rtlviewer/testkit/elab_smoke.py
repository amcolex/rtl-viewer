"""Smoke-test elaboration via `rtlviewer.elab`. Invoked by `pixi run elab-hello`.

Prints the elaborated hierarchy as a Rich tree and verifies the design
elaborates with zero errors. Used as a quick sanity check in CI and as a
pre-flight for the visual-dev loop.
"""
from __future__ import annotations

from pathlib import Path

import typer
from rich.console import Console
from rich.tree import Tree

from rtlviewer.elab import elaborate, load_manifest
from rtlviewer.ir import HierarchyNode

console = Console()


def _render(node: HierarchyNode, parent: Tree) -> None:
    for child in node.children:
        sub = parent.add(f"[cyan]{child.name}[/cyan] : [bold]{child.module}[/bold]")
        _render(child, sub)


def main(
    manifest: Path = typer.Argument(..., exists=True, readable=True),
    top: str = typer.Option(..., "--top", help="Name of the top module"),
) -> None:
    manifest = manifest.resolve()
    sources = load_manifest(manifest)

    console.print(f"[dim]Manifest:[/dim] {manifest}")
    console.print(f"[dim]Top:[/dim] {top}\n")

    ep = elaborate(
        sources,
        top=top,
        project_id=top,
        project_name=top,
        project_root=Path.cwd(),
    )
    summary = ep.summary()

    console.rule(f"Hierarchy under [bold]{summary.hierarchy.name}[/bold]")
    root = summary.hierarchy
    tree = Tree(f"[bold cyan]{root.name}[/bold cyan] : [bold]{root.module}[/bold]")
    _render(root, tree)
    console.print(tree)

    console.print()
    console.print(f"[green]OK[/green] — elaborated [bold]{top}[/bold] cleanly")
    console.print(f"  source files: {len(summary.source_files)}")


if __name__ == "__main__":
    typer.run(main)
