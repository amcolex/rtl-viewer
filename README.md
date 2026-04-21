# RTL Viewer

Open-source, vendor-agnostic, web-based viewer for SystemVerilog / Verilog
designs. Think "Vivado's RTL Analysis schematic, but in a browser, without
the vendor lock-in."

> Status: **M2 — inline RTL on the canvas.** Backend elaborates SV designs
> via [`slang`](https://github.com/MikePopoloski/slang) / `pyslang`, infers
> per-scope nets, and now extracts every inline `always_*` / `assign`
> block as a **LogicRegion** with explicit reads/writes. The frontend
> renders those regions as first-class nodes alongside instance blocks on
> a single canvas, so the "mixed RTL" case (modules that are part block,
> part loose RTL) finally has a coherent picture: every dangling signal
> at M1 now has both endpoints on the diagram.

| Top scope (`hello_top`) — 4 instances + 11 logic regions, 38 nets, 58 edges | Descended into `u_proc` — 3 instances + 4 logic regions, 19 nets, 30 edges |
|---|---|
| ![top scope](docs/screenshots/m2-01-top-scope.png) | ![processor scope](docs/screenshots/m2-02-u_proc.png) |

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

## What works today (M0 + M1 + M2)

- **Backend**: FastAPI + pyslang. `rtlviewer serve --manifest ... --top ...`
  elaborates a design and exposes `/api/v1/project` and
  `/api/v1/project/scope` (hierarchy tree + per-scope `Module` IR with
  ports, child instances, **logic regions**, and nets).
- **Net inference (M1)**: each scope's module body is walked, every child
  instance's `portConnections` expression tree is visited, and every
  `NamedValueExpression` is grouped by its backing slang `Symbol` — giving
  per-scope nets with driver / load endpoints (including the parent-module
  boundary). Nets are classified (clock / reset / data) from naming.
- **LogicRegion extraction (M2)**: every `ProceduralBlockSymbol` (`always_ff`,
  `always_comb`, …) and `ContinuousAssignSymbol` is lowered into a
  `LogicRegion` with explicit read / write ports. Each write produces a
  driver endpoint on the corresponding net; each read produces a load. A
  purely local signal like `gate_state` (written by an `always_ff`, read
  by an `always_comb` + two `assign`s) now shows up as a real net with
  all four endpoints pointing at nodes on the canvas.
- **Frontend**: Vite + React 18 + TypeScript + Tailwind, `@xyflow/react`
  canvas laid out with `elkjs` (`layered`, `FIXED_SIDE` ports). Nodes
  come in three flavors: boundary-port chips (far left / right),
  instance blocks (solid border), and logic-region blocks (dashed border
  + kind chip — `always_ff`, `always_comb`, `assign`, …). Edges are
  orthogonal, styled per net class, and the selected node highlights its
  incident edges while muting the rest.
- **Fixture**: `examples/hello_world/` — a 3-level SV design with mixed
  instances + inline RTL, multiple instances of the same module, packages
  and custom types. Elaborates with zero diagnostics under slang and
  Verilator.
- **Visual-dev loop**: `pixi run screenshot` drives headless Chromium via
  Playwright against the running dev server, waits for
  `data-layout-ready="1"`, writes a PNG, and emits a sidecar `.json` with
  scope, instance count, logic-region count, net count, and edge count —
  the foundation of the agent-driven test loop from design.md §12.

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
