#include "epd_drivers.h"

#include "board_config.h"
#include "epd_spi.h"
#include "platform/chip_8258/timer.h"

// UC8176 44-byte VCOM + 42-byte pixel LUTs (0x20..0x24)
static const uint8_t kUc8176LutVcomFast[44] = {
    0x00, 0x08, 0x00, 0x00, 0x00, 0x02,
    0x60, 0x28, 0x28, 0x00, 0x00, 0x01,
    0x00, 0x14, 0x00, 0x00, 0x00, 0x01,
    0x00, 0x12, 0x12, 0x00, 0x00, 0x01
};
static const uint8_t kUc8176LutWwFast[42] = {
    0x40, 0x08, 0x00, 0x00, 0x00, 0x02,
    0x90, 0x28, 0x28, 0x00, 0x00, 0x01,
    0x40, 0x14, 0x00, 0x00, 0x00, 0x01,
    0xA0, 0x12, 0x12, 0x00, 0x00, 0x01
};
static const uint8_t kUc8176LutBwFast[42] = {
    0x40, 0x08, 0x00, 0x00, 0x00, 0x02,
    0x90, 0x28, 0x28, 0x00, 0x00, 0x01,
    0x40, 0x14, 0x00, 0x00, 0x00, 0x01,
    0xA0, 0x12, 0x12, 0x00, 0x00, 0x01
};
static const uint8_t kUc8176LutWbFast[42] = {
    0x80, 0x08, 0x00, 0x00, 0x00, 0x02,
    0x90, 0x28, 0x28, 0x00, 0x00, 0x01,
    0x80, 0x14, 0x00, 0x00, 0x00, 0x01,
    0x50, 0x12, 0x12, 0x00, 0x00, 0x01
};
static const uint8_t kUc8176LutBbFast[42] = {
    0x80, 0x08, 0x00, 0x00, 0x00, 0x02,
    0x90, 0x28, 0x28, 0x00, 0x00, 0x01,
    0x80, 0x14, 0x00, 0x00, 0x00, 0x01,
    0x50, 0x12, 0x12, 0x00, 0x00, 0x01
};

// GxEPD2_420 partial LUTs (T1=25, T2=1, T3=4, T4=25 + 1 gnd frame)
static const uint8_t kUc8176LutVcomPartial[44] = {
    0x00, 25, 1, 4, 25, 1,
    0x00,  1, 0, 0,  0, 1
};
static const uint8_t kUc8176LutWwPartial[42] = {
    0x18, 25, 1, 4, 25, 1,
    0x00,  1, 0, 0,  0, 1
};
static const uint8_t kUc8176LutBwPartial[42] = {
    0x5A, 25, 1, 4, 25, 1,
    0x00,  1, 0, 0,  0, 1
};
static const uint8_t kUc8176LutWbPartial[42] = {
    0xA5, 25, 1, 4, 25, 1,
    0x00,  1, 0, 0,  0, 1
};
static const uint8_t kUc8176LutBbPartial[42] = {
    0x24, 25, 1, 4, 25, 1,
    0x00,  1, 0, 0,  0, 1
};

