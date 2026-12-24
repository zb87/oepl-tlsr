#ifndef _EPD_PIXEL_MAP_H_
#define _EPD_PIXEL_MAP_H_

#include <stdbool.h>
#include <stdint.h>

#ifndef BOARD_HANSHOW_E31A
#define BOARD_HANSHOW_E31A  0x26
#endif
#ifndef BOARD_HANSHOW_E31HA
#define BOARD_HANSHOW_E31HA 0x31
#endif
#ifndef BOARD_HANSHOW_E31PA
#define BOARD_HANSHOW_E31PA 0x42
#endif
#ifndef BOARD_ENDOR_0420
#define BOARD_ENDOR_0420    0x43
#endif
#ifndef BOARD_ENDOR_0750
#define BOARD_ENDOR_0750    0x44
#endif
#ifndef BOARD_ENDOR_0750_NFC
#define BOARD_ENDOR_0750_NFC 0x45
#endif

uint8_t epd_bitrev8(uint8_t b);

// Map output EPD byte index [0..plane_size-1] to source OEPL plane byte index
uint32_t epd_oepl_src_index(uint8_t board_id, uint32_t out_idx, uint32_t plane_size);

typedef enum {
    EPD_REFRESH_FULL_BWR   = 0,
    EPD_REFRESH_FAST_BW    = 1,
    EPD_REFRESH_PARTIAL_BW = 2,
    EPD_REFRESH_FAST_BWR   = 3,
    EPD_REFRESH_SELECTIVE_BW      = 4,
    EPD_REFRESH_SELECTIVE_BW_FAST = 5,
    EPD_REFRESH_SELECTIVE_BWR     = 6,
} epd_refresh_mode_t;

#define EPD_FAST_REFRESH_FULL_INTERVAL 10U

// Return true if the given board has a custom Fast BWR LUT
bool epd_board_supports_fast_bwr(uint8_t board_id);

// Select physical refresh mode from board capability, requested OEPL LUT,
// payload color presence, cached previous B&W frame availability, and streak.
epd_refresh_mode_t epd_select_refresh_mode(uint8_t board_id, uint8_t requested_lut,
                                           bool has_color_plane, bool has_prev_bw_frame,
                                           uint8_t fast_streak);

// Select selective-G5 refresh mode from OEPL G5 header flags
epd_refresh_mode_t epd_select_selective_mode(uint8_t g5_flags);

// Transform OEPL plane bytes (p0: 1=Black, p1: 1=Red) into hardware DTM1 (plane=0) or DTM2 (plane=1)
uint8_t epd_map_oepl_byte(uint8_t board_id, uint8_t dtm_plane, uint32_t out_idx,
                          uint8_t p0_byte, uint8_t p1_byte);

// Transform OEPL plane 0 byte (1=Black, 0=White) into hardware B&W byte (0=Black, 1=White)
uint8_t epd_map_oepl_bw_byte(uint8_t board_id, uint32_t out_idx, uint8_t p0_byte);

#endif // _EPD_PIXEL_MAP_H_
