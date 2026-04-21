// =============================================================================
// saturator — clip a wide signed value into DATA_WIDTH (leaf, combinational).
// =============================================================================
`default_nettype none

module saturator
    import hello_pkg::*;
#(
    parameter int unsigned IN_WIDTH = 2 * DATA_WIDTH + 4
) (
    input  wire  logic signed [IN_WIDTH-1:0]   din,
    output logic signed [DATA_WIDTH-1:0]       dout,
    output logic                               saturated
);

    localparam logic signed [IN_WIDTH-1:0] POS_MAX =
        IN_WIDTH'(signed'({1'b0, {(DATA_WIDTH-1){1'b1}}}));
    localparam logic signed [IN_WIDTH-1:0] NEG_MIN =
        IN_WIDTH'(signed'({1'b1, {(DATA_WIDTH-1){1'b0}}}));

    always_comb begin
        if (din > POS_MAX) begin
            dout      = DATA_WIDTH'(POS_MAX);
            saturated = 1'b1;
        end else if (din < NEG_MIN) begin
            dout      = DATA_WIDTH'(NEG_MIN);
            saturated = 1'b1;
        end else begin
            dout      = DATA_WIDTH'(din);
            saturated = 1'b0;
        end
    end

endmodule : saturator

`default_nettype wire
