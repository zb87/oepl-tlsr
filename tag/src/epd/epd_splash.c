#include "epd_splash.h"

#include <string.h>
#include "board_config.h"
#include "libc_mini.h"
#include "OneBitDisplay.h"
#include "font16.h"
#if EPD_IS_750
#include "font30.h"
#endif

extern const uint8_t ucMirror[256];

_attribute_custom_bss_ static OBDISP s_obd;
_attribute_custom_bss_ __attribute__((aligned(4))) uint8_t shared_scratch_ram[SHARED_SCRATCH_RAM_SIZE];
_attribute_custom_bss_ static epd_splash_info_t s_info;

#if EPD_IS_750
_attribute_custom_bss_ static int8_t   s_band_loaded;
_attribute_custom_bss_ static uint32_t s_last_idx;
_attribute_custom_bss_ static int16_t  s_last_y;
_attribute_custom_bss_ static uint8_t  s_last_c;

static void render_band_750(uint8_t band) {
    int y0 = (int)band * EPD_INFO_BAND_HEIGHT;
    int y1 = y0 + EPD_INFO_BAND_HEIGHT;

    obdCreateVirtualDisplay(&s_obd, EPD_WIDTH, EPD_INFO_BAND_HEIGHT, shared_scratch_ram);
    obdFill(&s_obd, 0, 0);

    char buf[72];
    const GFXfont *font = &Special_Elite_Regular_30;

    if (66 >= y0 && 66 < y1) obdDrawLine(&s_obd, 0, 66 - y0, EPD_WIDTH - 1, 66 - y0, 1, 0);
    if (67 >= y0 && 67 < y1) obdDrawLine(&s_obd, 0, 67 - y0, EPD_WIDTH - 1, 67 - y0, 1, 0);
    if (388 >= y0 && 388 < y1) obdDrawLine(&s_obd, 0, 388 - y0, EPD_WIDTH - 1, 388 - y0, 1, 0);
    if (389 >= y0 && 389 < y1) obdDrawLine(&s_obd, 0, 389 - y0, EPD_WIDTH - 1, 389 - y0, 1, 0);

    if (48 >= y0 - 8 && 48 < y1 + 32) {
        mini_snprintf(buf, sizeof(buf), "%s  (B%u)", DEV_NAME, s_info.active_bank);
        obdWriteStringCustom(&s_obd, (GFXfont *)font, 24, 48 - y0, buf, 1);
    }
    if (110 >= y0 - 8 && 110 < y1 + 32) {
        mini_snprintf(buf, sizeof(buf), "MAC:     %02X%02X%02X%02X%02X%02X%02X%02X",
                      s_info.mac[7], s_info.mac[6], s_info.mac[5], s_info.mac[4],
                      s_info.mac[3], s_info.mac[2], s_info.mac[1], s_info.mac[0]);
        obdWriteStringCustom(&s_obd, (GFXfont *)font, 32, 110 - y0, buf, 1);
    }
    if (162 >= y0 - 8 && 162 < y1 + 32) {
        mini_snprintf(buf, sizeof(buf), "Radio:   Ch %u (%s) | hw 0x%02X",
                      s_info.channel, s_info.ap_linked ? "AP OK" : "Scanning", OEPL_HW_TYPE);
        obdWriteStringCustom(&s_obd, (GFXfont *)font, 32, 162 - y0, buf, 1);
    }
    if (214 >= y0 - 8 && 214 < y1 + 32) {
        mini_snprintf(buf, sizeof(buf), "FW:      v%u.%02u | NFC: %s",
                      APP_RELEASE, APP_BUILD, s_info.nfc_present ? "Ready" : "None");
        obdWriteStringCustom(&s_obd, (GFXfont *)font, 32, 214 - y0, buf, 1);
    }
    if (276 >= y0 - 8 && 276 < y1 + 32) {
        mini_snprintf(buf, sizeof(buf), "Battery: %u.%02uV  |  Temp: %uC",
                      s_info.battery_mv / 1000, (s_info.battery_mv % 1000) / 10, s_info.temp_c);
        obdWriteStringCustom(&s_obd, (GFXfont *)font, 32, 276 - y0, buf, 1);
    }
    if (328 >= y0 - 8 && 328 < y1 + 32) {
        mini_snprintf(buf, sizeof(buf), "Display: %s", DEV_DISPLAY_STR);
        obdWriteStringCustom(&s_obd, (GFXfont *)font, 32, 328 - y0, buf, 1);
    }
    if (436 >= y0 - 8 && 436 < y1 + 32) {
        mini_snprintf(buf, sizeof(buf), "OpenEPaperLink 802.15.4  |  Refreshes: %lu",
                      (unsigned long)s_info.refresh_count);
        obdWriteStringCustom(&s_obd, (GFXfont *)font, 24, 436 - y0, buf, 1);
    }

    s_band_loaded = (int8_t)band;
}
#endif

