#ifndef _EPD_UC8179_H_
#define _EPD_UC8179_H_

#include <stdint.h>
#include "board_config.h"

#ifndef EPD_DTM2_ACTIVE_HIGH
#define EPD_DTM2_ACTIVE_HIGH        0
#endif
#ifndef EPD_UC8179_LEGACY_1B_CDI
#define EPD_UC8179_LEGACY_1B_CDI    0
#endif

#define EPD_CTRL_NAME               "UC8179"
#define EPD_BUSY_ACTIVE_HIGH        0
#define EPD_SPI_HOLD_CS_LOW         1
#define EPD_SPI_CLK_IDLE_LOW        1
#define EPD_REVERSE_BYTE_ORDER      0
#define EPD_SPLASH_DTM2_CLEAR_BYTE  (EPD_DTM2_ACTIVE_HIGH ? 0x00U : 0xFFU)

static inline uint8_t epd_hw_splash_dtm1_byte(uint32_t idx, uint8_t bw) {
    (void)idx;
    return (uint8_t)(~bw);
}

#if !EPD_UC8179_LEGACY_1B_CDI
void epd_uc8179_init_sel_bwr_pass2(void);
#endif

#endif // _EPD_UC8179_H_
