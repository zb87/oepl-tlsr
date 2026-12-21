#include "epd_drivers.h"

#include "board_config.h"
#include "epd_spi.h"
#include "platform/chip_8258/timer.h"

// UC8151 44-byte VCOM + 42-byte pixel LUTs (0x20..0x24)
static const uint8_t kUc8151LutVcomFast[44] = {
    0x00, 0x08, 0x00, 0x00, 0x00, 0x02,
    0x60, 0x28, 0x28, 0x00, 0x00, 0x01,
    0x00, 0x14, 0x00, 0x00, 0x00, 0x01,
    0x00, 0x12, 0x12, 0x00, 0x00, 0x01
};
static const uint8_t kUc8151LutWwFast[42] = {
    0x40, 0x08, 0x00, 0x00, 0x00, 0x02,
    0x90, 0x28, 0x28, 0x00, 0x00, 0x01,
    0x40, 0x14, 0x00, 0x00, 0x00, 0x01,
    0xA0, 0x12, 0x12, 0x00, 0x00, 0x01
};
static const uint8_t kUc8151LutBwFast[42] = {
    0x40, 0x08, 0x00, 0x00, 0x00, 0x02,
    0x90, 0x28, 0x28, 0x00, 0x00, 0x01,
    0x40, 0x14, 0x00, 0x00, 0x00, 0x01,
    0xA0, 0x12, 0x12, 0x00, 0x00, 0x01
};
static const uint8_t kUc8151LutWbFast[42] = {
    0x80, 0x08, 0x00, 0x00, 0x00, 0x02,
    0x90, 0x28, 0x28, 0x00, 0x00, 0x01,
    0x80, 0x14, 0x00, 0x00, 0x00, 0x01,
    0x50, 0x12, 0x12, 0x00, 0x00, 0x01
};
static const uint8_t kUc8151LutBbFast[42] = {
    0x80, 0x08, 0x00, 0x00, 0x00, 0x02,
    0x90, 0x28, 0x28, 0x00, 0x00, 0x01,
    0x80, 0x14, 0x00, 0x00, 0x00, 0x01,
    0x50, 0x12, 0x12, 0x00, 0x00, 0x01
};

// GxEPD2_213_flex differential partial LUTs (40 frames @ 100 Hz)
static const uint8_t kUc8151LutVcomPartial[44] = { 0x00, 0x28, 0x01, 0x00, 0x00, 0x01 };
static const uint8_t kUc8151LutWwPartial[42]   = { 0x00, 0x28, 0x01, 0x00, 0x00, 0x01 };
static const uint8_t kUc8151LutBwPartial[42]   = { 0x80, 0x28, 0x01, 0x00, 0x00, 0x01 };
static const uint8_t kUc8151LutWbPartial[42]   = { 0x40, 0x28, 0x01, 0x00, 0x00, 0x01 };
static const uint8_t kUc8151LutBbPartial[42]   = { 0x00, 0x28, 0x01, 0x00, 0x00, 0x01 };