void epd_splash_prepare(const epd_splash_info_t *info) {
    if (info) {
        memcpy(&s_info, info, sizeof(s_info));
    } else {
        memset(&s_info, 0, sizeof(s_info));
    }

#if EPD_IS_750
    s_band_loaded = -1;
    s_last_idx = 0xFFFFFFFFUL;
    s_last_y = 0;
    s_last_c = 0;
#elif EPD_IS_420
    obdCreateVirtualDisplay(&s_obd, EPD_WIDTH, EPD_BUFFER_HEIGHT, shared_scratch_ram);
    obdFill(&s_obd, 0, 0);

    char buf[72];
    mini_snprintf(buf, sizeof(buf), "%s  (B%u)", DEV_NAME, s_info.active_bank);
    obdWriteStringCustom(&s_obd, (GFXfont *)&Dialog_plain_16, 12, 24, buf, 1);
    obdDrawLine(&s_obd, 0, 32, 399, 32, 1, 0);

    mini_snprintf(buf, sizeof(buf), "MAC:     %02X%02X%02X%02X%02X%02X%02X%02X",
                  s_info.mac[7], s_info.mac[6], s_info.mac[5], s_info.mac[4],
                  s_info.mac[3], s_info.mac[2], s_info.mac[1], s_info.mac[0]);
    obdWriteStringCustom(&s_obd, (GFXfont *)&Dialog_plain_16, 16, 62, buf, 1);

    mini_snprintf(buf, sizeof(buf), "Radio:   Ch %u (%s) | hw 0x%02X",
                  s_info.channel, s_info.ap_linked ? "AP OK" : "Scanning", OEPL_HW_TYPE);
    obdWriteStringCustom(&s_obd, (GFXfont *)&Dialog_plain_16, 16, 94, buf, 1);

    mini_snprintf(buf, sizeof(buf), "FW:      v%u.%02u | NFC: %s",
                  APP_RELEASE, APP_BUILD, s_info.nfc_present ? "Ready" : "None");
    obdWriteStringCustom(&s_obd, (GFXfont *)&Dialog_plain_16, 16, 126, buf, 1);

    mini_snprintf(buf, sizeof(buf), "Battery: %u.%02uV  |  Temp: %uC",
                  s_info.battery_mv / 1000, (s_info.battery_mv % 1000) / 10, s_info.temp_c);
    obdWriteStringCustom(&s_obd, (GFXfont *)&Dialog_plain_16, 16, 158, buf, 1);

    mini_snprintf(buf, sizeof(buf), "Display: %s", DEV_DISPLAY_STR);
    obdWriteStringCustom(&s_obd, (GFXfont *)&Dialog_plain_16, 16, 190, buf, 1);

    obdDrawLine(&s_obd, 0, 240, 399, 240, 1, 0);
    mini_snprintf(buf, sizeof(buf), "OpenEPaperLink 802.15.4 | Refreshes: %lu",
                  (unsigned long)s_info.refresh_count);
    obdWriteStringCustom(&s_obd, (GFXfont *)&Dialog_plain_16, 16, 272, buf, 1);

#elif EPD_IS_266
    obdCreateVirtualDisplay(&s_obd, EPD_WIDTH, EPD_BUFFER_HEIGHT, shared_scratch_ram);
    obdFill(&s_obd, 0, 0);

    char buf[64];
    obdDrawLine(&s_obd, 0, 24, 295, 24, 1, 0);
    obdDrawLine(&s_obd, 0, 124, 295, 124, 1, 0);

    mini_snprintf(buf, sizeof(buf), "%s  (B%u)", DEV_NAME, s_info.active_bank);
    obdWriteStringCustom(&s_obd, (GFXfont *)&Dialog_plain_16, 8, 18, buf, 1);

    mini_snprintf(buf, sizeof(buf), "MAC: %02X%02X%02X%02X%02X%02X%02X%02X",
                  s_info.mac[7], s_info.mac[6], s_info.mac[5], s_info.mac[4],
                  s_info.mac[3], s_info.mac[2], s_info.mac[1], s_info.mac[0]);
    obdWriteStringCustom(&s_obd, (GFXfont *)&Dialog_plain_16, 8, 44, buf, 1);

    mini_snprintf(buf, sizeof(buf), "Radio: Ch %u (%s) | hw 0x%02X",
                  s_info.channel, s_info.ap_linked ? "AP OK" : "Scan", OEPL_HW_TYPE);
    obdWriteStringCustom(&s_obd, (GFXfont *)&Dialog_plain_16, 8, 64, buf, 1);

    mini_snprintf(buf, sizeof(buf), "Bat: %u.%02uV %uC | NFC: %s",
                  s_info.battery_mv / 1000, (s_info.battery_mv % 1000) / 10,
                  s_info.temp_c, s_info.nfc_present ? "Ready" : "None");
    obdWriteStringCustom(&s_obd, (GFXfont *)&Dialog_plain_16, 8, 84, buf, 1);

    mini_snprintf(buf, sizeof(buf), "FW v%u.%02u | %s",
                  APP_RELEASE, APP_BUILD, DEV_DISPLAY_STR);
    obdWriteStringCustom(&s_obd, (GFXfont *)&Dialog_plain_16, 8, 104, buf, 1);

    mini_snprintf(buf, sizeof(buf), "OpenEPaperLink 802.15.4 (#%lu)",
                  (unsigned long)s_info.refresh_count);
    obdWriteStringCustom(&s_obd, (GFXfont *)&Dialog_plain_16, 8, 144, buf, 1);

#else
    obdCreateVirtualDisplay(&s_obd, EPD_WIDTH, EPD_BUFFER_HEIGHT, shared_scratch_ram);
    obdFill(&s_obd, 0, 0);

    char buf[64];
    obdDrawLine(&s_obd, 0, 20, 249, 20, 1, 0);
    obdDrawLine(&s_obd, 0, 102, 249, 102, 1, 0);

    mini_snprintf(buf, sizeof(buf), "TLSR OEPL M3Na (B%u)", s_info.active_bank);
    obdWriteStringCustom(&s_obd, (GFXfont *)&Dialog_plain_16, 6, 16, buf, 1);

    mini_snprintf(buf, sizeof(buf), "MAC: %02X%02X%02X%02X%02X%02X%02X%02X",
                  s_info.mac[7], s_info.mac[6], s_info.mac[5], s_info.mac[4],
                  s_info.mac[3], s_info.mac[2], s_info.mac[1], s_info.mac[0]);
    obdWriteStringCustom(&s_obd, (GFXfont *)&Dialog_plain_16, 6, 38, buf, 1);

    mini_snprintf(buf, sizeof(buf), "Ch:%u (%s) hw:0x%02X",
                  s_info.channel, s_info.ap_linked ? "OK" : "Scan", OEPL_HW_TYPE);
    obdWriteStringCustom(&s_obd, (GFXfont *)&Dialog_plain_16, 6, 56, buf, 1);

    mini_snprintf(buf, sizeof(buf), "Bat:%u.%02uV %uC NFC:%s",
                  s_info.battery_mv / 1000, (s_info.battery_mv % 1000) / 10,
                  s_info.temp_c, s_info.nfc_present ? "Y" : "N");
    obdWriteStringCustom(&s_obd, (GFXfont *)&Dialog_plain_16, 6, 74, buf, 1);

    mini_snprintf(buf, sizeof(buf), "FW v%u.%02u | Waiting for AP", APP_RELEASE, APP_BUILD);
    obdWriteStringCustom(&s_obd, (GFXfont *)&Dialog_plain_16, 6, 94, buf, 1);

    mini_snprintf(buf, sizeof(buf), "OpenEPaperLink 802.15.4 (#%lu)",
                  (unsigned long)s_info.refresh_count);
    obdWriteStringCustom(&s_obd, (GFXfont *)&Dialog_plain_16, 6, 118, buf, 1);
#endif
}

