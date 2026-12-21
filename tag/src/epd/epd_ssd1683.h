#ifndef _EPD_SSD1683_H_
#define _EPD_SSD1683_H_

#include <stdint.h>

#define EPD_CTRL_NAME               "SSD1683"
#define EPD_BUSY_ACTIVE_HIGH        1
#define EPD_SPI_HOLD_CS_LOW         0
#define EPD_SPI_CLK_IDLE_LOW        0
#define EPD_REVERSE_BYTE_ORDER      0
#define EPD_SPLASH_DTM2_CLEAR_BYTE  0x00U

static inline uint8_t epd_hw_splash_dtm1_byte(uint32_t idx, uint8_t bw) {
    (void)idx;
    return bw;
}

#endif // _EPD_SSD1683_H_
