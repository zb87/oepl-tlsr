#include "epd_drivers.h"

#include <stddef.h>
#include "board_config.h"
#include "epd_spi.h"
#include "platform/chip_8258/timer.h"

// UC8176 rev=000700 (UC8276-family) uses 7-byte LUT groups (8 groups = 56 B on 0x20..0x24):
//   [RP, VS_A|TP_A, VS_B|TP_B, VS_C|TP_C, VS_D|TP_D, SR_AB, SR_CD]
// Frame clock with 0x30 PLL = 0x09 is exactly 50.0 Hz (20 ms/frame).
// Voltage codes (2-bit VS): 0=0V/VCOM, 1=+VDH (Black), 2=-VDL (White), 3=+VDHR (Red).
#define UC_V0 0U
#define UC_VB 1U
#define UC_VW 2U
#define UC_VR 3U
#define G7(rp, va, ta, vb, tb) \
    (rp), (uint8_t)(((va) << 6) | ((ta) & 0x3FU)), (uint8_t)(((vb) << 6) | ((tb) & 0x3FU)), 0x00U, 0x00U, 0x01U, 0x00U
#define G7_0(rp, ta, tb) G7((rp), UC_V0, (ta), UC_V0, (tb))

static const uint8_t kUc8176LutZero[56] = { 0 };

// Fast BWR (KWR 0x2F 0x0D, CDI 0x77, fa_c3): 698f = 13.96 s nom / 14.08 s meas
// Beats OTP (17.14 s) on both contrast and Red chroma while 3.05 s faster.
static const uint8_t kUc8176LutFastBwrC[56] = {
    G7_0(5,  2,  5),
    G7_0(1, 15, 10),
    G7_0(1, 40,  0),
    G7_0(4,  5, 45),
    G7_0(5,  3, 55),
    G7_0(3, 28,  4),
    G7_0(1, 10,  2),
};
static const uint8_t kUc8176LutFastBwrR[56] = {
    G7(5, UC_VB,  2, UC_VW,  5),
    G7(1, UC_VW, 15, UC_V0, 10),
    G7(1, UC_VB, 40, UC_V0,  0),
    G7(4, UC_VW,  5, UC_VR, 45),
    G7(5, UC_VW,  3, UC_VR, 55),
    G7(3, UC_VR, 28, UC_V0,  4),
    G7(1, UC_V0, 10, UC_V0,  2),
};
static const uint8_t kUc8176LutFastBwrW[56] = {
    G7(5, UC_VB,  2, UC_VW,  5),
    G7(1, UC_VW, 15, UC_VW, 10),
    G7(1, UC_VW, 40, UC_V0,  0),
    G7(4, UC_VW,  5, UC_V0, 45),
    G7(5, UC_VW,  3, UC_V0, 55),
    G7(3, UC_V0, 28, UC_V0,  4),
    G7(1, UC_VW, 10, UC_V0,  2),
};
static const uint8_t kUc8176LutFastBwrB[56] = {
    G7(5, UC_VB,  2, UC_VW,  5),
    G7(1, UC_VW, 15, UC_V0, 10),
    G7(1, UC_VB, 40, UC_V0,  0),
    G7(4, UC_V0,  5, UC_V0, 45),
    G7(5, UC_V0,  3, UC_V0, 55),
    G7(3, UC_V0, 28, UC_V0,  4),
    G7(1, UC_VB, 10, UC_V0,  2),
};

