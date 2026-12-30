#include "epd_drivers.h"

#include "board_config.h"
#include "debug_uart.h"
#include "epd_spi.h"
#include "platform/chip_8258/clock.h"
#include "platform/chip_8258/timer.h"

// UC8179 60-byte zero LUT (write 42 B in KW mode, 60 B in KWR mode)
static const uint8_t kUc8179LutZero[60] = { 0 };

// Tuned Fast global B&W / SelG5-BW LUTs for endor0750-nfc (244f = 4.88s nom / 5.05s meas @ 50Hz):
// Driven in KW mode (0x00=0x3F, 0x50=0x21,0x07 Fast BW or 0xA1,0x07 Hi-Z SelG5-BW).
// Note: 0x50=0x31/0xB1 (BDV=11, DDX[0]=1 -> unloaded LUTBD) hangs BUSY=1 on this silicon!
static const uint8_t kUc8179LutVcomFast[42] = {
    0x00,  3,  1,  4, 1, 8,
    0x00, 12,  3, 12, 3, 2,
    0x00,  4,  3,  4, 3, 8
};
static const uint8_t kUc8179LutWwFast[42] = {
    0x48,  3,  1,  4, 1, 8,
    0x88, 12,  3, 12, 3, 2,
    0x00,  4,  3,  4, 3, 8
};
static const uint8_t kUc8179LutBwFast[42] = {
    0x48,  3,  1,  4, 1, 8,
    0x88, 12,  3, 12, 3, 2,
    0x00,  4,  3,  4, 3, 8
};
static const uint8_t kUc8179LutWbFast[42] = {
    0x48,  3,  1,  4, 1, 8,
    0x88, 12,  3, 12, 3, 2,
    0x44,  4,  3,  4, 3, 8
};

// Compact 3-state Selective B&W Fast LUTs for endor0750-nfc (168f = 3.36s nom / 3.51s meas @ 50Hz)
static const uint8_t kUc8179LutVcomSelBwFast[42] = {
    0x00,  3,  1,  4, 1, 6,
    0x00, 12,  3, 12, 3, 1,
    0x00,  4,  3,  4, 3, 6
};
static const uint8_t kUc8179LutBwSelBwFast[42] = {
    0x48,  3,  1,  4, 1, 6,
    0x88, 12,  3, 12, 3, 1,
    0x00,  4,  3,  4, 3, 6
};
static const uint8_t kUc8179LutWbSelBwFast[42] = {
    0x48,  3,  1,  4, 1, 6,
    0x88, 12,  3, 12, 3, 1,
    0x44,  4,  3,  4, 3, 6
};

// Tuned Differential Partial B&W LUTs for endor0750-nfc (152f = 3.04s nom / 3.19s meas @ 50Hz):
// Strictly time-separated rails + same-polarity WW/BB equalization (T0 > 0 in all VCOM groups),
// Hi-Z border (0x50=0xA1,0x07). Verified WB_blk=5.6, BB_blk=8.1, halo=-2.50, rt_con=160.3.
static const uint8_t kUc8179LutVcomPartial[42] = {
    0x00,  3,  1,  3,  1,  2,
    0x00, 32,  0,  0,  0,  1,
    0x00,  4,  3,  4,  3,  4,
    0x00,  8,  2,  8,  2,  1,
    0x00,  4,  3,  4,  3,  2
};
static const uint8_t kUc8179LutWwPartial[42] = {
    0x00,  3,  1,  3,  1,  2,
    0x00, 32,  0,  0,  0,  1,
    0x00,  4,  3,  4,  3,  4,
    0x88,  8,  2,  8,  2,  1,
    0x00,  4,  3,  4,  3,  2
};
static const uint8_t kUc8179LutKwPartial[42] = {
    0x48,  3,  1,  3,  1,  2,
    0x80, 32,  0,  0,  0,  1,
    0x00,  4,  3,  4,  3,  4,
    0x88,  8,  2,  8,  2,  1,
    0x00,  4,  3,  4,  3,  2
};
static const uint8_t kUc8179LutWkPartial[42] = {
    0x84,  3,  1,  3,  1,  2,
    0x00, 32,  0,  0,  0,  1,
    0x44,  4,  3,  4,  3,  4,
    0x00,  8,  2,  8,  2,  1,
    0x44,  4,  3,  4,  3,  2
};
static const uint8_t kUc8179LutBbPartial[42] = {
    0x00,  3,  1,  3,  1,  2,
    0x00, 32,  0,  0,  0,  1,
    0x00,  4,  3,  4,  3,  4,
    0x00,  8,  2,  8,  2,  1,
    0x44,  4,  3,  4,  3,  2
};

