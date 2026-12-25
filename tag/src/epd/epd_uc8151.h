#ifndef _EPD_UC8151_H_
#define _EPD_UC8151_H_

#include <stdint.h>

#define EPD_CTRL_NAME               "UC8151"
#define EPD_BUSY_ACTIVE_HIGH        0
#define EPD_SPI_HOLD_CS_LOW         0
#define EPD_SPI_CLK_IDLE_LOW        0
#define EPD_REVERSE_BYTE_ORDER      1
#define EPD_SPLASH_DTM2_CLEAR_BYTE  0x00U

static inline uint8_t epd_hw_splash_dtm1_byte(uint32_t idx, uint8_t bw) {
    if ((idx & 0x0FU) == 15U) {
        bw |= 0x3FU;
    }
    return bw;
}

void epd_uc8151_init_sel_bwr_pass2(void);

#endif // _EPD_UC8151_H_
