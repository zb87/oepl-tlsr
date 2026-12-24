#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define OEPL_G5_MAGIC_0       0x47U // 'G'
#define OEPL_G5_MAGIC_1       0x35U // '5'
#define OEPL_G5_FLAG_2BPP            0x01U
// Flags for DATATYPE_IMG_SELECTIVE_G5 (0x32), wire 2-bit pixel encoding:
//   (p0=0, p1=0) = HOLD (0 V, untouched; maximizes G5 compression)
//   (p0=1, p1=0) = Refresh -> WHITE
//   (p0=0, p1=1) = Refresh -> BLACK
//   (p0=1, p1=1) = Refresh -> RED (requires OEPL_G5_FLAG_SELECTIVE_BWR)
#define OEPL_G5_FLAG_SELECTIVE_BWR   0x02U
#define OEPL_G5_FLAG_SELECTIVE_FAST  0x04U
#define OEPL_G5_MAX_WIDTH     1024U
#define OEPL_G5_MAX_ROW_BYTES (OEPL_G5_MAX_WIDTH / 8U)

typedef struct __attribute__((packed)) {
    uint8_t  magic[2];     // 'G', '5'
    uint8_t  flags;        // bit 0: 1 = 2 planes (p0 + p1), 0 = 1 plane (p0 only)
    uint8_t  reserved;
    uint16_t width;        // logical buffer width in pixels (multiple of 8, <= 1024)
    uint16_t height;       // logical buffer height in rows
    uint32_t p0_comp_size; // compressed byte size of plane 0
    uint32_t p1_comp_size; // compressed byte size of plane 1 (0 if 1 plane)
} oepl_g5_header_t;

typedef bool (*oepl_g5_write_fn)(void *ctx, const uint8_t *data, uint16_t len);
typedef int  (*oepl_g5_read_fn)(void *ctx, uint32_t offset, uint8_t *buf, uint16_t len);

typedef struct {
    oepl_g5_write_fn write_fn;
    void            *write_ctx;
    uint32_t         bytes_written;
    uint32_t         bit_buf;
    uint8_t          bit_cnt;
    uint16_t         width;
    uint16_t         height;
    uint16_t         row_bytes;
    uint16_t         y;
    uint8_t          out_buf[128];
    uint16_t         out_len;
    uint8_t          ref_line[OEPL_G5_MAX_ROW_BYTES];
    bool             failed;
} oepl_g5_enc_t;

typedef struct {
    oepl_g5_read_fn  read_fn;
    void            *read_ctx;
    uint32_t         stream_base;
    uint32_t         stream_pos;
    uint32_t         stream_end;
    uint8_t          io_buf[64];
    uint8_t          io_idx;
    uint8_t          io_len;
    uint32_t         bit_buf;
    uint8_t          bit_cnt;
    uint16_t         width;
    uint16_t         height;
    uint16_t         row_bytes;
    uint16_t         y;
    uint8_t          line_a[OEPL_G5_MAX_ROW_BYTES];
    uint8_t          line_b[OEPL_G5_MAX_ROW_BYTES];
    uint8_t          use_b;
} oepl_g5_dec_t;

bool oepl_g5_header_valid(const oepl_g5_header_t *hdr, uint32_t total_size,
                          uint16_t expected_width, uint16_t expected_height);

bool oepl_g5_enc_init(oepl_g5_enc_t *enc, uint16_t width, uint16_t height,
                      oepl_g5_write_fn write_fn, void *write_ctx);
bool oepl_g5_enc_push_row(oepl_g5_enc_t *enc, const uint8_t *row_bytes_msb);
bool oepl_g5_enc_finish(oepl_g5_enc_t *enc, uint32_t *out_bytes);

bool oepl_g5_dec_init(oepl_g5_dec_t *dec, uint16_t width, uint16_t height,
                      uint32_t stream_base, uint32_t stream_size,
                      oepl_g5_read_fn read_fn, void *read_ctx);
bool oepl_g5_dec_next_row(oepl_g5_dec_t *dec, const uint8_t **row_out);

#ifdef __cplusplus
}
#endif
