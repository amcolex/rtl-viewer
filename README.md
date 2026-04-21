# RTL Viewer

Open-source, vendor-agnostic, web-based viewer for SystemVerilog / Verilog
designs. Think "Vivado's RTL Analysis schematic, but in a browser, without
the vendor lock-in."

> Status: **pre-code**. The full design and architecture lives in
> [`docs/design.md`](docs/design.md). Implementation starts from there.

## The 30-second pitch

```bash
rtlviewer path/to/top.sv
```

Autodiscovers your sources, elaborates with [`slang`](https://github.com/MikePopoloski/slang),
and opens a browser tab with:

- a **hierarchy tree** of every module in your design,
- a **block diagram** of the current scope with ports and wires,
- a **schematic (gate) view** of any leaf module via Yosys,
- **click-to-jump** back to the exact line in your editor.

Built to scale to real designs (≥30k LOC reference target), packaged with
[pixi](https://pixi.sh) so a contributor gets the full toolchain — Python,
Node, Yosys, Verilator, slang — with one `pixi install`.

## Read this first

- [`docs/design.md`](docs/design.md) — full architecture, tech-stack
  choices, IR schema, backend API, frontend layout, and roadmap.

## License

Apache-2.0 (planned).
