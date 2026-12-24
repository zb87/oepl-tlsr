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

static uint32_t s_stream_bytes = 0UL;
static uint32_t s_stream_sum = 0UL;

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
            // On-the-fly SSD1683 waveform test (240-byte cfg payload)
#if !defined(HOST_TEST) && defined(EPD_CTRL_SSD1683)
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
#else
            debug_proto_send_resp_fmt(ver, "ERR:not_ssd1683");
#endif
            break;

        case 0x11:
            // Read SSD1683 OTP metadata (0x1B temp, 0x2F status, 0x2D opt, 0x2E user ID)
#if !defined(HOST_TEST) && defined(EPD_CTRL_SSD1683)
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
#else
            debug_proto_send_resp_fmt(ver, "ERR:not_ssd1683");
#endif
            break;

        default:
            debug_proto_send_resp_fmt(ver, "ERR:unhandled_op=0x%02X len=%u",
                                      (unsigned)opcode, (unsigned)len);
            break;
    }
}

bool debug_handler_on_stream_begin(uint8_t opcode, uint64_t ver, uint32_t total_size) {
    (void)opcode;
    (void)ver;
    (void)total_size;
    s_stream_bytes = 0UL;
    s_stream_sum = 0UL;
    return true;
}

bool debug_handler_on_stream_block(uint8_t opcode, uint64_t ver, uint8_t block_id,
                                   const uint8_t *data, uint16_t len) {
    (void)opcode;
    (void)ver;
    (void)block_id;
    if (!data) return false;
    for (uint16_t i = 0; i < len; i++) {
        s_stream_sum = (s_stream_sum * 33UL) ^ (uint32_t)data[i];
    }
    s_stream_bytes += len;
    return true;
}

void debug_handler_on_stream_commit(uint8_t opcode, uint64_t ver, uint32_t total_size) {
    (void)total_size;
    debug_proto_send_resp_fmt(ver, "stream op=0x%02X bytes=%lu sum=0x%08lX",
                              (unsigned)opcode,
                              (unsigned long)s_stream_bytes,
                              (unsigned long)s_stream_sum);
}

#endif // DEBUG_PROTO