// Tuned Fast global BWR LUTs for endor0750-nfc (v2f_vdhr0A: 651f = 13.02s nom / 13.31s meas @ 50Hz):
// Uses exact zero-drift VCOM_DC=0x2F (-2.45V, OTP Bank 4) + VDHR=0x0A (+4.4V -> +6.85V eff. Red)
// and TCON=0x22: L_W=151.8, L_B=9.6, con=142.2, RG_R=146.5 (+15.8 over OTP!), RW=+0.76, BW=+5.65.
// - G0 (30f):  5x AC unstick [2f +VDH, 1f 0V, 2f -VDL, 1f 0V]
// - G1 (96f):  4x macro bipolar clear [11f +VDH, 1f 0V, 11f -VDL, 1f 0V] (clears R->B!)
// - G2 (40f):  Full 39f -VDL white scrub on all channels
// - G3 (112f): 16x pulsed Black (+1280ms ON) + R-as-B (+640ms ON)
// - G4 (205f): 5x Red pull [4f -VDL -> 36f +VDHR -> 1f 0V]; LUTW 4f -VDL polish; LUTK 4f +VDH
// - G5 (84f):  3x pulsed Red finish [10f +VDHR, 4f 0V] x2; LUTW 4f -VDL polish
// - G6 (84f):  6x pulsed Black snap-back [4f +VDH, 3f 0V] x2 (LUTW=LUTR=0V)
static const uint8_t kUc8179LutVcomFastBwr[60] = {
    0x00,  2,  1,  2, 1,  5,
    0x00, 11,  1, 11, 1,  4,
    0x00, 18, 21,  1, 0,  1,
    0x00,  2,  2,  2, 1, 16,
    0x00,  4, 18, 18, 1,  5,
    0x00, 10,  4, 10, 4,  3,
    0x00,  4,  3,  4, 3,  6
};
static const uint8_t kUc8179LutRedFastBwr[60] = {
    0x48,  2,  1,  2, 1,  5,
    0x48, 11,  1, 11, 1,  4,
    0xA0, 18, 21,  1, 0,  1,
    0x40,  2,  2,  2, 1, 16,
    0xBC,  4, 18, 18, 1,  5,
    0xCC, 10,  4, 10, 4,  3,
    0x00,  4,  3,  4, 3,  6
};
static const uint8_t kUc8179LutWhiteFastBwr[60] = {
    0x48,  2,  1,  2, 1,  5,
    0x48, 11,  1, 11, 1,  4,
    0xA0, 18, 21,  1, 0,  1,
    0x00,  2,  2,  2, 1, 16,
    0x80,  4, 18, 18, 1,  5,
    0x22, 10,  4, 10, 4,  3,
    0x00,  4,  3,  4, 3,  6
};
static const uint8_t kUc8179LutBlackFastBwr[60] = {
    0x48,  2,  1,  2, 1,  5,
    0x48, 11,  1, 11, 1,  4,
    0xA0, 18, 21,  1, 0,  1,
    0x50,  2,  2,  2, 1, 16,
    0x40,  4, 18, 18, 1,  5,
    0x00, 10,  4, 10, 4,  3,
    0x44,  4,  3,  4, 3,  6
};

// Two-pass Selective BWR for endor0750-nfc (VCOM_DC=0x2F zero-drift, VDHR=0x0A):
// KW mode gates VS=11b (+VDHR) on UC8179, so Selective BWR runs:
//   Pass 1 (KW  0x3F, CDI=0xA1,0x07 Hi-Z, 320f = 6.40s nom): G0..G3 + 42f KW-only White polish
//   Pass 2 (KWR 0x2F, CDI=0xA0,0x07 Hi-Z, 373f = 7.46s nom): G4..G6 (HOLD/W=0V, B=snap, R=+VDHR)
static const uint8_t kUc8179LutSelBwrP1C[42] = {
    0x00,  2,  1,  2, 1,  5,
    0x00, 11,  1, 11, 1,  4,
    0x00, 18, 21,  1, 0,  1,
    0x00,  2,  2,  2, 1, 16,
    0x00, 10,  4,  0, 0,  3
};
static const uint8_t kUc8179LutSelBwrP1W[42] = {
    0x48,  2,  1,  2, 1,  5,
    0x48, 11,  1, 11, 1,  4,
    0xA0, 18, 21,  1, 0,  1,
    0x00,  2,  2,  2, 1, 16,
    0x80, 10,  4,  0, 0,  3
};
static const uint8_t kUc8179LutSelBwrP1B[42] = {
    0x48,  2,  1,  2, 1,  5,
    0x48, 11,  1, 11, 1,  4,
    0xA0, 18, 21,  1, 0,  1,
    0x50,  2,  2,  2, 1, 16,
    0x00, 10,  4,  0, 0,  3
};
static const uint8_t kUc8179LutSelBwrP1RPrep[42] = {
    0x48,  2,  1,  2, 1,  5,
    0x48, 11,  1, 11, 1,  4,
    0xA0, 18, 21,  1, 0,  1,
    0x40,  2,  2,  2, 1, 16,
    0x00, 10,  4,  0, 0,  3
};

static const uint8_t kUc8179LutSelBwrP2C[60] = {
    0x00,  4, 18, 18, 1,  5,
    0x00, 10,  4, 10, 4,  3,
    0x00,  4,  3,  4, 3,  6
};
static const uint8_t kUc8179LutSelBwrP2R[60] = {
    0xBC,  4, 18, 18, 1,  5,
    0xCC, 10,  4, 10, 4,  3,
    0x00,  4,  3,  4, 3,  6
};
static const uint8_t kUc8179LutSelBwrP2B[60] = {
    0x40,  4, 18, 18, 1,  5,
    0x00, 10,  4, 10, 4,  3,
    0x44,  4,  3,  4, 3,  6
};

