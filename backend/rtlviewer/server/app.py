"""FastAPI application for the RTL Viewer.

In M0/M1 the server hosts a single preloaded project (the hello_world fixture
by default) and exposes read-only IR endpoints under `/api/v1`. Multi-project
management lands in M3 (see docs/design.md §9).

Endpoints:
    GET  /api/v1/health            -> version + tool status
    GET  /api/v1/project           -> ProjectSummary (hierarchy, source list)
    GET  /api/v1/project/scope     -> Scope at path (e.g. ?path=hello_top
                                        &path=u_proc)
    GET  /api/v1/project/source    -> source file contents (?file=<relpath>)
"""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from rtlviewer import __version__
from rtlviewer.elab import ElaboratedProject, discover_sources, elaborate, load_manifest
from rtlviewer.ir import ProjectSummary, Scope


# ----------------------------------------------------------------------------
# Health (no project needed)
# ----------------------------------------------------------------------------
class ToolStatus(BaseModel):
    name: str
    found: bool
    version: str | None = None


class HealthResponse(BaseModel):
    rtlviewer: str
    tools: list[ToolStatus]
    project_loaded: bool


def _probe(binary: str, args: list[str]) -> ToolStatus:
    path = shutil.which(binary)
    if path is None:
        return ToolStatus(name=binary, found=False)
    try:
        out = subprocess.run(
            [path, *args], capture_output=True, text=True, timeout=5, check=False
        )
    except (OSError, subprocess.TimeoutExpired):
        return ToolStatus(name=binary, found=True, version=None)
    blob = (out.stdout or "") + (out.stderr or "")
    first = next((s.strip() for s in blob.splitlines() if s.strip()), None)
    return ToolStatus(name=binary, found=True, version=first)


# ----------------------------------------------------------------------------
# App factory
# ----------------------------------------------------------------------------
def create_app(project: ElaboratedProject | None = None) -> FastAPI:
    """Build a FastAPI instance, optionally with a preloaded project."""
    app = FastAPI(
        title="RTL Viewer",
        version=__version__,
        docs_url="/api/docs",
        openapi_url="/api/openapi.json",
    )
    # Permissive CORS during dev; the frontend is proxied through Vite in
    # production via /api, so this matters only when calling the API directly.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # Stash the loaded project on the app state so endpoints can access it.
    app.state.project = project

    @app.get("/api/v1/health", response_model=HealthResponse)
    async def health() -> HealthResponse:
        return HealthResponse(
            rtlviewer=__version__,
            tools=[
                _probe("yosys", ["-V"]),
                _probe("verilator", ["--version"]),
                _probe("node", ["--version"]),
                _probe("pnpm", ["--version"]),
            ],
            project_loaded=app.state.project is not None,
        )

    def _project() -> ElaboratedProject:
        proj = app.state.project
        if proj is None:
            raise HTTPException(status_code=503, detail="no project loaded")
        return proj

    @app.get("/api/v1/project", response_model=ProjectSummary)
    async def get_project() -> ProjectSummary:
        return _project().summary()

    @app.get("/api/v1/project/scope", response_model=Scope)
    async def get_scope(
        path: list[str] = Query(
            ..., description="Hierarchical path (repeat the param per segment)"
        ),
    ) -> Scope:
        try:
            return _project().scope_at(path)
        except (KeyError, ValueError) as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    class SourceResponse(BaseModel):
        file: str
        contents: str
        line_count: int

    @app.get("/api/v1/project/source", response_model=SourceResponse)
    async def get_source(file: str = Query(..., description="Path relative to project root")) -> SourceResponse:
        proj = _project()
        target = (proj.project_root / file).resolve()
        # Confine reads to the project root.
        if not target.is_relative_to(proj.project_root):
            raise HTTPException(status_code=403, detail="path escapes project root")
        if not target.is_file():
            raise HTTPException(status_code=404, detail=f"not a file: {file}")
        contents = target.read_text(encoding="utf-8", errors="replace")
        return SourceResponse(
            file=file,
            contents=contents,
            line_count=contents.count("\n") + (0 if contents.endswith("\n") else 1),
        )

    return app


# ----------------------------------------------------------------------------
# ASGI entrypoint — when uvicorn is launched via `pixi run dev-be`, it reads
# `RTLVIEWER_MANIFEST` and `RTLVIEWER_TOP` from the environment and preloads.
# This keeps `uvicorn rtlviewer.server.app:app --reload` working for dev.
# ----------------------------------------------------------------------------
def _build_default_app() -> FastAPI:
    import os

    manifest = os.environ.get("RTLVIEWER_MANIFEST")
    top_file = os.environ.get("RTLVIEWER_TOP_FILE")
    top = os.environ.get("RTLVIEWER_TOP")
    project: ElaboratedProject | None = None
    if manifest and top:
        manifest_path = Path(manifest).resolve()
        root = Path(os.environ.get("RTLVIEWER_ROOT", manifest_path.parent.parent)).resolve()
        project = elaborate(
            load_manifest(manifest_path),
            top=top,
            project_id=os.environ.get("RTLVIEWER_PROJECT_ID", top),
            project_name=os.environ.get("RTLVIEWER_PROJECT_NAME", top),
            project_root=root,
        )
    elif top_file:
        top_path = Path(top_file).resolve()
        discovered = discover_sources(
            top_path,
            top_name=top,
            scan_root=os.environ.get("RTLVIEWER_SCAN_ROOT"),
        )
        root = Path(
            os.environ.get("RTLVIEWER_ROOT", discovered.scan_root.parent)
        ).resolve()
        project = elaborate(
            discovered.source_files,
            top=discovered.top_name,
            project_id=os.environ.get("RTLVIEWER_PROJECT_ID", discovered.top_name),
            project_name=os.environ.get("RTLVIEWER_PROJECT_NAME", discovered.top_name),
            project_root=root,
            include_dirs=discovered.include_dirs,
        )
    return create_app(project)


app = _build_default_app()
