// =============================================================================
// arbiter — 2-input priority / round-robin arbiter.
// =============================================================================
// Pure-RTL module with multiple inline logic regions:
//   - always_ff for priority-state register
//   - always_comb for grant decode
//   - continuous assign for simple passthroughs
// No submodules. Exists to exercise the viewer's "module with 3 LogicRegions
// and no child instances" rendering path.
// =============================================================================
`default_nettype none

module arbiter
    import hello_pkg::*;
(
    input  wire  logic       clk,
    input  wire  logic       rst,

    input  wire  arb_mode_e  mode,

    // Channel A
    input  wire  logic       req_a,
    input  wire  sample_t    dat_a,
    output logic             gnt_a,

    // Channel B
    input  wire  logic       req_b,
    input  wire  sample_t    dat_b,
    output logic             gnt_b,

    // Winning stream
    output sample_t          dat_out,
    output logic             dat_valid,
    input  wire  logic       dat_ready
);

    // Last-grant state for round-robin fairness
    logic last_grant_was_a;

    always_ff @(posedge clk) begin
        if (rst) begin
            last_grant_was_a <= 1'b0;
        end else if (dat_valid && dat_ready) begin
            last_grant_was_a <= gnt_a;
        end
    end

    // Grant decode
    always_comb begin
        gnt_a = 1'b0;
        gnt_b = 1'b0;

        unique case (mode)
            ARB_PRIORITY_A: begin
                gnt_a =  req_a;
                gnt_b = !req_a && req_b;
            end
            ARB_PRIORITY_B: begin
                gnt_b =  req_b;
                gnt_a = !req_b && req_a;
            end
            ARB_ROUND_ROBIN: begin
                if (req_a && req_b) begin
                    gnt_a = !last_grant_was_a;
                    gnt_b =  last_grant_was_a;
                end else begin
                    gnt_a = req_a;
                    gnt_b = req_b;
                end
            end
        endcase
    end

    // Output mux + valid (continuous assigns — their own "LogicRegion")
    assign dat_out   = gnt_a ? dat_a : dat_b;
    assign dat_valid = gnt_a || gnt_b;

endmodule : arbiter

`default_nettype wire
