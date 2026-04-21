# RTL Viewer — Design & Architecture

> Status: Draft v0.3 — pre-implementation design.
> Target audience: maintainers, contributors, and anyone evaluating whether this
> project can replace the schematic viewer shipped with their FPGA vendor tools.
>
> **v0.2 change (major):** unified the "block" and "schematic" views into a
> single canvas with three progressive levels of detail. Inline RTL
> (`always_*`, `assign`, generate-with-logic) is now a first-class IR
> concept (`LogicRegion`) drawn as its own block alongside module
> instances. Yosys is used for *mixed* rendering of any module (not just
> leaves): children stay as blocks, glue logic can be exploded to gates
> inline on the same canvas.
>
> **v0.3 change (major):** added §12, a full testing strategy built around
> the fact that the primary developer of this project is an AI agent that
> must verify its own visual output. Storybook + Playwright visual
> regression + a DOM-geometry layout auditor (no-overlap / no-clip /
> no-through-routing invariants) close the loop: the agent renders, takes
> screenshots, reads them back, and gets hard failures on layout bugs.
> Introduced deterministic-rendering requirements (bundled fonts, stable
> IDs, seeded ELK, `data-layout-ready` signal) as architectural
> prerequisites.

---

## 1. Vision

**RTL Viewer** is an open-source, vendor-agnostic, web-based viewer for
SystemVerilog / Verilog designs. It gives a hardware engineer the same
"click through the hierarchy, see the blocks, see the wiring" experience that
Vivado, Quartus, Libero, and Diamond offer — but without locking you into any
vendor toolchain, and with a modern browser UI instead of a Java Swing
application from 2006.

Concrete goals:

- **One command to a picture.** `rtlviewer path/to/top.sv` should resolve the
  design, elaborate it, and open a browser tab that shows the top-level block
  diagram — no project file, no `filelist.f`, no synthesis script required for
  the common case.
- **Drill down the hierarchy.** Click any instance to descend one level.
  Breadcrumbs and a tree navigator are always visible so you never get lost.
- **One canvas, honest about real RTL.** Real modules are rarely pure
  block-diagram *or* pure gates — they mix instantiated submodules with
  inline RTL (`always_ff` FSMs, pipeline registers, continuous assigns).
  RTL Viewer treats both uniformly: instance blocks and **logic-region
  blocks** live on the same canvas. A per-scope detail slider lets you
  dial from "compact — one glue node" through "detailed — one node per
  `always_*`/`assign`" to "exploded — glue logic synthesized to gates
  rendered inline, instance blocks preserved." No separate "schematic
  mode"; the gate view is just the most detailed end of the same view.
- **Jump to source.** Every module, instance, port, and net is tied to a
  `(file, line, column)` location. Clicking "open in editor" launches your
  preferred editor (`$EDITOR`, `code`, `cursor`, `subl`, …) on that exact line.
- **Vendor agnostic.** SystemVerilog 2017 + common Verilog-2005 idioms. We do
  not depend on Xilinx/Intel/Microchip parsers, macro libraries, IP catalogs,
  or licenses.
- **Usable on real designs.** The reference target is a ~32k-line multi-layer
  OFDM modem with ~100 modules across ~15 subsystems. We design for ≥10× that
  size without melting the browser.
- **Packaged with `pixi`.** A single `pixi install` gives a contributor the
  full toolchain: Python, Node, Yosys, Verilator, slang, pnpm — no global
  system pollution, works on macOS, Linux, and WSL.

### Non-goals (for now)

- **Full synthesis / PnR / timing.** We are a *viewer*, not a toolchain. We
  invoke Yosys purely to produce a netlist for drawing, not to target silicon.
- **Simulation.** DigitalJS does this; we defer. A later milestone may
  integrate with Verilator for testbench playback, but v1 is read-only.
- **Waveform viewing.** Surfer / GTKWave already do this well; we link to
  them, we don't replace them.
- **VHDL.** Out of scope for v1. The IR is designed so a VHDL frontend can be
  added later (GHDL → yosys-ghdl or nvc → JSON).
- **Live editing.** The viewer reflects the filesystem; it does not write
  SystemVerilog.

### Why not just use X?

| Tool | What it does | Why it's not enough |
|---|---|---|
| Vivado / Quartus RTL Analysis | Great schematics | Vendor-locked, slow startup, GUI heavy, no web UI, no source-linked nav |
| netlistsvg | Nice SVG from Yosys JSON | Single module, no hierarchy, no source linkage, flattens blocks to gates |
| DigitalJS | Interactive simulator | Educational focus, no hierarchy browser, no mixed-abstraction rendering |
| Verilator `--xml-only` | Parsed AST | Raw AST, no UI, no block diagram layout |
| Surelog / Synlig | Full SV elaboration | Compiler, not a viewer |
| EDAPlayground schematic | Web-based | Proprietary, limited to small designs |
| GTKWave / Surfer | Waveforms | Different problem (signals over time, not structure) |

RTL Viewer is the thing that sits on top of these — it's the UI layer over
`slang` + `yosys` that none of them ship.

---

## 2. User experience

### 2.1 CLI

The CLI is deliberately thin. Almost all intelligence lives in the backend.

```
rtlviewer TOP [options]
```

| Command | Behavior |
|---|---|
| `rtlviewer rtl/modem_top.sv` | Auto-resolve sources, elaborate, open browser at top module |
| `rtlviewer rtl/modem_top.sv --top modem_top` | Explicit top when the file has multiple modules |
| `rtlviewer --manifest sources.f` | Use a Verilog `.f` filelist instead of autodiscovery |
| `rtlviewer --project rtlviewer.yaml` | Full project config (top, defines, includes, libs) |
| `rtlviewer serve` | Run the server with no project; load projects interactively from the web UI |
| `rtlviewer --port 8765 --no-open` | Run headless (for remote / CI) |
| `rtlviewer --host 0.0.0.0` | Expose on LAN (off by default; see Security) |
| `rtlviewer doctor` | Print detected tool versions (`slang`, `yosys`, `verilator`, `node`) |
| `rtlviewer dump --json out.json` | Export the IR to JSON for scripting / diffing |

The CLI is a Python entry point (`rtlviewer = rtlviewer.cli:main`) installed
by the pixi environment; it launches a local `uvicorn` server and opens the
default browser via `webbrowser.open`.

### 2.2 Web UI — the five panels

```
┌────────────────────────────────────────────────────────────────────────┐
│  ▸ modem_top › receiver_ps_top › synchronizer                          │
│                                        Detail: [compact|detail|gates] │  ← Breadcrumbs, detail slider
├─────────────┬──────────────────────────────────────────┬───────────────┤
│ Hierarchy   │                                          │  Inspector    │
│             │          Canvas (React Flow + ELK)       │               │
│ ▾ modem_top │                                          │  module: …    │
│   ▸ tx_top  │   ┌──────┐    ┌──────┐    ╔═══════════╗  │  params: …    │
│   ▾ rx_top  │   │ u_sy │──▶│ u_eq │──▶║ λ pipe_gate║  │  ports: …     │
│     ▸ sync  │   └──────┘    └──────┘    ╚═══════════╝  │  source: …    │
│     ▸ eq    │        instance blocks       logic block │  [Open file]  │
│             │                                          │               │
├─────────────┴──────────────────────────────────────────┴───────────────┤
│  Source preview (Monaco, read-only) — jumps when you click a node      │
└────────────────────────────────────────────────────────────────────────┘
```

1. **Breadcrumb bar** — path from top to current scope, clickable to ascend.
   Contains the **detail-level control** for the current scope (see §4).
2. **Hierarchy tree** (left) — every module instance, expandable. Also lists
   packages and interfaces as separate roots. Logic-region blocks do *not*
   appear in the tree (they're not a hierarchy level, they're part of the
   module they live in).
3. **Diagram canvas** (center) — the one and only structural view. Renders:
   - **Instance blocks** (solid-border, module-colored header) — `module X u_x(…)`.
   - **Logic-region blocks** (dashed-border, `λ` icon, labeled by source
     span or dominant LHS signal) — one per `always_*`, `assign`, or
     generate-with-RTL in the current scope.
   - **Boundary ports** — the current module's own I/O as floating nodes.
   - **Nets** — wires and auto-bundled buses connecting any of the above.
   At the "gates" detail level, each logic-region block is replaced in
   place by its synthesized sub-graph; instance blocks are untouched.
4. **Inspector** (right) — details of the selection: module, instance,
   logic region, port, or net. For logic regions: clock/sensitivity, read
   set, write set, source span, and an "Explode to gates" button.
5. **Source preview** (bottom, collapsible) — Monaco read-only view of the
   current file, highlighted at the line of the selected element. A
   button escapes to the user's real editor.

### 2.3 Core interactions

- **Double-click instance** → descend one hierarchy level, canvas re-lays out.
- **Double-click logic-region block** → explode *that region only* to gates
  inline; block's outline stays as a cluster boundary so you can see which
  gates belong to which RTL block.
- **Cmd/Ctrl-click any block** → open source in external editor at its
  declaration (instance site for instances, first line of the `always_*`
  or `assign` for logic regions).
- **Click port** → inspector shows signal name, width, driver, loads.
- **Click net** → net is highlighted end-to-end across the canvas; inspector
  lists every endpoint (instance ports, logic-region ports, boundary).
- **`/` or ⌘K** → fuzzy search for module, instance, logic region, signal, file.
- **`g g`** → go to top. **`u`** → up one level. **`[` / `]`** → history.
- **`1` / `2` / `3`** → set current scope's detail level (compact / detailed / gates).
- **Hover any block** → floating card with ports, parameters, source snippet.

### 2.4 The "it just worked" story

```
$ rtlviewer ~/git/paboulink-rtl/rtl/modem_top.sv
[rtlviewer] discovered 105 source files across 16 directories
[rtlviewer] elaborating with slang 10.0 … done (1.8s)
[rtlviewer] found top: modem_top (105 instances, 312 logic regions)
[rtlviewer] listening on http://127.0.0.1:8765 (opening browser)
```

The user's browser opens and within ~2 seconds they see the top-level
diagram of `modem_top`: `transmitter_top`, `receiver_ps_top`, a `tdd_fsm`
logic-region block (the inline TDD FSM from `modem_top.sv`), and the
AXI-Stream boundary ports laid out cleanly. They double-click
`receiver_ps_top`, descend; see `synchronizer`, `channel_equalizer`,
`demodulator`, `turbo_codec` — plus a handful of logic-region blocks for
the pipeline gating and control decoders that live inline in that module.
They double-click the TDD FSM block back on the top level; it explodes
into ~30 gates inside a dashed cluster while `transmitter_top` and
`receiver_ps_top` stay as blocks beside it. Cmd-click any gate → Cursor
jumps to the exact `always_ff` line. That's the product.

