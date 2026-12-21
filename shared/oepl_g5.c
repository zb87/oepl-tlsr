#include "oepl_g5.h"

#include <string.h>

static inline uint8_t get_px(const uint8_t *line, int32_t x) {
    if (x < 0) return 0U;
    return (uint8_t)((line[x >> 3] >> (7U - ((uint32_t)x & 7U))) & 1U);
}

static int32_t next_change(const uint8_t *line, uint16_t width, int32_t a0, uint8_t cur_color) {
    int32_t x = a0 + 1;
    uint8_t expect = cur_color ? 0xFFU : 0x00U;
    while (x < (int32_t)width) {
        if ((x & 7) == 0 && (x + 8) <= (int32_t)width) {
            while ((x + 8) <= (int32_t)width && line[x >> 3] == expect) {
                x += 8;
            }
            if (x >= (int32_t)width) return (int32_t)width;
        }
        if (get_px(line, x) != cur_color) return x;
        x++;
    }
    return (int32_t)width;
}

static int32_t next_ref_change(const uint8_t *ref, uint16_t width, int32_t a0, uint8_t cur_color) {
    int32_t x = a0;
    uint8_t prev = (a0 < 0) ? 0U : get_px(ref, a0);
    if (prev != cur_color) {
        x = next_change(ref, width, a0, (uint8_t)(cur_color ^ 1U));
        if (x >= (int32_t)width) return (int32_t)width;
    }
    return next_change(ref, width, x, cur_color);
}

static void set_run_ones(uint8_t *line, uint16_t start, uint16_t end) {
    if (start >= end) return;
    uint16_t b0 = start >> 3;
    uint16_t b1 = (uint16_t)(end - 1U) >> 3;
    uint8_t m0 = (uint8_t)(0xFFU >> (start & 7U));
    uint8_t m1 = (uint8_t)(0xFFU << (7U - ((uint16_t)(end - 1U) & 7U)));
    if (b0 == b1) {
        line[b0] |= (uint8_t)(m0 & m1);
    } else {
        line[b0] |= m0;
        for (uint16_t b = (uint16_t)(b0 + 1U); b < b1; b++) {
            line[b] = 0xFFU;
        }
        line[b1] |= m1;
    }
}

bool oepl_g5_header_valid(const oepl_g5_header_t *hdr, uint32_t total_size,
                          uint16_t expected_width, uint16_t expected_height) {
    if (!hdr) return false;
    if (hdr->magic[0] != OEPL_G5_MAGIC_0 || hdr->magic[1] != OEPL_G5_MAGIC_1) return false;
    if (hdr->width == 0U || hdr->height == 0U || hdr->width > OEPL_G5_MAX_WIDTH || (hdr->width & 7U) != 0U) {
        return false;
    }
    if (expected_width != 0U && hdr->width != expected_width) return false;
    if (expected_height != 0U && hdr->height != expected_height) return false;
    if (hdr->p0_comp_size == 0U) return false;

    bool has_p1 = (hdr->flags & OEPL_G5_FLAG_2BPP) != 0U;
    if (!has_p1 && hdr->p1_comp_size != 0U) return false;
    if (has_p1 && hdr->p1_comp_size == 0U) return false;

    uint32_t needed = (uint32_t)sizeof(oepl_g5_header_t) + hdr->p0_comp_size + hdr->p1_comp_size;
    if (needed < hdr->p0_comp_size || needed > total_size) return false;
    return true;
}

static bool enc_flush_out(oepl_g5_enc_t *enc) {
    if (enc->out_len == 0U) return true;
    if (!enc->write_fn || !enc->write_fn(enc->write_ctx, enc->out_buf, enc->out_len)) {
        enc->failed = true;
        return false;
    }
    enc->out_len = 0;
    return true;
}

