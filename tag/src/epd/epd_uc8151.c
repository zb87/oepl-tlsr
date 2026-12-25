#include "epd_drivers.h"

#include <stddef.h>
#include "board_config.h"
#include "epd_spi.h"
#include "platform/chip_8258/timer.h"

// 213-debug (m3na, UC8151D/UC8253 rev=0008FE) uses 7-byte LUT groups (8 groups = 56 B on 0x20..0x24):
//   [RP, VS_A|TP_A, VS_B|TP_B, VS_C|TP_C, VS_D|TP_D, SR_AB, SR_CD]
// Frame clock with 0x30 PLL = 0x09 is exactly 50.0 Hz (20 ms/frame).
// OTP Bank 5 (20-25 C): VDH=0x3F, VDL=0x3F, VDHR=0x19, VCOM_DC=0x13, CDI=0x57 (white border).
// NOTE: Writing OTP 0x06 BTST = C7 00 C7 in REG=1 mode hangs BUSY=1 on long LUTs; keep reset default.
// Voltage codes (2-bit VS): 0=0V/VCOM, 1=+VDH (Black), 2=-VDL (White), 3=+VDHR (Red).
#define UC_V0 0U
#define UC_VB 1U
#define UC_VW 2U
#define UC_VR 3U
#define G7(rp, va, ta, vb, tb) \
    (rp), (uint8_t)(((va) << 6) | ((ta) & 0x3FU)), (uint8_t)(((vb) << 6) | ((tb) & 0x3FU)), 0x00U, 0x00U, 0x01U, 0x00U
#define G7_0(rp, ta, tb) G7((rp), UC_V0, (ta), UC_V0, (tb))

static const uint8_t kUc8151LutZero[56] = { 0 };

// Fast BWR (KWR 0xEF 0x0D, CDI 0x57 white border, fa1b): 450f = 9.00 s nom / 9.07 s meas
// Almost 2x faster than OTP (17.57 s), zero full-screen red flash at start, crisp white border.
// Measured: W=179.3, B=18.1, con=161.2, RG_R=106.0, RW=-1.1, BW=-4.1, RB=+0.2, soak30 dRG=-1.97.
static const uint8_t kUc8151LutFastBwrC[56] = {
    G7_0(4,  2,  5),
    G7_0(3,  8,  8),
    G7_0(1, 36,  0),
    G7_0(4,  4, 46),
    G7_0(3,  4, 36),
    G7_0(1, 16,  2),
};
static const uint8_t kUc8151LutFastBwrR[56] = {
    G7(4, UC_VB,  2, UC_VW,  5),
    G7(3, UC_VB,  8, UC_VW,  8),
    G7(1, UC_VB, 36, UC_V0,  0),
    G7(4, UC_VW,  4, UC_VR, 46),
    G7(3, UC_VW,  4, UC_VR, 36),
    G7(1, UC_V0, 16, UC_V0,  2),
};
static const uint8_t kUc8151LutFastBwrW[56] = {
    G7(4, UC_VB,  2, UC_VW,  5),
    G7(3, UC_VW,  8, UC_VB,  8),
    G7(1, UC_VW, 36, UC_V0,  0),
    G7(4, UC_VW,  4, UC_V0, 46),
    G7(3, UC_VW,  4, UC_V0, 36),
    G7(1, UC_VW, 16, UC_V0,  2),
};
static const uint8_t kUc8151LutFastBwrB[56] = {
    G7(4, UC_VB,  2, UC_VW,  5),
    G7(3, UC_VB,  8, UC_VW,  8),
    G7(1, UC_VB, 36, UC_V0,  0),
    G7(4, UC_V0,  4, UC_V0, 46),
    G7(3, UC_V0,  4, UC_V0, 36),
    G7(1, UC_VB, 16, UC_V0,  2),
};

