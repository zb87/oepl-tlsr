#include "debug_proto.h"

#if DEBUG_PROTO

#include <string.h>

#ifndef HOST_TEST
#include "battery.h"
#include "board_config.h"
#include "epd/epd.h"
#include "nfc_wake.h"
#include "ota_flash.h"
#include "settings.h"
#endif

#if !defined(HOST_TEST) && defined(EPD_CTRL_UC8179)
#include "epd/epd_spi.h"
#endif

static uint32_t s_stream_bytes = 0UL;
static uint32_t s_stream_sum = 0UL;
#if !defined(HOST_TEST) && defined(EPD_CTRL_UC8179)
static bool s_ptl_stream_err = false;
#endif

/**
 * Custom debug command entry point (opcodes 0x00 .. 0xEF).
 *
 * Edit this file when experimenting with new EPD refresh modes, partial updates,
 * custom LUT tables, or register sequences, then compile & flash ONLY the tag:
 *   make tag TARGET=endor0420 DEBUG_PROTO=1
 *   python3 tools/tag_debug.py ota tag/bin/tlsr-oepl-endor0420.bin --wait 120
 *
 * The AP does NOT need to be reflashed.
 */
void debug_handler_on_cmd(uint8_t opcode, uint64_t ver, const uint8_t *data, uint16_t len) {
    switch (opcode) {
        case 0x01:
            // Echo back arbitrary payload (binary or text)
            if (len == 0U || !data) {
                debug_proto_send_resp_fmt(ver, "empty");
            } else {
                debug_proto_send_resp(ver, data, len);
            }
            break;

        case 0x02:
            // Tag telemetry / runtime status snapshot
#ifdef HOST_TEST
            debug_proto_send_resp_fmt(ver, "status host_test=1");
#else
            debug_proto_send_resp_fmt(ver,
                                      "status hw=0x%02X vbat=%u temp=%d busy=%u bank=%u refresh=%lu",
                                      (unsigned)OEPL_HW_TYPE,
                                      (unsigned)battery_get_mv(),
                                      (int)epd_get_temp(),
                                      epd_is_busy() ? 1U : 0U,
                                      (unsigned)ota_get_active_bank(),
                                      (unsigned long)g_settings.refresh_count);
#endif
            break;

        case 0x03:
            // Trigger EPD splash refresh (for testing async post-refresh timing log)
#ifdef HOST_TEST
            debug_proto_queue_log("EPD splash_simulated");
            debug_proto_send_resp_fmt(ver, "splash_started");
#else
            if (epd_is_busy()) {
                debug_proto_send_resp_fmt(ver, "ERR:epd_busy");
            } else {
                epd_splash_info_t info;
                memset(&info, 0, sizeof(info));
                info.nfc_present = nfc_wake_is_present();
                info.active_bank = ota_get_active_bank();
                info.battery_mv = battery_get_mv();
                info.temp_c = epd_get_temp();
                info.refresh_count = g_settings.refresh_count;
                epd_display_splash(&info);
                debug_proto_send_resp_fmt(ver, "splash_started");
            }
#endif
            break;

        case 0x10:
            // On-the-fly waveform test (SSD1680: 166 B, SSD1683: 240 B, UC8151/UC8179/UC8176: 320 B)
#if !defined(HOST_TEST) && defined(EPD_CTRL_UC8151)
            if (epd_is_busy()) {
                debug_proto_send_resp_fmt(ver, "ERR:epd_busy");
            } else if (!data || len < 320U) {
                debug_proto_send_resp_fmt(ver, "ERR:bad_len=%u", (unsigned)len);
            } else if (epd_debug_uc8151_refresh(data, len)) {
                debug_proto_send_resp_fmt(ver, "uc8151_started flags=0x%02X pat=%u temp=%d",
                                          (unsigned)data[0], (unsigned)data[1], (int)epd_get_temp());
            } else {
                debug_proto_send_resp_fmt(ver, "ERR:refresh_failed");
            }
#elif !defined(HOST_TEST) && defined(EPD_CTRL_SSD1680)
            if (epd_is_busy()) {
                debug_proto_send_resp_fmt(ver, "ERR:epd_busy");
            } else if (!data || len < 166U) {
                debug_proto_send_resp_fmt(ver, "ERR:bad_len=%u", (unsigned)len);
            } else if (epd_debug_ssd1680_refresh(data, len)) {
                debug_proto_send_resp_fmt(ver, "ssd1680_started flags=0x%02X pat=%u temp=%d",
                                          (unsigned)data[0], (unsigned)data[1], (int)epd_get_temp());
            } else {
                debug_proto_send_resp_fmt(ver, "ERR:refresh_failed");
            }
#elif !defined(HOST_TEST) && defined(EPD_CTRL_SSD1683)
            if (epd_is_busy()) {
                debug_proto_send_resp_fmt(ver, "ERR:epd_busy");
            } else if (!data || len < 240U) {
                debug_proto_send_resp_fmt(ver, "ERR:bad_len=%u", (unsigned)len);
            } else if (epd_debug_ssd1683_refresh(data, len)) {
                debug_proto_send_resp_fmt(ver, "ssd1683_started flags=0x%02X pat=%u temp=%d",
                                          (unsigned)data[0], (unsigned)data[1], (int)epd_get_temp());
            } else {
                debug_proto_send_resp_fmt(ver, "ERR:refresh_failed");
            }
#elif !defined(HOST_TEST) && defined(EPD_CTRL_UC8179)
            if (epd_is_busy()) {
                debug_proto_send_resp_fmt(ver, "ERR:epd_busy");
            } else if (!data || len < 320U) {
                debug_proto_send_resp_fmt(ver, "ERR:bad_len=%u", (unsigned)len);
            } else if (epd_debug_uc8179_refresh(data, len)) {
                debug_proto_send_resp_fmt(ver, "uc8179_started flags=0x%02X pat=%u temp=%d",
                                          (unsigned)data[0], (unsigned)data[1], (int)epd_get_temp());
            } else {
                debug_proto_send_resp_fmt(ver, "ERR:refresh_failed");
            }
#elif !defined(HOST_TEST) && defined(EPD_CTRL_UC8176)
            if (epd_is_busy()) {
                debug_proto_send_resp_fmt(ver, "ERR:epd_busy");
            } else if (!data || len < 320U) {
                debug_proto_send_resp_fmt(ver, "ERR:bad_len=%u", (unsigned)len);
            } else if (epd_debug_uc8176_refresh(data, len)) {
                debug_proto_send_resp_fmt(ver, "uc8176_started flags=0x%02X pat=%u temp=%d",
                                          (unsigned)data[0], (unsigned)data[1], (int)epd_get_temp());
            } else {
                debug_proto_send_resp_fmt(ver, "ERR:refresh_failed");
            }
#else
            debug_proto_send_resp_fmt(ver, "ERR:not_supported");
#endif
            break;

        case 0x11:
            // Read controller OTP / revision metadata
#if !defined(HOST_TEST) && defined(EPD_CTRL_UC8151)
            if (epd_is_busy()) {
                debug_proto_send_resp_fmt(ver, "ERR:epd_busy");
            } else if (data && len >= 4U) {
                uint16_t off = (uint16_t)data[0] | ((uint16_t)data[1] << 8);
                uint16_t cnt = (uint16_t)data[2] | ((uint16_t)data[3] << 8);
                static uint8_t otp_buf[256];
                if (cnt == 0U || cnt > sizeof(otp_buf)) {
                    debug_proto_send_resp_fmt(ver, "ERR:bad_cnt=%u", (unsigned)cnt);
                } else {
                    uint16_t n = epd_debug_uc8151_read_otp(off, otp_buf, cnt);
                    if (n == 0U) {
                        debug_proto_send_resp_fmt(ver, "ERR:otp_read_failed");
                    } else {
                        debug_proto_send_resp(ver, otp_buf, n);
                    }
                }
            } else {
                uint8_t info[84];
                uint16_t n = epd_debug_uc8151_read_info(info, sizeof(info));
                if (n < 78U) {
                    debug_proto_send_resp_fmt(ver, "ERR:info_read_failed");
                } else {
                    debug_proto_send_resp_fmt(
                        ver,
                        "uc8151 rev=%02X%02X%02X flg0=0x%02X flg1=0x%02X temp=%u "
                        "otp0=%02X%02X tb=%02X%02X%02X%02X%02X%02X%02X%02X "
                        "def=%02X%02X%02X%02X%02X%02X%02X%02X%02X",
                        (unsigned)info[0], (unsigned)info[1], (unsigned)info[2],
                        (unsigned)info[3], (unsigned)info[5], (unsigned)info[4],
                        (unsigned)info[6], (unsigned)info[7],
                        (unsigned)info[8], (unsigned)info[9], (unsigned)info[10], (unsigned)info[11],
                        (unsigned)info[12], (unsigned)info[13], (unsigned)info[14], (unsigned)info[15],
                        (unsigned)info[6+0x20], (unsigned)info[6+0x21], (unsigned)info[6+0x22],
                        (unsigned)info[6+0x23], (unsigned)info[6+0x24], (unsigned)info[6+0x25],
                        (unsigned)info[6+0x26], (unsigned)info[6+0x27], (unsigned)info[6+0x28]);
                }
            }
#elif !defined(HOST_TEST) && defined(EPD_CTRL_SSD1680)
            if (epd_is_busy()) {
                debug_proto_send_resp_fmt(ver, "ERR:epd_busy");
            } else {
                uint8_t otp[24];
                uint16_t n = epd_debug_ssd1680_read_otp(otp, sizeof(otp));
                if (n < 24U) {
                    debug_proto_send_resp_fmt(ver, "ERR:otp_read_failed");
                } else {
                    debug_proto_send_resp_fmt(
                        ver,
                        "otp temp=%u.%u st=0x%02X vsel=0x%02X vcom=0x%02X "
                        "dm=%02X%02X%02X%02X%02X wv=%02X%02X%02X%02X",
                        (unsigned)otp[0], (unsigned)(otp[1] ? 5U : 0U),
                        (unsigned)otp[2],
                        (unsigned)otp[3], (unsigned)otp[4],
                        (unsigned)otp[5], (unsigned)otp[6], (unsigned)otp[7],
                        (unsigned)otp[8], (unsigned)otp[9],
                        (unsigned)otp[10], (unsigned)otp[11], (unsigned)otp[12],
                        (unsigned)otp[13]);
                }
            }
#elif !defined(HOST_TEST) && defined(EPD_CTRL_SSD1683)
            if (epd_is_busy()) {
                debug_proto_send_resp_fmt(ver, "ERR:epd_busy");
            } else {
                uint8_t otp[24];
                uint16_t n = epd_debug_ssd1683_read_otp(otp, sizeof(otp));
                if (n < 24U) {
                    debug_proto_send_resp_fmt(ver, "ERR:otp_read_failed");
                } else {
                    debug_proto_send_resp_fmt(
                        ver,
                        "otp temp=%u.%u st=0x%02X vsel=0x%02X vcom=0x%02X "
                        "dm=%02X%02X%02X%02X%02X wv=%02X%02X%02X%02X",
                        (unsigned)otp[0], (unsigned)(otp[1] ? 5U : 0U),
                        (unsigned)otp[2],
                        (unsigned)otp[3], (unsigned)otp[4],
                        (unsigned)otp[5], (unsigned)otp[6], (unsigned)otp[7],
                        (unsigned)otp[8], (unsigned)otp[9],
                        (unsigned)otp[10], (unsigned)otp[11], (unsigned)otp[12],
                        (unsigned)otp[13]);
                }
            }
#elif !defined(HOST_TEST) && defined(EPD_CTRL_UC8179)
            if (epd_is_busy()) {
                debug_proto_send_resp_fmt(ver, "ERR:epd_busy");
            } else if (data && len >= 4U) {
                uint16_t off = (uint16_t)data[0] | ((uint16_t)data[1] << 8);
                uint16_t cnt = (uint16_t)data[2] | ((uint16_t)data[3] << 8);
                static uint8_t otp_buf[256];
                if (cnt == 0U || cnt > sizeof(otp_buf)) {
                    debug_proto_send_resp_fmt(ver, "ERR:bad_cnt=%u", (unsigned)cnt);
                } else {
                    uint16_t n = epd_debug_uc8179_read_otp(off, otp_buf, cnt);
                    if (n == 0U) {
                        debug_proto_send_resp_fmt(ver, "ERR:otp_read_failed");
                    } else {
                        debug_proto_send_resp(ver, otp_buf, n);
                    }
                }
            } else {
                uint8_t info[12];
                uint16_t n = epd_debug_uc8179_read_info(info, sizeof(info));
                if (n < 10U) {
                    debug_proto_send_resp_fmt(ver, "ERR:info_read_failed");
                } else {
                    debug_proto_send_resp_fmt(
                        ver,
                        "uc8179 rev=%02X%02X%02X flg0=0x%02X flg1=0x%02X temp=%u",
                        (unsigned)info[0], (unsigned)info[1], (unsigned)info[2],
                        (unsigned)info[7], (unsigned)info[9], (unsigned)info[8]);
                }
            }
#elif !defined(HOST_TEST) && defined(EPD_CTRL_UC8176)
            if (epd_is_busy()) {
                debug_proto_send_resp_fmt(ver, "ERR:epd_busy");
            } else if (data && len >= 4U) {
                uint16_t off = (uint16_t)data[0] | ((uint16_t)data[1] << 8);
                uint16_t cnt = (uint16_t)data[2] | ((uint16_t)data[3] << 8);
                static uint8_t otp_buf[256];
                if (cnt == 0U || cnt > sizeof(otp_buf)) {
                    debug_proto_send_resp_fmt(ver, "ERR:bad_cnt=%u", (unsigned)cnt);
                } else {
                    uint16_t n = epd_debug_uc8176_read_otp(off, otp_buf, cnt);
                    if (n == 0U) {
                        debug_proto_send_resp_fmt(ver, "ERR:otp_read_failed");
                    } else {
                        debug_proto_send_resp(ver, otp_buf, n);
                    }
                }
            } else {
                uint8_t info[84];
                uint16_t n = epd_debug_uc8176_read_info(info, sizeof(info));
                if (n < 78U) {
                    debug_proto_send_resp_fmt(ver, "ERR:info_read_failed");
                } else {
                    debug_proto_send_resp_fmt(
                        ver,
                        "uc8176 rev=%02X%02X%02X flg0=0x%02X flg1=0x%02X temp=%u "
                        "otp0=%02X%02X tb=%02X%02X%02X%02X%02X%02X%02X%02X "
                        "def=%02X%02X%02X%02X%02X%02X%02X%02X%02X",
                        (unsigned)info[0], (unsigned)info[1], (unsigned)info[2],
                        (unsigned)info[3], (unsigned)info[5], (unsigned)info[4],
                        (unsigned)info[6], (unsigned)info[7],
                        (unsigned)info[8], (unsigned)info[9], (unsigned)info[10], (unsigned)info[11],
                        (unsigned)info[12], (unsigned)info[13], (unsigned)info[14], (unsigned)info[15],
                        (unsigned)info[6+0x20], (unsigned)info[6+0x21], (unsigned)info[6+0x22],
                        (unsigned)info[6+0x23], (unsigned)info[6+0x24], (unsigned)info[6+0x25],
                        (unsigned)info[6+0x26], (unsigned)info[6+0x27], (unsigned)info[6+0x28]);
                }
            }
#else
            debug_proto_send_resp_fmt(ver, "ERR:not_supported");
#endif
            break;

        case 0x12:
            // UC8179 hardware partial-window refresh (single-block <= 4096 B)
#if !defined(HOST_TEST) && defined(EPD_CTRL_UC8179)
            if (epd_is_busy()) {
                debug_proto_send_resp_fmt(ver, "ERR:epd_busy");
            } else if (!data || len < 336U) {
                debug_proto_send_resp_fmt(ver, "ERR:bad_len=%u", (unsigned)len);
            } else {
                uint8_t flg = 0U;
                if (epd_debug_uc8179_partial_window(data, len, &flg)) {
                    uint16_t xs = (uint16_t)data[320] | ((uint16_t)data[321] << 8);
                    uint16_t ys = (uint16_t)data[322] | ((uint16_t)data[323] << 8);
                    uint16_t w  = (uint16_t)data[324] | ((uint16_t)data[325] << 8);
                    uint16_t h  = (uint16_t)data[326] | ((uint16_t)data[327] << 8);
                    debug_proto_send_resp_fmt(ver, "uc8179_ptl_started x=%u y=%u w=%u h=%u flg=0x%02X",
                                              (unsigned)xs, (unsigned)ys, (unsigned)w, (unsigned)h,
                                              (unsigned)flg);
                } else {
                    debug_proto_send_resp_fmt(ver, "ERR:ptl_failed");
                }
            }
#else
            debug_proto_send_resp_fmt(ver, "ERR:not_supported");
#endif
            break;

        case 0x13:
            // UC8179 partial-window 0x71 FLG probe (no DRF)
#if !defined(HOST_TEST) && defined(EPD_CTRL_UC8179)
            if (epd_is_busy()) {
                debug_proto_send_resp_fmt(ver, "ERR:epd_busy");
            } else {
                uint8_t p[12] = {0};
                uint16_t n = epd_debug_uc8179_probe_ptl(p, sizeof(p));
                if (n < 12U) {
                    debug_proto_send_resp_fmt(ver, "ERR:probe_failed n=%u", (unsigned)n);
                } else {
                    debug_proto_send_resp_fmt(
                        ver,
                        "uc8179_ptl_probe %02X %02X %02X %02X %02X %02X %02X %02X %02X %02X %02X %02X",
                        (unsigned)p[0], (unsigned)p[1], (unsigned)p[2], (unsigned)p[3],
                        (unsigned)p[4], (unsigned)p[5], (unsigned)p[6], (unsigned)p[7],
                        (unsigned)p[8], (unsigned)p[9], (unsigned)p[10], (unsigned)p[11]);
                }
            }
#else
            debug_proto_send_resp_fmt(ver, "ERR:not_supported");
#endif
            break;

        case 0x14:
            // Controller sleep command & pin-state probe
#if !defined(HOST_TEST) && defined(EPD_CTRL_UC8151)
            if (epd_is_busy()) {
                debug_proto_send_resp_fmt(ver, "ERR:epd_busy");
            } else if (!data || len < 2U) {
                debug_proto_send_resp_fmt(ver, "ERR:bad_len=%u", (unsigned)len);
            } else {
                uint8_t r[4] = {0};
                uint16_t n = epd_debug_uc8151_sleep_probe(data, len, r, sizeof(r));
                if (n < 4U) {
                    debug_proto_send_resp_fmt(ver, "ERR:sleep_probe_failed");
                } else {
                    debug_proto_send_resp_fmt(
                        ver,
                        "uc8151_sleep busy0=%u busy1=%u pm=%u flg=0x%02X",
                        (unsigned)r[0], (unsigned)r[1], (unsigned)r[2], (unsigned)r[3]);
                }
            }
#elif !defined(HOST_TEST) && defined(EPD_CTRL_SSD1680)
            if (epd_is_busy()) {
                debug_proto_send_resp_fmt(ver, "ERR:epd_busy");
            } else if (!data || len < 2U) {
                debug_proto_send_resp_fmt(ver, "ERR:bad_len=%u", (unsigned)len);
            } else {
                uint8_t r[4] = {0};
                uint16_t n = epd_debug_ssd1680_sleep_probe(data, len, r, sizeof(r));
                if (n < 4U) {
                    debug_proto_send_resp_fmt(ver, "ERR:sleep_probe_failed");
                } else {
                    debug_proto_send_resp_fmt(
                        ver,
                        "ssd1680_sleep mode=%u nfc=%u pins=0x%02X pc=0x%02X",
                        (unsigned)r[0], (unsigned)r[1], (unsigned)r[2], (unsigned)r[3]);
                }
            }
#elif !defined(HOST_TEST) && defined(EPD_CTRL_SSD1683)
            if (epd_is_busy()) {
                debug_proto_send_resp_fmt(ver, "ERR:epd_busy");
            } else if (!data || len < 3U) {
                debug_proto_send_resp_fmt(ver, "ERR:bad_len=%u", (unsigned)len);
            } else {
                uint8_t r[4] = {0};
                uint16_t n = epd_debug_ssd1683_sleep_probe(data, len, r, sizeof(r));
                if (n < 4U) {
                    debug_proto_send_resp_fmt(ver, "ERR:sleep_probe_failed");
                } else {
                    debug_proto_send_resp_fmt(
                        ver,
                        "ssd1683_sleep busy0=%u busy1=%u arg=0x%02X pm=%u",
                        (unsigned)r[0], (unsigned)r[1], (unsigned)r[2], (unsigned)r[3]);
                }
            }
#elif !defined(HOST_TEST) && defined(EPD_CTRL_UC8179)
            if (epd_is_busy()) {
                debug_proto_send_resp_fmt(ver, "ERR:epd_busy");
            } else if (!data || len < 3U) {
                debug_proto_send_resp_fmt(ver, "ERR:bad_len=%u", (unsigned)len);
            } else {
                uint8_t r[8] = {0};
                uint16_t n = epd_debug_uc8179_sleep_probe(data, len, r, sizeof(r));
                if (n < 8U) {
                    debug_proto_send_resp_fmt(ver, "ERR:sleep_probe_failed");
                } else {
                    debug_proto_send_resp_fmt(
                        ver,
                        "uc8179_sleep hit=%u cmd=0x%02X arg=0x%02X rev=%02X%02X%02X flg=0x%02X busy=%u pm=%u",
                        (unsigned)r[0], (unsigned)r[1], (unsigned)r[2],
                        (unsigned)r[3], (unsigned)r[4], (unsigned)r[5],
                        (unsigned)r[6], (unsigned)r[7], (unsigned)data[1]);
                }
            }
#else
            debug_proto_send_resp_fmt(ver, "ERR:not_supported");
#endif
            break;

        default:
            debug_proto_send_resp_fmt(ver, "ERR:unhandled_op=0x%02X len=%u",
                                      (unsigned)opcode, (unsigned)len);
            break;
    }
}