static bool enc_put_bits(oepl_g5_enc_t *enc, uint32_t val, uint8_t nbits) {
    if (enc->failed) return false;
    uint32_t mask = (nbits >= 32U) ? 0xFFFFFFFFUL : ((1UL << nbits) - 1UL);
    enc->bit_buf = (enc->bit_buf << nbits) | (val & mask);
    enc->bit_cnt = (uint8_t)(enc->bit_cnt + nbits);
    while (enc->bit_cnt >= 8U) {
        enc->bit_cnt = (uint8_t)(enc->bit_cnt - 8U);
        uint8_t byte_out = (uint8_t)((enc->bit_buf >> enc->bit_cnt) & 0xFFU);
        enc->out_buf[enc->out_len++] = byte_out;
        enc->bytes_written++;
        if (enc->out_len == sizeof(enc->out_buf)) {
            if (!enc_flush_out(enc)) return false;
        }
    }
    return true;
}

static bool enc_put_run(oepl_g5_enc_t *enc, uint16_t run) {
    if (run <= 15U) {
        return enc_put_bits(enc, run & 0x0FU, 5U); // 0 + 4 bits
    }
    if (run <= 271U) {
        return enc_put_bits(enc, 0x200UL | ((uint32_t)(run - 16U) & 0xFFUL), 10U); // 10 + 8 bits
    }
    return enc_put_bits(enc, 0x3000UL | ((uint32_t)(run - 272U) & 0xFFFUL), 14U); // 11 + 12 bits
}

bool oepl_g5_enc_init(oepl_g5_enc_t *enc, uint16_t width, uint16_t height,
                      oepl_g5_write_fn write_fn, void *write_ctx) {
    if (!enc || !write_fn || width == 0U || height == 0U ||
        width > OEPL_G5_MAX_WIDTH || (width & 7U) != 0U) {
        return false;
    }
    memset(enc, 0, sizeof(*enc));
    enc->write_fn = write_fn;
    enc->write_ctx = write_ctx;
    enc->width = width;
    enc->height = height;
    enc->row_bytes = (uint16_t)(width >> 3);
    return true;
}

bool oepl_g5_enc_push_row(oepl_g5_enc_t *enc, const uint8_t *row) {
    if (!enc || !row || enc->failed || enc->y >= enc->height) return false;

    if (memcmp(row, enc->ref_line, enc->row_bytes) == 0) {
        if (!enc_put_bits(enc, 1U, 1U)) return false;
        enc->y++;
        return true;
    }

    if (!enc_put_bits(enc, 0U, 1U)) return false;

    int32_t a0 = -1;
    uint8_t c = 0U;
    while (a0 < (int32_t)enc->width) {
        int32_t a1 = next_change(row, enc->width, a0, c);
        int32_t b1 = next_ref_change(enc->ref_line, enc->width, a0, c);
        int32_t b2 = (b1 < (int32_t)enc->width)
                         ? next_change(enc->ref_line, enc->width, b1, (uint8_t)(c ^ 1U))
                         : (int32_t)enc->width;

        if (b2 < a1) {
            if (!enc_put_bits(enc, 0x01U, 4U)) return false; // Pass: 0001
            a0 = b2;
            continue;
        }

        int32_t d = a1 - b1;
        if (d >= -3 && d <= 3) {
            switch (d) {
                case 0:  if (!enc_put_bits(enc, 0x01U, 1U)) return false; break; // 1
                case 1:  if (!enc_put_bits(enc, 0x03U, 3U)) return false; break; // 011
                case -1: if (!enc_put_bits(enc, 0x02U, 3U)) return false; break; // 010
                case 2:  if (!enc_put_bits(enc, 0x03U, 6U)) return false; break; // 000011
                case -2: if (!enc_put_bits(enc, 0x02U, 6U)) return false; break; // 000010
                case 3:  if (!enc_put_bits(enc, 0x03U, 7U)) return false; break; // 0000011
                case -3: if (!enc_put_bits(enc, 0x02U, 7U)) return false; break; // 0000010
                default: break;
            }
            a0 = a1;
            c ^= 1U;
            continue;
        }

        // Horizontal: 001 + run1 + run2
        if (!enc_put_bits(enc, 0x01U, 3U)) return false;
        int32_t start = (a0 < 0) ? 0 : a0;
        uint16_t run1 = (uint16_t)(a1 - start);
        int32_t a2 = (a1 < (int32_t)enc->width)
                         ? next_change(row, enc->width, a1, (uint8_t)(c ^ 1U))
                         : (int32_t)enc->width;
        uint16_t run2 = (uint16_t)(a2 - a1);
        if (!enc_put_run(enc, run1) || !enc_put_run(enc, run2)) return false;
        a0 = a2;
    }

    memcpy(enc->ref_line, row, enc->row_bytes);
    enc->y++;
    return true;
}