uint8_t epd_splash_get_pixel_byte(uint32_t byte_idx) {
    if (byte_idx >= EPD_PLANE_SIZE) return 0xFF;

#if EPD_IS_750
    int y, c;
    if (byte_idx == s_last_idx + 1) {
        c = s_last_c + 1;
        y = s_last_y;
        if (c >= EPD_LINE_BYTES) {
            c = 0;
            y++;
        }
    } else if (byte_idx == 0) {
        y = 0;
        c = 0;
    } else {
        y = (int)(byte_idx / EPD_LINE_BYTES);
        c = (int)(byte_idx % EPD_LINE_BYTES);
    }
    s_last_idx = byte_idx;
    s_last_y = (int16_t)y;
    s_last_c = (uint8_t)c;

    uint8_t band = (uint8_t)(y / EPD_INFO_BAND_HEIGHT);
    if (band >= EPD_INFO_BAND_COUNT) band = EPD_INFO_BAND_COUNT - 1;
    int y0 = (int)band * EPD_INFO_BAND_HEIGHT;
    if ((int8_t)band != s_band_loaded) {
        render_band_750(band);
    }
    int local_y = y - y0;
    int page_idx = local_y >> 3;
    int bit_idx = local_y & 7;
    const uint8_t *src_col = &shared_scratch_ram[page_idx * EPD_WIDTH + (c << 3)];
    uint8_t epd_byte = 0xFF;
    uint8_t mask = (uint8_t)(1U << bit_idx);
    for (int bit = 0; bit < 8; bit++) {
        if (src_col[bit] & mask) {
            epd_byte &= (uint8_t)~(0x80U >> bit);
        }
    }
    return epd_byte;

#elif EPD_IS_420
    int y = (int)(byte_idx / 50);
    int c = (int)(byte_idx % 50);
    int page_idx = y >> 3;
    int bit_idx = y & 7;
    const uint8_t *src_page = &shared_scratch_ram[page_idx * 400];
    uint8_t epd_byte = 0xFF;
    for (int bit = 0; bit < 8; bit++) {
        int x = (c << 3) + bit;
        if ((src_page[x] >> bit_idx) & 1) {
            epd_byte &= (uint8_t)~(0x80U >> bit);
        }
    }
    return epd_byte;

#elif EPD_IS_266
    int y = (int)(byte_idx % 19);
    int x = (int)(byte_idx / 19);
    const uint8_t *s = &shared_scratch_ram[y * 296];
    return (uint8_t)(~ucMirror[s[296 - 1 - x]]);

#else
    int y = (int)(byte_idx % 16);
    int x = (int)(byte_idx / 16);
    const uint8_t *s = &shared_scratch_ram[y * 250];
    return (uint8_t)(~ucMirror[s[250 - 1 - x]]);
#endif
}
