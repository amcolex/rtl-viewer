// =============================================================================
// accumulator — running sum with clearable register (leaf).
// =============================================================================
// Pure-RTL leaf. Accepts a signed input and accumulates into a wider register
// to prevent wraparound; host clears via `clr`.
// =============================================================================
`default_nettype none

module accumulator
    import hello_pkg::*;
#(
    parameter int unsigned ACCUM_WIDTH = 2 * DATA_WIDTH + 4
) (
    input  wire  logic                               clk,
    input  wire  logic                               rst,
    input  wire  logic                               clr,
    input  wire  logic                               en,
    input  wire  logic signed [2*DATA_WIDTH-1:0]     din,
    output logic signed [ACCUM_WIDTH-1:0]            sum
);

    always_ff @(posedge clk) begin
        if (rst || clr) begin
            sum <= '0;
        end else if (en) begin
            sum <= sum + ACCUM_WIDTH'(din);
        end
    end

endmodule : accumulator

`default_nettype wire