bool debug_handler_on_stream_begin(uint8_t opcode, uint64_t ver, uint32_t total_size) {
    (void)ver;
    s_stream_bytes = 0UL;
    s_stream_sum = 0UL;
#if !defined(HOST_TEST) && defined(EPD_CTRL_UC8179)
    if (opcode == 0x12U) {
        s_ptl_stream_err = false;
        if (epd_is_busy() || total_size < 336UL || total_size > SHARED_SCRATCH_RAM_SIZE) {
            s_ptl_stream_err = true;
            return false;
        }
        return true;
    }
#else
    (void)opcode;
    (void)total_size;
#endif
    return true;
}

bool debug_handler_on_stream_block(uint8_t opcode, uint64_t ver, uint8_t block_id,
                                   const uint8_t *data, uint16_t len) {
    (void)ver;
    if (!data) return false;
#if !defined(HOST_TEST) && defined(EPD_CTRL_UC8179)
    if (opcode == 0x12U) {
        uint32_t off = (uint32_t)block_id * 4096UL;
        if (s_ptl_stream_err || off + len > SHARED_SCRATCH_RAM_SIZE) {
            s_ptl_stream_err = true;
            return false;
        }
        memcpy(&shared_scratch_ram[off], data, len);
        s_stream_bytes += len;
        return true;
    }
#else
    (void)opcode;
    (void)block_id;
#endif
    for (uint16_t i = 0; i < len; i++) {
        s_stream_sum = (s_stream_sum * 33UL) ^ (uint32_t)data[i];
    }
    s_stream_bytes += len;
    return true;
}

