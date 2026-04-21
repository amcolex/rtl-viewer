// =============================================================================
// processor — the flagship MIXED-scope module.
// =============================================================================
// Instantiates multiplier, accumulator, and saturator, with non-trivial
// inline RTL stitching them together:
//   - a pipeline register for (data, tag) alignment
//   - a clear-FSM that periodically emits `clr` to the accumulator
//   - a generate-for that taps the output signals for debug visibility
//
// This is exactly the kind of module the viewer's hybrid "block + logic
// region" rendering has to present honestly: you want to see the three
// sub-blocks AND the glue logic as first-class citizens on the same canvas.
// =============================================================================
`default_nettype none

module processor
    import hello_pkg::*;
#(
    parameter int unsigned CLEAR_INTERVAL = 256
) (
    input  wire  logic                         clk,
    input  wire  logic                         rst,

    input  wire  sample_t                      in_sample,
    input  wire  logic                         in_valid,
    output logic                               in_ready,

    output sample_t                            out_sample,
    output logic                               out_valid,
    output logic                               out_saturated,

    // Debug taps — observe internal signals without poking a simulator
    output logic [NUM_DEBUG_TAPS-1:0]          debug_taps
);

    // -------------------------------------------------------------------------
    // Internal signals between sub-blocks
    // -------------------------------------------------------------------------
    logic signed [2*DATA_WIDTH-1:0] mul_product;
    logic                           mul_valid;
    logic signed [2*DATA_WIDTH+3:0] acc_sum;
    logic signed [DATA_WIDTH-1:0]   sat_dout;
    logic                           sat_flag;

    // Tag pipeline register — keeps the tag aligned with the multiplier latency
    logic [TAG_WIDTH-1:0] tag_pipe_0, tag_pipe_1;

    // -------------------------------------------------------------------------
    // Clear-FSM — emits one-cycle `clr` every CLEAR_INTERVAL accepted samples
    // -------------------------------------------------------------------------
    typedef enum logic [1:0] {
        CFSM_RUN   = 2'b00,
        CFSM_CLEAR = 2'b01,
        CFSM_HOLD  = 2'b10
    } cfsm_e;

    cfsm_e cfsm_state;
    logic [$clog2(CLEAR_INTERVAL)-1:0] beat_count;
    logic clr_tick;

    always_ff @(posedge clk) begin
        if (rst) begin
            cfsm_state <= CFSM_RUN;
            beat_count <= '0;
            clr_tick   <= 1'b0;
        end else begin
            clr_tick <= 1'b0;
            unique case (cfsm_state)
                CFSM_RUN: begin
                    if (in_valid && in_ready) begin
                        if (beat_count == $clog2(CLEAR_INTERVAL)'(CLEAR_INTERVAL - 1)) begin
                            cfsm_state <= CFSM_CLEAR;
                            beat_count <= '0;
                        end else begin
                            beat_count <= beat_count + 1'b1;
                        end
                    end
                end
                CFSM_CLEAR: begin
                    clr_tick   <= 1'b1;
                    cfsm_state <= CFSM_HOLD;
                end
                CFSM_HOLD: begin
                    cfsm_state <= CFSM_RUN;
                end
            endcase
        end
    end

    // -------------------------------------------------------------------------
    // Tag alignment — match the 2-stage multiplier latency
    // -------------------------------------------------------------------------
    always_ff @(posedge clk) begin
        if (rst) begin
            tag_pipe_0 <= '0;
            tag_pipe_1 <= '0;
        end else if (in_valid && in_ready) begin
            tag_pipe_0 <= in_sample.tag;
            tag_pipe_1 <= tag_pipe_0;
        end
    end

    // -------------------------------------------------------------------------
    // Backpressure glue (inline assign)
    // -------------------------------------------------------------------------
    assign in_ready = 1'b1; // downstream always accepts; kept for readability

    // -------------------------------------------------------------------------
    // Sub-block instances
    // -------------------------------------------------------------------------
    multiplier u_mul (
        .clk     (clk),
        .rst     (rst),
        .en      (in_valid),
        .a       (in_sample.data),
        .b       (in_sample.data), // square the input
        .product (mul_product),
        .valid   (mul_valid)
    );

    accumulator u_acc (
        .clk (clk),
        .rst (rst),
        .clr (clr_tick),
        .en  (mul_valid),
        .din (mul_product),
        .sum (acc_sum)
    );

    saturator u_sat (
        .din       (acc_sum),
        .dout      (sat_dout),
        .saturated (sat_flag)
    );

    // -------------------------------------------------------------------------
    // Output register (inline always_ff)
    // -------------------------------------------------------------------------
    always_ff @(posedge clk) begin
        if (rst) begin
            out_sample    <= '0;
            out_valid     <= 1'b0;
            out_saturated <= 1'b0;
        end else begin
            out_sample.tag  <= tag_pipe_1;
            out_sample.data <= sat_dout;
            out_valid       <= mul_valid;
            out_saturated   <= sat_flag;
        end
    end

    // -------------------------------------------------------------------------
    // Debug taps via generate-for (exercises generate-block logic regions)
    // -------------------------------------------------------------------------
    generate
        for (genvar g = 0; g < NUM_DEBUG_TAPS; g++) begin : g_taps
            always_comb begin
                case (g)
                    0:       debug_taps[g] = mul_valid;
                    1:       debug_taps[g] = sat_flag;
                    2:       debug_taps[g] = clr_tick;
                    3:       debug_taps[g] = (cfsm_state != CFSM_RUN);
                    default: debug_taps[g] = 1'b0;
                endcase
            end
        end
    endgenerate

endmodule : processor

`default_nettype wire
