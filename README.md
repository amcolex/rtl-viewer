# RTL Viewer

Open-source, vendor-agnostic, web-based viewer for SystemVerilog / Verilog
designs. Think "Vivado's RTL Analysis schematic, but in a browser, without
the vendor lock-in."

> Status: **M0 — first basic demo running.** Backend elaborates SV designs
> via [`slang`](https://github.com/MikePopoloski/slang) / `pyslang` and
> serves a JSON IR. Frontend renders instance blocks with ELK-layered
> layout and supports click-to-descend into sub-hierarchies.

| Top scope (`hello_top`) | Descended into `u_proc` |
|---|---|
| ![top scope](docs/screenshots/01-top-scope.png) | ![processor scope](docs/screenshots/02-processor-scope.png) |

## The 30-second pitch (target UX)

```bash
rtlviewer path/to/top.sv
```

Autodiscovers your sources, elaborates with `slang`, and opens a browser
tab with a hierarchy tree, a block diagram of the current scope, a
schematic view of inline RTL, and click-to-jump back to source.

Built to scale to real designs (≥30k LOC reference target), packaged with
[pixi](https://pixi.sh) so a contributor gets the full toolchain (Python,
Node, Yosys, Verilator, slang) with one `pixi install`.

## What works today (M0)

- **Backend**: FastAPI + pyslang. `rtlviewer serve --manifest ... --top ...`
  elaborates a design and exposes `/api/v1/project` + `/api/v1/project/scope`
  (hierarchy tree + per-scope Module IR with ports).
- **Frontend**: Vite + React 18 + TypeScript + Tailwind, `@xyflow/react` canvas
  laid out with `elkjs` (`layered`, `FIXED_SIDE` ports), hierarchy sidebar,
  scope breadcrumb, click-to-descend.
- **Fixture**: `examples/hello_world/` — a 3-level SV design with mixed
  instances + inline RTL, multiple instances of the same module, packages and
  custom types. Elaborates with zero diagnostics under both slang and
  Verilator.
- **Visual-dev loop**: `pixi run screenshot` drives headless Chromium via
  Playwright against the running dev server, waits for
  `data-layout-ready="1"`, and writes a PNG — the foundation of the
  agent-driven test loop from design.md §12.

## Quickstart

```bash
# One-time: provision the whole toolchain.
pixi install

# Sanity-check the toolchain and the hello_world fixture.
pixi run doctor
pixi run elab-hello

# Boot the dev stack (backend :8765, Vite :5173 with /api proxied through).
pixi run dev

# In another terminal: take a screenshot of whatever the viewer renders.
pixi run screenshot
```

Open <http://localhost:5173> in a browser. The fixture auto-loads; click a
block's chevron (or any row in the left sidebar) to descend.

## Read this next

- [`docs/design.md`](docs/design.md) — full architecture, tech-stack
  choices, IR schema, backend API, frontend layout, testing strategy, and
  milestone roadmap.
- [`examples/hello_world/README.md`](examples/hello_world/README.md) —
  why the fixture looks the way it does.

## License

Apache-2.0 (planned).
