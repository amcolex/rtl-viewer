"""FastAPI application factory.

M0 skeleton: exposes `/api/v1/health` returning tool versions. M1 will add the
project / scope / source endpoints documented in design.md §9.
"""
from __future__ import annotations

import shutil
import subprocess

from fastapi import FastAPI
from pydantic import BaseModel

from rtlviewer import __version__

app = FastAPI(
    title="RTL Viewer",
    version=__version__,
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
)


class ToolStatus(BaseModel):
    name: str
    found: bool
    version: str | None = None


class HealthResponse(BaseModel):
    rtlviewer: str
    tools: list[ToolStatus]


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
    first_line = next((s.strip() for s in blob.splitlines() if s.strip()), None)
    return ToolStatus(name=binary, found=True, version=first_line)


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
    )
