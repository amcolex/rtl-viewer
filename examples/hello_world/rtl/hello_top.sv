// =============================================================================
// hello_top — top-level of the hello_world example design.
// =============================================================================
// This is the canonical fixture the RTL Viewer renders in its "hello world"
// demo. It is deliberately crafted to exercise the viewer's hard cases:
//
//   - Multiple hierarchy levels (top → processor → multiplier/accumulator/...).
//   - Multiple instances of the SAME sub-module (u_fifo_a, u_fifo_b).
//   - A MIXED scope: four instances sitting alongside real inline RTL
//     (input-gating FSM, output register, generate-for status decoder).
//   - Typed ports (sample_t, arb_mode_e, status_t) from a package.
//   - Parameters propagated through the hierarchy.
//
// See docs/design.md §4 for how this maps onto the three detail levels.
// =============================================================================
`default_nettype none

module hello_top
    import hello_pkg::*;
#(
    parameter int unsigned FIFO_DEPTH_A = FIFO_DEPTH,
    parameter int unsigned FIFO_DEPTH_B = FIFO_DEPTH
) (
    input  wire  logic         clk,
    input  wire  logic         rst,

    // Two independent producers
    input  wire  sample_t      in_a,
    input  wire  logic         in_a_valid,
    output logic               in_a_ready,
    input  wire  sample_t      in_b,
    input  wire  logic         in_b_valid,
    output logic               in_b_ready,

    // Host configuration
    input  wire  arb_mode_e    arb_mode,
    input  wire  logic         enable,

    // Consumer-side output
    output sample_t            out_sample,
    output logic               out_valid,
    input  wire  logic         out_ready,

    // Observability
    output status_t            status
);

    // -------------------------------------------------------------------------
    // FIFO <-> arbiter signalling
    // -------------------------------------------------------------------------
    sample_t fifo_a_dout, fifo_b_dout;
    logic    fifo_a_empty, fifo_b_empty;
    logic    fifo_a_full,  fifo_b_full;
    logic    [$clog2(FIFO_DEPTH_A+1)-1:0] fifo_a_level;
    logic    [$clog2(FIFO_DEPTH_B+1)-1:0] fifo_b_level;

    logic    arb_gnt_a, arb_gnt_b;
    sample_t arb_dout;
    logic    arb_valid, arb_ready;

    // Processor <-> output-register interface
    sample_t proc_out;
    logic    proc_valid;
    logic    proc_saturated;
    logic    proc_ready;
    logic    [NUM_DEBUG_TAPS-1:0] proc_debug;

    // -------------------------------------------------------------------------
    // Input gating FSM — swallows inputs when `enable` is deasserted,
    // and re-asserts in_*_ready only once the FIFOs aren't full.
    // (One of the inline LogicRegions in this mixed scope.)
    // -------------------------------------------------------------------------
    typedef enum logic [1:0] {
        GATE_IDLE = 2'b00,
        GATE_RUN  = 2'b01,
        GATE_HALT = 2'b10
    } gate_e;

    gate_e gate_state;

    always_ff @(posedge clk) begin
        if (rst) begin
            gate_state <= GATE_IDLE;
        end else begin
            unique case (gate_state)
                GATE_IDLE: gate_state <= enable ? GATE_RUN : GATE_IDLE;
                GATE_RUN:  gate_state <= enable ? GATE_RUN : GATE_HALT;
                GATE_HALT: gate_state <= enable ? GATE_RUN : GATE_IDLE;
            endcase
        end
    end

    // -------------------------------------------------------------------------
    // Input FIFOs (multiple instances of the SAME module)
    // -------------------------------------------------------------------------
    fifo #(.DEPTH(FIFO_DEPTH_A)) u_fifo_a (
        .clk   (clk),
        .rst   (rst),
        .din   (in_a),
        .push  (in_a_valid && in_a_ready),
        .full  (fifo_a_full),
        .dout  (fifo_a_dout),
        .pop   (arb_gnt_a && arb_ready),
        .empty (fifo_a_empty),
        .level (fifo_a_level)
    );

    fifo #(.DEPTH(FIFO_DEPTH_B)) u_fifo_b (
        .clk   (clk),
        .rst   (rst),
        .din   (in_b),
        .push  (in_b_valid && in_b_ready),
        .full  (fifo_b_full),
        .dout  (fifo_b_dout),
        .pop   (arb_gnt_b && arb_ready),
        .empty (fifo_b_empty),
        .level (fifo_b_level)
    );

    assign in_a_ready = (gate_state == GATE_RUN) && !fifo_a_full;
    assign in_b_ready = (gate_state == GATE_RUN) && !fifo_b_full;

    // -------------------------------------------------------------------------
    // Arbiter: pick a winning FIFO
    // -------------------------------------------------------------------------
    arbiter u_arb (
        .clk       (clk),
        .rst       (rst),
        .mode      (arb_mode),
        .req_a     (!fifo_a_empty),
        .dat_a     (fifo_a_dout),
        .gnt_a     (arb_gnt_a),
        .req_b     (!fifo_b_empty),
        .dat_b     (fifo_b_dout),
        .gnt_b     (arb_gnt_b),
        .dat_out   (arb_dout),
        .dat_valid (arb_valid),
        .dat_ready (arb_ready)
    );

    assign arb_ready = proc_ready;

    // -------------------------------------------------------------------------
    // Processor: the mixed-scope core
    // -------------------------------------------------------------------------
    processor u_proc (
        .clk           (clk),
        .rst           (rst),
        .in_sample     (arb_dout),
        .in_valid      (arb_valid),
        .in_ready      (proc_ready),
        .out_sample    (proc_out),
        .out_valid     (proc_valid),
        .out_saturated (proc_saturated),
        .debug_taps    (proc_debug)
    );

    // -------------------------------------------------------------------------
    // Output register + handshake (inline always_ff)
    // -------------------------------------------------------------------------
    logic out_reg_valid;
    sample_t out_reg_sample;

    always_ff @(posedge clk) begin
        if (rst) begin
            out_reg_valid  <= 1'b0;
            out_reg_sample <= '0;
        end else begin
            if (proc_valid && (!out_reg_valid || out_ready)) begin
                out_reg_valid  <= 1'b1;
                out_reg_sample <= proc_out;
            end else if (out_ready) begin
                out_reg_valid <= 1'b0;
            end
        end
    end

    assign out_sample = out_reg_sample;
    assign out_valid  = out_reg_valid;

    // -------------------------------------------------------------------------
    // Status decoder (generate-for → status_t bits). A small second inline
    // LogicRegion that demonstrates multiple regions in a single scope.
    // -------------------------------------------------------------------------
    logic any_fifo_full, any_fifo_empty;
    assign any_fifo_full  = fifo_a_full  || fifo_b_full;
    assign any_fifo_empty = fifo_a_empty && fifo_b_empty;

    always_comb begin
        status = '0;
        status.overflow  = any_fifo_full && (in_a_valid || in_b_valid);
        status.underflow = any_fifo_empty;
        status.active    = (gate_state == GATE_RUN);
        status.last_tag  = out_reg_sample.tag;
        status.ready     = out_ready;
    end

    // Debug-tap sink — tie proc_debug to avoid dangling pin warnings; in a
    // real product this would drive a status register. Kept as an always_comb
    // to preserve the "multiple assigns / always in one scope" pattern.
    logic debug_any_active;
    always_comb begin
        debug_any_active = |proc_debug;
    end

endmodule : hello_top

`default_nettype wire
