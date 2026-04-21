# `hello_world` — canonical fixture for the RTL Viewer

A small, self-contained SystemVerilog design chosen specifically to exercise
every rendering capability the viewer has to handle. When you are developing
the viewer, this is the first design you should be able to open.

## Hierarchy

```
hello_top                             (mixed: 4 instances + 3 inline logic regions)
├── u_fifo_a : fifo                   (pure RTL leaf — multiple always blocks)
├── u_fifo_b : fifo                   (second instance of the same module)
├── u_arb    : arbiter                (pure RTL — FSM + grant logic + assigns)
└── u_proc   : processor              (mixed: 3 instances + 4 inline regions)
    ├── u_mul : multiplier            (pure RTL leaf — pipelined)
    ├── u_acc : accumulator           (pure RTL leaf)
    └── u_sat : saturator             (pure RTL leaf — combinational)
```

## What it covers (and why the viewer must handle it)

| Feature in the design | Viewer capability it tests |
|---|---|
| 3 hierarchy levels (`hello_top` → `processor` → `multiplier`) | Hierarchy tree + scope descent |
| `u_fifo_a`, `u_fifo_b` — two instances of `fifo` | Variant badges / instance-vs-module distinction |
| `processor` mixes 3 instances with inline pipeline regs, FSM, generate | Hybrid block + logic-region rendering (§4 of design doc) |
| `hello_top` has input-gate FSM, output reg, status decoder alongside 4 instances | Top-level mixed scope — the flagship case |
| `arbiter` is pure-RTL (no children) with 3 logic regions | "Pure-RTL module" detail level 2 ↔ 3 transition |
| `sample_t`, `arb_mode_e`, `status_t` from `hello_pkg` | Package imports, typed ports, structs, enums |
| `generate for` inside `processor` (debug taps) | Generate-block logic regions |
| `FIFO_DEPTH_A`/`FIFO_DEPTH_B` parameters on the two FIFO instances | Parameter propagation + resolved widths |

## Files

- `rtl/hello_pkg.sv`  — package with widths, types, enums
- `rtl/fifo.sv`       — parameterized synchronous FIFO
- `rtl/multiplier.sv` — pipelined signed multiplier (leaf)
- `rtl/accumulator.sv`— saturating accumulator (leaf)
- `rtl/saturator.sv`  — combinational clipper (leaf)
- `rtl/arbiter.sv`    — priority / round-robin arbiter (pure RTL)
- `rtl/processor.sv`  — the mixed-scope core
- `rtl/hello_top.sv`  — top-level mixed scope
- `hello_top.f`       — Verilog filelist (for tooling)

## Usage

Once the viewer exists:

```bash
rtlviewer examples/hello_world/rtl/hello_top.sv
```

Or explicitly via the filelist:

```bash
rtlviewer --manifest examples/hello_world/hello_top.f
```

## Sanity-checking the RTL directly

From the repo root (all tools provisioned by `pixi`):

```bash
# Elaborate with the primary engine (slang/pyslang) — same path the viewer uses.
pixi run elab-hello

# Secondary lint via Verilator.
pixi run verilator --lint-only -sv -f examples/hello_world/hello_top.f \
    --top-module hello_top
```

Both must finish with zero warnings / errors. This fixture is part of the
visual-regression baseline — any change to the SV that causes diagnostics will
break CI.