#if EPD_UC8179_LEGACY_1B_CDI
// Custom Full BWR waveform for 1-byte-CDI endor0750 (IL0371/EK79655-family):
// Exact Factory OTP Bank 0x0500 LUT + 10f (250 ms @ 40 Hz) 0V end-rest (1057f = 26.43 s @ 40 Hz).
// Driven in REG=1 mode with softened +/-13.0V (0x35/0x35), VDHR=+6.4V (0x14),
// VCOM_DC=-2.20V (0x2A -> +8.60V eff. Red), and TCON=0x44 (13.3 us S2G/G2S non-overlap)
// to eliminate vertical column darkening while preserving zero ghosting and deep Red.
static const uint8_t kUc8179LegacyFullVcom[60] = {
    0x00, 0x64, 0x00, 0x00, 0x00, 0x01,
    0x00, 0x02, 0x03, 0x00, 0x00, 0x14,
    0x00, 0x06, 0x0B, 0x00, 0x00, 0x08,
    0x00, 0x02, 0x02, 0x00, 0x00, 0x0F,
    0x00, 0x05, 0x0C, 0x06, 0x0B, 0x03,
    0x00, 0x05, 0x0C, 0x06, 0x0B, 0x02,
    0x00, 0x64, 0x36, 0x00, 0x10, 0x01,
    0x00, 0x04, 0x0B, 0x00, 0x00, 0x05,
    0x00, 0x04, 0x28, 0x00, 0x00, 0x05,
    0x00, 0x0A, 0x06, 0x0A, 0x00, 0x01
};
static const uint8_t kUc8179LegacyFullRed[60] = {
    0x80, 0x64, 0x00, 0x00, 0x00, 0x01,
    0x40, 0x02, 0x03, 0x00, 0x00, 0x14,
    0x60, 0x06, 0x0B, 0x00, 0x00, 0x08,
    0x60, 0x02, 0x02, 0x00, 0x00, 0x0F,
    0x46, 0x05, 0x0C, 0x06, 0x0B, 0x03,
    0x46, 0x05, 0x0C, 0x06, 0x0B, 0x02,
    0x01, 0x64, 0x36, 0x00, 0x10, 0x01,
    0xB0, 0x04, 0x0B, 0x00, 0x00, 0x05,
    0xB0, 0x04, 0x28, 0x00, 0x00, 0x05,
    0xC0, 0x0A, 0x06, 0x0A, 0x00, 0x01
};
static const uint8_t kUc8179LegacyFullWhite[42] = {
    0x00, 0x64, 0x00, 0x00, 0x00, 0x01,
    0x40, 0x02, 0x03, 0x00, 0x00, 0x14,
    0x60, 0x06, 0x0B, 0x00, 0x00, 0x08,
    0x40, 0x02, 0x02, 0x00, 0x00, 0x0F,
    0x40, 0x05, 0x0C, 0x06, 0x0B, 0x04,
    0x60, 0x06, 0x0B, 0x00, 0x00, 0x02,
    0x80, 0x05, 0x09, 0x00, 0x00, 0x08
};
static const uint8_t kUc8179LegacyFullBlack[42] = {
    0x00, 0x64, 0x00, 0x00, 0x00, 0x01,
    0x40, 0x02, 0x03, 0x00, 0x00, 0x14,
    0x60, 0x06, 0x0B, 0x00, 0x00, 0x08,
    0x60, 0x02, 0x02, 0x00, 0x00, 0x0F,
    0x60, 0x06, 0x0B, 0x00, 0x00, 0x0A,
    0x10, 0x05, 0x02, 0x00, 0x00, 0x16,
    0x04, 0xFA, 0x47, 0x06, 0x0A, 0x01
};

// Tuned Fast global BWR LUTs for 1-byte-CDI endor0750 (734f = 14.68s nom / 14.64s meas @ 50Hz):
// Driven in REG=1 (0x00=0xAF) with +/-15V, VDHR=+6.0V (0x12), VCOM_DC=-1.80V (0x22 -> +7.80V eff. Red),
// and TCON=0x44 (13.3 us non-overlap).
// - G0 (80f):  8x white-biased AC unstick [3f +VDH, 1f 0V, 5f -VDL, 1f 0V] (clears prior B & R pre-S1).
// - G1 (60f):  Full 1200ms -VDL white scrub on ALL channels (incl. LUTK to sink old Red before Black).
// - G2 (112f): Stage 1 pulsed Black (1280ms ON) + dark R-as-B (640ms ON); LUTW holds 0V.
// - G3 (210f): 5x [4f -VDL -> 37f +VDHR -> 1f 0V] on LUTR; LUTW=0V (prevents mid-refresh Black fade!).
// - G4 (160f): 4x [3f -VDL -> 36f +VDHR -> 1f 0V] on LUTR; LUTW=0V (b_mid_fade 120 -> 0.2).
// - G5 (84f):  3x [10f +VDHR -> 4f 0V -> 10f +VDHR -> 4f 0V] pulsed rail-recovery Red pack.
// - G6 (28f):  2x [4f +VDH -> 3f 0V -> 4f +VDH -> 3f 0V] (4 pulses = 320ms ON) Black touch-up.
static const uint8_t kUc8179LegacyFastBwrVcom[60] = {
    0x00,  3,  1,  5,  1,  8,
    0x00, 60,  0,  0,  0,  1,
    0x00,  2,  2,  2,  1, 16,
    0x00,  4, 19, 18,  1,  5,
    0x00,  3, 18, 18,  1,  4,
    0x00, 10,  4, 10,  4,  3,
    0x00,  4,  3,  4,  3,  2,
    0x00,  0,  0,  0,  0,  0,
    0x00,  0,  0,  0,  0,  0,
    0x00,  0,  0,  0,  0,  0
};
static const uint8_t kUc8179LegacyFastBwrRed[60] = {
    0x48,  3,  1,  5,  1,  8,
    0x80, 60,  0,  0,  0,  1,
    0x40,  2,  2,  2,  1, 16,
    0xBC,  4, 19, 18,  1,  5,
    0xBC,  3, 18, 18,  1,  4,
    0xCC, 10,  4, 10,  4,  3,
    0x00,  4,  3,  4,  3,  2,
    0x00,  0,  0,  0,  0,  0,
    0x00,  0,  0,  0,  0,  0,
    0x00,  0,  0,  0,  0,  0
};
static const uint8_t kUc8179LegacyFastBwrWhite[42] = {
    0x48,  3,  1,  5,  1,  8,
    0x80, 60,  0,  0,  0,  1,
    0x00,  2,  2,  2,  1, 16,
    0x00,  4, 19, 18,  1,  5,
    0x00,  3, 18, 18,  1,  4,
    0x00, 10,  4, 10,  4,  3,
    0x00,  4,  3,  4,  3,  2
};
static const uint8_t kUc8179LegacyFastBwrBlack[42] = {
    0x48,  3,  1,  5,  1,  8,
    0x80, 60,  0,  0,  0,  1,
    0x50,  2,  2,  2,  1, 16,
    0x00,  4, 19, 18,  1,  5,
    0x00,  3, 18, 18,  1,  4,
    0x00, 10,  4, 10,  4,  3,
    0x44,  4,  3,  4,  3,  2
};