bool oepl_g5_enc_finish(oepl_g5_enc_t *enc, uint32_t *out_bytes) {
    if (!enc || enc->failed || enc->y != enc->height) return false;
    if (enc->bit_cnt > 0U) {
        uint8_t pad = (uint8_t)(8U - enc->bit_cnt);
        if (!enc_put_bits(enc, 0U, pad)) return false;
    }
    if (!enc_flush_out(enc)) return false;
    if (out_bytes) *out_bytes = enc->bytes_written;
    return true;
}

static bool dec_refill_byte(oepl_g5_dec_t *dec) {
    if (dec->io_idx >= dec->io_len) {
        if (dec->stream_pos >= dec->stream_end) return false;
        uint32_t rem = dec->stream_end - dec->stream_pos;
        uint16_t want = (rem > (uint32_t)sizeof(dec->io_buf))
                            ? (uint16_t)sizeof(dec->io_buf)
                            : (uint16_t)rem;
        int got = dec->read_fn(dec->read_ctx, dec->stream_pos, dec->io_buf, want);
        if (got <= 0) return false;
        dec->stream_pos += (uint32_t)got;
        dec->io_idx = 0U;
        dec->io_len = (uint8_t)got;
    }
    dec->bit_buf = (dec->bit_buf << 8) | dec->io_buf[dec->io_idx++];
    dec->bit_cnt = (uint8_t)(dec->bit_cnt + 8U);
    return true;
}

static bool dec_read_bit(oepl_g5_dec_t *dec, uint8_t *bit_out) {
    if (dec->bit_cnt == 0U && !dec_refill_byte(dec)) return false;
    dec->bit_cnt--;
    *bit_out = (uint8_t)((dec->bit_buf >> dec->bit_cnt) & 1U);
    return true;
}

static bool dec_read_bits(oepl_g5_dec_t *dec, uint8_t nbits, uint16_t *val_out) {
    while (dec->bit_cnt < nbits) {
        if (!dec_refill_byte(dec)) return false;
    }
    dec->bit_cnt = (uint8_t)(dec->bit_cnt - nbits);
    uint32_t mask = (1UL << nbits) - 1UL;
    *val_out = (uint16_t)((dec->bit_buf >> dec->bit_cnt) & mask);
    return true;
}

static bool dec_read_run(oepl_g5_dec_t *dec, uint16_t *run_out) {
    uint8_t b = 0U;
    uint16_t v = 0U;
    if (!dec_read_bit(dec, &b)) return false;
    if (b == 0U) {
        if (!dec_read_bits(dec, 4U, &v)) return false;
        *run_out = v;
        return true;
    }
    if (!dec_read_bit(dec, &b)) return false;
    if (b == 0U) {
        if (!dec_read_bits(dec, 8U, &v)) return false;
        *run_out = (uint16_t)(16U + v);
        return true;
    }
    if (!dec_read_bits(dec, 12U, &v)) return false;
    *run_out = (uint16_t)(272U + v);
    return true;
}

bool oepl_g5_dec_init(oepl_g5_dec_t *dec, uint16_t width, uint16_t height,
                      uint32_t stream_base, uint32_t stream_size,
                      oepl_g5_read_fn read_fn, void *read_ctx) {
    if (!dec || !read_fn || width == 0U || height == 0U ||
        width > OEPL_G5_MAX_WIDTH || (width & 7U) != 0U || stream_size == 0U) {
        return false;
    }
    memset(dec, 0, sizeof(*dec));
    dec->read_fn = read_fn;
    dec->read_ctx = read_ctx;
    dec->stream_base = stream_base;
    dec->stream_pos = stream_base;
    dec->stream_end = stream_base + stream_size;
    dec->width = width;
    dec->height = height;
    dec->row_bytes = (uint16_t)(width >> 3);
    return true;
}