void debug_handler_on_stream_commit(uint8_t opcode, uint64_t ver, uint32_t total_size) {
#if !defined(HOST_TEST) && defined(EPD_CTRL_UC8179)
    if (opcode == 0x12U) {
        if (s_ptl_stream_err || epd_is_busy() || total_size < 336UL || total_size > SHARED_SCRATCH_RAM_SIZE) {
            debug_proto_send_resp_fmt(ver, "ERR:ptl_stream len=%lu err=%u busy=%u",
                                      (unsigned long)total_size,
                                      s_ptl_stream_err ? 1U : 0U,
                                      epd_is_busy() ? 1U : 0U);
            return;
        }
        uint8_t flg = 0U;
        if (epd_debug_uc8179_partial_window(shared_scratch_ram, (uint16_t)total_size, &flg)) {
            uint16_t xs = (uint16_t)shared_scratch_ram[320] | ((uint16_t)shared_scratch_ram[321] << 8);
            uint16_t ys = (uint16_t)shared_scratch_ram[322] | ((uint16_t)shared_scratch_ram[323] << 8);
            uint16_t w  = (uint16_t)shared_scratch_ram[324] | ((uint16_t)shared_scratch_ram[325] << 8);
            uint16_t h  = (uint16_t)shared_scratch_ram[326] | ((uint16_t)shared_scratch_ram[327] << 8);
            debug_proto_send_resp_fmt(ver, "uc8179_ptl_started x=%u y=%u w=%u h=%u flg=0x%02X",
                                      (unsigned)xs, (unsigned)ys, (unsigned)w, (unsigned)h,
                                      (unsigned)flg);
        } else {
            debug_proto_send_resp_fmt(ver, "ERR:ptl_failed len=%lu", (unsigned long)total_size);
        }
        return;
    }
#else
    (void)total_size;
#endif
    debug_proto_send_resp_fmt(ver, "stream op=0x%02X bytes=%lu sum=0x%08lX",
                              (unsigned)opcode,
                              (unsigned long)s_stream_bytes,
                              (unsigned long)s_stream_sum);
}

#endif // DEBUG_PROTO