// Tuned Fast global B&W LUTs for 1-byte-CDI endor0750 (244f = 4.88s nom @ 50Hz, all-White-first):
// Driven in KW mode (0x00=0x3F, 0x50=0xB7, OLD=0xFF White) with OTP 0x01/0x82 and TCON=0x44.
// - G0 (72f):  8x white-biased HF AC unstick [3f +VDH, 1f 0V, 4f -VDL, 1f 0V] (ww_dip 109.8 -> 39.0).
// - G1 (60f):  4x pulsed -VDL white scrub [12f -VDL, 3f 0V] on all channels (no post-Black W crosstalk).
// - G2 (112f): 16x pulsed +VDH Black drive [4f +VDH, 3f 0V] while White holds 0V.
static const uint8_t kUc8179LegacyFastBwVcom[42] = {
    0x00,  3,  1,  4,  1,  8,
    0x00, 12,  3, 12,  3,  2,
    0x00,  4,  3,  4,  3,  8
};
static const uint8_t kUc8179LegacyFastBwWhite[42] = {
    0x48,  3,  1,  4,  1,  8,
    0x88, 12,  3, 12,  3,  2,
    0x00,  4,  3,  4,  3,  8
};
static const uint8_t kUc8179LegacyFastBwBlack[42] = {
    0x48,  3,  1,  4,  1,  8,
    0x88, 12,  3, 12,  3,  2,
    0x44,  4,  3,  4,  3,  8
};

// Compact 3-state Selective B&W LUTs for 1-byte-CDI endor0750 (174f = 3.48s nom / 3.54s meas @ 50Hz):
// Used with DATATYPE_IMG_SELECTIVE_G5 when OEPL_G5_FLAG_SELECTIVE_FAST is set (no prior Red to clear).
static const uint8_t kUc8179LegacySelBwFastVcom[42] = {
    0x00,  3,  1,  4,  1,  6,
    0x00, 15,  3, 15,  3,  1,
    0x00,  4,  3,  4,  3,  6
};
static const uint8_t kUc8179LegacySelBwFastWhite[42] = {
    0x48,  3,  1,  4,  1,  6,
    0x88, 15,  3, 15,  3,  1,
    0x00,  4,  3,  4,  3,  6
};
static const uint8_t kUc8179LegacySelBwFastBlack[42] = {
    0x48,  3,  1,  4,  1,  6,
    0x88, 15,  3, 15,  3,  1,
    0x44,  4,  3,  4,  3,  6
};

// Tuned Differential Partial B&W LUTs for 1-byte-CDI endor0750 (152f = 3.04s nom / 3.10s meas @ 50Hz):
// Strictly time-separated rails + same-polarity WW/BB equalization (fixes T0=0 VCOM skip bug:
// edge_p95 +100.06 -> +4.60, L_BB_blk 89.8 -> 11.7; static regions stay flicker-free).
// - G0 (16f): AC unstick on changing BW/WB only (WW/BB hold 0V).
// - G1 (32f): BW drives -VDL (all others hold 0V).
// - G2 (56f): WB drives 8x pulsed +VDH [4f +VDH, 3f 0V] (all others hold 0V).
// - G3 (20f): Same-polarity White eq on WW+BW (2x [8f -VDL, 2f 0V]).
// - G4 (28f): Same-polarity Black eq on BB+WB (4x [4f +VDH, 3f 0V]).
static const uint8_t kUc8179LegacyPartialVcom[42] = {
    0x00,  3,  1,  3,  1,  2,
    0x00, 32,  0,  0,  0,  1,
    0x00,  4,  3,  4,  3,  4,
    0x00,  8,  2,  8,  2,  1,
    0x00,  4,  3,  4,  3,  2
};
static const uint8_t kUc8179LegacyPartialWw[42] = {
    0x00,  3,  1,  3,  1,  2,
    0x00, 32,  0,  0,  0,  1,
    0x00,  4,  3,  4,  3,  4,
    0x88,  8,  2,  8,  2,  1,
    0x00,  4,  3,  4,  3,  2
};
static const uint8_t kUc8179LegacyPartialBw[42] = {
    0x48,  3,  1,  3,  1,  2,
    0x80, 32,  0,  0,  0,  1,
    0x00,  4,  3,  4,  3,  4,
    0x88,  8,  2,  8,  2,  1,
    0x00,  4,  3,  4,  3,  2
};
static const uint8_t kUc8179LegacyPartialWb[42] = {
    0x84,  3,  1,  3,  1,  2,
    0x00, 32,  0,  0,  0,  1,
    0x44,  4,  3,  4,  3,  4,
    0x00,  8,  2,  8,  2,  1,
    0x44,  4,  3,  4,  3,  2
};
static const uint8_t kUc8179LegacyPartialBb[42] = {
    0x00,  3,  1,  3,  1,  2,
    0x00, 32,  0,  0,  0,  1,
    0x00,  4,  3,  4,  3,  4,
    0x00,  8,  2,  8,  2,  1,
    0x44,  4,  3,  4,  3,  2
};

static uint8_t uc8179_read_tsc_temp_c(void) {
    EPD_WriteCmd(0x40);
    gpio_write(GPIO_EPD_CS, 1);
    EPD_CheckStatus(100);

    uint8_t buf[2] = {0, 0};
    gpio_set_output_en(GPIO_EPD_MOSI, 0);
    gpio_set_input_en(GPIO_EPD_MOSI, 1);
    EPD_ENABLE_WRITE_DATA();
    gpio_write(GPIO_EPD_CLK, 0);
    for (uint8_t i = 0; i < 2U; i++) {
        gpio_write(GPIO_EPD_CS, 0);
        sleep_us(1);
        uint8_t v = 0;
        for (uint8_t bit = 0; bit < 8U; bit++) {
            gpio_write(GPIO_EPD_CLK, 1);
            sleep_us(1);
            v = (uint8_t)((v << 1) | (gpio_read(GPIO_EPD_MOSI) ? 1U : 0U));
            gpio_write(GPIO_EPD_CLK, 0);
            sleep_us(1);
        }
        gpio_write(GPIO_EPD_CS, 1);
        sleep_us(1);
        buf[i] = v;
    }
    gpio_set_output_en(GPIO_EPD_MOSI, 1);
    gpio_set_input_en(GPIO_EPD_MOSI, 0);
    gpio_write(GPIO_EPD_CS, 1);
    return buf[0];
}
#endif