// Fast B&W / Selective B&W Safe (KW 0xFF 0x0D, CDI 0xD7, fbw1_160_d7): 150f = 3.00 s nom / 3.05 s meas
// Measured from vivid BWR pat=2: W=165.4, B=19.5, con=146.0, RW_RG=+2.8, RB_RG=+4.9, BW_dL=+5.8.
static const uint8_t kUc8151LutFastBwC[56] = {
    G7_0(4,  2,  5),
    G7_0(1, 12,  8),
    G7_0(1, 36,  0),
    G7_0(4, 10,  4),
    G7_0(1,  8,  2),
};
static const uint8_t kUc8151LutFastBwW[56] = {
    G7(4, UC_VB,  2, UC_VW,  5),
    G7(1, UC_VW, 12, UC_VW,  8),
    G7(1, UC_VW, 36, UC_V0,  0),
    G7(4, UC_VW, 10, UC_V0,  4),
    G7(1, UC_VW,  8, UC_V0,  2),
};
static const uint8_t kUc8151LutFastBwB[56] = {
    G7(4, UC_VB,  2, UC_VW,  5),
    G7(1, UC_VW, 12, UC_V0,  8),
    G7(1, UC_VB, 36, UC_V0,  0),
    G7(4, UC_V0, 10, UC_V0,  4),
    G7(1, UC_VB,  8, UC_V0,  2),
};

// Differential Partial B&W (KW 0xFF 0x0D, CDI 0xD7, pc2_68): 68f = 1.36 s nom / 1.41 s meas
// Measured pat=5 -> 6: WB_blk=25.1, BB_blk=18.5, halo=-6.57, BW_wht=123.2.
static const uint8_t kUc8151LutPartialC[56] = {
    G7_0(2,  3,  3),
    G7_0(1, 26,  0),
    G7_0(1, 18,  0),
    G7_0(2,  4,  2),
};
static const uint8_t kUc8151LutPartialWw[56] = {
    G7_0(2,  3,  3),
    G7_0(1, 26,  0),
    G7(1, UC_VW, 18, UC_V0, 0),
    G7(2, UC_VW,  4, UC_V0, 2),
};
static const uint8_t kUc8151LutPartialBw[56] = {
    G7(2, UC_VB,  3, UC_VW, 3),
    G7(1, UC_VW, 26, UC_V0, 0),
    G7(1, UC_VW, 18, UC_V0, 0),
    G7(2, UC_VW,  4, UC_V0, 2),
};
static const uint8_t kUc8151LutPartialWb[56] = {
    G7(2, UC_VW,  3, UC_VB, 3),
    G7(1, UC_VB, 26, UC_V0, 0),
    G7(1, UC_VB, 18, UC_V0, 0),
    G7_0(2,  4,  2),
};
static const uint8_t kUc8151LutPartialBb[56] = {
    G7_0(2,  3,  3),
    G7_0(1, 26,  0),
    G7(1, UC_VB, 18, UC_V0, 0),
    G7_0(2,  4,  2),
};

// Selective B&W Fast (KW 0xFF 0x0D, CDI 0xD7): 118f = 2.36 s nom / 2.41 s meas
static const uint8_t kUc8151LutSelBwFastC[56] = {
    G7_0(4,  2,  4),
    G7_0(1, 12,  8),
    G7_0(1, 36,  0),
    G7_0(2, 10,  4),
    G7_0(1,  8,  2),
};
static const uint8_t kUc8151LutSelBwFastW[56] = {
    G7(4, UC_VB,  2, UC_VW, 4),
    G7(1, UC_VW, 12, UC_VW, 8),
    G7(1, UC_VW, 36, UC_V0, 0),
    G7(2, UC_VW, 10, UC_V0, 4),
    G7(1, UC_VW,  8, UC_V0, 2),
};
static const uint8_t kUc8151LutSelBwFastB[56] = {
    G7(4, UC_VB,  2, UC_VW, 4),
    G7(1, UC_VW, 12, UC_V0, 8),
    G7(1, UC_VB, 36, UC_V0, 0),
    G7(2, UC_V0, 10, UC_V0, 4),
    G7(1, UC_VB,  8, UC_V0, 2),
};

