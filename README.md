# RTL Viewer

Open-source, vendor-agnostic, web-based viewer for SystemVerilog / Verilog
designs. Think "Vivado's RTL Analysis schematic, but in a browser, without
the vendor lock-in."

> Status: **M1 — nets between blocks.** Backend elaborates SV designs via
> [`slang`](https://github.com/MikePopoloski/slang) / `pyslang`, infers
> scope-local nets from `portConnections`, and serves a JSON IR with
> driver/load endpoints. The frontend lays out instance blocks + boundary
> port chips with ELK, renders orthogonal edges per net class (clock and
> reset muted, data emphasized), and supports click-to-descend.

| Top scope (`hello_top`) — 32 nets, 21 edges | Descended into `u_proc` — 15 nets, 10 edges |
|---|---|
| ![top scope](docs/screenshots/m1-01-top-scope.png) | ![processor scope](docs/screenshots/m1-02-u_proc.png) |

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

## What works today (M0 + M1)

- **Backend**: FastAPI + pyslang. `rtlviewer serve --manifest ... --top ...`
  elaborates a design and exposes `/api/v1/project` and
  `/api/v1/project/scope` (hierarchy tree + per-scope `Module` IR with
  ports, child instances, and nets).
- **Net inference (M1)**: each scope's module body is walked, every child
  instance's `portConnections` expression tree is visited, and every
  `NamedValueExpression` is grouped by its backing slang `Symbol` — giving
  per-scope nets with driver / load endpoints (including the parent-module
  boundary). Nets are classified (clock / reset / data) from naming.
- **Frontend**: Vite + React 18 + TypeScript + Tailwind, `@xyflow/react`
  canvas laid out with `elkjs` (`layered`, `FIXED_SIDE` ports). The canvas
  shows three columns — parent inputs on the left, child instances in the
  middle, parent outputs on the right — with orthogonal-routed edges,
  per-net-class styling, and arrowheads.
- **Fixture**: `examples/hello_world/` — a 3-level SV design with mixed
  instances + inline RTL, multiple instances of the same module, packages
  and custom types. Elaborates with zero diagnostics under slang and
  Verilator.
- **Visual-dev loop**: `pixi run screenshot` drives headless Chromium via
  Playwright against the running dev server, waits for
  `data-layout-ready="1"`, writes a PNG, and emits a sidecar `.json` with
  scope, net count, and edge count — the foundation of the agent-driven
  test loop from design.md §12.

## Quickstart

```bash
# One-time: provision the whole toolchain.
pixi install

# Sanity-check the toolchain and the hello_world fixture.
pixi run doctor
pixi run elab-hello

# Boot the dev stack (backend :8765, Vite :5173 with /api proxied through).
# Logs for backend + frontend are interleaved with [be]/[fe] prefixes.
pixi run dev

# In another terminal: take a screenshot of whatever the viewer renders.
pixi run screenshot                                         # full viewport
pixi run screenshot --canvas-only --scope hello_top.u_proc  # canvas only, descend first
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