// Fast B&W / Selective B&W Safe (KW 0x3F 0x0D, CDI 0xD7, fb_c1): 180f = 3.60 s nom / 3.66 s meas
// Strong unstick + 40f scrub clears red ink cleanly with zero pink tint.
static const uint8_t kUc8176LutFastBwC[56] = {
    G7_0(5,  2,  5),
    G7_0(1, 15, 10),
    G7_0(1, 40,  0),
    G7_0(5, 10,  4),
    G7_0(1,  8,  2),
};
static const uint8_t kUc8176LutFastBwW[56] = {
    G7(5, UC_VB,  2, UC_VW,  5),
    G7(1, UC_VW, 15, UC_VW, 10),
    G7(1, UC_VW, 40, UC_V0,  0),
    G7(5, UC_VW, 10, UC_V0,  4),
    G7(1, UC_VW,  8, UC_V0,  2),
};
static const uint8_t kUc8176LutFastBwB[56] = {
    G7(5, UC_VB,  2, UC_VW,  5),
    G7(1, UC_VW, 15, UC_V0, 10),
    G7(1, UC_VB, 40, UC_V0,  0),
    G7(5, UC_V0, 10, UC_V0,  4),
    G7(1, UC_VB,  8, UC_V0,  2),
};

// Differential Partial B&W (KW 0x3F 0x0D, CDI 0xD7, pc_c1): 80f = 1.60 s nom / 1.65 s meas
static const uint8_t kUc8176LutPartialC[56] = {
    G7_0(2,  4,  4),
    G7_0(1, 30,  0),
    G7_0(1, 20,  0),
    G7_0(2,  5,  2),
};
static const uint8_t kUc8176LutPartialWw[56] = {
    G7_0(2,  4,  4),
    G7_0(1, 30,  0),
    G7(1, UC_VW, 20, UC_V0, 0),
    G7(2, UC_VW,  5, UC_V0, 2),
};
static const uint8_t kUc8176LutPartialBw[56] = {
    G7(2, UC_VB,  4, UC_VW, 4),
    G7(1, UC_VW, 30, UC_V0, 0),
    G7(1, UC_VW, 20, UC_V0, 0),
    G7(2, UC_VW,  5, UC_V0, 2),
};
static const uint8_t kUc8176LutPartialWb[56] = {
    G7(2, UC_VW,  4, UC_VB, 4),
    G7(1, UC_VB, 30, UC_V0, 0),
    G7(1, UC_VB, 20, UC_V0, 0),
    G7_0(2,  5,  2),
};
static const uint8_t kUc8176LutPartialBb[56] = {
    G7_0(2,  4,  4),
    G7_0(1, 30,  0),
    G7(1, UC_VB, 20, UC_V0, 0),
    G7_0(2,  5,  2),
};

// Selective B&W Fast (KW 0x3F 0x0D, CDI 0xD7): 118f = 2.36 s nom
static const uint8_t kUc8176LutSelBwFastC[56] = {
    G7_0(4,  2,  4),
    G7_0(1, 12,  8),
    G7_0(1, 36,  0),
    G7_0(2, 10,  4),
    G7_0(1,  8,  2),
};
static const uint8_t kUc8176LutSelBwFastW[56] = {
    G7(4, UC_VB,  2, UC_VW, 4),
    G7(1, UC_VW, 12, UC_VW, 8),
    G7(1, UC_VW, 36, UC_V0, 0),
    G7(2, UC_VW, 10, UC_V0, 4),
    G7(1, UC_VW,  8, UC_V0, 2),
};
static const uint8_t kUc8176LutSelBwFastB[56] = {
    G7(4, UC_VB,  2, UC_VW, 4),
    G7(1, UC_VW, 12, UC_V0, 8),
    G7(1, UC_VB, 36, UC_V0, 0),
    G7(2, UC_V0, 10, UC_V0, 4),
    G7(1, UC_VB,  8, UC_V0, 2),
};