// Two-pass Selective BWR (splits fa1b cleanly: 112f + 338f = 450f = 9.00 s nom):
// UC8151D rev=0008FE gates VS=11b (+VDHR) in KW mode (0xFF), so Selective BWR runs:
//   Pass 1 (KW  0xFF 0x0D, CDI 0xD7, 112f = 2.24 s nom): HOLD=0V, W, B, R-prep
//   Pass 2 (KWR 0xEF 0x0D, CDI 0xD7, 338f = 6.76 s nom): HOLD/W=0V, B=0V+16f+B, R=+VDHR
static const uint8_t kUc8151LutSelBwrP1C[56] = {
    G7_0(4,  2,  5),
    G7_0(3,  8,  8),
    G7_0(1, 36,  0),
};
static const uint8_t kUc8151LutSelBwrP1W[56] = {
    G7(4, UC_VB,  2, UC_VW,  5),
    G7(3, UC_VW,  8, UC_VB,  8),
    G7(1, UC_VW, 36, UC_V0,  0),
};
static const uint8_t kUc8151LutSelBwrP1B[56] = {
    G7(4, UC_VB,  2, UC_VW,  5),
    G7(3, UC_VB,  8, UC_VW,  8),
    G7(1, UC_VB, 36, UC_V0,  0),
};

static const uint8_t kUc8151LutSelBwrP2C[56] = {
    G7_0(4,  4, 46),
    G7_0(3,  4, 36),
    G7_0(1, 16,  2),
};
static const uint8_t kUc8151LutSelBwrP2R[56] = {
    G7(4, UC_VW,  4, UC_VR, 46),
    G7(3, UC_VW,  4, UC_VR, 36),
    G7(1, UC_V0, 16, UC_V0,  2),
};
static const uint8_t kUc8151LutSelBwrP2B[56] = {
    G7_0(4,  4, 46),
    G7_0(3,  4, 36),
    G7(1, UC_VB, 16, UC_V0,  2),
};

static uint8_t uc8151_read_tsc_temp_c(void) {
    EPD_WriteCmd(0x40);
    EPD_CheckStatus(100);
    // Hold CS=0 continuously across both read bytes (EPD_SPI_HOLD_CS_LOW = 0 on UC8151).
    uint8_t buf[2] = { 0, 0 };
    gpio_write(GPIO_EPD_CS, 0);
    gpio_write(GPIO_EPD_CLK, 0);
    gpio_set_output_en(GPIO_EPD_MOSI, 0);
    gpio_set_input_en(GPIO_EPD_MOSI, 1);
    EPD_ENABLE_WRITE_DATA();
    sleep_us(1);
    for (uint8_t i = 0; i < 2U; i++) {
        uint8_t v = 0U;
        for (uint8_t bit = 0; bit < 8U; bit++) {
            gpio_write(GPIO_EPD_CLK, 0);
            sleep_us(1);
            gpio_write(GPIO_EPD_CLK, 1);
            sleep_us(1);
            v = (uint8_t)((v << 1) | (gpio_read(GPIO_EPD_MOSI) ? 1U : 0U));
        }
        gpio_write(GPIO_EPD_CLK, 0);
        buf[i] = v;
    }
    gpio_set_output_en(GPIO_EPD_MOSI, 1);
    gpio_set_input_en(GPIO_EPD_MOSI, 0);
    gpio_write(GPIO_EPD_CS, 1);
    return buf[0];
}

static void uc8151_write_common_regs(uint8_t psr0, uint8_t cdi) {
    EPD_WriteCmd(0x00);
    EPD_WriteData(psr0);
    EPD_WriteData(0x0D);

    EPD_WriteCmd(0x30);
    EPD_WriteData(0x09); // Exact 50.0 Hz on rev=0008FE (OTP Bank 5)

    // UC8151 TRES (0x61) takes strictly 3 parameter bytes: HRES, VRES_H, VRES_L
    EPD_WriteCmd(0x61);
    EPD_WriteData(0x80);
    EPD_WriteData(0x00);
    EPD_WriteData(0xFA);

    EPD_WriteCmd(0x82);
    EPD_WriteData(0x13); // VCOM_DC (OTP Bank 5)

    EPD_WriteCmd(0x50);
    EPD_WriteData(cdi);
}

