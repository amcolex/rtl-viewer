// =============================================================================
// hello_pkg — shared parameters and types for the hello_world example design.
// =============================================================================
//
// This package is imported by every module in the example so that widths and
// stream types are defined in exactly one place.
// =============================================================================
`default_nettype none

package hello_pkg;

    // Data-path widths
    localparam int unsigned DATA_WIDTH   = 16;
    localparam int unsigned TAG_WIDTH    =  4;
    localparam int unsigned STATUS_WIDTH =  8;

    // FIFO sizing (instantiated twice at top level)
    localparam int unsigned FIFO_DEPTH   = 16;

    // Number of debug-tap observation points generated inside the processor
    localparam int unsigned NUM_DEBUG_TAPS = 4;

    // AXI-Stream-style beat carrying a tagged sample.
    typedef struct packed {
        logic [TAG_WIDTH-1:0]  tag;
        logic signed [DATA_WIDTH-1:0] data;
    } sample_t;

    // Arbiter mode selector.
    typedef enum logic [1:0] {
        ARB_PRIORITY_A = 2'b00,
        ARB_PRIORITY_B = 2'b01,
        ARB_ROUND_ROBIN = 2'b10
    } arb_mode_e;

    // Status word emitted by hello_top for host-side observability.
    typedef struct packed {
        logic overflow;
        logic underflow;
        logic active;
        logic [TAG_WIDTH-1:0] last_tag;
        logic                 ready;
    } status_t;

endpackage : hello_pkg

`default_nettype wire