---

## 3. High-level architecture

RTL Viewer is a two-process app: a **Python backend** that does the heavy
lifting (parsing, elaboration, synthesis, caching) and a **browser
frontend** that renders the IR and drives interaction. A single
`rtlviewer` command starts both — the backend serves the frontend's built
static assets on the same port as its API, so there is one URL and one
process to manage.

```
                       ┌─────────────────────────────────────────────┐
                       │                  Browser                    │
                       │  ┌────────────────────────────────────────┐ │
                       │  │  React SPA (Vite build, served by BE)  │ │
                       │  │                                        │ │
                       │  │  Hierarchy  ┃  Canvas (React Flow)     │ │
                       │  │  tree       ┃  + ELK layout            │ │
                       │  │             ┃  Monaco source viewer    │ │
                       │  └──────┬───────────────────┬─────────────┘ │
                       └─────────┼───────────────────┼───────────────┘
                          REST + JSON           WebSocket (progress,
                                │                 log streaming)
                       ┌────────▼───────────────────▼───────────────┐
                       │           Python backend (FastAPI)          │
                       │                                             │
                       │  ProjectService  ElabService  SynthService  │
                       │       │              │             │        │
                       │       ▼              ▼             ▼        │
                       │  FileResolver    slang driver   Yosys driver│
                       │                      │             │        │
                       │                      ▼             ▼        │
                       │   ───── on-disk cache (.rtlviewer/cache) ── │
                       └──────────────┬──────────────┬──────────────┘
                                      │              │
                              subprocess          subprocess
                                      │              │
                              ┌───────▼──────┐  ┌────▼─────┐
                              │  slang CLI   │  │  yosys   │
                              │  (+ pyslang  │  │  (+ svf  │
                              │   in-proc)   │  │   plugin)│
                              └──────────────┘  └──────────┘
```

### Why this split?

- **Parsing/elaboration and synthesis are native C++ tools.** Driving them
  from Python is cheap, driving them from the browser is not.
- **The browser is the UI.** Layout, interactivity, editor, keyboard are
  things React+TypeScript excel at.
- **Caching centrally.** The backend owns the cache (`.rtlviewer/cache/<hash>/`)
  so that hot reloads, multi-tab browsing, and CLI exports all share work.
- **Remote-friendly.** The same binary can run on a dev server or inside a
  CI job and be viewed from a laptop — no special port-forwarding beyond
  plain HTTP.

---

## 4. Rendering model: one canvas, three levels of detail

The single most important design decision in RTL Viewer is that **the block
view is the view**, and it is honest about *mixed* modules — modules that
contain both submodule instantiations *and* inline RTL. There is no
separate "schematic mode"; the gate view is the most detailed end of the
same canvas. Navigation (descend/ascend) and inspection (select, Cmd-click,
hover) work identically at every level of detail.

### 4.1 Why "just show the blocks" isn't enough

Take a representative module from the reference modem (paraphrased):

```systemverilog
module receiver_ps_top ( … );
  synchronizer      u_sync (.clk, .rst, .rx_in, .sync_data, …);
  channel_equalizer u_eq   (.clk, .rst, .data_in(sync_data), .data_out(eq_data));

  // Inline pipeline gate — NOT a submodule
  always_ff @(posedge clk) begin
    if (enable && valid) eq_data_gated <= eq_data + offset;
    else                 eq_data_gated <= '0;
  end

  // Inline TDD FSM — NOT a submodule
  typedef enum { IDLE, RUN, DONE } state_t;
  state_t state;
  always_ff @(posedge clk) …

  soft_demodulator  u_demod (.clk, .data_in(eq_data_gated), .state(state), …);
endmodule
```

Three instantiated blocks and two non-trivial RTL regions that *route
between the blocks*. If we draw only the instances we're lying — the
signal `eq_data_gated` appears out of nowhere and `state` has no visible
driver. If we synthesize the whole module to gates we bury `u_sync`,
`u_eq`, `u_demod` under a pile of `$mux`/`$dff` cells and lose the
abstraction the author wrote on purpose.

### 4.2 The model: two kinds of block, one canvas

For every scope, the backend emits two kinds of first-class block node:

| | Instance block | Logic-region block |
|---|---|---|
| From | `module M u(…)` instantiation | `always_ff` / `always_comb` / `always_latch` / continuous `assign` / generate-block with inline RTL |
| Border | solid, colored by module name | dashed, with a `λ` icon |
| Label | instance name + module name | derived: dominant LHS signal, or `always_ff @ posedge clk L120-175` |
| Ports | as declared in the module | computed: inputs = read set, outputs = write set |
| Double-click | descend into the submodule's scope | explode to gates inline (stay in current scope) |
| Source link | the instantiation site | the `always_*` / `assign` source span |
| Appears in hierarchy tree? | yes | no (it's *part of* its containing module, not a new scope) |

Both node kinds participate in the same ELK layout pass and connect to the
same nets. From the renderer's point of view they are interchangeable.

```
  ┌──────────────┐                        ┌──────────────┐
  │  u_sync      │──sync_data────────────▶│  u_eq        │────┐
  │  synchronizer│                        │  channel_eq  │    │ eq_data
  └──────────────┘                        └──────────────┘    │
                                                              ▼
                  ╔═════════════════════════╗        ╔═════════════════════╗
   enable ───────▶║ λ pipe_gate             ║        ║ λ tdd_fsm           ║
   valid  ───────▶║ always_ff @(posedge clk)║   clk ─║ always_ff @ L120-175║
   offset ───────▶║ eq_data → eq_data_gated ║        ║ → state             ║
                  ╚═════════════════════════╝        ╚═════════════════════╝
                                │                              │
                        eq_data_gated                         state
                                ▼                              ▼
                        ┌──────────────┐                       │
                        │  u_demod     │◀──────────────────────┘
                        │ soft_demod   │
                        └──────────────┘
```

### 4.3 Three detail levels per scope

The canvas has a **detail slider** in the breadcrumb bar (`1` / `2` / `3`
keys; also per-region via double-click). Setting is per-scope and
remembered in the cache:

**Level 1 — Compact.** Default for scopes with more than N nodes
(configurable, default 30). All logic regions of a given kind merge into a
single collapsed node:

- one "All `always_ff`" node
- one "All `always_comb`" node
- one "Continuous assigns" node

Fast, readable at the top of a large design, but still honest about the
existence of glue logic. Hovering a collapsed node lists its constituent
regions; double-clicking descends to level 2.

**Level 2 — Detailed.** Default for small scopes. One logic-region node
per `always_*` / `assign` / generate-with-logic. This is the mode of the
diagram shown above. Typical for most of the modem repo's modules.

**Level 3 — Exploded / gates.** Each logic-region node is replaced by the
gate-level sub-graph that implements it. **Instance blocks stay as blocks
unchanged.** A dashed cluster boundary is drawn around each exploded
region so you still see which gates came from which `always` block. Edges
from cluster interior to instance ports lay out the same way as before.

Level 3 can be applied per-region ("explode just this one") or scope-wide
("explode all"). Users typically explode exactly the one FSM they care
about, leaving the rest blocky.

### 4.4 How level 3 is produced (Yosys driver)

This is the key new pipeline vs. v0.1. For any module `M` in the current
scope at level 3, the backend runs:

```tcl
# Read with Synlig (Surelog SV frontend) when available, fall back to
# yosys read_verilog -sv for plain SV.
read_slang -top M -D... -I... <all project sources>
hierarchy -check -top M   # children remain as blackboxes, NO flatten
proc                       # lowers always_* / assign to $-cells
opt_clean -purge           # drop unused nets
write_json -compat-int netlist.json
```

The resulting JSON contains two kinds of cell we care about:

- **User cells** — `type` equals a module in our IR (e.g. `"synchronizer"`).
  These *are* our existing instance blocks; we merge them with the slang
  IR's Instance records by port name.
- **Primitive cells** — `type` starts with `$` (`$mux`, `$dff`, `$add`,
  `$logic_and`, …). Yosys attaches an `src` attribute of the form
  `"file:L1.C1-L2.C2"` to every one it lowers from procedural code; we
  use that to bucket primitives by the logic-region source span they came
  from. Gates whose `src` lies within region R's span go inside R's
  cluster.

Unattributed cells (rare — mostly intermediate nets Yosys generated) fall
into a catch-all "Generated" cluster so they are never silently dropped.

We additionally apply **gate grouping** — the same sort of work
`netlistsvg`'s skin does — to coalesce common motifs inside each cluster:

- `$dff` + its enable-mux → one "Flip-flop with enable" node
- chains of $add/$sub → "Arithmetic"
- one-hot mux trees → "Mux tree"

Grouping is configurable; the default preset is "readable" (aggressive),
there's a "raw" preset for people who want to see every $mux.

### 4.5 Caching tiers

Because level 3 is expensive (a Yosys run per module), we cache
aggressively:

- **IR cache** (slang output) — per project, invalidated on source mtime.
- **Layout cache** (ELK) — per (scope, detail-level, bundling setting).
- **Synth cache** (Yosys JSON) — per (module name, source hash, defines,
  yosys version). A module's Yosys output is reused across every scope it
  appears in.

The detail slider therefore feels instant on a warm project — flipping
between levels is just swapping cached layouts.

### 4.6 Hierarchy tree

Orthogonal to the canvas. Pure data from slang elaboration:

- Top module → its instances → their modules → their instances → leaves.
- For generate blocks, collapse into parameterized groups by default
  (`genblk_0`..`genblk_N` → `genblk[0..N]`) with expand-on-demand.
- Package and interface declarations rendered as a flat secondary list.

Logic-region blocks deliberately **do not** appear in the tree. They live
in the scope they were declared in; they're not a navigation step.

### 4.7 Layout specifics

One ELK pass per (scope, detail-level). Parameters:

- Algorithm: `layered`, `direction: RIGHT`, `nodePlacement.strategy:
  NETWORK_SIMPLEX`.
- `portConstraints: FIXED_ORDER` so our inputs-left / outputs-right
  convention holds for both node kinds.
- Exploded clusters use ELK's `hierarchyHandling: INCLUDE_CHILDREN` so
  gates inside a cluster participate in the global layout (no disjoint
  islands).
- Backend pre-computes level-1 and level-2 layouts at elaboration time;
  level-3 layouts are computed lazily on first request and cached.

### 4.8 Why slang *and* yosys (clarified)

Two tools, two jobs, both essential:

| Job | Tool | Why |
|---|---|---|
| Hierarchy, instances, ports, nets, source locations | **slang** | Fastest + most-compliant open SV frontend; handles parameters, interfaces, packages, generates cleanly. Produces level-1 and level-2 data. |
| Lowering `always_*` / `assign` to gates, preserving source attribution | **yosys** (with Synlig when needed) | Only Yosys does this. Produces level-3 data. |

Slang alone can't give us gates; Yosys alone handles modern SV worse and
doesn't produce as clean a hierarchy IR. Using both lets us stay honest at
every detail level without fighting either tool's weaknesses.

---

## 5. Tech stack

| Layer | Choice | Rationale |
|---|---|---|
| **Env / dep management** | [**pixi**](https://pixi.sh) with conda-forge + PyPI | User preference; and it is genuinely the cleanest way to mix Python, Node, and native tools (yosys, verilator, slang) in one reproducible lockfile |
| **SV frontend (primary)** | [**slang**](https://github.com/MikePopoloski/slang) v10+ via `pyslang` | Fastest and most-compliant open SV parser. Elaborates parameters, generates, interfaces, packages. AST-as-JSON export. Python bindings mean no subprocess for the hot path |
| **SV frontend (fallback)** | Verilator `--xml-only` | Used only if `slang` fails on a file. Covers some legacy Verilog corner cases differently |
| **Synthesis driver** | **Yosys** ≥ 0.40, optionally with [**Synlig**](https://github.com/chipsalliance/synlig) (Surelog-based SV frontend) | Used to lower inline RTL (`always_*`, `assign`) to gates for the "exploded" detail level in *any* module, not just leaves. Children stay as blackboxes — never flattened |
| **Backend runtime** | **Python 3.12** | Fast enough for our workloads, best tool ecosystem for `pyslang`, `pydantic`, subprocess management |
| **Backend framework** | **FastAPI** + `uvicorn[standard]` | Async, great WS support, auto OpenAPI, Pydantic v2 models double as our IR schema |
| **IR schema** | **Pydantic v2** models, serialized as JSON | Single source of truth: same dataclass validates disk cache, API response, and CLI dump |
| **Frontend build** | **Vite 5** + TypeScript 5.x | Fast HMR, sane defaults, ships a small bundle |
| **Frontend framework** | **React 18** | Mature, matches React Flow requirements |
| **State** | **Zustand** | Tiny, no boilerplate, perfect for "current scope / selection / hover" state |
| **Canvas** | [**@xyflow/react**](https://reactflow.dev) (React Flow v12) | De-facto standard for node-edge UIs in React, 5M weekly downloads, first-class ELK integration |
| **Layout** | [**elkjs**](https://www.npmjs.com/package/elkjs) (`layered`) | Best general-purpose graph layout for port-based dataflow; same engine netlistsvg uses |
| **Schematic renderer** | [`@silimate/netlistsvg`](https://www.npmjs.com/package/@silimate/netlistsvg) as a fallback, native React Flow as default | Best of both worlds |
| **Source viewer** | [**Monaco Editor**](https://microsoft.github.io/monaco-editor/) via `@monaco-editor/react` | Same engine VS Code uses; SV grammar available via `monaco-vscode-textmate-service` or ship a TextMate grammar |
| **Styling** | **Tailwind CSS 3.x** + [**shadcn/ui**](https://ui.shadcn.com) components (Radix under the hood) | Modern look, accessible, zero vendor lock |
| **Panes** | `react-resizable-panels` | Mature, keyboard-accessible |
| **Icons** | `lucide-react` | Clean, consistent, free |
| **Testing (BE)** | `pytest`, `pytest-asyncio`, `httpx` for API tests | Standard |
| **Testing (FE)** | `vitest` + `@testing-library/react`, `playwright` for E2E | Standard |
| **Formatting** | `ruff`, `prettier` | Single formatter per ecosystem, fast |
| **CI** | GitHub Actions matrix (macOS, Ubuntu) running `pixi run ci` | Pixi-first, no Dockerfile needed |

### 5.1 What pixi buys us concretely

A hardware engineer cloning this repo wants to build and hack. With pixi,
the entire toolchain — Python interpreter, Node runtime, Yosys, Verilator,
slang, pnpm — is materialized under `.pixi/` without touching their system.
They can have RTL Viewer's Yosys 0.40 coexist with their `brew`-installed
Yosys 0.37 without conflict.

> Note (April 2026): `slang` is not yet on conda-forge at time of writing
> (only via PyPI as `pyslang`). Our pixi manifest pulls `pyslang` from PyPI
> and uses its bundled CLI binary. If/when conda-forge ships `slang`, we
> switch to that. `yosys` and `verilator` are on conda-forge.

---

## 6. Internal IR

The IR is the contract between the backend (producer) and frontend
(consumer), and is the thing we cache on disk. It's a Pydantic v2 model,
serialized as compact JSON. Every object has a stable `id` string.

### 6.1 Schema (abridged)

```python
class SourceLoc(BaseModel):
    file: str              # path relative to project root
    line: int              # 1-based
    col: int               # 1-based
    end_line: int | None
    end_col: int | None

class Parameter(BaseModel):
    name: str
    type: str               # "int", "logic [7:0]", "type", ...
    default: str | None     # as written in source
    value: str | None       # evaluated (post-elaboration) literal

class Port(BaseModel):
    id: str                 # "<module>.<port>"
    name: str
    direction: Literal["input", "output", "inout"]
    type: str               # rendered type ("logic [7:0]")
    width: int | None       # resolved width in bits, None for types
    is_interface: bool
    interface_modport: str | None
    loc: SourceLoc

class NetEndpoint(BaseModel):
    # Who this endpoint belongs to. Exactly one of these is set.
    instance_id: str | None       # dotted instance path
    logic_region_id: str | None   # logic-region inside current scope
    boundary: bool = False        # true → endpoint is a port of the current module
    port: str                     # port name on the instance / region / boundary
    bit_range: tuple[int, int] | None   # for partial bus connections
    direction: Literal["driver", "load", "bidir"]

class Net(BaseModel):
    id: str                 # unique per enclosing scope
    name: str
    width: int
    kind: Literal["wire", "logic", "reg", "tri", "interface"]
    endpoints: list[NetEndpoint]
    bundle: str | None      # if auto-bundled (e.g. "m_axis")
    loc: SourceLoc

class Instance(BaseModel):
    id: str                 # dotted path: "modem_top.rx_top.sync"
    name: str
    module: str             # referenced module name
    parameters: list[Parameter]   # resolved bindings
    ports: list[PortConnection]   # {port_name, net_id}
    loc: SourceLoc
    is_generate: bool
    generate_index: int | None

class LogicRegion(BaseModel):
    """A chunk of inline RTL inside a module — first-class block node."""
    id: str                 # "<module>.rgn.<N>" or "<module>.<lhs_name>"
    kind: Literal[
        "always_ff", "always_comb", "always_latch",
        "assign", "initial", "final", "genblk_logic",
    ]
    label: str              # UI-friendly: dominant LHS signal, or "always_ff @ L120-175"
    clock: str | None       # net name; for always_ff / sequential
    reset: str | None       # net name; heuristic-detected
    sensitivity: list[str]  # edges/signals for always_* blocks
    reads: list[str]        # net names read by the region (its input ports)
    writes: list[str]       # net names written by the region (its output ports)
    loc: SourceLoc          # spans the entire block from `always` to `end`
    # Synthesis link (populated lazily when level-3 is requested)
    synth_cells: list[str] | None  # yosys cell names whose src falls in `loc`

class Module(BaseModel):
    name: str
    parameters: list[Parameter]
    ports: list[Port]
    instances: list[Instance]          # direct children only
    logic_regions: list[LogicRegion]   # inline RTL, peer to instances
    nets: list[Net]
    is_pure_blocks: bool   # no inline RTL at all → level-2 == level-3
    is_pure_rtl: bool      # no instances at all → old "leaf" concept
    files: list[str]              # source files it spans
    loc: SourceLoc
    # Pre-computed layouts keyed by detail level
    layouts: dict[Literal["compact", "detailed", "gates"], BlockLayout]

class Package(BaseModel):
    name: str
    params: list[Parameter]
    types: list[TypeDecl]
    loc: SourceLoc

class Interface(BaseModel):
    name: str
    ports: list[Port]
    modports: list[Modport]
    loc: SourceLoc

class Project(BaseModel):
    version: Literal[1] = 1
    root: str                    # abs path of project root
    top: str                     # name of top module
    modules: dict[str, Module]   # keyed by fully-qualified name
    packages: list[Package]
    interfaces: list[Interface]
    source_files: list[SourceFile]
    defines: dict[str, str]
    include_dirs: list[str]
    elab: ElabMetadata           # tool versions, timings, warnings
```

### 6.2 Why this shape

- **Scopes are the key primitive.** The frontend loads one `Module` at a
  time; it never has to parse flat netlists.
- **`Instance` and `LogicRegion` are peers.** Both are block-shaped nodes
  on the canvas; they share the net-endpoint model, so the layout engine
  and the selection machinery don't have special cases. This is the
  structural form of the "no separate schematic mode" principle.
- **Nets are endpoint-symmetric.** A `NetEndpoint` can terminate on an
  instance port, a logic-region port, or the parent boundary. Net
  highlighting, driver/load analysis, and click-to-select are implemented
  once and work everywhere.
- **Everything has a stable `id`.** That is what the URL fragment reflects
  (`/#/scope/modem_top.rx_top.sync`) and what the cache is keyed on.
- **Bus bundles are explicit in the IR**, not inferred at render time. The
  backend applies bundling rules once; the frontend just draws.
- **Source locations are end-to-end.** Every element has a `loc`; the
  frontend always knows where to jump. `LogicRegion.loc` is a full span,
  so we can match Yosys cells by `src` attribute at level 3.
- **Layouts are precomputed per detail level.** Swapping detail is a
  cache lookup, not a layout run.
- **Forward-compatible with VHDL.** `Module`, `Port`, `Net`, `LogicRegion`
  are generic enough that a future `ghdl` or `nvc` frontend can emit the
  same IR (VHDL `process` maps cleanly to `LogicRegion`).

---

## 7. Parsing & elaboration pipeline

```
[TOP file or manifest]
        │
        ▼
┌──────────────────┐
│  FileResolver    │   Autodiscover sources (see §8)
└────────┬─────────┘
         │  list of .sv/.svh/.v + defines + include dirs
         ▼
┌──────────────────┐
│  slang driver    │   pyslang: create Compilation, add sources,
│                  │   elaborate, walk hierarchy
└────────┬─────────┘
         │  slang::Compilation + AST
         ▼
┌──────────────────┐
│  IR builder      │   For each module, collect:
│                  │    • InstanceSymbol            → Instance
│                  │    • ProceduralBlockSymbol     → LogicRegion
│                  │    • ContinuousAssignSymbol    → LogicRegion
│                  │    • GenerateBlockSymbol       → (recurse)
│                  │   For each LogicRegion derive reads/writes by
│                  │   walking the AST (LHS refs = writes; RHS refs
│                  │   = reads; clock = first posedge/negedge ref).
│                  │   Apply bus bundling / naming heuristics.
└────────┬─────────┘
         │  Project IR (Pydantic) — instances + logic-regions + nets
         ▼
┌──────────────────┐
│  Layout service  │   Precompute ELK layouts for COMPACT and DETAILED
│                  │   levels per module. GATES layouts computed lazily
│                  │   on request (after a Yosys run; see §7.2).
└────────┬─────────┘
         │
         ▼
   cache + API + frontend

   ─── on-demand, per (module, "gates" request) ────────────
┌──────────────────┐
│  Yosys driver    │   read_slang → hierarchy -top M (NO flatten) →
│                  │   proc → opt_clean → write_json. Parse JSON,
│                  │   bucket $-cells by `src` attribute into their
│                  │   source LogicRegion. Keep user-module cells as
│                  │   Instance references.
└────────┬─────────┘
         │  per-region cell lists + gate-level sub-graphs
         ▼
    layout cache (level "gates")
```

Key decisions:

- We use **pyslang in-process**, not the `slang` CLI. Going through CLI JSON
  is wasteful on large designs (the AST dump for a 30k-line design is
  ~200MB of JSON; in-process we walk it directly). The `slang` CLI is still
  useful for `rtlviewer doctor` and for users to debug parse errors.
- Elaboration is **scoped to one top at a time**. If the user's project has
  multiple independent tops (e.g. one synthesizable top and one simulation
  top), each is a separate IR.
- Errors are **tolerant by default**: parse errors in unused files are
  logged but don't abort elaboration. The web UI has an "Elaboration log"
  panel that shows all `slang` diagnostics with links to source.
- **Generate blocks** are preserved in the IR with their loop index; the
  tree collapses them but users can expand.

### 7.1 Extracting `LogicRegion`s from slang

Concretely, for each `ModuleInstanceSymbol` in the elaborated design, we
walk its body (a `StatementBlockSymbol`) and produce a `LogicRegion` per:

- `ProceduralBlockSymbol` with `procedureKind ∈ {AlwaysFF, AlwaysComb,
  AlwaysLatch, Always}`
- `ContinuousAssignSymbol` — adjacent `assign`s that drive the same
  target optionally coalesced into one region
- `GenerateBlockSymbol` whose body contains any of the above (we recurse;
  the generate block becomes the enclosing region's parent)

We intentionally **skip** `initial`/`final` for the on-canvas view (they're
simulation-only); they still appear in the inspector as annotations.

For each region we compute:

- **`reads`** — union of all `NamedValueSymbol` references under RHS
  expressions, filtered to names that resolve to nets/variables of the
  enclosing module (not parameters/constants).
- **`writes`** — union of all LHS references (left side of non-blocking,
  blocking, and continuous assigns).
- **`clock`** — if `procedureKind == AlwaysFF`, the signal from the first
  `EdgeControl` in the timing control (`posedge clk` → `clk`).
- **`reset`** — heuristic: inside the clock's `always_ff`, a net that
  controls the conditional branch at the top of the block (typical
  `if (rst) … else …` pattern). We tag it but never require it.

### 7.2 Yosys integration for `gates` detail

Triggered lazily per module when a scope is viewed at detail level 3 (or
when a single region is "exploded"). The driver:

1. Runs `pyslang`-equivalent `slang --ast-json` on the project sources is
   *not* sufficient for Yosys — Yosys needs its own read. We invoke:
   ```tcl
   read_slang -I <incs> -D <defines> -top <M> <sources>
   hierarchy -check -top M       # keep children as blackboxes
   proc
   opt_clean -purge
   write_json <out.json>
   ```
   (When `read_slang` isn't available, fall back to `read_verilog -sv` or
   Synlig's `read_systemverilog`.)
2. Parses `<out.json>`. Each cell has optional attributes including `src`
   of the form `"file:L1.C1-L2.C2"`.
3. For each `LogicRegion` in the module, selects primitive cells
   (`type` starts with `$`) whose `src` span is contained in the
   region's `loc`. Stores the list of cell IDs in
   `LogicRegion.synth_cells`.
4. User-module cells (type = some module in our IR) are correlated with
   `Module.instances` by Yosys cell name. No gate-level rendering needed
   — we just reuse the Instance block.
5. Runs ELK layout on the combined graph (instances + exploded regions)
   with `hierarchyHandling: INCLUDE_CHILDREN` so cluster interiors
   participate in the overall layered routing.

**Cache key** for this step: `sha256(module_name || source_hash ||
defines || yosys_version || synlig_version || grouping_preset)`.

Fail-soft: if Yosys errors out on a module (common for modules using
unsupported SV features like parameterized interfaces), we keep levels 1
and 2 working and show a small diagnostic badge on each logic-region block
explaining why `gates` is unavailable (with a link to the Yosys log).

---

## 8. File & project resolution

A real user types `rtlviewer rtl/modem_top.sv`. Nothing else. We need to
find everything else. The resolver tries, in order:

1. **Explicit manifest.** If `--manifest foo.f` or a `rtlviewer.yaml` is
   found in an ancestor directory, use it verbatim.
2. **Filelist autodiscovery.** Look for `filelist.f`, `sources.f`, `*.vc`
   in the project root and the `--top`'s directory.
3. **Heuristic walk.**
   - Find the project root: walk up from the top file until we hit a
     directory containing `.git`, `pixi.toml`, `rtlviewer.yaml`,
     `.sv-lang.yml`, or `fusesoc.conf`.
   - Collect every `*.sv`, `*.svh`, `*.v`, `*.vh` beneath the root,
     excluding `build/`, `.pixi/`, `node_modules/`, `sim_models/`,
     `*_tb/`, and anything in `.gitignore`.
   - Feed them all to `slang` with `--single-unit`; slang's driver
     will pick up packages and interfaces automatically.
4. **Missing-module loop.** If elaboration reports missing modules, scan
   `$PATH`-style include heuristics: `name → name.sv`, `name → **/name.sv`,
   and re-elaborate. Repeat up to N times (default 5).
5. **Ask the user.** If we still can't find `foo_pkg`, the web UI surfaces
   a "missing modules" banner with a file picker to manually point us at
   the sources, and we remember the choice in `.rtlviewer/project.json`.

`rtlviewer.yaml` format:

```yaml
top: modem_top
defines:
  SYNTHESIS: 1
  IS_MASTER: 1
include_dirs:
  - rtl/common
  - rtl/include
sources:
  - rtl/**/*.sv
  - rtl/**/*.svh
exclude:
  - rtl/sim_models/**
  - rtl/**/*_tb.sv
libraries:
  - name: xpm
    path: external_ip/xpm
```

### 8.1 Filelist normalization

`.f` files may contain `+incdir+`, `-y`, `+define+`, quoted paths, and
relative paths. We parse them robustly and re-emit a canonical list for
the cache key, so a syntactic shuffle of the filelist doesn't invalidate
cache.

---

## 9. Backend API

All endpoints are prefixed `/api/v1`. JSON bodies are Pydantic-validated.
Long-running work (elaboration, synthesis) streams progress over a
WebSocket, but has a polling REST fallback for firewalled environments.

### REST

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health` | Liveness + tool versions |
| `POST` | `/projects` | Create a project from a top file / manifest / YAML |
| `GET` | `/projects` | List loaded projects |
| `GET` | `/projects/{pid}` | Project metadata |
| `DELETE` | `/projects/{pid}` | Unload project |
| `POST` | `/projects/{pid}/reelab` | Re-elaborate (after source change) |
| `GET` | `/projects/{pid}/ir` | Full IR dump (use sparingly; prefer scoped) |
| `GET` | `/projects/{pid}/modules` | Flat list of modules |
| `GET` | `/projects/{pid}/modules/{mod}` | One module's IR |
| `GET` | `/projects/{pid}/scope/{inst_path}?detail=compact\|detailed\|gates` | Scope-centric view: module IR + precomputed layout for the requested detail level |
| `POST` | `/projects/{pid}/synth/{mod}` | Kick off Yosys lowering of module `mod` (blackbox children); returns job id |
| `GET` | `/projects/{pid}/synth/{job_id}` | Job status + result (netlist JSON, per-region cell map, grouped clusters) |
| `POST` | `/projects/{pid}/explode` | Explode a single `LogicRegion`; returns its cluster sub-graph (triggers synth if cold) |
| `GET` | `/projects/{pid}/source?file=…&line=…` | Read a source file (with line anchors) |
| `POST` | `/projects/{pid}/open-in-editor` | Launch `$EDITOR` on (file, line) on the *server* host |
| `GET` | `/projects/{pid}/search?q=…` | Fuzzy search modules / instances / nets / files |
| `GET` | `/projects/{pid}/diagnostics` | slang + yosys diagnostics |

### WebSocket

- `GET ws://…/api/v1/projects/{pid}/events` — a multiplexed event stream:
  - `{type: "progress", stage: "elab", pct: 0.42, msg: "…"}`
  - `{type: "log", level: "warning", file, line, text}`
  - `{type: "ir.updated"}` (tells the frontend to refetch)
  - `{type: "synth.done", job_id, module}`

### Caching & invalidation

Backend cache lives in `<project_root>/.rtlviewer/cache/`:

```
cache/
  ir/
    <hash>.json                       # elaborated project IR (all modules)
  layout/
    <module_hash>/compact.json        # ELK result for level 1
    <module_hash>/detailed.json       # ELK result for level 2
    <module_hash>/gates.json          # ELK result for level 3 (cached after first explode)
  synth/
    <module_hash>/netlist.json        # Yosys JSON (shared across scopes)
    <module_hash>/region-map.json     # {region_id → [cell_ids]}
    <module_hash>/netlistsvg.svg      # optional, only if user uses that renderer
    <module_hash>/meta.json           # tool versions, stderr, timing
  source_mtimes.json
```

Hash keys:

- **IR:**           `sha256(canonical_filelist || defines || include_dirs || slang_version)`
- **Layout:**       `sha256(module_IR || detail_level || bundling || gate_grouping)`
- **Synth:**        `sha256(module_name || module_source_hash || defines || yosys_version || synlig_version)`

On project load we mtime-scan sources and invalidate any cache entry
whose contributing files changed. `gates.json` and `netlist.json` are
keyed per-module, so changing one module doesn't bust the gate cache of
its unchanged siblings.

---

## 10. Frontend architecture

Top-level component tree:

```
<App>
  <Shell>
    <TopBar>               ← breadcrumbs, search (⌘K), detail-level control
    <SidebarLeft>          ← <HierarchyTree>, <ProblemsPanel>
    <MainArea>
      <Canvas>             ← THE canvas (React Flow + ELK). Renders
                              instances + logic-regions at the current
                              detail level; logic-regions can be exploded
                              in place.
    <SidebarRight>
      <Inspector>          ← details of selected element
    <BottomPane>
      <SourcePreview>      ← Monaco, read-only, follows selection
      <LogPanel>           ← streamed from WS
```

### 10.1 State model (Zustand)

```ts
type DetailLevel = "compact" | "detailed" | "gates";

type AppState = {
  projectId: string | null;
  ir: Project | null;                 // lazily hydrated per-scope
  currentScope: string;               // dotted instance path
  selection: Selected | null;         // module | instance | region | port | net
  breadcrumbs: string[];

  // Detail control — per-scope, not a global view mode
  detailByScope: Record<string, DetailLevel>;
  explodedRegions: Set<string>;       // region IDs exploded even below `gates` level
  bundling: "auto" | "off";
  gateGrouping: "readable" | "raw";   // netlistsvg-style grouping inside clusters

  logs: LogEntry[];
  search: { query: string; results: SearchHit[] };

  // actions
  goTo(scope: string): void;
  up(): void;
  select(sel: Selected | null): void;
  setDetail(scope: string, level: DetailLevel): void;
  explodeRegion(regionId: string): Promise<void>;   // triggers Yosys job if cold
  collapseRegion(regionId: string): void;
  openInEditor(loc: SourceLoc): Promise<void>;
};
```

### 10.2 Canvas details

The canvas is a single React Flow instance whose nodes come in two
primary shapes:

- **`<InstanceNode>`** — solid border, module-name header badge. Handles
  (ports) on N/S/E/W per `portConstraints: FIXED_ORDER`. Double-click =
  descend scope.
- **`<LogicRegionNode>`** — dashed border, `λ` icon, label from
  `LogicRegion.label`. Inputs = `reads`, outputs = `writes` (computed by
  backend). Double-click = explode: the node is replaced on the canvas by
  a **`<RegionCluster>`** whose children are `<GateNode>`s laid out
  inside the cluster via ELK's `INCLUDE_CHILDREN`. The dashed border of
  the cluster preserves the visual correspondence to the original RTL
  block.

All three node types participate in one ELK pass — no separate "schematic
canvas" code path. Edges are typed `bus` or `wire`; bundles render as
thicker strokes with a mid-edge label and hover-expand.

- Selection is reflected everywhere (tree, canvas, inspector, source) via
  Zustand — no prop drilling.
- Mini-map shown when node count > 30.
- Exploded cluster boundaries are always visible so the user never loses
  the "this set of gates = this `always_ff` block" mapping.
- When `detailByScope[scope] === "gates"`, every `LogicRegion` is
  implicitly exploded; `explodedRegions` persists across level changes so
  a user who explodes one region and then drops back to `detailed` keeps
  that region's gates visible.

### 10.3 Gate renderers

Two pluggable renderers for the contents of a region cluster (not for
the scope as a whole — the scope itself is always our native React Flow
layout):

```ts
interface GateClusterRenderer {
  render(cells: YosysCell[], nets: YosysNet[]): Promise<ClusterRenderResult>;
}

class ReactFlowGateRenderer implements GateClusterRenderer { … }     // default
class NetlistSvgGateRenderer implements GateClusterRenderer { … }    // optional
```

The React Flow renderer is the default because it unifies selection,
hover, and source-linkage with the rest of the canvas. The netlistsvg
renderer is available for users who prefer its traditional schematic
aesthetic; it produces an SVG blob which we mount inside a foreign-object
at the cluster's position.

### 10.4 Editor integration (jump-to-source)

Two paths:

1. **Server-side launch** (default): the frontend POSTs to
   `/api/v1/projects/{pid}/open-in-editor` with `{file, line}`. The backend:
   - Uses `$RTLVIEWER_EDITOR` if set, else `$VISUAL`, else `$EDITOR`.
   - Known IDE shortcuts: `code --goto file:line:col`,
     `cursor --goto file:line:col`, `subl file:line`, `idea --line N file`,
     `vim +N file` (via `$TERMINAL` in a new window on macOS/Linux),
     `hx file:N`.
   - Falls back to `open` / `xdg-open` / `start`.
2. **Client-side URI** (optional, user opt-in): a setting that makes clicks
   emit `vscode://file/{abs_path}:line`, `cursor://file/…`, etc. Useful
   when running the server on a remote box.

Setting lives in `~/.config/rtlviewer/config.toml`:

```toml
[editor]
command = "cursor"          # or "code", "subl", "vim", ...
args = ["--goto", "{file}:{line}:{col}"]
uri = "auto"                # "auto" | "always" | "never"
```

---

## 11. Handling scale

The reference design is 32k LOC / 105 files / ~104 top-level declarations;
a serious SoC can be 10× that. What keeps us fast:

- **Elaboration happens once, cached on disk**, keyed by content hashes.
  Warm startup on a 1M-LOC design should be sub-second.
- **The frontend never receives the full flat IR.** It pulls the IR for the
  current scope (and its immediate children for the tree) lazily.
  `/scope/{path}` is O(size of one module), not O(project).
- **Layout is precomputed server-side** and cached. The frontend only
  re-lays out on user-initiated edits (collapse, un-bundle).
- **The canvas is virtualized.** React Flow already virtualizes viewport
  rendering; we additionally hide ports on nodes outside the viewport at
  extreme zoom-outs.
- **Yosys is opt-in, per module, and children-as-blackboxes.** We never
  flatten; lowering one module never cascades into its submodules' RTL.
- **Gate-level data is cached per module**, shared across all scopes that
  instantiate it. Ten instances of `channel_equalizer` across a design =
  one Yosys run, ten cluster renderings from the same JSON.
- **Compact mode coalesces logic regions** so scopes with hundreds of
  tiny `assign`s don't explode the canvas at the top level.
- **Source files are served range-GET'd.** Monaco loads only the visible
  window when files exceed 5k lines.

Perf budgets (targets, validated with the reference modem):

| Operation | Target |
|---|---|
| Cold start → first canvas paint | ≤ 3s |
| Warm start (cache hit) → first canvas paint | ≤ 500ms |
| Scope switch (descend / ascend) | ≤ 100ms |
| Leaf synth (small module) | ≤ 5s |
| Search across hierarchy | ≤ 50ms |

---

## 12. Testing strategy (and how the agent closes the loop on itself)

RTL Viewer's correctness is largely **visual**. A passing unit test that
says "the layout engine returned 42 nodes" means nothing if those nodes
overlap, their labels get clipped, or the edges route through them. And
because this project is being built primarily by an AI coding agent
without a human re-checking every render, the tooling **must let the
agent see its own work and judge it** — take a screenshot, inspect it,
iterate. If the agent can't close that loop, layout quality will rot
silently.

This section is the plan for how that loop works end-to-end.

### 12.1 What "closing the loop" requires

Three capabilities, in order of increasing importance:

1. **Automated interaction.** Drive the UI from scripts: load a project,
   navigate scopes, set the detail level, explode a region, click a
   port. No manual clicking.
2. **Visual observation.** Produce deterministic PNG screenshots that
   the agent can read back (the agent's file-read tool accepts PNGs
   as images, so anything written under `tests/` can be visually
   inspected by the next turn of the agent).
3. **Structural assertions.** Machine-checkable properties so layout
   bugs fail the build even when the agent's vision call happens to
   miss them: "no two node bounding boxes overlap," "every label fits
   its node," "no edge crosses a non-endpoint node," "every IR net has
   a rendered handle."

(3) is the most important of the three. Screenshots are necessary but
not sufficient: a subtle overlap might look fine at a glance but break
readability. Hard geometric invariants catch those without judgment.

### 12.2 Test pyramid

```
                 ┌───────────────────────────┐
                 │ Perf & scale benchmarks   │  pixi run perf (slow, main only)
                 └───────────────────────────┘
           ┌──────────────────────────────────────┐
           │ E2E + visual regression (Playwright) │  pixi run test-visual
           │ — screenshots of real flows          │
           │ — axe-core a11y baseline             │
           └──────────────────────────────────────┘
       ┌──────────────────────────────────────────────┐
       │ Layout auditor (DOM geometry)                │  pixi run test-audit
       │ — no-overlap, no-clip, no-through invariants │     (headless browser, no screenshots)
       └──────────────────────────────────────────────┘
    ┌─────────────────────────────────────────────────────┐
    │ Storybook stories + interaction tests (Vitest/RTL)  │  pixi run test-stories
    │ — every node/panel component at every state         │
    └─────────────────────────────────────────────────────┘
  ┌────────────────────────────────────────────────────────────┐
  │ Backend unit + integration (pytest, syrupy, hypothesis)    │  pixi run test-be
  │ — IR builder, resolver, yosys bucketing, endpoints         │
  └────────────────────────────────────────────────────────────┘
```

Each layer is faster, cheaper, and runs more often than the one above.
The inner dev loop (seconds) is the bottom two; the agent-iteration
loop (tens of seconds) is layers 2–4; CI runs everything.

### 12.3 Backend tests (Python / pytest)

All backend logic is pure-data transformation, which makes it easy:

- **Unit** — IR builder given a hand-crafted slang AST, file resolver,
  bundling heuristics, Yosys `src`-span → `LogicRegion` bucketing,
  net-endpoint resolver.
- **Snapshot** — `syrupy` golden files for Project IR JSON. Every
  fixture design has a committed `fixture.ir.json` that a test verifies
  byte-for-byte. Easy to regenerate (`pytest --snapshot-update`),
  easy to diff in PRs.
- **Property** — `hypothesis` generators produce small random SV
  modules (1–10 instances, 1–5 logic regions, random port widths) and
  assert round-trip invariants: every endpoint resolves, every region
  has ≥1 read or ≥1 write, clock detection never false-positives on an
  `always_comb`, IR is serializable and re-parseable.
- **Integration** — `httpx.AsyncClient` against the FastAPI app with a
  real `pyslang` run against fixtures. Exercises the full
  `/scope/{path}?detail=…` code path including layout precomputation.
- **Yosys fixture cache** — committed golden `netlist.json` outputs for
  fixture modules so tests aren't sensitive to Yosys version bumps;
  the live Yosys path is exercised separately in a single
  `test_yosys_smoke` that's allowed to skip if `yosys` isn't on PATH.

### 12.4 Frontend unit + component tests (Vitest + RTL)

- Stores (Zustand), hooks, pure IR-transform functions, ELK adapters.
- Fast: `pnpm test --watch` on save. Agent's tightest feedback loop
  when editing non-visual logic.
- No DOM layout assertions here (that's the auditor's job) — just
  logic.

### 12.5 Storybook — the agent's visual sandbox

Every visual primitive (`<InstanceNode>`, `<LogicRegionNode>`,
`<RegionCluster>`, `<GateNode>`, `<Inspector>`, `<HierarchyTree>`, edge
variants, port variants, bundle variants) gets a Storybook story per
interesting state.

Why Storybook specifically:

- **One place, many states.** When iterating on `<InstanceNode>`'s
  port layout, the agent looks at "40 ports", "1 port", "long name",
  "tiny name", "generate-index badge", "black-box module" all at once.
- **Stable URLs.** Each story has a URL (`/iframe.html?id=…`). The
  Playwright visual harness enumerates them and screenshots each.
- **Interaction tests.** `@storybook/test` drives a story
  (`await userEvent.click(...)`) and asserts DOM state. These run in
  Vitest, not a browser, so they're fast.

Storybook is built as part of CI and served statically. Baseline
screenshots of every story are committed. A PR that unintentionally
changes any node's appearance fails visual diff, forcing an explicit
baseline update.

### 12.6 Playwright — E2E and visual regression

For flows that span backend + frontend (the product, not individual
components), we use `pytest-playwright` from Python so test fixtures
can share backend state with the pytest backend suite.

Every critical user flow has a scripted test:

- `test_blinky_boot.py` — `rtlviewer examples/blinky/top.sv` → canvas
  paints → screenshot.
- `test_mixed_scope.py` — load the mixed-scope fixture → see instances
  + logic regions on canvas → detail slider 1→2→3 → screenshot at each.
- `test_descend.py` — double-click instance → breadcrumb updates →
  canvas shows child scope → screenshot.
- `test_explode_region.py` — double-click logic-region → cluster
  appears with gate sub-graph → screenshot.
- `test_jump_to_source.py` — Cmd-click a port → backend receives
  `open-in-editor` call with the right (file, line) — verified via a
  fake-editor script set as `$RTLVIEWER_EDITOR` that logs its args.
- `test_search.py` — ⌘K → type → result highlights → navigates.
- `test_bus_bundling.py` — AXIS-named bundle renders as single edge,
  hover expands → screenshot.

Screenshots are PNGs under `tests/visual/__baselines__/<test>.png` and
are the source of truth for how the UI should look on the canonical
environment (Linux headless Chromium, bundled fonts).

Visual diff is built into Playwright via
`expect(page).toHaveScreenshot()`; failures write a side-by-side
`actual / expected / diff` triptych under `tests/visual/failures/`
that the agent can read as images and decide whether the change was
intentional.

### 12.7 The layout auditor (no-screenshot invariants)

This is the test layer the user explicitly cares about — "blocks
don't overlap, text doesn't clip." It runs in Playwright but does not
take screenshots. Instead it queries the rendered DOM and runs pure
geometric assertions.

For every fixture scope at every applicable detail level:

- **Node non-overlap.** For every pair of rendered nodes (instance,
  logic-region, exploded cluster, gate), AABB intersection area must
  be 0 (strict).
- **Label containment.** Every text node's bounding box must be
  inside its parent node's content box, with at least a 2px padding
  on all sides. Measured via `Range.getBoundingClientRect()` (handles
  wrapping and ellipsis).
- **Port placement.** Every port handle's center must lie within
  ±1px of its parent node's edge; no port handle floats inside the
  node or outside it.
- **Edge hygiene.** Every edge's SVG path, sampled at 32 points
  along its length, stays outside the bounding box of every node
  that is not one of its two endpoints. A small tolerance (configurable,
  default 4px) applies near the endpoints for the handle nub.
- **IR ↔ DOM fidelity.** Every `Net` in the current scope's IR has a
  corresponding rendered edge; every `Port` has a rendered handle;
  every `Instance` and `LogicRegion` has a rendered node. Missing
  or extra DOM elements vs. IR are hard errors.
- **Reachability.** From any port, a depth-first traversal of
  connected edges reaches every endpoint the IR claims it's connected
  to. Catches edges that render but connect to the wrong handles.

Failures produce a JSON report listing the violating element IDs,
their bounding boxes, and a screenshot of the offending scope with
violations outlined in red — so when the agent's vision read misses a
subtle overlap, the auditor still surfaces it concretely.

The auditor runs on **every** committed fixture at **every** valid
detail level as part of the PR gate. If a layout change doesn't
break these invariants it's at least structurally sound, even if the
agent's aesthetic judgment is off.

### 12.8 Deterministic rendering (prerequisite for all visual tests)

Everything above relies on the UI producing the same DOM and the same
pixels given the same IR. We enforce determinism by construction:

- **Fonts** — Inter (sans) and JetBrains Mono (code) are bundled in
  the frontend bundle via `@fontsource` and served locally. Fallback
  font is explicit in CSS (`system-ui` is forbidden in component
  styles). Font-display is `block` in test mode to avoid FOUT.
- **Animations** — a global `html[data-test] *, html[data-test] *::before,
  html[data-test] *::after { animation: none !important; transition:
  none !important; }` rule is applied when the app detects a `?test=1`
  query param or the `RTLVIEWER_TEST=1` env var.
- **Stable IDs** — every React Flow node/edge ID is derived
  deterministically from the IR (`inst:<dotted.path>`, `net:<id>`,
  `rgn:<id>`, `gate:<yosys_cell_name>`). No `useId()`, no UUIDs, no
  counters.
- **No wall-clock in UI** — `new Date()`, `performance.now()` are
  allowed in telemetry but never in visible text. A grep-level
  lint rule catches this.
- **Deterministic layout** — ELK is configured with
  `randomSeed: 1` and called on a sorted-by-ID node/edge list so
  any upstream set/map iteration-order variation is neutralized.
- **Layout-ready signal** — the canvas sets `data-layout-ready="1"`
  on a root element when ELK has finished and React Flow has
  painted. Every visual test awaits `await page.locator(
  '[data-layout-ready="1"]').waitFor()` before screenshotting.
- **No Math.random in layout code** — enforced by an ESLint rule on
  the `src/canvas/**` tree.

These are cheap to do up-front; retrofitting them later is a
nightmare, so they go in during M0.

### 12.9 The agent visual-dev loop (concrete)

When I'm iterating on the canvas renderer, this is the shell loop:

```bash
# One-time, or after a dep change
pixi install

# The hot loop (used by the agent every turn it edits UI code)
pixi run visual         # boots backend with fixture, runs scripted flows,
                        # writes PNGs to tests/visual/current/<flow>.png
                        # and tests/visual/current/<flow>.report.json
                        # (auditor results)

# Agent reads PNGs via its file-read tool (Claude vision);
# if it looks right and report.json is clean:
pixi run visual-update  # promotes tests/visual/current/ → __baselines__/

# Otherwise iterate on code and re-run.
```

Key properties that make this work for an unsupervised agent:

1. `pixi run visual` is **non-interactive and terminates** — no
   dev-server hang; it starts backend, runs, tears down, exits.
2. Outputs are at **stable paths** so the agent knows what to read
   between turns.
3. `report.json` is machine-parseable: `{ violations: [...] }`. The
   agent prioritizes fixing hard violations before looking at the
   screenshots.
4. All animations are disabled (see §12.8) so a fixed-duration
   `waitForSelector([data-layout-ready])` is sufficient — no
   `sleep(2)` hacks.

### 12.10 Fixture gallery

Fixtures are first-class and live in `examples/` alongside user-facing
examples. Each has `<fixture>.sv`, optional `rtlviewer.yaml`, expected
`fixture.ir.json` (for backend snapshot tests), and a list of scripted
visual flows in `fixture.test.yaml`.

Starter set:

| Fixture | Purpose |
|---|---|
| `blinky` | Smallest sanity check: one module, one counter, one output. |
| `fifo_with_glue` | One submodule + one inline `always_ff` + one `assign`. The minimum case that proves mixed-scope rendering works. |
| `axi_streaming_counter` | Bus bundling stress: AXIS-named signals that should auto-bundle. |
| `mixed_scope_receiver` | Purpose-built mini-model of `receiver_ps_top`: 3 submodules + 4 inline regions + 1 generate block. Tests the flagship hybrid render. |
| `wide_module` | One module with 200 ports; tests port overflow + scrolling. |
| `deep_hierarchy` | 8 levels deep, 1 instance per level; tests descend/ascend perf. |
| `parameterized_variants` | Same module instantiated 3× with different params; tests variant collapsing. |
| `picorv32` | Public RISC-V core, ~2k LOC. Realistic small-design stress. |
| `corundum_nic` (opt-in) | ~300k LOC, excluded from the default test run; used for perf benchmarking. |

Synthetic fixture generator — `python tools/gen_fixture.py mesh --rows
5 --cols 5` — produces deterministic stress tests for layout on
demand.

### 12.11 Accessibility baseline

A11y matters for a professional tool and is cheap to guard. We run
`@axe-core/playwright` against Storybook stories and the main app,
fail on any new *serious* or *critical* violation, and track *minor*
violations as allowed warnings. Keyboard-only navigation is exercised
in a dedicated `test_keyboard_only.py` flow (Tab, ↑/↓ in tree, `/` to
search, `u`/`[`/`]` to navigate).

### 12.12 Performance testing

`pixi run perf` runs a benchmark suite on `main` only (not every PR):

- Cold elaboration time for the canonical mixed-scope fixture, picorv32,
  and corundum_nic.
- Scope-switch latency (IR already cached) median/p95.
- Cold and warm layout time per detail level.
- Memory high-water mark for elaboration.

Results land in `bench/history/<sha>.json`; a tiny dashboard page
(served by the backend at `/perf` in dev builds) renders them over
time. A 2× regression on any tracked metric fails the run.

### 12.13 CI matrix

GitHub Actions:

- **`lint`** — `ruff`, `eslint`, `prettier --check`, `tsc --noEmit`.
- **`test-be`** — pytest on Linux + macOS.
- **`test-fe`** — Vitest + Storybook interaction tests on Linux + macOS.
- **`test-audit`** — layout auditor, Linux only (baseline env).
- **`test-visual`** — Playwright visual regression, Linux only. On
  macOS the same tests run in a *no-baselines* smoke mode that just
  asserts "no errors"; only Linux updates baselines.
- **`perf`** — `main` only, cron-scheduled daily.

Baseline PNG updates always come in their own PR titled `visual:`
with the new baselines attached as artifacts, so reviewers can click
through them explicitly. Non-visual PRs must not touch `__baselines__/`.

### 12.14 Added dependencies (pinned in `pixi.toml` / `package.json`)

```toml
# pixi.toml — new in the [feature.dev.pypi-dependencies] table
pytest-playwright = ">=0.5"
syrupy = ">=4.7"
hypothesis = ">=6.110"
pillow = ">=10"             # PNG diffing helper
```

```json
// frontend/package.json — new devDependencies
"@playwright/test": "^1.47",
"@storybook/react-vite": "^8.3",
"@storybook/test": "^8.3",
"@axe-core/playwright": "^4.10",
"vitest": "^2.1",
"@testing-library/react": "^16.0",
"@testing-library/user-event": "^14.5"
```

Pixi tasks added:

```toml
[tasks]
# Existing: dev, test, lint, ci, ...
test-be         = "pytest backend/tests"
test-fe         = { cmd = "pnpm test",              cwd = "frontend" }
test-stories    = { cmd = "pnpm test-storybook",    cwd = "frontend" }
test-audit      = "pytest tests/audit"
test-visual     = "pytest tests/visual"
visual          = "python -m rtlviewer.testkit.visual_loop"   # agent's loop
visual-update   = "python -m rtlviewer.testkit.visual_loop --update"
perf            = "python -m rtlviewer.testkit.perf"
```

### 12.15 Non-goals for testing (v1)

- **Cross-browser visual baselines.** We snapshot Chromium only.
  Firefox/Safari get smoke tests ("app loads, no console errors")
  but not pixel baselines.
- **Mobile viewport baselines.** Mobile is not a target audience.
- **Simulation correctness.** Not a simulator.
- **Timing / area regression.** Not a synthesizer.

---

## 13. Security model

This is a developer tool that runs locally by default (`127.0.0.1`). Still:

- **No file-system access outside the project root.** All path inputs are
  canonicalized and checked against the resolved project root before
  being passed to slang / yosys / editor.
- **No arbitrary shell.** `open-in-editor` has a small allowlist of
  supported commands and templated argument strings; users opt-in to new
  editors via config. We never pass user-provided strings straight to a
  shell.
- **Subprocess sandboxing.** slang, yosys, and verilator are spawned with
  `cwd=<project_root>`, `PATH=<pixi env>`, and a resource limit (RLIMIT_AS)
  to prevent runaway memory from a malicious file.
- **CORS off, CSRF token required** for state-changing endpoints when bound
  to a non-loopback interface. `--host 0.0.0.0` prints a warning.
- **WS origin check.** Only allow the configured frontend origin.

This is not a hardened multi-tenant service, but it's safe to run on a
shared dev server inside a trusted network.

---

## 14. `pixi` environment

The repo ships a `pixi.toml` that fully describes the toolchain.

```toml
[project]
name = "rtl-viewer"
version = "0.1.0"
description = "Open-source, vendor-agnostic SystemVerilog/RTL viewer"
channels = ["conda-forge"]
platforms = ["osx-arm64", "osx-64", "linux-64"]

[dependencies]
python = ">=3.12,<3.13"
nodejs = ">=20,<21"
pnpm = ">=9"
yosys = ">=0.40"
verilator = ">=5.020"
git = "*"

[pypi-dependencies]
pyslang = ">=10.0"
fastapi = ">=0.115"
"uvicorn[standard]" = ">=0.30"
pydantic = ">=2.8"
httpx = ">=0.27"
typer = ">=0.12"
rich = ">=13"

[feature.dev.dependencies]
ruff = ">=0.6"

[feature.dev.pypi-dependencies]
pytest = ">=8"
pytest-asyncio = ">=0.23"
playwright = ">=1.46"

[environments]
default = ["dev"]

[tasks]
install-fe     = { cmd = "pnpm install",                 cwd = "frontend" }
dev-fe         = { cmd = "pnpm dev",                     cwd = "frontend", depends-on = ["install-fe"] }
build-fe       = { cmd = "pnpm build",                   cwd = "frontend", depends-on = ["install-fe"] }
dev-be         = { cmd = "uvicorn rtlviewer.server.app:app --reload --port 8765" }
dev            = { depends-on = ["dev-fe", "dev-be"] }
test           = { depends-on = ["test-be", "test-fe"] }
test-be        = "pytest backend/tests"
test-fe        = { cmd = "pnpm test",                    cwd = "frontend" }
lint           = { depends-on = ["lint-be", "lint-fe"] }
lint-be        = "ruff check backend"
lint-fe        = { cmd = "pnpm lint",                    cwd = "frontend" }
doctor         = "python -m rtlviewer.cli doctor"
ci             = { depends-on = ["lint", "test", "build-fe"] }
```

A contributor runs exactly this:

```bash
git clone … && cd rtl-viewer
pixi install
pixi run dev
```

and has a hot-reloading backend + Vite dev server in ~60s.

For end users we also publish:

- `pipx install rtlviewer` — thin Python wheel that bundles the built
  frontend as package data and shells out to the user's own Yosys /
  Verilator (if present), with a graceful error prompting them to install
  via pixi if missing.
- `pixi global install rtlviewer` — preferred install, ships the full
  toolchain.
- Single-file binary via `pyoxidizer` or `pex` as a stretch goal.

---

## 15. Repository layout

```
rtl-viewer/
├── docs/
│   ├── design.md               ← this file
│   ├── architecture/
│   │   ├── ir-schema.md
│   │   ├── elaboration.md         ← slang → IR, including LogicRegion extraction
│   │   ├── layout.md              ← ELK config, detail levels, bundling
│   │   └── yosys-lowering.md      ← per-module Yosys flow, src-span bucketing
│   └── user-guide/
│       ├── cli.md
│       ├── project-config.md
│       └── troubleshooting.md
├── backend/
│   ├── pyproject.toml
│   └── rtlviewer/
│       ├── __init__.py
│       ├── cli.py                   # typer entry point
│       ├── config.py
│       ├── server/
│       │   ├── app.py               # FastAPI app factory
│       │   ├── routes/
│       │   │   ├── projects.py
│       │   │   ├── scope.py
│       │   │   ├── synth.py
│       │   │   ├── source.py
│       │   │   └── editor.py
│       │   └── ws.py
│       ├── ir/
│       │   ├── models.py            # Pydantic models
│       │   ├── builder.py           # slang AST → IR
│       │   └── bundling.py
│       ├── elab/
│       │   ├── slang_driver.py
│       │   └── verilator_fallback.py
│       ├── synth/
│       │   ├── yosys_driver.py
│       │   └── synlig.py
│       ├── layout/
│       │   └── elk.py               # shells out to node
│       ├── resolve/
│       │   ├── file_resolver.py
│       │   ├── manifest.py
│       │   └── project_yaml.py
│       ├── cache/
│       │   └── store.py
│       ├── editor/
│       │   └── launcher.py
│       ├── testkit/                 # agent-facing test tooling (see §12)
│       │   ├── __init__.py
│       │   ├── visual_loop.py       # `pixi run visual` entrypoint
│       │   ├── fixtures.py          # fixture loader
│       │   └── auditor.py           # DOM-geometry invariants driver
│       └── tests/                   # unit + integration (pytest)
├── tests/                           # cross-cutting tests that drive the app
│   ├── audit/                       # layout-auditor tests (pytest-playwright)
│   ├── visual/                      # E2E + visual regression
│   │   ├── __baselines__/           # committed PNGs (canonical Linux renders)
│   │   ├── current/                 # gitignored; written by `pixi run visual`
│   │   ├── failures/                # gitignored; diff triptychs on mismatch
│   │   └── flows/                   # scripted Playwright tests
│   └── conftest.py                  # shared fixtures (backend process, fonts)
├── frontend/
│   ├── package.json
│   ├── vite.config.ts
│   ├── vitest.config.ts
│   ├── tsconfig.json
│   ├── tailwind.config.ts
│   ├── index.html
│   ├── .storybook/                  # Storybook config + test runner
│   └── src/
│       ├── main.tsx
│       ├── App.tsx
│       ├── shell/                   # layout, top bar, panels
│       ├── hierarchy/
│       ├── canvas/
│       │   ├── nodes/               # InstanceNode, LogicRegionNode, GateNode
│       │   ├── edges/               # wire, bus, bundle
│       │   └── clusters/            # RegionCluster (exploded region)
│       ├── source/                  # Monaco wrapper
│       ├── inspector/
│       ├── state/                   # Zustand stores
│       ├── api/                     # typed API client (openapi-gen)
│       ├── ir/                      # IR TS types (mirror of Pydantic)
│       ├── theme/
│       ├── fonts/                   # bundled Inter + JetBrains Mono
│       └── **/*.stories.tsx         # colocated Storybook stories
├── tools/
│   └── elk-runner/                  # tiny node script: stdin layout → stdout JSON
├── examples/                        # user-facing + fixture designs (see §12.10)
│   ├── blinky/
│   ├── fifo_with_glue/
│   ├── axi_streaming_counter/
│   ├── mixed_scope_receiver/
│   ├── wide_module/
│   ├── deep_hierarchy/
│   ├── parameterized_variants/
│   ├── picorv32/
│   └── README.md
├── bench/                           # perf history (generated)
│   └── history/
├── pixi.toml
├── pixi.lock
├── .github/
│   └── workflows/ci.yml
├── LICENSE                          # Apache-2.0
└── README.md
```

Why a split `backend/` + `frontend/`: it keeps `pyproject.toml` away from
the JS `package.json`, simplifies CI caching, and lets contributors who
only care about UI skip the Python tooling (and vice versa).

---

## 16. Roadmap

Milestones are cut small and end with something a user can *see*.

> **Shipped so far** (2026-04):
> - **M0 Bootstrap** — repo, pixi, FastAPI + Vite scaffolds, `rtlviewer
>   doctor`, hello_world fixture (3-level mixed-RTL design).
> - **M0+ Block view + hierarchy** — pyslang elaborator, `Module` IR with
>   ports + instances, React Flow canvas, ELK layered layout, hierarchy
>   sidebar, scope breadcrumb, double-click-to-descend, Playwright
>   screenshot loop.
> - **M1a Nets between blocks** — `Net` + `NetEndpoint` IR inferred from
>   `portConnections` (visit-based expression walking), boundary port
>   chips on the canvas, per-net-class edge styling (clock/reset muted,
>   data emphasized), arrowheads, selection highlighting.
> - **M2 LogicRegions (mixed-RTL payoff)** — every `always_*` and
>   continuous `assign` at a scope is lifted to a `LogicRegion` node
>   with explicit read / write ports. Each write is a driver endpoint on
>   its net, each read a load — so signals like `gate_state` that live
>   entirely inside inline RTL finally become visible edges between
>   dashed-border logic blocks and their instance neighbors. Canvas now
>   renders three node kinds (boundary port / instance / logic region)
>   through the same ELK layered + ORTHOGONAL pipeline.
>
> **Up next** (M3): detail-level toggle (`compact` / `detailed` / `gates`)
> + source preview pane (Monaco, read-only) wired to scope/logic-region
> clicks. A LogicRegion click jumps to its `loc` in the source; a block
> click scrolls to the module definition or port declaration.

### M0 — Bootstrap (1 week)
- Repo scaffolding, pixi.toml, CI, license, README, design doc linked.
- FastAPI hello-world, Vite React hello-world, `pixi run dev` works.
- `rtlviewer doctor` reports tool versions.
- **Test harness end-to-end on day one** (see §12):
  - `pytest` + `syrupy` + `hypothesis` set up on the backend.
  - `vitest` + Storybook + Playwright set up on the frontend.
  - Deterministic-rendering foundations: bundled Inter / JetBrains Mono
    fonts, `RTLVIEWER_TEST=1` animation-kill stylesheet, seeded ELK,
    `data-layout-ready` attribute hook.
  - First end-to-end visual test: hello-world React page →
    Playwright screenshot → committed baseline → CI diff fails on
    any drift. This is the scaffold every subsequent milestone builds on.
  - `pixi run visual` and `pixi run visual-update` tasks wired, so the
    agent's visual-dev loop is available starting M1.

### M1 — Minimal IR & single-module view (2 weeks)
- `pyslang`-based elaborator for single-file designs.
- IR Pydantic models including `Instance` + `LogicRegion`.
- React Flow canvas rendering one module with its ports, instances, and
  logic-regions (level 2 "detailed" only).
- **Demo**: a blinky counter's top module shows as a node with clock /
  reset / led ports, and its counter's `always_ff` shows as a λ block.

### M2 — Hierarchy + descent (2 weeks)
- Multi-file elaboration with file autodiscovery.
- Hierarchy tree component + routing per scope.
- Double-click-to-descend on instances; breadcrumbs; up/down navigation.
- **Demo**: the full modem repo loads, and you can click your way from
  `modem_top` to `synchronizer`; mixed modules render instances + logic
  regions honestly on the same canvas.

### M3 — Block diagram quality + detail levels (2–3 weeks)
- ELK layout server-side; per-scope cached layouts for `compact` and
  `detailed`.
- Bus detection and bundling heuristics (signal-name prefixes, AXI patterns).
- Port grouping, direction-aware layout, mini-map.
- Inspector panel with parameters, ports, source link.
- Compact / detailed detail-level control; auto-compact for scopes
  > 30 nodes.
- Logic-region labeling heuristics (dominant LHS signal, source span).
- **Demo**: `receiver_ps_top` — normally a tangle — is readable: clean
  blocks for `synchronizer`/`channel_equalizer`/`demodulator` with labeled
  λ blocks for the inline pipeline/FSM logic routed between them.

### M4 — Source integration (1 week)
- Monaco source pane, line highlighting.
- `open-in-editor` backend + config file.
- Cmd-click on any instance, logic-region, port, or net → editor jumps.
- **Demo**: click on `axis_tready` on a block → Cursor opens the correct
  `.sv` file at the correct line; click a logic-region → Cursor opens at
  the `always_ff` declaration.

### M5 — Exploded (gate) detail level (2–3 weeks)
- Yosys driver (with Synlig for SV) invoked per module with children as
  blackboxes; source-attributed `$`-cells bucketed into their origin
  `LogicRegion`.
- In-canvas region clusters (dashed boundary, ELK `INCLUDE_CHILDREN`).
- Native React Flow gate renderer (default).
- `@silimate/netlistsvg` renderer as an alternative for cluster interiors.
- Per-region explosion (`explodeRegion`) and scope-wide `gates` level.
- Gate grouping heuristics ("readable" preset default; "raw" opt-in).
- **Demo**: open `modem_top`, explode the inline TDD FSM block → see ~30
  gates inside a dashed cluster while `transmitter_top` and
  `receiver_ps_top` stay as full-size instance blocks next to them.

### M6 — Productization (2 weeks)
- Search (⌘K) across modules, instances, nets, files.
- Problems panel with slang diagnostics linked to source.
- Cache invalidation, WS progress, error toasts.
- `rtlviewer.yaml` project support.
- Examples directory with `blinky/`, `axi_streaming_counter/`, and a tiny
  CPU (picorv32?).

### M7 — Polish & launch (1–2 weeks)
- Dark mode + light mode (Tailwind), keyboard shortcuts help overlay.
- Onboarding tour on first run.
- User docs (`docs/user-guide/`).
- Packaging: `pipx install rtlviewer`, `pixi global install rtlviewer`.
- Blog post / README screenshots / short demo video.

### Post-v1 ideas
- VCD / FST waveform overlay — highlight a net and see its activity.
- Verilator integration for interactive simulation in the browser.
- Coverage overlay (merge `.dat` from Verilator).
- Multi-top projects with cross-top signal tracing.
- VHDL via GHDL/Yosys.
- Shareable read-only views: `rtlviewer export --static out/` → upload to
  GitHub Pages / S3, anyone can view a frozen snapshot of your design.
- Diff mode: compare two elaborations (before/after a refactor).

---

## 17. Risks & mitigations

| Risk | Why it's real | Mitigation |
|---|---|---|
| slang chokes on a real-world codebase using vendor IP | Xilinx/Altera macros, `` `celldefine `` libs, encrypted IP | Skip encrypted IP, treat as black boxes with placeholder ports; fall back to Verilator XML; document how to tell us a module is a black box via `rtlviewer.yaml` |
| Layout quality on large modules is ugly | ELK's layered algorithm struggles with >200 nodes | Automatic bundling is the biggest weapon; also add "collapse instance groups" and allow user-pinned layouts per-scope saved to cache |
| Yosys can't synthesize SV features like interfaces, typed enums | Well-known limitation | Use Synlig (Surelog → Yosys) as default SV frontend; document fallbacks; for modules Yosys can't swallow, level 1 and 2 still work and each logic-region block shows a "gates unavailable: <reason>" badge linking to the Yosys log |
| Performance on 1M-LOC designs | Browsers have limits; so does elkjs | Hierarchical loading (only current scope), pre-computed cached layouts, server-side ELK for cold layouts, WebWorker ELK for user-initiated re-layouts |
| slang binary isn't on conda-forge yet | True as of 2026-04 | Ship `pyslang` (PyPI) in pixi; when conda-forge catches up, switch |
| "Open in editor" is fragile across platforms | Editors invoke differently; $EDITOR might be nano | Curated allowlist with known-good argument patterns; clear config file; fallback to `vscode://` URIs |
| Users have existing project structures we don't understand (FuseSoC, edalize, Bender, ...) | Common in the FPGA open-source world | v1 ships FuseSoC core file reader; Bender/edalize are backlog. `rtlviewer.yaml` is always the escape hatch |

---

## 18. Prior art and credits

Projects we learn from (and don't want to re-create):

- **netlistsvg** — the original elkjs+yosys schematic renderer. We embed it.
- **DigitalJS** — interactive simulator. Showed us what a readable schematic
  looks like in a browser.
- **EDAPlayground** — proved there's demand for web-based HDL tools.
- **Surfer** / **GTKWave** — waveform viewers. We link, not replace.
- **Vivado / Quartus RTL Analysis** — the interaction patterns we're
  rebuilding, open, fast, and unlocked from a specific toolchain.
- **Verible** (Google) — an alternative SV parser family; handy inspiration
  for style/CST work later.
- **Synlig** (CHIPS Alliance) — for when Yosys's built-in SV isn't enough.
- **Slang** (Mike Popoloski) — the single most important dependency we
  have. Without `pyslang` this project would be 3× the work.

License target: **Apache-2.0** (permissive; compatible with linking to
yosys (ISC), verilator (LGPLv3 / Artistic), slang (MIT)).

---

## 19. Open questions

Things we should decide during M0/M1 with concrete experiments:

1. **pyslang vs slang CLI for the hot path.** Benchmark on the reference
   modem: total elaboration wall time and peak RSS. If pyslang is within
   20% of CLI, lock in pyslang.
2. **ELK in-browser vs server-side.** Same benchmark: cold layout of the
   top module. If server-side is >2× faster for ≥20-instance modules, we
   do it server-side and cache.
3. **netlistsvg fork choice.** The original has been forked multiple times
   (`nturley/netlistsvg`, `@silimate/netlistsvg`, etc.). Pick the most
   actively maintained in M5, document why.
4. **How do we handle parameterized module *types*?** A module
   instantiated with different parameter bindings is technically different
   elaborated modules. Do we merge them in the hierarchy tree (current
   plan) or show them as distinct? Merge with a "(3 variants)" badge and
   let the user expand is probably right, but needs UX validation on real
   designs.
5. **File watcher.** Do we auto-reelaborate on save (like Vite HMR), or
   is it explicit via a button? Probably explicit in v1 — elaboration of
   big designs is too expensive for every keystroke — with a "watch mode"
   flag for interactive editing of small designs.
6. **Logic-region labeling.** What's the most useful label for a
   logic-region block? Options: dominant LHS signal name (good for
   "pipe_stage_3"), leading comment line above the `always` (authors
   often write one), or `always_ff @ L120-175`. Probably a priority list
   falling back through all three; needs testing on the reference modem
   to see which reads best.
7. **Auto-explode vs. manual.** Should scopes whose logic-region count
   dominates over instances (e.g. modules that are 80% inline RTL with
   one small child instance) default to `gates` detail? Or always start
   at `detailed` and let the user choose? Leaning toward heuristic
   auto-promotion with a one-click "collapse all" escape hatch.
8. **Gate grouping presets.** The "readable" grouping (fold FFs with
   their enable muxes, coalesce adder chains, etc.) is subjective. Ship
   one preset, collect feedback, iterate — we don't want a preferences
   pane with twelve toggles.
9. **Layout-auditor tolerance on label overflow.** Strict "zero
   pixels of text overflow" will probably fire on unlucky edge cases
   (long module names, wide bus labels, narrow viewports). Do we
   auto-ellipsize with a full-name tooltip (cheap, slightly lies), or
   grow the node (truthful, but can explode layouts)? Lean toward
   ellipsize-with-tooltip for instance/region names and grow-node for
   port names, with the auditor accepting either as "pass" provided
   the tooltip is reachable via keyboard.
10. **Linux-only visual baselines vs. per-OS baselines.** Running
    baselines only on Linux keeps them tractable but means macOS/WSL
    developers can't debug visual diffs locally without pushing to CI.
    Is a "preview diff via pixi docker pull" flow worth building, or
    do we just make "PR it, let CI tell you" the canonical workflow?

---

## 20. How to contribute

(Once the repo is live.)

1. `git clone`; `pixi install`; `pixi run dev`.
2. Open `http://localhost:5173` (Vite HMR for the UI, proxied to the
   backend on `:8765`).
3. Pick an issue labeled `good-first-issue`.
4. Before opening a PR: `pixi run ci` must be green.

All contributions, including design docs, new IR fields, and new UI views,
start with a short RFC in `docs/rfcs/NNNN-title.md`. The goal is to keep
this from becoming a pile of plugins — the IR is the contract, and we
evolve it deliberately.

---

*End of v0.1. If you're reading this before any code exists: the plan is
intentionally ambitious. We'll cut scope where reality demands, but we're
building a tool that we ourselves want to use every day on real RTL —
that's the only bar that matters.*