static void uc8151_reset_and_pon(uint8_t *temp_out, bool override_pwr, bool write_btst_otp) {
    gpio_write(GPIO_EPD_RESET, 0);
    epd_delay_ms(10);
    gpio_write(GPIO_EPD_RESET, 1);
    epd_delay_ms(20);
    EPD_CheckStatus(200);

    if (override_pwr) {
        EPD_WriteCmd(0x01);
        EPD_WriteData(0x03);
        EPD_WriteData(0x00);
        EPD_WriteData(0x3F);
        EPD_WriteData(0x3F);
        EPD_WriteData(0x19); // VDHR (OTP Bank 5)
    }

    if (write_btst_otp) {
        EPD_WriteCmd(0x06);
        EPD_WriteData(0x17);
        EPD_WriteData(0x17);
        EPD_WriteData(0x17);
    }

    EPD_WriteCmd(0x04);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(500);

    if (temp_out) {
        uint8_t raw_temp = uc8151_read_tsc_temp_c();
        if (raw_temp > 0U && raw_temp <= 80U) {
            *temp_out = raw_temp;
        }
    }
}

void epd_uc8151_init_sel_bwr_pass2(void) {
    uc8151_reset_and_pon(NULL, true, false);
    // KWR mode with floating border (VBD=11, DDX=01 -> 0xD7) so outside border does not flicker
    uc8151_write_common_regs(0xEF, 0xD7);
    EPD_WriteCmdBuf(0x20, kUc8151LutSelBwrP2C, sizeof(kUc8151LutSelBwrP2C));
    EPD_WriteCmdBuf(0x21, kUc8151LutZero, sizeof(kUc8151LutZero));
    EPD_WriteCmdBuf(0x22, kUc8151LutSelBwrP2R, sizeof(kUc8151LutSelBwrP2R));
    EPD_WriteCmdBuf(0x23, kUc8151LutZero, sizeof(kUc8151LutZero));
    EPD_WriteCmdBuf(0x24, kUc8151LutSelBwrP2B, sizeof(kUc8151LutSelBwrP2B));
    gpio_write(GPIO_EPD_CS, 1);
}

