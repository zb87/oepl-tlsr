#ifndef _EPD_UC8176_H_
#define _EPD_UC8176_H_

#include <stdint.h>

#define EPD_CTRL_NAME               "UC8176"
#define EPD_BUSY_ACTIVE_HIGH        0
#define EPD_SPI_HOLD_CS_LOW         0
#define EPD_SPI_CLK_IDLE_LOW        0
#define EPD_REVERSE_BYTE_ORDER      0
#define EPD_SPLASH_DTM2_CLEAR_BYTE  0xFFU

static inline uint8_t epd_hw_splash_dtm1_byte(uint32_t idx, uint8_t bw) {
    (void)idx;
    return bw;
}

void epd_uc8176_init_sel_bwr_pass2(void);

#endif // _EPD_UC8176_H_