void epd_hw_init_panel(epd_refresh_mode_t mode, uint8_t *temp_out) {
    gpio_write(GPIO_EPD_RESET, 0);
    epd_delay_ms(10);
    gpio_write(GPIO_EPD_RESET, 1);
    epd_delay_ms(20);

    if (mode != EPD_REFRESH_FULL_BWR) {
        EPD_WriteCmd(0x01);
        EPD_WriteData(0x03);
        EPD_WriteData(0x00);
        EPD_WriteData(0x2B);
        EPD_WriteData(0x2B);
        EPD_WriteData(0x03);

        EPD_WriteCmd(0x06);
        EPD_WriteData(0x17);
        EPD_WriteData(0x17);
        EPD_WriteData(0x17);

        EPD_WriteCmd(0x04);
        EPD_CheckStatus(100);

        EPD_WriteCmd(0x40);
        EPD_CheckStatus(100);
        uint8_t raw_temp = EPD_SPI_read();
        EPD_SPI_read();
        if (temp_out && raw_temp > 0 && raw_temp <= 80) {
            *temp_out = raw_temp;
        }

        EPD_WriteCmd(0x00);
        EPD_WriteData(0xBF);
        EPD_WriteData(0x0D);

        EPD_WriteCmd(0x30);
        EPD_WriteData(0x3A);

        // UC8151 TRES (0x61) takes strictly 3 parameter bytes: HRES, VRES_H, VRES_L
        EPD_WriteCmd(0x61);
        EPD_WriteData(0x80);
        EPD_WriteData(0x00);
        EPD_WriteData(0xFA);

        EPD_WriteCmd(0x82);
        EPD_WriteData(0x08);

        EPD_WriteCmd(0x50);
        EPD_WriteData((mode == EPD_REFRESH_PARTIAL_BW) ? 0x17 : 0x97);

        if (mode == EPD_REFRESH_PARTIAL_BW) {
            EPD_WriteCmdBuf(0x20, kUc8151LutVcomPartial, sizeof(kUc8151LutVcomPartial));
            EPD_WriteCmdBuf(0x21, kUc8151LutWwPartial, sizeof(kUc8151LutWwPartial));
            EPD_WriteCmdBuf(0x22, kUc8151LutBwPartial, sizeof(kUc8151LutBwPartial));
            EPD_WriteCmdBuf(0x23, kUc8151LutWbPartial, sizeof(kUc8151LutWbPartial));
            EPD_WriteCmdBuf(0x24, kUc8151LutBbPartial, sizeof(kUc8151LutBbPartial));
        } else {
            EPD_WriteCmdBuf(0x20, kUc8151LutVcomFast, sizeof(kUc8151LutVcomFast));
            EPD_WriteCmdBuf(0x21, kUc8151LutWwFast, sizeof(kUc8151LutWwFast));
            EPD_WriteCmdBuf(0x22, kUc8151LutBwFast, sizeof(kUc8151LutBwFast));
            EPD_WriteCmdBuf(0x23, kUc8151LutWbFast, sizeof(kUc8151LutWbFast));
            EPD_WriteCmdBuf(0x24, kUc8151LutBbFast, sizeof(kUc8151LutBbFast));
        }
        return;
    }

    EPD_WriteCmd(0x06);
    EPD_WriteData(0x17);
    EPD_WriteData(0x17);
    EPD_WriteData(0x17);

    EPD_WriteCmd(0x04);
    EPD_CheckStatus(100);

    EPD_WriteCmd(0x40);
    EPD_CheckStatus(100);
    uint8_t raw_temp = EPD_SPI_read();
    EPD_SPI_read();
    if (temp_out && raw_temp > 0 && raw_temp <= 80) {
        *temp_out = raw_temp;
    }

    EPD_WriteCmd(0x00);
    EPD_WriteData(0x0F);

    EPD_WriteCmd(0x50);
    EPD_WriteData(0x97);
}

void epd_hw_start_dtm1(void) { EPD_WriteCmd(0x10); }
void epd_hw_start_dtm2(void) { EPD_WriteCmd(0x13); }
void epd_hw_start_bw_old(void) { EPD_WriteCmd(0x13); }
void epd_hw_start_bw_new(void) { EPD_WriteCmd(0x10); }

void epd_hw_trigger_refresh(epd_refresh_mode_t mode, uint8_t *temp_out) {
    (void)mode;
    (void)temp_out;
    EPD_WriteCmd(0x12);
    uint32_t t0 = (uint32_t)clock_time();
    while (!EPD_IS_BUSY() && !clock_time_exceed(t0, 100000UL)) {
        epd_delay_ms(1);
    }
}

void epd_hw_set_sleep(void) {
    EPD_WriteCmd(0x92);
    EPD_WriteCmd(0x50);
    EPD_WriteData(0xF7);
    EPD_WriteCmd(0x02);
    EPD_CheckStatus(100);
    EPD_WriteCmd(0x07);
    EPD_WriteData(0xA5);
}