#if DEBUG_SWS_ENABLED
static void uc8179_read_reg(uint8_t cmd, uint8_t *out, uint8_t len) {
    EPD_WriteCmd(cmd);
    gpio_set_output_en(GPIO_EPD_MOSI, 0);
    gpio_set_input_en(GPIO_EPD_MOSI, 1);
    EPD_ENABLE_WRITE_DATA();
    for (uint8_t byte_i = 0; byte_i < len; byte_i++) {
        uint8_t v = 0;
        for (uint8_t bit = 0; bit < 8; bit++) {
            gpio_write(GPIO_EPD_CLK, 0);
            gpio_write(GPIO_EPD_CLK, 1);
            v = (uint8_t)((v << 1) | (gpio_read(GPIO_EPD_MOSI) ? 1 : 0));
            gpio_write(GPIO_EPD_CLK, 0);
        }
        out[byte_i] = v;
    }
    gpio_set_output_en(GPIO_EPD_MOSI, 1);
    gpio_set_input_en(GPIO_EPD_MOSI, 0);
    gpio_write(GPIO_EPD_CS, 1);
}
#endif

#if !EPD_UC8179_LEGACY_1B_CDI
void epd_uc8179_init_sel_bwr_pass2(void) {
    gpio_write(GPIO_EPD_RESET, 0);
    epd_delay_ms(10);
    gpio_write(GPIO_EPD_RESET, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(200);

    EPD_WriteCmd(0x01);
    EPD_WriteData(0x07);
    EPD_WriteData(0x07);
    EPD_WriteData(0x3F);
    EPD_WriteData(0x3F);
    EPD_WriteData(0x0A); // VDHR +4.4 V (+7.10 V eff. Red with VCOM_DC=-2.70 V)

    EPD_WriteCmd(0x04);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(500);

    EPD_WriteCmd(0x00);
    EPD_WriteData(0x2F); // REG=1, KW/R=0 (KWR mode)
    EPD_WriteCmd(0x30);
    EPD_WriteData(0x06); // 50 Hz
    EPD_WriteCmd(0x82);
    EPD_WriteData(0x34); // -2.70 V active-refresh zero-drift VCOM_DC for SelG5-BWR Pass 2
    EPD_WriteCmd(0x50);
    EPD_WriteData(0xA0); // 2-byte CDI: BDZ=1 (Hi-Z border), BDV=10, DDX=00
    EPD_WriteData(0x07);

    EPD_WriteCmdBuf(0x20, kUc8179LutSelBwrP2C, 60);
    EPD_WriteCmdBuf(0x21, kUc8179LutZero, 60);
    EPD_WriteCmdBuf(0x22, kUc8179LutSelBwrP2R, 60);
    EPD_WriteCmdBuf(0x23, kUc8179LutZero, 60); // LUTW = 0 V HOLD
    EPD_WriteCmdBuf(0x24, kUc8179LutSelBwrP2B, 60);
    gpio_write(GPIO_EPD_CS, 1);
}
#endif

void epd_hw_init_panel(epd_refresh_mode_t mode, uint8_t *temp_out) {
#if !EPD_UC8179_LEGACY_1B_CDI
    (void)temp_out;
#endif
    gpio_write(GPIO_EPD_RESET, 0);
    epd_delay_ms(10);
    gpio_write(GPIO_EPD_RESET, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(200);

#if DEBUG_SWS_ENABLED
    uint8_t rev[3] = {0};
    uint8_t flg0 = 0;
    uc8179_read_reg(0x70, rev, sizeof(rev));
    uc8179_read_reg(0x71, &flg0, 1);
    DEBUG_LOG("EPD", "rev=%02X%02X%02X flg0=0x%02X", rev[0], rev[1], rev[2], flg0);
#endif

    if (mode == EPD_REFRESH_SELECTIVE_BWR ||
        mode == EPD_REFRESH_SELECTIVE_BW ||
        mode == EPD_REFRESH_SELECTIVE_BW_FAST) {
#if EPD_UC8179_LEGACY_1B_CDI
        bool sel_bwr = (mode == EPD_REFRESH_SELECTIVE_BWR);
        EPD_WriteCmd(0x01);
        EPD_WriteData(0x03);
        EPD_WriteData(0x00);
        EPD_WriteData(0x3F);
        EPD_WriteData(0x3F);
        EPD_WriteData(sel_bwr ? 0x12 : 0x0F);

        EPD_WriteCmd(0x04);
        gpio_write(GPIO_EPD_CS, 1);
        epd_delay_ms(10);
        EPD_CheckStatus(500);

        EPD_WriteCmd(0x00);
        EPD_WriteData(0x3F); // KW mode: 4 independent 42B LUTs (WW=0V HOLD)
        EPD_WriteCmd(0x30);
        EPD_WriteData(0x3C); // 50 Hz
        EPD_WriteCmd(0x82);
        EPD_WriteData(sel_bwr ? 0x22 : 0x1D);
        EPD_WriteCmd(0x60);
        EPD_WriteData(0x44); // 13.3 us S2G/G2S non-overlap
        EPD_WriteCmd(0x50);
        EPD_WriteData(0xB7); // 1-byte CDI: DDX=11

        // 0x21 LUTWW = 0 V HOLD for untouched pixels; 0x22 BW = W; 0x23 WB = B; 0x24 BB = R (or 0 V)
        EPD_WriteCmdBuf(0x21, kUc8179LutZero, 42);
        if (sel_bwr) {
            EPD_WriteCmdBuf(0x20, kUc8179LegacyFastBwrVcom, 42);
            EPD_WriteCmdBuf(0x22, kUc8179LegacyFastBwrWhite, 42);
            EPD_WriteCmdBuf(0x23, kUc8179LegacyFastBwrBlack, 42);
            EPD_WriteCmdBuf(0x24, kUc8179LegacyFastBwrRed, 42);
        } else if (mode == EPD_REFRESH_SELECTIVE_BW_FAST) {
            EPD_WriteCmdBuf(0x20, kUc8179LegacySelBwFastVcom, 42);
            EPD_WriteCmdBuf(0x22, kUc8179LegacySelBwFastWhite, 42);
            EPD_WriteCmdBuf(0x23, kUc8179LegacySelBwFastBlack, 42);
            EPD_WriteCmdBuf(0x24, kUc8179LutZero, 42);
        } else {
            EPD_WriteCmdBuf(0x20, kUc8179LegacyFastBwVcom, 42);
            EPD_WriteCmdBuf(0x22, kUc8179LegacyFastBwWhite, 42);
            EPD_WriteCmdBuf(0x23, kUc8179LegacyFastBwBlack, 42);
            EPD_WriteCmdBuf(0x24, kUc8179LutZero, 42);
        }
#else
        bool sel_bwr = (mode == EPD_REFRESH_SELECTIVE_BWR);
        EPD_WriteCmd(0x01);
        EPD_WriteData(0x07);
        EPD_WriteData(0x07);
        EPD_WriteData(0x3F);
        EPD_WriteData(0x3F);
        EPD_WriteData(0x0A);

        EPD_WriteCmd(0x04);
        gpio_write(GPIO_EPD_CS, 1);
        epd_delay_ms(10);
        EPD_CheckStatus(500);

        EPD_WriteCmd(0x00);
        EPD_WriteData(0x3F); // KW mode: 4 independent 42B LUTs (WW=0V HOLD)
        EPD_WriteCmd(0x30);
        EPD_WriteData(0x06); // 50 Hz
        EPD_WriteCmd(0x82);
        EPD_WriteData(0x38); // -2.90 V active-flip compensated VCOM_DC (minimizes outside Red drift)
        EPD_WriteCmd(0x50);
        EPD_WriteData(0xA1); // 2-byte CDI: BDZ=1 (Hi-Z border), BDV=10, DDX=01 (never 0x31/0xB1!)
        EPD_WriteData(0x07);

        // 0x21 LUTWW = 0 V HOLD; 0x22 KW = W; 0x23 WK = B; 0x24 KK = R-prep (or 0 V)
        EPD_WriteCmdBuf(0x21, kUc8179LutZero, 42);
        if (sel_bwr) {
            EPD_WriteCmdBuf(0x20, kUc8179LutSelBwrP1C, 42);
            EPD_WriteCmdBuf(0x22, kUc8179LutSelBwrP1W, 42);
            EPD_WriteCmdBuf(0x23, kUc8179LutSelBwrP1B, 42);
            EPD_WriteCmdBuf(0x24, kUc8179LutSelBwrP1RPrep, 42);
        } else if (mode == EPD_REFRESH_SELECTIVE_BW_FAST) {
            EPD_WriteCmdBuf(0x20, kUc8179LutVcomSelBwFast, 42);
            EPD_WriteCmdBuf(0x22, kUc8179LutBwSelBwFast, 42);
            EPD_WriteCmdBuf(0x23, kUc8179LutWbSelBwFast, 42);
            EPD_WriteCmdBuf(0x24, kUc8179LutZero, 42);
        } else {
            EPD_WriteCmdBuf(0x20, kUc8179LutVcomFast, 42);
            EPD_WriteCmdBuf(0x22, kUc8179LutBwFast, 42);
            EPD_WriteCmdBuf(0x23, kUc8179LutWbFast, 42);
            EPD_WriteCmdBuf(0x24, kUc8179LutZero, 42);
        }
#endif
        gpio_write(GPIO_EPD_CS, 1);
        return;
    }

    if (mode == EPD_REFRESH_FAST_BWR) {
#if EPD_UC8179_LEGACY_1B_CDI
        // Write 0x01 before 0x04 PON: +/-15.0V, VDHR=+6.0V (0x12).
        EPD_WriteCmd(0x01);
        EPD_WriteData(0x03);
        EPD_WriteData(0x00);
        EPD_WriteData(0x3F);
        EPD_WriteData(0x3F);
        EPD_WriteData(0x12);

        EPD_WriteCmd(0x04);
        gpio_write(GPIO_EPD_CS, 1);
        epd_delay_ms(10);
        EPD_CheckStatus(500);

        EPD_WriteCmd(0x00);
        EPD_WriteData(0xAF); // REG=1, KW/R=0, OTP bit 7 preserved
        EPD_WriteCmd(0x30);
        EPD_WriteData(0x3C); // 50 Hz
        EPD_WriteCmd(0x82);
        EPD_WriteData(0x22); // VCOM_DC = -1.80 V (+7.80 V eff. Red)
        EPD_WriteCmd(0x60);
        EPD_WriteData(0x44); // 13.3 us S2G/G2S non-overlap
        EPD_WriteCmd(0x50);
        EPD_WriteData(0x87); // 1-byte OTP-native BWR CDI

        EPD_WriteCmdBuf(0x20, kUc8179LegacyFastBwrVcom, 60);
        EPD_WriteCmdBuf(0x22, kUc8179LegacyFastBwrRed, 60);
        EPD_WriteCmdBuf(0x23, kUc8179LegacyFastBwrWhite, 42);
        EPD_WriteCmdBuf(0x24, kUc8179LegacyFastBwrBlack, 42);
#else
        // In REG=1 mode on UC8179, 0x01/0x82 stay at reset defaults (VDHR=+3.0V / VCOM=-0.10V),
        // which is too low to pull Red (erasing Red pixels from B to W). Explicitly set
        // VDH/VDL=+/-15V, VDHR=+4.4V (0x0A), VCOM=-2.45V (0x2F, OTP Bank 4) -> +6.85V eff. Red.
        EPD_WriteCmd(0x01);
        EPD_WriteData(0x07);
        EPD_WriteData(0x07);
        EPD_WriteData(0x3F);
        EPD_WriteData(0x3F);
        EPD_WriteData(0x0A);

        EPD_WriteCmd(0x04);
        gpio_write(GPIO_EPD_CS, 1);
        epd_delay_ms(10);
        EPD_CheckStatus(500);

        EPD_WriteCmd(0x00);
        EPD_WriteData(0x2F); // REG=1, KW/R=0
        EPD_WriteCmd(0x30);
        EPD_WriteData(0x06); // 50 Hz
        EPD_WriteCmd(0x82);
        EPD_WriteData(0x2F); // -2.45 V zero-drift VCOM_DC (OTP Bank 4)
        EPD_WriteCmd(0x50);
        EPD_WriteData(0x20);
        EPD_WriteData(0x07);

        EPD_WriteCmdBuf(0x20, kUc8179LutVcomFastBwr, 60);
        EPD_WriteCmdBuf(0x22, kUc8179LutRedFastBwr, 60);
        EPD_WriteCmdBuf(0x23, kUc8179LutWhiteFastBwr, 60);
        EPD_WriteCmdBuf(0x24, kUc8179LutBlackFastBwr, 60);
#endif
        gpio_write(GPIO_EPD_CS, 1);
        return;
    }

    if (mode != EPD_REFRESH_FULL_BWR) {
#if EPD_UC8179_LEGACY_1B_CDI
        EPD_WriteCmd(0x01);
        EPD_WriteData(0x03);
        EPD_WriteData(0x00);
        EPD_WriteData(0x3F);
        EPD_WriteData(0x3F);
        EPD_WriteData(0x0F);

        EPD_WriteCmd(0x04);
        gpio_write(GPIO_EPD_CS, 1);
        epd_delay_ms(10);
        EPD_CheckStatus(500);

        EPD_WriteCmd(0x00);
        EPD_WriteData(0x3F);

        EPD_WriteCmd(0x30); // IL0371-style PLL: 0x3C (50 Hz) for fast and partial
        EPD_WriteData(0x3CU);

        EPD_WriteCmd(0x82);
        EPD_WriteData(0x1D);
        EPD_WriteCmd(0x60);
        EPD_WriteData(0x44); // 13.3 us S2G/G2S non-overlap

        // 1-byte CDI: DDX=11 -> DTM1/DTM2 0=Black, 1=White; CDI=0111
        EPD_WriteCmd(0x50);
        EPD_WriteData(0xB7);
#else
        EPD_WriteCmd(0x01);
        EPD_WriteData(0x07);
        EPD_WriteData(0x07);
        EPD_WriteData(0x3F);
        EPD_WriteData(0x3F);

        EPD_WriteCmd(0x04);
        gpio_write(GPIO_EPD_CS, 1);
        epd_delay_ms(10);
        EPD_CheckStatus(500);

        EPD_WriteCmd(0x00);
        EPD_WriteData(0x3F);

        EPD_WriteCmd(0x30); // PLL: 50 Hz (0x06) for fast and partial
        EPD_WriteData(0x06);

        EPD_WriteCmd(0x82);
        EPD_WriteData((mode == EPD_REFRESH_PARTIAL_BW) ? 0x38 : 0x2F); // -2.90 V Partial / -2.45 V Fast BW

        // DDX=01, BDV=10 (never 0x31/0xB1 -> hangs BUSY=1 on unloaded LUTBD!):
        // Hi-Z border (0xA1) for Partial BW, normal (0x21) for Fast BW.
        EPD_WriteCmd(0x50);
        EPD_WriteData((mode == EPD_REFRESH_PARTIAL_BW) ? 0xA1 : 0x21);
        EPD_WriteData(0x07);
#endif

        if (mode == EPD_REFRESH_PARTIAL_BW) {
#if EPD_UC8179_LEGACY_1B_CDI
            EPD_WriteCmdBuf(0x20, kUc8179LegacyPartialVcom, sizeof(kUc8179LegacyPartialVcom));
            EPD_WriteCmdBuf(0x21, kUc8179LegacyPartialWw, sizeof(kUc8179LegacyPartialWw));
            EPD_WriteCmdBuf(0x22, kUc8179LegacyPartialBw, sizeof(kUc8179LegacyPartialBw));
            EPD_WriteCmdBuf(0x23, kUc8179LegacyPartialWb, sizeof(kUc8179LegacyPartialWb));
            EPD_WriteCmdBuf(0x24, kUc8179LegacyPartialBb, sizeof(kUc8179LegacyPartialBb));
#else
            EPD_WriteCmdBuf(0x20, kUc8179LutVcomPartial, 42);
            EPD_WriteCmdBuf(0x21, kUc8179LutWwPartial, 42);
            EPD_WriteCmdBuf(0x22, kUc8179LutKwPartial, 42);
            EPD_WriteCmdBuf(0x23, kUc8179LutWkPartial, 42);
            EPD_WriteCmdBuf(0x24, kUc8179LutBbPartial, 42);
#endif
        } else {
#if EPD_UC8179_LEGACY_1B_CDI
            EPD_WriteCmdBuf(0x20, kUc8179LegacyFastBwVcom, sizeof(kUc8179LegacyFastBwVcom));
            EPD_WriteCmdBuf(0x21, kUc8179LegacyFastBwWhite, sizeof(kUc8179LegacyFastBwWhite));
            EPD_WriteCmdBuf(0x22, kUc8179LegacyFastBwWhite, sizeof(kUc8179LegacyFastBwWhite));
            EPD_WriteCmdBuf(0x23, kUc8179LegacyFastBwBlack, sizeof(kUc8179LegacyFastBwBlack));
            EPD_WriteCmdBuf(0x24, kUc8179LegacyFastBwBlack, sizeof(kUc8179LegacyFastBwBlack));
#else
            EPD_WriteCmdBuf(0x20, kUc8179LutVcomFast, 42);
            EPD_WriteCmdBuf(0x21, kUc8179LutWwFast, 42);
            EPD_WriteCmdBuf(0x22, kUc8179LutBwFast, 42);
            EPD_WriteCmdBuf(0x23, kUc8179LutWbFast, 42);
            EPD_WriteCmdBuf(0x24, kUc8179LutWbFast, 42);
#endif
        }
        gpio_write(GPIO_EPD_CS, 1);
        return;
    }

#if EPD_UC8179_LEGACY_1B_CDI
    // Write 0x01 before 0x04 PON: VGHL=+/-16V, VDH/VDL=+/-13.0V, VDHR=+6.4V.
    EPD_WriteCmd(0x01);
    EPD_WriteData(0x03);
    EPD_WriteData(0x00);
    EPD_WriteData(0x35);
    EPD_WriteData(0x35);
    EPD_WriteData(0x14);

    EPD_WriteCmd(0x04);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(500);

    uint8_t raw_temp = uc8179_read_tsc_temp_c();
    if (temp_out && raw_temp > 0 && raw_temp <= 80) {
        *temp_out = raw_temp;
    }

    EPD_WriteCmd(0x00);
    EPD_WriteData(0xAF); // REG=1, KW/R=0, OTP bit 7 preserved
    EPD_WriteCmd(0x30);
    EPD_WriteData(0x3D); // 40 Hz
    EPD_WriteCmd(0x82);
    EPD_WriteData(0x2A); // VCOM_DC = -2.20 V
    EPD_WriteCmd(0x60);
    EPD_WriteData(0x44); // 13.3 us S2G/G2S non-overlap

    // 1-byte OTP-native CDI: DTM1 0=White/1=Black, DTM2 1=Red/0=Non-red
    EPD_WriteCmd(0x50);
    EPD_WriteData(0x87);

    EPD_WriteCmdBuf(0x20, kUc8179LegacyFullVcom, 60);
    EPD_WriteCmdBuf(0x22, kUc8179LegacyFullRed, 60);
    EPD_WriteCmdBuf(0x23, kUc8179LegacyFullWhite, 42);
    EPD_WriteCmdBuf(0x24, kUc8179LegacyFullBlack, 42);
    gpio_write(GPIO_EPD_CS, 1);
#else
    EPD_WriteCmd(0x00);
    EPD_WriteData(0x0F);

    // DDX=00: DTM1 (0=White, 1=Black), DTM2 (1=Red, 0=Non-red)
    EPD_WriteCmd(0x50);
    EPD_WriteData(0x20);
    EPD_WriteData(0x07);
#endif
}

void epd_hw_start_dtm1(void) { EPD_WriteCmd(0x10); }
void epd_hw_start_dtm2(void) { EPD_WriteCmd(0x13); }
void epd_hw_start_bw_old(void) { EPD_WriteCmd(0x10); }
void epd_hw_start_bw_new(void) { EPD_WriteCmd(0x13); }

void epd_hw_trigger_refresh(epd_refresh_mode_t mode, uint8_t *temp_out) {
#if EPD_UC8179_LEGACY_1B_CDI
    // Full BWR already ran 0x04 PON and 0x40 TSC inside epd_hw_init_panel().
    (void)mode;
    (void)temp_out;
#else
    if (mode == EPD_REFRESH_FULL_BWR) {
        EPD_WriteCmd(0x04);
        gpio_write(GPIO_EPD_CS, 1);
        epd_delay_ms(10);
        EPD_CheckStatus(500);

        EPD_WriteCmd(0x40);
        EPD_CheckStatus(100);
        uint8_t raw_temp = EPD_SPI_read();
        if (temp_out && raw_temp > 0 && raw_temp <= 80) {
            *temp_out = raw_temp;
        }
    }
#endif

    EPD_WriteCmd(0x12);
    gpio_write(GPIO_EPD_CS, 1);

    uint32_t t0 = (uint32_t)clock_time();
    while (!EPD_IS_BUSY() && !clock_time_exceed(t0, 200000UL)) {
        epd_delay_ms(1);
    }
}

void epd_hw_set_sleep(void) {
#if EPD_UC8179_LEGACY_1B_CDI
    // Skip 0x02 POF: on this 1-byte-CDI silicon (REV=FFFF13), POF (and 0x00 SHD_N=0)
    // kicks the panel and washes out colors over ~20s. However, 0x07 0xA5 (DSLP) is
    // silently ignored whenever PON=0 (leaving ~17.5 uA standby LDO active).
    // PPK2-verified zero-HV sequence (~2.50 uA total @ 3.3 V, 1.82 uA @ 2.8 V):
    //   1. Hardware RESET cleanly drops any active refresh HV without panel kick.
    //   2. 0x01 PWR = 00 00 00 00 00 disables internal VGH/VGL/VDH/VDL/VDHR boosters
    //      so 0x04 PON never generates HV or disturbs the displayed image.
    //   3. 0x04 PON sets PON=1 to unlock the DSLP gate.
    //   4. 0x07 0xA5 enters true Deep Sleep (BUSY_N=0, < 0.2 uA EPD draw).
    gpio_write(GPIO_EPD_CS, 1);
    gpio_write(GPIO_EPD_RESET, 0);
    epd_delay_ms(10);
    gpio_write(GPIO_EPD_RESET, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(500);

    EPD_WriteCmd(0x01);
    EPD_WriteData(0x00);
    EPD_WriteData(0x00);
    EPD_WriteData(0x00);
    EPD_WriteData(0x00);
    EPD_WriteData(0x00);
    gpio_write(GPIO_EPD_CS, 1);

    EPD_WriteCmd(0x04);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(5);
    EPD_CheckStatus(500);

    EPD_WriteCmd(0x07);
    EPD_WriteData(0xA5);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(10);
#else
    EPD_WriteCmd(0x02);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(500);
    EPD_WriteCmd(0x07);
    EPD_WriteData(0xA5);
    epd_delay_ms(10);
    gpio_write(GPIO_EPD_CS, 1);
#endif
}
