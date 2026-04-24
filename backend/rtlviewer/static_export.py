"""Bundle an elaborated project into a single self-contained HTML viewer.

The result is a `.html` file the user can double-click to open: it contains
the entire frontend bundle plus a precomputed snapshot of every scope in
the design hierarchy. No backend server, no network access, no install.

The frontend's `api/client.ts` detects `window.__RTLVIEWER_DATA__` at load
and serves all `getProject` / `getScope` / `getSource` calls from it, so
nothing in the UI has to change.
"""
from __future__ import annotations

import json
from pathlib import Path

from rtlviewer.elab import ElaboratedProject
from rtlviewer.ir import HierarchyNode


def _scope_paths(node: HierarchyNode, parents: list[str]) -> list[list[str]]:
    here = parents + [node.name]
    out = [here]
    for child in node.children:
        out.extend(_scope_paths(child, here))
    return out


def _scope_key(path: list[str]) -> str:
    # Frontend joins by "." for the inline lookup key (mirrors hierarchical_path).
    return ".".join(path)


def collect_payload(
    project: ElaboratedProject,
    *,
    include_sources: bool = True,
) -> dict:
    """Walk all scopes (and optionally inline source files) into a JSON-ready dict."""
    summary = project.summary()
    scopes: dict[str, dict] = {}
    for path in _scope_paths(summary.hierarchy, parents=[]):
        scope = project.scope_at(path)
        scopes[_scope_key(path)] = scope.model_dump(mode="json")

    sources: dict[str, dict] | None = None
    if include_sources:
        sources = {}
        root = project.project_root
        for rel in summary.source_files:
            target = (root / rel).resolve()
            if not target.is_file() or not target.is_relative_to(root):
                continue
            text = target.read_text(encoding="utf-8", errors="replace")
            sources[rel] = {
                "file": rel,
                "contents": text,
                "line_count": text.count("\n") + (0 if text.endswith("\n") else 1),
            }

    return {
        "summary": summary.model_dump(mode="json"),
        "scopes": scopes,
        "sources": sources,
    }


def _escape_inline_script(text: str) -> str:
    """Prevent any '</script>' inside the payload or bundle from prematurely
    closing the host <script> tag — the only HTML escape that matters inside
    a script element."""
    return text.replace("</", "<\\/")


def build_html(
    project: ElaboratedProject,
    *,
    frontend_dist: Path,
    include_sources: bool = True,
) -> str:
    css_path = frontend_dist / "assets" / "index.css"
    js_path = frontend_dist / "assets" / "index.js"
    if not css_path.is_file() or not js_path.is_file():
        raise FileNotFoundError(
            f"frontend dist not built; expected {css_path} and {js_path}. "
            "Run `pixi run build-fe` first."
        )

    css = css_path.read_text(encoding="utf-8")
    js = js_path.read_text(encoding="utf-8")

    payload = collect_payload(project, include_sources=include_sources)
    payload_json = _escape_inline_script(json.dumps(payload, separators=(",", ":")))
    js_safe = _escape_inline_script(js)
    title = f"RTL Viewer · {project.project_name}"

    return f"""<!doctype html>
<html lang="en" data-deterministic="1">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>{title}</title>
    <script>
      (function () {{
        try {{
          var q = new URLSearchParams(location.search);
          var cookie = /(?:^|;\\s*)rtlviewer_noanim=1/.test(document.cookie);
          if (q.get("noanim") === "1" || cookie) {{
            document.documentElement.classList.add("no-anim");
          }}
        }} catch (_e) {{}}
      }})();
    </script>
    <script type="application/json" id="__rtlviewer_data__">{payload_json}</script>
    <script>
      (function () {{
        try {{
          var el = document.getElementById("__rtlviewer_data__");
          if (el) window.__RTLVIEWER_DATA__ = JSON.parse(el.textContent);
        }} catch (e) {{
          console.error("Failed to parse inlined RTL data", e);
        }}
      }})();
    </script>
    <style>{css}</style>
  </head>
  <body>
    <div id="root"></div>
    <script type="module">{js_safe}</script>
  </body>
</html>
"""


def write_html(
    project: ElaboratedProject,
    out: Path,
    *,
    frontend_dist: Path,
    include_sources: bool = True,
) -> int:
    """Render the bundle to `out`. Returns the byte size of the written file."""
    out = Path(out).resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    html = build_html(project, frontend_dist=frontend_dist, include_sources=include_sources)
    data = html.encode("utf-8")
    out.write_bytes(data)
    return len(data)