void epd_hw_init_panel(epd_refresh_mode_t mode, uint8_t *temp_out) {
    epd_delay_ms(10);
    gpio_write(GPIO_EPD_RESET, 0);
    epd_delay_ms(200);
    gpio_write(GPIO_EPD_RESET, 1);
    epd_delay_ms(200);
    EPD_CheckStatus(200);

    if (mode != EPD_REFRESH_FULL_BWR) {
        EPD_WriteCmd(0x01);
        EPD_WriteData(0x03);
        EPD_WriteData(0x00);
        EPD_WriteData(0x2B);
        EPD_WriteData(0x2B);

        EPD_WriteCmd(0x06);
        EPD_WriteData(0x17);
        EPD_WriteData(0x17);
        EPD_WriteData(0x17);

        EPD_WriteCmd(0x04);
        EPD_CheckStatus(200);

        EPD_WriteCmd(0x40);
        EPD_CheckStatus(100);
        uint8_t raw_temp = EPD_SPI_read();
        EPD_SPI_read();
        if (temp_out && raw_temp > 0 && raw_temp <= 80) {
            *temp_out = raw_temp;
        }

        EPD_WriteCmd(0x00);
        EPD_WriteData((mode == EPD_REFRESH_FAST_BW) ? 0x2F : 0x3F);

        EPD_WriteCmd(0x30);
        EPD_WriteData(0x3A);

        EPD_WriteCmd(0x61);
        EPD_WriteData(0x01);
        EPD_WriteData(0x90);
        EPD_WriteData(0x01);
        EPD_WriteData(0x2C);

        EPD_WriteCmd(0x82);
        EPD_WriteData(0x12);

        EPD_WriteCmd(0x50);
        EPD_WriteData((mode == EPD_REFRESH_PARTIAL_BW) ? 0xD7 : 0x97);

        if (mode == EPD_REFRESH_PARTIAL_BW) {
            EPD_WriteCmdBuf(0x20, kUc8176LutVcomPartial, sizeof(kUc8176LutVcomPartial));
            EPD_WriteCmdBuf(0x21, kUc8176LutWwPartial, sizeof(kUc8176LutWwPartial));
            EPD_WriteCmdBuf(0x22, kUc8176LutBwPartial, sizeof(kUc8176LutBwPartial));
            EPD_WriteCmdBuf(0x23, kUc8176LutWbPartial, sizeof(kUc8176LutWbPartial));
            EPD_WriteCmdBuf(0x24, kUc8176LutBbPartial, sizeof(kUc8176LutBbPartial));
        } else {
            EPD_WriteCmdBuf(0x20, kUc8176LutVcomFast, sizeof(kUc8176LutVcomFast));
            EPD_WriteCmdBuf(0x21, kUc8176LutWwFast, sizeof(kUc8176LutWwFast));
            EPD_WriteCmdBuf(0x22, kUc8176LutBwFast, sizeof(kUc8176LutBwFast));
            EPD_WriteCmdBuf(0x23, kUc8176LutWbFast, sizeof(kUc8176LutWbFast));
            EPD_WriteCmdBuf(0x24, kUc8176LutBbFast, sizeof(kUc8176LutBbFast));
        }
        return;
    }

    EPD_WriteCmd(0x04);
    EPD_CheckStatus(200);

    EPD_WriteCmd(0x40);
    EPD_CheckStatus(100);
    uint8_t raw_temp = EPD_SPI_read();
    EPD_SPI_read();
    if (temp_out && raw_temp > 0 && raw_temp <= 80) {
        *temp_out = raw_temp;
    }

    EPD_WriteCmd(0x00);
    EPD_WriteData(0x0F);
    EPD_WriteData(0x0D);

    EPD_WriteCmd(0x06);
    EPD_WriteData(0xD7);
    EPD_WriteData(0xD7);
    EPD_WriteData(0x3F);

    EPD_WriteCmd(0x50);
    EPD_WriteData(0x77);
}

void epd_hw_start_dtm1(void) { EPD_WriteCmd(0x10); }
void epd_hw_start_dtm2(void) { EPD_WriteCmd(0x13); }
void epd_hw_start_bw_old(void) { EPD_WriteCmd(0x13); }
void epd_hw_start_bw_new(void) { EPD_WriteCmd(0x10); }

void epd_hw_trigger_refresh(epd_refresh_mode_t mode, uint8_t *temp_out) {
    (void)temp_out;
    EPD_WriteCmd(0x12);
    if (mode == EPD_REFRESH_FULL_BWR) {
        epd_delay_ms(100);
    } else {
        uint32_t t0 = (uint32_t)clock_time();
        while (!EPD_IS_BUSY() && !clock_time_exceed(t0, 100000UL)) {
            epd_delay_ms(1);
        }
    }
}

void epd_hw_set_sleep(void) {
    EPD_WriteCmd(0x50);
    EPD_WriteData(0xF7);
    EPD_WriteCmd(0x02);
    EPD_CheckStatus(100);
    EPD_WriteCmd(0x07);
    EPD_WriteData(0xA5);
}