void epd_hw_init_panel(epd_refresh_mode_t mode, uint8_t *temp_out) {
    if (mode != EPD_REFRESH_FULL_BWR) {
        bool is_kwr_fast = (mode == EPD_REFRESH_FAST_BWR);
        // Never write OTP BTST=C7 00 C7 in REG=1 mode (hangs BUSY=1 on long LUTs).
        uc8151_reset_and_pon(temp_out, true, false);
        // KWR: 0xEF 0x0D / CDI 0x57 (VBD=01 white border, DDX=01)
        // KW : 0xFF 0x0D / CDI 0xD7 (VBD=11 floating border, DDX=01)
        uc8151_write_common_regs(is_kwr_fast ? 0xEF : 0xFF, is_kwr_fast ? 0x57 : 0xD7);

        if (is_kwr_fast) {
            EPD_WriteCmdBuf(0x20, kUc8151LutFastBwrC, sizeof(kUc8151LutFastBwrC));
            EPD_WriteCmdBuf(0x21, kUc8151LutZero, sizeof(kUc8151LutZero));
            EPD_WriteCmdBuf(0x22, kUc8151LutFastBwrR, sizeof(kUc8151LutFastBwrR));
            EPD_WriteCmdBuf(0x23, kUc8151LutFastBwrW, sizeof(kUc8151LutFastBwrW));
            EPD_WriteCmdBuf(0x24, kUc8151LutFastBwrB, sizeof(kUc8151LutFastBwrB));
        } else if (mode == EPD_REFRESH_SELECTIVE_BWR) {
            // Pass 1 in KW DDX=01: 0x21 LUTWW=0V(HOLD), 0x22 BW=W, 0x23 WB=B, 0x24 BB=R-prep
            EPD_WriteCmdBuf(0x20, kUc8151LutSelBwrP1C, sizeof(kUc8151LutSelBwrP1C));
            EPD_WriteCmdBuf(0x21, kUc8151LutZero, sizeof(kUc8151LutZero));
            EPD_WriteCmdBuf(0x22, kUc8151LutSelBwrP1W, sizeof(kUc8151LutSelBwrP1W));
            EPD_WriteCmdBuf(0x23, kUc8151LutSelBwrP1B, sizeof(kUc8151LutSelBwrP1B));
            EPD_WriteCmdBuf(0x24, kUc8151LutSelBwrP1B, sizeof(kUc8151LutSelBwrP1B));
        } else if (mode == EPD_REFRESH_SELECTIVE_BW_FAST) {
            EPD_WriteCmdBuf(0x20, kUc8151LutSelBwFastC, sizeof(kUc8151LutSelBwFastC));
            EPD_WriteCmdBuf(0x21, kUc8151LutZero, sizeof(kUc8151LutZero));
            EPD_WriteCmdBuf(0x22, kUc8151LutSelBwFastW, sizeof(kUc8151LutSelBwFastW));
            EPD_WriteCmdBuf(0x23, kUc8151LutSelBwFastB, sizeof(kUc8151LutSelBwFastB));
            EPD_WriteCmdBuf(0x24, kUc8151LutZero, sizeof(kUc8151LutZero));
        } else if (mode == EPD_REFRESH_SELECTIVE_BW) {
            EPD_WriteCmdBuf(0x20, kUc8151LutFastBwC, sizeof(kUc8151LutFastBwC));
            EPD_WriteCmdBuf(0x21, kUc8151LutZero, sizeof(kUc8151LutZero));
            EPD_WriteCmdBuf(0x22, kUc8151LutFastBwW, sizeof(kUc8151LutFastBwW));
            EPD_WriteCmdBuf(0x23, kUc8151LutFastBwB, sizeof(kUc8151LutFastBwB));
            EPD_WriteCmdBuf(0x24, kUc8151LutZero, sizeof(kUc8151LutZero));
        } else if (mode == EPD_REFRESH_PARTIAL_BW) {
            EPD_WriteCmdBuf(0x20, kUc8151LutPartialC, sizeof(kUc8151LutPartialC));
            EPD_WriteCmdBuf(0x21, kUc8151LutPartialWw, sizeof(kUc8151LutPartialWw));
            EPD_WriteCmdBuf(0x22, kUc8151LutPartialBw, sizeof(kUc8151LutPartialBw));
            EPD_WriteCmdBuf(0x23, kUc8151LutPartialWb, sizeof(kUc8151LutPartialWb));
            EPD_WriteCmdBuf(0x24, kUc8151LutPartialBb, sizeof(kUc8151LutPartialBb));
        } else {
            EPD_WriteCmdBuf(0x20, kUc8151LutFastBwC, sizeof(kUc8151LutFastBwC));
            EPD_WriteCmdBuf(0x21, kUc8151LutFastBwW, sizeof(kUc8151LutFastBwW));
            EPD_WriteCmdBuf(0x22, kUc8151LutFastBwW, sizeof(kUc8151LutFastBwW));
            EPD_WriteCmdBuf(0x23, kUc8151LutFastBwB, sizeof(kUc8151LutFastBwB));
            EPD_WriteCmdBuf(0x24, kUc8151LutFastBwB, sizeof(kUc8151LutFastBwB));
        }
        gpio_write(GPIO_EPD_CS, 1);
        return;
    }

    // Full BWR (factory OTP waveform, 17.57 s)
    uc8151_reset_and_pon(temp_out, false, true);

    EPD_WriteCmd(0x00);
    EPD_WriteData(0x0F);

    // Fix Red border: OTP uses 0x57 (VBD=01 white border, DDX=01), not legacy 0x97 (VBD=10 red).
    EPD_WriteCmd(0x50);
    EPD_WriteData(0x57);
    gpio_write(GPIO_EPD_CS, 1);
}

void epd_hw_start_dtm1(void) { EPD_WriteCmd(0x10); }
void epd_hw_start_dtm2(void) { EPD_WriteCmd(0x13); }
// UC8151D rev=0008FE: in B/W (KW) mode, 0x10 = OLD, 0x13 = NEW (same as UC8176).
void epd_hw_start_bw_old(void) { EPD_WriteCmd(0x10); }
void epd_hw_start_bw_new(void) { EPD_WriteCmd(0x13); }

void epd_hw_trigger_refresh(epd_refresh_mode_t mode, uint8_t *temp_out) {
    (void)mode;
    (void)temp_out;
    EPD_WriteCmd(0x12);
    gpio_write(GPIO_EPD_CS, 1);
    uint32_t t0 = (uint32_t)clock_time();
    while (!EPD_IS_BUSY() && !clock_time_exceed(t0, 150000UL)) {
        epd_delay_ms(1);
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
