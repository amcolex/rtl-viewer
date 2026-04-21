"""`rtlviewer` CLI entrypoint.

Only the `doctor` subcommand is implemented in M0. Other subcommands will land
as their underlying machinery appears (M1 = elaborate/serve, M2+ = hierarchy,
etc.). See docs/design.md §15 for the roadmap.
"""
from __future__ import annotations

import shutil
import subprocess
from importlib.metadata import PackageNotFoundError
from importlib.metadata import version as _pkg_version

import typer
from rich.console import Console
from rich.table import Table

from rtlviewer import __version__

app = typer.Typer(
    name="rtlviewer",
    help="Open-source, vendor-agnostic SystemVerilog/RTL viewer.",
    no_args_is_help=True,
    add_completion=False,
)
console = Console()


def _tool_version(binary: str, args: list[str]) -> str:
    """Run `binary args` and return the first non-empty line, or '-'."""
    path = shutil.which(binary)
    if path is None:
        return "[red]not found[/red]"
    try:
        out = subprocess.run(
            [path, *args],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return f"[red]error: {exc}[/red]"
    blob = (out.stdout or "") + (out.stderr or "")
    for line in blob.splitlines():
        s = line.strip()
        if s:
            return s
    return "[yellow](no output)[/yellow]"


def _pypkg_version(pkg: str) -> str:
    try:
        return _pkg_version(pkg)
    except PackageNotFoundError:
        return "[red]not installed[/red]"


@app.command()
def version() -> None:
    """Print the rtlviewer version."""
    console.print(__version__)


@app.command()
def doctor() -> None:
    """Print detected versions of every tool RTL Viewer depends on.

    This is the first thing a user or CI should run to verify their
    environment. All listed tools are expected to be on PATH when the
    viewer is run via `pixi run`, since `pixi install` provisions them.
    """
    console.print(f"[bold]rtlviewer[/bold] {__version__}\n")

    tools = Table(title="Native tools (conda-forge via pixi)", show_lines=False)
    tools.add_column("Tool")
    tools.add_column("Status")
    tools.add_row("yosys", _tool_version("yosys", ["-V"]))
    tools.add_row("verilator", _tool_version("verilator", ["--version"]))
    tools.add_row("node", _tool_version("node", ["--version"]))
    tools.add_row("pnpm", _tool_version("pnpm", ["--version"]))
    console.print(tools)

    pypkgs = Table(title="Python packages", show_lines=False)
    pypkgs.add_column("Package")
    pypkgs.add_column("Version")
    for name in ("pyslang", "fastapi", "uvicorn", "pydantic", "typer", "rich"):
        pypkgs.add_row(name, _pypkg_version(name))
    console.print(pypkgs)


if __name__ == "__main__":
    app()
