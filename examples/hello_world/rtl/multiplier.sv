// =============================================================================
// multiplier — pipelined signed multiplier (leaf).
// =============================================================================
// Two-stage pipeline: a * b → product (next cycle) → held (second cycle).
// Pure-RTL leaf, used inside `processor`.
// =============================================================================
`default_nettype none

module multiplier
    import hello_pkg::*;
#(
    parameter int unsigned PIPE_STAGES = 2
) (
    input  wire  logic                            clk,
    input  wire  logic                            rst,
    input  wire  logic                            en,
    input  wire  logic signed [DATA_WIDTH-1:0]    a,
    input  wire  logic signed [DATA_WIDTH-1:0]    b,
    output logic signed [2*DATA_WIDTH-1:0]        product,
    output logic                                  valid
);

    logic signed [2*DATA_WIDTH-1:0] pipe [PIPE_STAGES];
    logic                           vld_pipe [PIPE_STAGES];

    always_ff @(posedge clk) begin
        if (rst) begin
            for (int unsigned i = 0; i < PIPE_STAGES; i++) begin
                pipe[i]     <= '0;
                vld_pipe[i] <= 1'b0;
            end
        end else if (en) begin
            pipe[0]     <= a * b;
            vld_pipe[0] <= 1'b1;
            for (int unsigned i = 1; i < PIPE_STAGES; i++) begin
                pipe[i]     <= pipe[i-1];
                vld_pipe[i] <= vld_pipe[i-1];
            end
        end else begin
            for (int unsigned i = 0; i < PIPE_STAGES; i++) begin
                vld_pipe[i] <= 1'b0;
            end
        end
    end

    assign product = pipe[PIPE_STAGES-1];
    assign valid   = vld_pipe[PIPE_STAGES-1];

endmodule : multiplier

`default_nettype wire
