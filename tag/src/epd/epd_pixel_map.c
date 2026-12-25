#include "epd_pixel_map.h"
#include "oepl_g5.h"
#include "oepl_proto.h"

bool epd_board_supports_fast_bwr(uint8_t board_id) {
    return board_id == BOARD_HANSHOW_E31HA ||
           board_id == BOARD_HANSHOW_E31A ||
           board_id == BOARD_HANSHOW_E31PA ||
           board_id == BOARD_ENDOR_0420 ||
           board_id == BOARD_ENDOR_0750 ||
           board_id == BOARD_ENDOR_0750_NFC;
}

epd_refresh_mode_t epd_select_refresh_mode(uint8_t board_id, uint8_t requested_lut,
                                           bool has_color_plane, bool has_prev_bw_frame,
                                           uint8_t fast_streak) {
    if (requested_lut == EPD_LUT_FAST_BWR) {
        if (fast_streak >= EPD_FAST_REFRESH_FULL_INTERVAL) {
            return EPD_REFRESH_FULL_BWR;
        }
        if (!has_color_plane) {
            return EPD_REFRESH_FAST_BW;
        }
        return epd_board_supports_fast_bwr(board_id) ? EPD_REFRESH_FAST_BWR : EPD_REFRESH_FULL_BWR;
    }
    if (has_color_plane) {
        return EPD_REFRESH_FULL_BWR;
    }
    if (requested_lut != EPD_LUT_FAST_NO_REDS && requested_lut != EPD_LUT_FAST) {
        return EPD_REFRESH_FULL_BWR;
    }
    if (fast_streak >= EPD_FAST_REFRESH_FULL_INTERVAL) {
        return EPD_REFRESH_FULL_BWR;
    }
    if (requested_lut == EPD_LUT_FAST && has_prev_bw_frame) {
        return EPD_REFRESH_PARTIAL_BW;
    }
    return EPD_REFRESH_FAST_BW;
}

epd_refresh_mode_t epd_select_selective_mode(uint8_t g5_flags) {
    if ((g5_flags & OEPL_G5_FLAG_SELECTIVE_BWR) != 0U) {
        return EPD_REFRESH_SELECTIVE_BWR;
    }
    if ((g5_flags & OEPL_G5_FLAG_SELECTIVE_FAST) != 0U) {
        return EPD_REFRESH_SELECTIVE_BW_FAST;
    }
    return EPD_REFRESH_SELECTIVE_BW;
}

uint8_t epd_bitrev8(uint8_t b) {
    b = (uint8_t)(((b & 0xF0u) >> 4) | ((b & 0x0Fu) << 4));
    b = (uint8_t)(((b & 0xCCu) >> 2) | ((b & 0x33u) << 2));
    b = (uint8_t)(((b & 0xAAu) >> 1) | ((b & 0x55u) << 1));
    return b;
}

uint32_t epd_oepl_src_index(uint8_t board_id, uint32_t out_idx, uint32_t plane_size) {
    if (board_id == BOARD_HANSHOW_E31HA && out_idx < plane_size) {
        return (plane_size - 1u) - out_idx;
    }
    return out_idx;
}

uint8_t epd_map_oepl_byte(uint8_t board_id, uint8_t dtm_plane, uint32_t out_idx,
                          uint8_t p0_byte, uint8_t p1_byte) {
    switch (board_id) {
        case BOARD_HANSHOW_E31HA: {
            // UC8151 2.13": hwType 0x45 (rotate_buffer=3 -> eff_rot=1)
            // Byte order reversed + bit order reversed; 122 vertical lines padded on byte 15
            uint8_t p0 = epd_bitrev8(p0_byte);
            uint8_t p1 = epd_bitrev8(p1_byte);
            if (dtm_plane == 0) {
                uint8_t v = (uint8_t)((~p0) | p1);
                if ((out_idx & 0x0Fu) == 15u) v |= 0x3Fu;
                return v;
            } else {
                uint8_t v = p1;
                if ((out_idx & 0x0Fu) == 15u) v &= 0xC0u;
                return v;
            }
        }
        case BOARD_HANSHOW_E31PA: {
            // UC8176 4.2": DTM1 0=Black/1=White, DTM2 0=Red/1=Non-red
            if (dtm_plane == 0) {
                return (uint8_t)((~p0_byte) | p1_byte);
            }
            return (uint8_t)(~p1_byte);
        }
        case BOARD_HANSHOW_E31A:
        case BOARD_ENDOR_0420: {
            // SSD1680 2.66" & SSD1683 4.2": DTM1 (0x24) 0=Black/1=White, DTM2 (0x26) 1=Red/0=Non-red
            if (dtm_plane == 0) {
                return (uint8_t)((~p0_byte) | p1_byte);
            }
            return p1_byte;
        }
        case BOARD_ENDOR_0750:
        case BOARD_ENDOR_0750_NFC: {
            // 7.5" BWR: ENDOR_0750 uses 1-byte CDI (0x50=0x87), ENDOR_0750_NFC uses 2-byte CDI
            // (0x50=0x20,0x07). Both map DTM1 0=White/1=Black, DTM2 1=Red/0=Non-red.
            if (dtm_plane == 0) {
                return (uint8_t)(p0_byte & (uint8_t)(~p1_byte));
            }
            return p1_byte;
        }
        default:
            return (dtm_plane == 0) ? (uint8_t)(~p0_byte) : p1_byte;
    }
}

uint8_t epd_map_oepl_bw_byte(uint8_t board_id, uint32_t out_idx, uint8_t p0_byte) {
    if (board_id == BOARD_HANSHOW_E31HA) {
        uint8_t v = (uint8_t)(~epd_bitrev8(p0_byte));
        if ((out_idx & 0x0Fu) == 15u) {
            v |= 0x3Fu;
        }
        return v;
    }
    return (uint8_t)(~p0_byte);
}
