"""`rtlviewer` CLI entrypoint.

Only the `doctor` subcommand is implemented in M0. Other subcommands will land
as their underlying machinery appears (M1 = elaborate/serve, M2+ = hierarchy,
etc.). See docs/design.md §15 for the roadmap.
"""
from __future__ import annotations

import os
import shutil
import subprocess
from importlib.metadata import PackageNotFoundError
from importlib.metadata import version as _pkg_version
from pathlib import Path

import typer
from rich.console import Console
from rich.table import Table

from rtlviewer import __version__
from rtlviewer.elab import discover_sources, elaborate, load_manifest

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


@app.command()
def serve(
    manifest: Path | None = typer.Option(
        None,
        "--manifest",
        "-f",
        exists=True,
        readable=True,
        help="Verilog filelist (.f) to load",
    ),
    top_file: Path | None = typer.Option(
        None,
        "--top-file",
        exists=True,
        readable=True,
        help="Top SV file; recursively auto-discovers sources under its directory tree",
    ),
    top: str | None = typer.Option(None, "--top", help="Name of the top module"),
    scan_root: Path | None = typer.Option(
        None,
        "--scan-root",
        help="Directory to recursively search when using --top-file (defaults to top-file parent)",
    ),
    host: str = typer.Option("127.0.0.1", "--host"),
    port: int = typer.Option(8765, "--port"),
    project_root: Path | None = typer.Option(
        None, "--root", help="Project root (defaults to scan-root parent or manifest parent's parent)"
    ),
    reload: bool = typer.Option(False, "--reload", help="Enable uvicorn auto-reload"),
) -> None:
    """Elaborate a design and serve its IR over HTTP."""
    import uvicorn

    if (manifest is None) == (top_file is None):
        raise typer.BadParameter("provide exactly one of --manifest or --top-file")

    for key in ("RTLVIEWER_MANIFEST", "RTLVIEWER_TOP_FILE", "RTLVIEWER_SCAN_ROOT"):
        os.environ.pop(key, None)

    if manifest is not None:
        manifest = manifest.resolve()
        if top is None:
            raise typer.BadParameter("--top is required with --manifest")
        root = (project_root or manifest.parent.parent).resolve()
        os.environ["RTLVIEWER_MANIFEST"] = str(manifest)
        os.environ["RTLVIEWER_TOP"] = top
        console.print(
            f"[bold]rtlviewer[/bold] serving [cyan]{top}[/cyan] from [cyan]{manifest}[/cyan]"
        )
    else:
        assert top_file is not None
        top_file = top_file.resolve()
        discovered = discover_sources(top_file, top_name=top, scan_root=scan_root)
        top = discovered.top_name
        root = (project_root or discovered.scan_root.parent).resolve()
        os.environ["RTLVIEWER_TOP_FILE"] = str(top_file)
        os.environ["RTLVIEWER_SCAN_ROOT"] = str(discovered.scan_root)
        os.environ["RTLVIEWER_TOP"] = top
        console.print(
            f"[bold]rtlviewer[/bold] serving [cyan]{top}[/cyan] from top file [cyan]{top_file}[/cyan]"
        )
        console.print(f"  discovered sources: {len(discovered.source_files)}")

    # Pass via env so `--reload` (which forks) picks up the same project.
    os.environ["RTLVIEWER_ROOT"] = str(root)

    console.print(f"  root: {root}")
    console.print(f"  http://{host}:{port}/api/docs")

    uvicorn.run(
        "rtlviewer.server.app:app",
        host=host,
        port=port,
        reload=reload,
        log_level="info",
    )


@app.command()
def export(
    out: Path = typer.Option(
        ...,
        "--out",
        "-o",
        help="Output HTML file (single, self-contained)",
    ),
    manifest: Path | None = typer.Option(
        None,
        "--manifest",
        "-f",
        exists=True,
        readable=True,
        help="Verilog filelist (.f) to load",
    ),
    top_file: Path | None = typer.Option(
        None,
        "--top-file",
        exists=True,
        readable=True,
        help="Top SV file; recursively auto-discovers sources under its directory tree",
    ),
    top: str | None = typer.Option(None, "--top", help="Name of the top module"),
    scan_root: Path | None = typer.Option(
        None,
        "--scan-root",
        help="Directory to recursively search when using --top-file (defaults to top-file parent)",
    ),
    project_root: Path | None = typer.Option(
        None, "--root", help="Project root (defaults to scan-root parent or manifest parent's parent)"
    ),
    include_sources: bool = typer.Option(
        True,
        "--sources/--no-sources",
        help="Inline source files in the bundle (lets future source-viewer panels work offline)",
    ),
    frontend_dist: Path | None = typer.Option(
        None,
        "--frontend-dist",
        help="Path to the built frontend (defaults to ./frontend/dist relative to repo root)",
    ),
) -> None:
    """Bundle an elaborated design + the viewer frontend into one self-contained HTML file."""
    from rtlviewer.static_export import write_html

    if (manifest is None) == (top_file is None):
        raise typer.BadParameter("provide exactly one of --manifest or --top-file")

    if manifest is not None:
        manifest = manifest.resolve()
        if top is None:
            raise typer.BadParameter("--top is required with --manifest")
        root = (project_root or manifest.parent.parent).resolve()
        sources = load_manifest(manifest)
        project = elaborate(
            sources,
            top=top,
            project_id=top,
            project_name=top,
            project_root=root,
        )
    else:
        assert top_file is not None
        top_file = top_file.resolve()
        discovered = discover_sources(top_file, top_name=top, scan_root=scan_root)
        root = (project_root or discovered.scan_root.parent).resolve()
        project = elaborate(
            discovered.source_files,
            top=discovered.top_name,
            project_id=discovered.top_name,
            project_name=discovered.top_name,
            project_root=root,
            include_dirs=discovered.include_dirs,
        )

    # Resolve frontend dist relative to the repo if not given.
    if frontend_dist is None:
        repo_guess = Path(__file__).resolve().parent.parent.parent  # backend/rtlviewer/cli.py -> repo root
        frontend_dist = repo_guess / "frontend" / "dist"

    console.print(f"[bold]rtlviewer[/bold] exporting [cyan]{project.top_name}[/cyan] -> [cyan]{out}[/cyan]")
    size_bytes = write_html(
        project,
        out,
        frontend_dist=frontend_dist,
        include_sources=include_sources,
    )

    def _human(n: int) -> str:
        for unit in ("B", "KB", "MB", "GB"):
            if n < 1024 or unit == "GB":
                return f"{n:.1f} {unit}" if unit != "B" else f"{n} {unit}"
            n /= 1024  # type: ignore[assignment]
        return f"{n} B"

    console.print(f"  written: [green]{out}[/green]  ({_human(size_bytes)})")
    console.print(f"  open: file://{Path(out).resolve()}")


if __name__ == "__main__":
    app()
