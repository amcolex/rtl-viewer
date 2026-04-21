// =============================================================================
// fifo — simple synchronous FIFO, parameterized on depth.
// =============================================================================
// Pure-RTL leaf module. Instantiated twice at the top level to feed the
// arbiter. Exercises:
//   - parameterized width/depth
//   - multiple always_ff blocks (write pointer, read pointer)
//   - an always_comb for flag generation
//   - a generate-block memory declaration (one memory per instance)
// =============================================================================
`default_nettype none

module fifo
    import hello_pkg::*;
#(
    parameter int unsigned DEPTH = FIFO_DEPTH
) (
    input  wire  logic       clk,
    input  wire  logic       rst,

    // Push side
    input  wire  sample_t    din,
    input  wire  logic       push,
    output logic             full,

    // Pop side
    output sample_t          dout,
    input  wire  logic       pop,
    output logic             empty,

    // Occupancy (debug tap)
    output logic [$clog2(DEPTH+1)-1:0] level
);

    localparam int unsigned ADDR_W = $clog2(DEPTH);

    // Storage
    sample_t mem [DEPTH];

    // Pointers and level counter
    logic [ADDR_W-1:0] wr_ptr, rd_ptr;
    logic [$clog2(DEPTH+1)-1:0] cnt;

    // Write pointer
    always_ff @(posedge clk) begin
        if (rst) begin
            wr_ptr <= '0;
        end else if (push && !full) begin
            mem[wr_ptr] <= din;
            wr_ptr      <= (wr_ptr == ADDR_W'(DEPTH - 1)) ? '0 : wr_ptr + ADDR_W'(1'b1);
        end
    end

    // Read pointer
    always_ff @(posedge clk) begin
        if (rst) begin
            rd_ptr <= '0;
        end else if (pop && !empty) begin
            rd_ptr <= (rd_ptr == ADDR_W'(DEPTH - 1)) ? '0 : rd_ptr + ADDR_W'(1'b1);
        end
    end

    // Occupancy counter
    always_ff @(posedge clk) begin
        if (rst) begin
            cnt <= '0;
        end else begin
            unique case ({push && !full, pop && !empty})
                2'b10:   cnt <= cnt + 1'b1;
                2'b01:   cnt <= cnt - 1'b1;
                2'b00, 2'b11: cnt <= cnt;
            endcase
        end
    end

    // Combinational outputs
    always_comb begin
        full  = (cnt == $clog2(DEPTH+1)'(DEPTH));
        empty = (cnt == '0);
        level = cnt;
    end

    // Read-port — first-word-fall-through style using current rd_ptr
    assign dout = mem[rd_ptr];

endmodule : fifo

`default_nettype wire