bool oepl_g5_dec_next_row(oepl_g5_dec_t *dec, const uint8_t **row_out) {
    if (!dec || !row_out || dec->y >= dec->height) return false;

    uint8_t *ref = dec->use_b ? dec->line_b : dec->line_a;
    uint8_t *cur = dec->use_b ? dec->line_a : dec->line_b;

    uint8_t same_flag = 0U;
    if (!dec_read_bit(dec, &same_flag)) return false;
    if (same_flag == 1U) {
        memcpy(cur, ref, dec->row_bytes);
        dec->use_b ^= 1U;
        dec->y++;
        *row_out = cur;
        return true;
    }

    memset(cur, 0, dec->row_bytes);
    int32_t a0 = -1;
    uint8_t c = 0U;

    while (a0 < (int32_t)dec->width) {
        uint8_t b = 0U;
        if (!dec_read_bit(dec, &b)) return false;

        int32_t start = (a0 < 0) ? 0 : a0;
        if (b == 1U) {
            // V0
            int32_t b1 = next_ref_change(ref, dec->width, a0, c);
            if (c == 1U) set_run_ones(cur, (uint16_t)start, (uint16_t)b1);
            a0 = b1;
            c ^= 1U;
            continue;
        }

        if (!dec_read_bit(dec, &b)) return false;
        if (b == 1U) {
            // 01x: VR1 (011) or VL1 (010)
            uint8_t sign_bit = 0U;
            if (!dec_read_bit(dec, &sign_bit)) return false;
            int32_t b1 = next_ref_change(ref, dec->width, a0, c);
            int32_t a1 = b1 + (sign_bit ? 1 : -1);
            if (a1 < start || a1 > (int32_t)dec->width) return false;
            if (c == 1U) set_run_ones(cur, (uint16_t)start, (uint16_t)a1);
            a0 = a1;
            c ^= 1U;
            continue;
        }

        if (!dec_read_bit(dec, &b)) return false;
        if (b == 1U) {
            // 001: Horizontal
            uint16_t run1 = 0U, run2 = 0U;
            if (!dec_read_run(dec, &run1) || !dec_read_run(dec, &run2)) return false;
            int32_t a1 = start + (int32_t)run1;
            int32_t a2 = a1 + (int32_t)run2;
            if (a1 > (int32_t)dec->width || a2 > (int32_t)dec->width) return false;
            if (c == 1U) {
                set_run_ones(cur, (uint16_t)start, (uint16_t)a1);
            } else {
                set_run_ones(cur, (uint16_t)a1, (uint16_t)a2);
            }
            a0 = a2;
            continue;
        }

        if (!dec_read_bit(dec, &b)) return false;
        if (b == 1U) {
            // 0001: Pass
            int32_t b1 = next_ref_change(ref, dec->width, a0, c);
            int32_t b2 = (b1 < (int32_t)dec->width)
                             ? next_change(ref, dec->width, b1, (uint8_t)(c ^ 1U))
                             : (int32_t)dec->width;
            if (b2 <= a0 || b2 > (int32_t)dec->width) return false;
            if (c == 1U) set_run_ones(cur, (uint16_t)start, (uint16_t)b2);
            a0 = b2;
            continue;
        }

        // 00001x (VR2/VL2) or 000001x (VR3/VL3)
        if (!dec_read_bit(dec, &b)) return false;
        int32_t delta = 0;
        if (b == 1U) {
            uint8_t sign_bit = 0U;
            if (!dec_read_bit(dec, &sign_bit)) return false;
            delta = sign_bit ? 2 : -2;
        } else {
            if (!dec_read_bit(dec, &b) || b != 1U) return false;
            uint8_t sign_bit = 0U;
            if (!dec_read_bit(dec, &sign_bit)) return false;
            delta = sign_bit ? 3 : -3;
        }
        int32_t b1 = next_ref_change(ref, dec->width, a0, c);
        int32_t a1 = b1 + delta;
        if (a1 < start || a1 > (int32_t)dec->width) return false;
        if (c == 1U) set_run_ones(cur, (uint16_t)start, (uint16_t)a1);
        a0 = a1;
        c ^= 1U;
    }

    dec->use_b ^= 1U;
    dec->y++;
    *row_out = cur;
    return true;
}
