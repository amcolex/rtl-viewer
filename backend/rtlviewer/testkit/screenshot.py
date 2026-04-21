"""Take a screenshot of the running viewer via Playwright.

This is the agent-facing primitive that lets me "see" what the UI looks like
without a human in the loop. It's deliberately minimal for M0:

  * Assumes the frontend is already running on http://127.0.0.1:5173
    and proxying `/api` to the backend on :8765.
  * Opens the page with `?noanim=1` (disables all CSS animations — see
    index.html) so the screenshot is deterministic.
  * Waits for `[data-testid=canvas-root][data-layout-ready="1"]` before
    shooting. That attribute is set by <Canvas> after ELK layout finishes
    and React has committed two frames.

Usage:
    pixi run screenshot                # writes docs/screenshots/latest.png
    pixi run screenshot --out foo.png
    pixi run screenshot --scope hello_top.u_proc  # descend before shooting
"""
from __future__ import annotations

from pathlib import Path

import typer
from playwright.sync_api import sync_playwright
from rich.console import Console

console = Console()

DEFAULT_URL = "http://127.0.0.1:5173/?noanim=1"
DEFAULT_OUT = Path("tests/visual/_latest.png")
VIEWPORT = {"width": 1400, "height": 900}


def main(
    out: Path = typer.Option(DEFAULT_OUT, "--out", "-o"),
    url: str = typer.Option(DEFAULT_URL, "--url"),
    scope: str | None = typer.Option(
        None, "--scope",
        help='Descend to a dotted scope path before shooting, e.g. "hello_top.u_proc".',
    ),
    timeout_ms: int = typer.Option(15000, "--timeout-ms"),
) -> None:
    out.parent.mkdir(parents=True, exist_ok=True)
    console.print(f"[dim]URL:[/dim]  {url}")
    console.print(f"[dim]Out:[/dim]  {out}")

    with sync_playwright() as p:
        browser = p.chromium.launch()
        ctx = browser.new_context(
            viewport=VIEWPORT,
            device_scale_factor=2,  # retina-ish for crisp screenshots
            # Force the no-anim cookie as a belt-and-suspenders for noanim=1.
        )
        ctx.add_cookies([
            {
                "name": "rtlviewer_noanim",
                "value": "1",
                "url": url.split("?", 1)[0].rstrip("/"),
            }
        ])
        page = ctx.new_page()

        page.goto(url, wait_until="domcontentloaded", timeout=timeout_ms)

        # Wait for the canvas to report layout-ready.
        page.wait_for_selector(
            '[data-testid=canvas-root][data-layout-ready="1"]',
            timeout=timeout_ms,
            state="attached",
        )

        if scope is not None:
            segs = scope.split(".")
            if segs:
                # Skip the root; click the descend button for each segment.
                for seg in segs[1:]:
                    page.click(f'[data-testid="descend-{seg}"]', timeout=timeout_ms)
                    page.wait_for_selector(
                        '[data-testid=canvas-root][data-layout-ready="1"]',
                        timeout=timeout_ms,
                    )
                    page.wait_for_function(
                        "(seg) => document.querySelector('[data-testid=canvas-root]')"
                        ".dataset.scopePath.endsWith('.' + seg) || document.querySelector"
                        "('[data-testid=canvas-root]').dataset.scopePath === seg",
                        arg=seg,
                        timeout=timeout_ms,
                    )

        page.screenshot(path=str(out), full_page=False)
        console.print(f"[green]wrote[/green] {out}")
        browser.close()


if __name__ == "__main__":
    typer.run(main)