// Two-pass Selective BWR:
// UC8176 rev=000700 gates VS=11b (+VDHR) in KW mode (0x3F), so Selective BWR runs:
//   Pass 1 (KW  0x3F 0x0D, CDI 0xD7, fb_c2, 150f = 3.00 s nom): HOLD=0V, W, B, R-prep
//   Pass 2 (KWR 0x2F 0x0D, CDI 0xF7, 598f = 11.96 s nom):      HOLD/W=0V, B=0V+10f+B, R=+VDHR
static const uint8_t kUc8176LutSelBwrP1C[56] = {
    G7_0(4,  2,  5),
    G7_0(1, 12,  8),
    G7_0(1, 36,  0),
    G7_0(4, 10,  4),
    G7_0(1,  8,  2),
};
static const uint8_t kUc8176LutSelBwrP1W[56] = {
    G7(4, UC_VB,  2, UC_VW, 5),
    G7(1, UC_VW, 12, UC_VW, 8),
    G7(1, UC_VW, 36, UC_V0, 0),
    G7(4, UC_VW, 10, UC_V0, 4),
    G7(1, UC_VW,  8, UC_V0, 2),
};
static const uint8_t kUc8176LutSelBwrP1B[56] = {
    G7(4, UC_VB,  2, UC_VW, 5),
    G7(1, UC_VW, 12, UC_V0, 8),
    G7(1, UC_VB, 36, UC_V0, 0),
    G7(4, UC_V0, 10, UC_V0, 4),
    G7(1, UC_VB,  8, UC_V0, 2),
};
static const uint8_t kUc8176LutSelBwrP1RPrep[56] = {
    G7(4, UC_VB,  2, UC_VW, 5),
    G7(1, UC_VW, 12, UC_V0, 8),
    G7(1, UC_VB, 36, UC_V0, 0),
    G7_0(4, 10,  4),
    G7_0(1,  8,  2),
};

static const uint8_t kUc8176LutSelBwrP2C[56] = {
    G7_0(4,  5, 45),
    G7_0(5,  3, 55),
    G7_0(3, 28,  4),
    G7_0(1, 10,  2),
};
static const uint8_t kUc8176LutSelBwrP2R[56] = {
    G7(4, UC_VW,  5, UC_VR, 45),
    G7(5, UC_VW,  3, UC_VR, 55),
    G7(3, UC_VR, 28, UC_V0,  4),
    G7(1, UC_V0, 10, UC_V0,  2),
};
static const uint8_t kUc8176LutSelBwrP2B[56] = {
    G7_0(4,  5, 45),
    G7_0(5,  3, 55),
    G7_0(3, 28,  4),
    G7(1, UC_VB, 10, UC_V0,  2),
};

static void uc8176_write_common_regs(uint8_t psr0, uint8_t cdi) {
    EPD_WriteCmd(0x00);
    EPD_WriteData(psr0);
    EPD_WriteData(0x0D);

    EPD_WriteCmd(0x30);
    EPD_WriteData(0x09); // Exact 50.0 Hz on rev=000700 (OTP Bank 5)

    EPD_WriteCmd(0x61);
    EPD_WriteData(0x01);
    EPD_WriteData(0x90);
    EPD_WriteData(0x01);
    EPD_WriteData(0x2C);

    EPD_WriteCmd(0x82);
    EPD_WriteData(0x10); // -0.90 V VCOM_DC (OTP Bank 5)

    EPD_WriteCmd(0x60);
    EPD_WriteData(0x22); // TCON (OTP Bank 5)

    EPD_WriteCmd(0x50);
    EPD_WriteData(cdi);
}

static void uc8176_reset_and_pon(uint8_t *temp_out) {
    epd_delay_ms(10);
    gpio_write(GPIO_EPD_RESET, 0);
    epd_delay_ms(10);
    gpio_write(GPIO_EPD_RESET, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(200);

    EPD_WriteCmd(0x01);
    EPD_WriteData(0x03);
    EPD_WriteData(0x00);
    EPD_WriteData(0x3F);
    EPD_WriteData(0x3F);
    EPD_WriteData(0x0D); // VDHR +5.0 V (OTP Bank 5)

    EPD_WriteCmd(0x06);
    EPD_WriteData(0xD7);
    EPD_WriteData(0xD7);
    EPD_WriteData(0x3F); // BTST (OTP Bank 5)

    EPD_WriteCmd(0x04);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(500);

    if (temp_out) {
        EPD_WriteCmd(0x40);
        EPD_CheckStatus(100);
        uint8_t raw_temp = EPD_SPI_read();
        EPD_SPI_read();
        if (raw_temp > 0 && raw_temp <= 80) {
            *temp_out = raw_temp;
        }
    }
}

void epd_uc8176_init_sel_bwr_pass2(void) {
    uc8176_reset_and_pon(NULL);
    // KWR mode with floating border (VBD=11, DDX=11 -> 0xF7) so outside border does not flicker
    uc8176_write_common_regs(0x2F, 0xF7);
    EPD_WriteCmdBuf(0x20, kUc8176LutSelBwrP2C, sizeof(kUc8176LutSelBwrP2C));
    EPD_WriteCmdBuf(0x21, kUc8176LutZero, sizeof(kUc8176LutZero));
    EPD_WriteCmdBuf(0x22, kUc8176LutSelBwrP2R, sizeof(kUc8176LutSelBwrP2R));
    EPD_WriteCmdBuf(0x23, kUc8176LutZero, sizeof(kUc8176LutZero));
    EPD_WriteCmdBuf(0x24, kUc8176LutSelBwrP2B, sizeof(kUc8176LutSelBwrP2B));
    gpio_write(GPIO_EPD_CS, 1);
}

void epd_hw_init_panel(epd_refresh_mode_t mode, uint8_t *temp_out) {
    if (mode != EPD_REFRESH_FULL_BWR) {
        bool is_kwr_fast = (mode == EPD_REFRESH_FAST_BWR);
        uc8176_reset_and_pon(temp_out);
        // KWR: 0x2F 0x0D / CDI 0x77 (VBD=01 LUTW, DDX=11)
        // KW : 0x3F 0x0D / CDI 0xD7 (VBD=11 Float, DDX=01)
        uc8176_write_common_regs(is_kwr_fast ? 0x2F : 0x3F, is_kwr_fast ? 0x77 : 0xD7);

        if (is_kwr_fast) {
            EPD_WriteCmdBuf(0x20, kUc8176LutFastBwrC, sizeof(kUc8176LutFastBwrC));
            EPD_WriteCmdBuf(0x21, kUc8176LutZero, sizeof(kUc8176LutZero));
            EPD_WriteCmdBuf(0x22, kUc8176LutFastBwrR, sizeof(kUc8176LutFastBwrR));
            EPD_WriteCmdBuf(0x23, kUc8176LutFastBwrW, sizeof(kUc8176LutFastBwrW));
            EPD_WriteCmdBuf(0x24, kUc8176LutFastBwrB, sizeof(kUc8176LutFastBwrB));
        } else if (mode == EPD_REFRESH_SELECTIVE_BWR) {
            // Pass 1 in KW DDX=01: 0x21 LUTWW=0V(HOLD), 0x22 BW=W, 0x23 WB=B, 0x24 BB=R-prep
            EPD_WriteCmdBuf(0x20, kUc8176LutSelBwrP1C, sizeof(kUc8176LutSelBwrP1C));
            EPD_WriteCmdBuf(0x21, kUc8176LutZero, sizeof(kUc8176LutZero));
            EPD_WriteCmdBuf(0x22, kUc8176LutSelBwrP1W, sizeof(kUc8176LutSelBwrP1W));
            EPD_WriteCmdBuf(0x23, kUc8176LutSelBwrP1B, sizeof(kUc8176LutSelBwrP1B));
            EPD_WriteCmdBuf(0x24, kUc8176LutSelBwrP1RPrep, sizeof(kUc8176LutSelBwrP1RPrep));
        } else if (mode == EPD_REFRESH_SELECTIVE_BW_FAST) {
            EPD_WriteCmdBuf(0x20, kUc8176LutSelBwFastC, sizeof(kUc8176LutSelBwFastC));
            EPD_WriteCmdBuf(0x21, kUc8176LutZero, sizeof(kUc8176LutZero));
            EPD_WriteCmdBuf(0x22, kUc8176LutSelBwFastW, sizeof(kUc8176LutSelBwFastW));
            EPD_WriteCmdBuf(0x23, kUc8176LutSelBwFastB, sizeof(kUc8176LutSelBwFastB));
            EPD_WriteCmdBuf(0x24, kUc8176LutZero, sizeof(kUc8176LutZero));
        } else if (mode == EPD_REFRESH_SELECTIVE_BW) {
            EPD_WriteCmdBuf(0x20, kUc8176LutFastBwC, sizeof(kUc8176LutFastBwC));
            EPD_WriteCmdBuf(0x21, kUc8176LutZero, sizeof(kUc8176LutZero));
            EPD_WriteCmdBuf(0x22, kUc8176LutFastBwW, sizeof(kUc8176LutFastBwW));
            EPD_WriteCmdBuf(0x23, kUc8176LutFastBwB, sizeof(kUc8176LutFastBwB));
            EPD_WriteCmdBuf(0x24, kUc8176LutZero, sizeof(kUc8176LutZero));
        } else if (mode == EPD_REFRESH_PARTIAL_BW) {
            EPD_WriteCmdBuf(0x20, kUc8176LutPartialC, sizeof(kUc8176LutPartialC));
            EPD_WriteCmdBuf(0x21, kUc8176LutPartialWw, sizeof(kUc8176LutPartialWw));
            EPD_WriteCmdBuf(0x22, kUc8176LutPartialBw, sizeof(kUc8176LutPartialBw));
            EPD_WriteCmdBuf(0x23, kUc8176LutPartialWb, sizeof(kUc8176LutPartialWb));
            EPD_WriteCmdBuf(0x24, kUc8176LutPartialBb, sizeof(kUc8176LutPartialBb));
        } else {
            EPD_WriteCmdBuf(0x20, kUc8176LutFastBwC, sizeof(kUc8176LutFastBwC));
            EPD_WriteCmdBuf(0x21, kUc8176LutFastBwW, sizeof(kUc8176LutFastBwW));
            EPD_WriteCmdBuf(0x22, kUc8176LutFastBwW, sizeof(kUc8176LutFastBwW));
            EPD_WriteCmdBuf(0x23, kUc8176LutFastBwB, sizeof(kUc8176LutFastBwB));
            EPD_WriteCmdBuf(0x24, kUc8176LutFastBwB, sizeof(kUc8176LutFastBwB));
        }
        gpio_write(GPIO_EPD_CS, 1);
        return;
    }

    // Full BWR (factory OTP waveform, 17.14 s)
    epd_delay_ms(10);
    gpio_write(GPIO_EPD_RESET, 0);
    epd_delay_ms(200);
    gpio_write(GPIO_EPD_RESET, 1);
    epd_delay_ms(200);
    EPD_CheckStatus(200);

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
// UC8176 datasheet p.16: in B/W (KW) mode, 0x10 = OLD, 0x13 = NEW
void epd_hw_start_bw_old(void) { EPD_WriteCmd(0x10); }
void epd_hw_start_bw_new(void) { EPD_WriteCmd(0x13); }

void epd_hw_trigger_refresh(epd_refresh_mode_t mode, uint8_t *temp_out) {
    (void)temp_out;
    EPD_WriteCmd(0x12);
    gpio_write(GPIO_EPD_CS, 1);
    if (mode == EPD_REFRESH_FULL_BWR) {
        epd_delay_ms(100);
    } else {
        uint32_t t0 = (uint32_t)clock_time();
        while (!EPD_IS_BUSY() && !clock_time_exceed(t0, 150000UL)) {
            epd_delay_ms(1);
        }
    }
}

void epd_hw_set_sleep(void) {
    EPD_WriteCmd(0x50);
    EPD_WriteData(0xF7);
    EPD_WriteCmd(0x02);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(500);
    EPD_WriteCmd(0x07);
    EPD_WriteData(0xA5);
    epd_delay_ms(10);
    gpio_write(GPIO_EPD_CS, 1);
}
