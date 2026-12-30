#include "epd.h"

#include <string.h>
#include "board_config.h"
#include "debug_proto.h"
#include "debug_uart.h"
#include "epd_cache.h"
#include "epd_drivers.h"
#include "epd_pixel_map.h"
#include "epd_spi.h"
#include "ext_flash.h"
#include "flash_hal.h"
#include "led.h"
#include "oepl_g5.h"
#include "oepl_proto.h"
#include "settings.h"
#include "platform/chip_8258/clock.h"
#include "platform/chip_8258/pm.h"
#include "platform/chip_8258/timer.h"
#include "platform/chip_8258/watchdog.h"

RAM uint8_t epd_update_state = 0;
RAM uint8_t epd_temperature = 22;
RAM static uint32_t s_refresh_start_32k = 0;
RAM static uint32_t s_refresh_min_ticks = 10UL * 32000UL;
RAM static uint32_t s_refresh_timeout_ticks = (uint32_t)EPD_REFRESH_TIMEOUT_S * 32000UL;
RAM static epd_cache_ctx_t s_cache;
RAM static bool s_cache_ready = false;
RAM static uint32_t s_active_data_addr = FLASH_IMG_DATA_ADDR;
RAM static uint64_t s_pending_ver = 0;
RAM static uint32_t s_pending_size = 0;
RAM static uint8_t  s_pending_type = 0;
RAM static uint8_t  s_pending_lut = EPD_LUT_DEFAULT;
RAM static bool     s_prev_bw_valid = false;
RAM static uint64_t s_prev_ver = 0;
RAM static uint32_t s_prev_size = 0;
RAM static uint8_t  s_prev_type = 0;

void epd_init(void) {
    EPD_init_pins();
#if !defined(GPIO_EPD_PWR_ENABLE) || defined(EPD_CTRL_SSD1680) || defined(EPD_CTRL_UC8151)
    // Always-powered EPD (incl. m3na UC8151 & xm3na SSD1680): enter deep sleep even if splash is skipped
    epd_hw_set_sleep();
#endif
    EPD_POWER_OFF();
    EPD_isolate_pins();
}

void epd_restore_retention_pins(void) {
    if (epd_update_state != 1) return;
    EPD_restore_retention_pins();
}

bool epd_is_busy(void) {
    return epd_update_state == 1;
}

uint32_t epd_get_sleep_hint_ms(bool *arm_busy_wakeup_out) {
    if (epd_update_state != 1) {
        if (arm_busy_wakeup_out) *arm_busy_wakeup_out = false;
        return 0UL;
    }

    uint32_t elapsed = pm_get_32k_tick() - s_refresh_start_32k;
    uint32_t rem_ms;
    if (elapsed < s_refresh_min_ticks) {
        if (arm_busy_wakeup_out) *arm_busy_wakeup_out = false;
        rem_ms = ((s_refresh_min_ticks - elapsed) + 31UL) / 32UL;
    } else {
        if (arm_busy_wakeup_out) *arm_busy_wakeup_out = EPD_IS_BUSY();
        if (elapsed >= s_refresh_timeout_ticks) {
            return 50UL;
        }
        rem_ms = ((s_refresh_timeout_ticks - elapsed) + 31UL) / 32UL;
    }

    if (rem_ms < 50UL) rem_ms = 50UL;
    if (rem_ms > 2000UL) rem_ms = 2000UL;
    return rem_ms;
}

uint8_t epd_get_temp(void) {
    return epd_temperature;
}

void epd_set_sleep(void) {
    epd_hw_set_sleep();
    EPD_POWER_OFF();
    EPD_isolate_pins();
    cpu_set_gpio_wakeup(GPIO_EPD_BUSY, EPD_BUSY_WAKEUP_LEVEL, 0);
    epd_update_state = 0;
    led_off(LED_RED);
}

uint8_t epd_state_handler(void) {
    if (epd_update_state == 1) {
        uint32_t elapsed = pm_get_32k_tick() - s_refresh_start_32k;
        bool busy_done = (elapsed >= s_refresh_min_ticks) && !EPD_IS_BUSY();
        bool timed_out = !busy_done && (elapsed >= s_refresh_timeout_ticks);
        if (busy_done || timed_out) {
            uint32_t ms = (elapsed * 25UL) / 800UL;
            DEBUG_LOG("EPD", "done %s ms=%lu busy=%u",
                      timed_out ? "TIMEOUT" : "OK",
                      (unsigned long)ms,
                      EPD_IS_BUSY() ? 1U : 0U);
#if DEBUG_PROTO
            debug_proto_queue_log("EPD done %s ms=%lu busy=%u",
                                  timed_out ? "TIMEOUT" : "OK",
                                  (unsigned long)ms,
                                  EPD_IS_BUSY() ? 1U : 0U);
#endif
            epd_set_sleep();
        }
    }
    return epd_update_state;
}

void epd_wait_finish(void) {
    while (epd_update_state == 1) {
        wd_clear();
        epd_state_handler();
        if (epd_update_state == 1) {
            epd_delay_ms(50);
        }
    }
}

static inline bool use_ext_flash(void) {
#if EXT_FLASH_ENABLED
    return ext_flash_is_present();
#else
    return false;
#endif
}

static void stage_read(uint32_t addr, uint32_t len, uint8_t *buf) {
    if (use_ext_flash()) {
        ext_flash_read(addr, len, buf);
    } else {
        flash_read(addr, len, buf);
    }
}

static void cache_read_cb(void *ctx, uint32_t addr, uint32_t len, uint8_t *buf) {
    (void)ctx;
    stage_read(addr, len, buf);
}

static void cache_write_cb(void *ctx, uint32_t addr, uint32_t len, const uint8_t *buf) {
    (void)ctx;
    if (use_ext_flash()) {
        ext_flash_write(addr, len, buf);
    } else {
        flash_unlock();
        flash_write(addr, len, buf);
    }
}

static void cache_erase_cb(void *ctx, uint32_t sector_addr) {
    (void)ctx;
    wd_clear();
    if (use_ext_flash()) {
        ext_flash_erase_sector(sector_addr);
    } else {
        flash_unlock();
        flash_erase(sector_addr);
    }
}

static void ensure_cache_init(void) {
    if (s_cache_ready) return;

    uint32_t base_addr = FLASH_IMG_STAGING_ADDR;
    uint32_t part_size = EPD_STAGE_PART_SIZE;
    uint8_t  num_parts = EPD_STAGE_NUM_PARTS;
#if EXT_FLASH_ENABLED
    if (use_ext_flash()) {
        base_addr = 0x000000UL;
        part_size = EXT_FLASH_STAGE_PART_SIZE;
        num_parts = EXT_FLASH_STAGE_NUM_PARTS;
    }
#endif
    epd_cache_init(&s_cache, base_addr, part_size, num_parts,
                   cache_read_cb, cache_write_cb, cache_erase_cb, NULL);
    s_cache_ready = true;
}

static bool display_active_staged_image(bool commit_rec);

bool epd_stage_try_cached(uint64_t data_ver, uint32_t data_size, uint8_t data_type, uint8_t lut) {
    if (data_type == DATATYPE_IMG_SELECTIVE_G5) {
        return false; // Never serve a selective delta payload from flash cache
    }
    ensure_cache_init();

    uint32_t cached_addr = 0UL;
    if (epd_cache_find(&s_cache, data_ver, data_size, data_type, &cached_addr)) {
        s_active_data_addr = cached_addr;
        s_pending_ver = data_ver;
        s_pending_size = data_size;
        s_pending_type = data_type;
        s_pending_lut = lut;
        return display_active_staged_image(false);
    }

    ext_flash_sleep();
    return false;
}

bool epd_stage_begin(uint64_t data_ver, uint32_t data_size, uint8_t data_type, uint8_t lut) {
    ensure_cache_init();

    uint32_t data_addr = 0UL;
    if (!epd_cache_stage_begin(&s_cache, data_ver, data_size, data_type, lut, &data_addr)) {
        ext_flash_sleep();
        return false;
    }

    s_active_data_addr = data_addr;
    s_pending_ver = data_ver;
    s_pending_size = data_size;
    s_pending_type = data_type;
    s_pending_lut = lut;
    return true;
}

bool epd_stage_write_block(uint8_t block_id, const uint8_t *data, uint16_t len) {
    ensure_cache_init();
    return epd_cache_stage_write_block(&s_cache, block_id, data, len);
}

static void stream_staged_plane(uint8_t dtm_plane, bool has_p1) {
    uint8_t buf_p0[256];
    uint8_t buf_p1[256];

#if EPD_REVERSE_BYTE_ORDER
    // Controller requires reversed byte order: read 256-byte chunks backwards
    uint32_t out_idx = 0;
    while (out_idx < EPD_PLANE_SIZE) {
        wd_clear();
        uint16_t chunk = (EPD_PLANE_SIZE - out_idx > 256U) ? 256U : (uint16_t)(EPD_PLANE_SIZE - out_idx);
        uint32_t src_end = EPD_PLANE_SIZE - out_idx;
        uint32_t src_start = src_end - chunk;
        stage_read(s_active_data_addr + src_start, chunk, buf_p0);
        if (has_p1) {
            stage_read(s_active_data_addr + EPD_PLANE_SIZE + src_start, chunk, buf_p1);
        } else {
            memset(buf_p1, 0x00, chunk);
        }
        for (uint16_t j = 0; j < chunk; j++) {
            uint16_t rev_j = (uint16_t)(chunk - 1U - j);
            uint8_t v = epd_map_oepl_byte(BOARD, dtm_plane, out_idx + j, buf_p0[rev_j], buf_p1[rev_j]);
            EPD_WriteData(v);
        }
        out_idx += chunk;
    }
#else
    for (uint32_t out_idx = 0; out_idx < EPD_PLANE_SIZE; out_idx += 256U) {
        wd_clear();
        uint16_t chunk = (EPD_PLANE_SIZE - out_idx > 256U) ? 256U : (uint16_t)(EPD_PLANE_SIZE - out_idx);
        stage_read(s_active_data_addr + out_idx, chunk, buf_p0);
        if (has_p1) {
            stage_read(s_active_data_addr + EPD_PLANE_SIZE + out_idx, chunk, buf_p1);
        } else {
            memset(buf_p1, 0x00, chunk);
        }
        for (uint16_t j = 0; j < chunk; j++) {
            uint8_t v = epd_map_oepl_byte(BOARD, dtm_plane, out_idx + j, buf_p0[j], buf_p1[j]);
            EPD_WriteData(v);
        }
    }
#endif
}

typedef struct {
    uint32_t base_addr;
} g5_flash_ctx_t;

static int flash_g5_read(void *ctx, uint32_t offset, uint8_t *buf, uint16_t len) {
    const g5_flash_ctx_t *fctx = (const g5_flash_ctx_t *)ctx;
    uint32_t base = fctx ? fctx->base_addr : s_active_data_addr;
    stage_read(base + offset, len, buf);
    return (int)len;
}

typedef struct {
    oepl_g5_dec_t dec0;
    oepl_g5_dec_t dec1;
} g5_dec_pair_t;

static void stream_g5_staged(const oepl_g5_header_t *hdr) {
    bool has_p1 = (hdr->flags & OEPL_G5_FLAG_2BPP) != 0U;
    uint32_t p0_base = (uint32_t)sizeof(oepl_g5_header_t);
    uint32_t p1_base = p0_base + hdr->p0_comp_size;
    g5_flash_ctx_t fctx = { s_active_data_addr };

#if EPD_REVERSE_BYTE_ORDER
    // Planes were already decoded into shared_scratch_ram before EPD_POWER_ON()
    (void)p0_base;
    (void)p1_base;
    (void)fctx;
    epd_hw_start_dtm1();
    for (uint32_t out_idx = 0; out_idx < EPD_PLANE_SIZE; out_idx++) {
        if ((out_idx & 0xFFU) == 0U) wd_clear();
        uint32_t src_idx = (EPD_PLANE_SIZE - 1UL) - out_idx;
        uint8_t p0 = shared_scratch_ram[src_idx];
        uint8_t p1 = has_p1 ? shared_scratch_ram[EPD_PLANE_SIZE + src_idx] : 0x00U;
        EPD_WriteData(epd_map_oepl_byte(BOARD, 0, out_idx, p0, p1));
    }

    epd_hw_start_dtm2();
    for (uint32_t out_idx = 0; out_idx < EPD_PLANE_SIZE; out_idx++) {
        if ((out_idx & 0xFFU) == 0U) wd_clear();
        uint32_t src_idx = (EPD_PLANE_SIZE - 1UL) - out_idx;
        uint8_t p1 = has_p1 ? shared_scratch_ram[EPD_PLANE_SIZE + src_idx] : 0x00U;
        EPD_WriteData(epd_map_oepl_byte(BOARD, 1, out_idx, 0x00U, p1));
    }
#else
    g5_dec_pair_t *pair = (g5_dec_pair_t *)shared_scratch_ram;
    oepl_g5_dec_init(&pair->dec0, EPD_G5_WIDTH, EPD_G5_HEIGHT, p0_base, hdr->p0_comp_size, flash_g5_read, &fctx);
    if (has_p1) {
        oepl_g5_dec_init(&pair->dec1, EPD_G5_WIDTH, EPD_G5_HEIGHT, p1_base, hdr->p1_comp_size, flash_g5_read, &fctx);
    }

    epd_hw_start_dtm1();
    uint32_t out_idx = 0;
    for (uint16_t y = 0; y < EPD_G5_HEIGHT; y++) {
        wd_clear();
        const uint8_t *r0 = NULL;
        const uint8_t *r1 = NULL;
        bool ok0 = oepl_g5_dec_next_row(&pair->dec0, &r0);
        bool ok1 = has_p1 ? oepl_g5_dec_next_row(&pair->dec1, &r1) : true;
        for (uint16_t x = 0; x < EPD_LINE_BYTES; x++) {
            uint8_t p0 = ok0 ? r0[x] : 0x00U;
            uint8_t p1 = (has_p1 && ok1) ? r1[x] : 0x00U;
            EPD_WriteData(epd_map_oepl_byte(BOARD, 0, out_idx++, p0, p1));
        }
    }

    epd_hw_start_dtm2();
    if (has_p1) {
        oepl_g5_dec_init(&pair->dec1, EPD_G5_WIDTH, EPD_G5_HEIGHT, p1_base, hdr->p1_comp_size, flash_g5_read, &fctx);
    }
    out_idx = 0;
    for (uint16_t y = 0; y < EPD_G5_HEIGHT; y++) {
        wd_clear();
        const uint8_t *r1 = NULL;
        bool ok1 = has_p1 ? oepl_g5_dec_next_row(&pair->dec1, &r1) : true;
        for (uint16_t x = 0; x < EPD_LINE_BYTES; x++) {
            uint8_t p1 = (has_p1 && ok1) ? r1[x] : 0x00U;
            EPD_WriteData(epd_map_oepl_byte(BOARD, 1, out_idx++, 0x00U, p1));
        }
    }
#endif
}

#if EPD_SUPPORTS_SELECTIVE_G5
static void stream_g5_selective_staged(const oepl_g5_header_t *hdr) {
    uint32_t p0_base = (uint32_t)sizeof(oepl_g5_header_t);
    uint32_t p1_base = p0_base + hdr->p0_comp_size;
    g5_flash_ctx_t fctx = { s_active_data_addr };
    oepl_g5_dec_t *dec = (oepl_g5_dec_t *)shared_scratch_ram;

    // Invert wire encoding for hardware differential B&W mode:
    //   UC8179  (0x10/0x13, KW DDX=11):
    //     wire (0,0) HOLD  -> HW (1,1) = 0x21 LUTWW (0 V)
    //     wire (1,0) WHITE -> HW (0,1) = 0x22 LUTBW (White)
    //     wire (0,1) BLACK -> HW (1,0) = 0x23 LUTWB (Black)
    //     wire (1,1) RED   -> HW (0,0) = 0x24 LUTBB (Red / 0 V)
    //   UC8176  (0x10/0x13, KW DDX=01):
    //     wire (0,0) HOLD  -> HW (1,1) = 0x21 LUTWW (0 V)
    //     wire (1,0) WHITE -> HW (0,1) = 0x22 LUTBW (White)
    //     wire (0,1) BLACK -> HW (1,0) = 0x23 LUTWB (Black)
    //     wire (1,1) RED   -> HW (0,0) = 0x24 LUTBB (Red / 0 V)
    //   UC8151  (0x10/0x13, KW DDX=01/11, reversed byte + bitrev8 + 0x3F pad):
    //     wire (0,0) HOLD  -> HW (1,1) = 0x21 LUTWW (0 V)
    //     wire (1,0) WHITE -> HW (0,1) = 0x22 LUTBW (White)
    //     wire (0,1) BLACK -> HW (1,0) = 0x23 LUTWB (Black)
    //     wire (1,1) RED   -> HW (0,0) = 0x24 LUTBB (Red / 0 V)
    //   SSD1683 (0x26/0x24, 0xCF Mode 2):
    //     wire (0,0) HOLD  -> HW (1,1) = LUT1 (0 V)
    //     wire (0,1) BLACK -> HW (1,0) = LUT2 (Black / VSH1)
    //     wire (1,0) WHITE -> HW (0,1) = LUT3 (White / VSL)
    //     wire (1,1) RED   -> HW (0,0) = LUT4 (Red / VSH2 or 0 V)
#if EPD_REVERSE_BYTE_ORDER
    // Pre-decode both planes (2 * 4000 = 8000 B <= 8192 B) before streaming backwards
    (void)dec;
    oepl_g5_dec_t *rdec = (oepl_g5_dec_t *)(shared_scratch_ram + 8192U);
    bool init0 = oepl_g5_dec_init(rdec, EPD_G5_WIDTH, EPD_G5_HEIGHT, p0_base, hdr->p0_comp_size, flash_g5_read, &fctx);
    for (uint16_t y = 0; y < EPD_G5_HEIGHT; y++) {
        wd_clear();
        const uint8_t *r0 = NULL;
        if (init0 && oepl_g5_dec_next_row(rdec, &r0)) {
            memcpy(&shared_scratch_ram[(uint32_t)y * EPD_LINE_BYTES], r0, EPD_LINE_BYTES);
        } else {
            memset(&shared_scratch_ram[(uint32_t)y * EPD_LINE_BYTES], 0x00U, EPD_LINE_BYTES);
        }
    }
    bool init1 = oepl_g5_dec_init(rdec, EPD_G5_WIDTH, EPD_G5_HEIGHT, p1_base, hdr->p1_comp_size, flash_g5_read, &fctx);
    for (uint16_t y = 0; y < EPD_G5_HEIGHT; y++) {
        wd_clear();
        const uint8_t *r1 = NULL;
        if (init1 && oepl_g5_dec_next_row(rdec, &r1)) {
            memcpy(&shared_scratch_ram[EPD_PLANE_SIZE + (uint32_t)y * EPD_LINE_BYTES], r1, EPD_LINE_BYTES);
        } else {
            memset(&shared_scratch_ram[EPD_PLANE_SIZE + (uint32_t)y * EPD_LINE_BYTES], 0x00U, EPD_LINE_BYTES);
        }
    }
    epd_hw_start_bw_old();
    for (uint32_t out_idx = 0; out_idx < EPD_PLANE_SIZE; out_idx++) {
        if ((out_idx & 0xFFU) == 0U) wd_clear();
        uint32_t src_idx = (EPD_PLANE_SIZE - 1UL) - out_idx;
        uint8_t v = (uint8_t)(~epd_bitrev8(shared_scratch_ram[src_idx]));
        if ((out_idx & 0x0FU) == 15U) v |= 0x3FU;
        EPD_WriteData(v);
    }
    epd_hw_start_bw_new();
    for (uint32_t out_idx = 0; out_idx < EPD_PLANE_SIZE; out_idx++) {
        if ((out_idx & 0xFFU) == 0U) wd_clear();
        uint32_t src_idx = (EPD_PLANE_SIZE - 1UL) - out_idx;
        uint8_t v = (uint8_t)(~epd_bitrev8(shared_scratch_ram[EPD_PLANE_SIZE + src_idx]));
        if ((out_idx & 0x0FU) == 15U) v |= 0x3FU;
        EPD_WriteData(v);
    }
#else
    epd_hw_start_bw_old();
    bool init0 = oepl_g5_dec_init(dec, EPD_G5_WIDTH, EPD_G5_HEIGHT, p0_base, hdr->p0_comp_size, flash_g5_read, &fctx);
    for (uint16_t y = 0; y < EPD_G5_HEIGHT; y++) {
        wd_clear();
        const uint8_t *r0 = NULL;
        bool ok0 = init0 && oepl_g5_dec_next_row(dec, &r0);
        for (uint16_t x = 0; x < EPD_LINE_BYTES; x++) {
            EPD_WriteData(ok0 ? (uint8_t)(~r0[x]) : 0xFFU);
        }
    }

    epd_hw_start_bw_new();
    bool init1 = oepl_g5_dec_init(dec, EPD_G5_WIDTH, EPD_G5_HEIGHT, p1_base, hdr->p1_comp_size, flash_g5_read, &fctx);
    for (uint16_t y = 0; y < EPD_G5_HEIGHT; y++) {
        wd_clear();
        const uint8_t *r1 = NULL;
        bool ok1 = init1 && oepl_g5_dec_next_row(dec, &r1);
        for (uint16_t x = 0; x < EPD_LINE_BYTES; x++) {
            EPD_WriteData(ok1 ? (uint8_t)(~r1[x]) : 0xFFU);
        }
    }
#endif
}

#if defined(EPD_CTRL_UC8151)
static void stream_g5_selective_uc8151_p2(void) {
    // Pass 1 (stream_g5_selective_staged) already decoded raw p0 and p1 into
    // shared_scratch_ram[0..EPD_PLANE_SIZE-1] and [EPD_PLANE_SIZE..2*EPD_PLANE_SIZE-1].
    // Pass 2 runs in KWR mode (0x00=0xEF 0x0D, 0x50=0xD7, DDX=01):
    //   DTM1 (0x10): 0=Black, 1=White/Red/Hold -> (~p1) | p0
    //   DTM2 (0x13): 1=Red,   0=Non-red/Hold   -> p0 & p1
    // Wire (p0,p1): (0,0) HOLD->(1,0) LUTW(0V), (1,0) W->(1,0) LUTW(0V),
    //               (0,1) B->(0,0) LUTB(0V+16f+B), (1,1) R->(1,1) LUTR(+VDHR)
    epd_hw_start_dtm1();
    for (uint32_t out_idx = 0; out_idx < EPD_PLANE_SIZE; out_idx++) {
        if ((out_idx & 0xFFU) == 0U) wd_clear();
        uint32_t src_idx = (EPD_PLANE_SIZE - 1UL) - out_idx;
        uint8_t p0 = epd_bitrev8(shared_scratch_ram[src_idx]);
        uint8_t p1 = epd_bitrev8(shared_scratch_ram[EPD_PLANE_SIZE + src_idx]);
        uint8_t v = (uint8_t)((uint8_t)(~p1) | p0);
        if ((out_idx & 0x0FU) == 15U) v |= 0x3FU;
        EPD_WriteData(v);
    }

    epd_hw_start_dtm2();
    for (uint32_t out_idx = 0; out_idx < EPD_PLANE_SIZE; out_idx++) {
        if ((out_idx & 0xFFU) == 0U) wd_clear();
        uint32_t src_idx = (EPD_PLANE_SIZE - 1UL) - out_idx;
        uint8_t p0 = epd_bitrev8(shared_scratch_ram[src_idx]);
        uint8_t p1 = epd_bitrev8(shared_scratch_ram[EPD_PLANE_SIZE + src_idx]);
        uint8_t v = (uint8_t)(p0 & p1);
        if ((out_idx & 0x0FU) == 15U) v &= 0xC0U;
        EPD_WriteData(v);
    }
}
#endif
#if defined(EPD_CTRL_UC8176)
static void stream_g5_selective_uc8176_p2(const oepl_g5_header_t *hdr) {
    uint32_t p0_base = (uint32_t)sizeof(oepl_g5_header_t);
    uint32_t p1_base = p0_base + hdr->p0_comp_size;
    g5_flash_ctx_t fctx = { s_active_data_addr };
    g5_dec_pair_t *pair = (g5_dec_pair_t *)shared_scratch_ram;

    // Pass 2 runs in KWR mode (0x00=0x2F 0x0D, 0x50=0xF7, DDX=11):
    //   DTM1 (0x10): 0=Black/Red, 1=White/Hold  -> ~p1
    //   DTM2 (0x13): 0=Red,       1=Non-red     -> ~(p0 & p1)
    // Wire (p0,p1): (0,0) HOLD->(1,1) LUTW(0V), (1,0) W->(1,1) LUTW(0V),
    //               (0,1) B->(0,1) LUTB(0V+10f+B), (1,1) R->(0,0) LUTR(+VDHR)
    epd_hw_start_dtm1();
    bool init1 = oepl_g5_dec_init(&pair->dec1, EPD_G5_WIDTH, EPD_G5_HEIGHT, p1_base, hdr->p1_comp_size, flash_g5_read, &fctx);
    for (uint16_t y = 0; y < EPD_G5_HEIGHT; y++) {
        wd_clear();
        const uint8_t *r1 = NULL;
        bool ok1 = init1 && oepl_g5_dec_next_row(&pair->dec1, &r1);
        for (uint16_t x = 0; x < EPD_LINE_BYTES; x++) {
            EPD_WriteData(ok1 ? (uint8_t)(~r1[x]) : 0xFFU);
        }
    }

    epd_hw_start_dtm2();
    bool init0 = oepl_g5_dec_init(&pair->dec0, EPD_G5_WIDTH, EPD_G5_HEIGHT, p0_base, hdr->p0_comp_size, flash_g5_read, &fctx);
    init1 = oepl_g5_dec_init(&pair->dec1, EPD_G5_WIDTH, EPD_G5_HEIGHT, p1_base, hdr->p1_comp_size, flash_g5_read, &fctx);
    for (uint16_t y = 0; y < EPD_G5_HEIGHT; y++) {
        wd_clear();
        const uint8_t *r0 = NULL;
        const uint8_t *r1 = NULL;
        bool ok0 = init0 && oepl_g5_dec_next_row(&pair->dec0, &r0);
        bool ok1 = init1 && oepl_g5_dec_next_row(&pair->dec1, &r1);
        for (uint16_t x = 0; x < EPD_LINE_BYTES; x++) {
            uint8_t p0 = ok0 ? r0[x] : 0x00U;
            uint8_t p1 = ok1 ? r1[x] : 0x00U;
            EPD_WriteData((uint8_t)(~(p0 & p1)));
        }
    }
}
#endif
#if defined(EPD_CTRL_UC8179) && !EPD_UC8179_LEGACY_1B_CDI
static void stream_g5_selective_uc8179_p2(const oepl_g5_header_t *hdr) {
    uint32_t p0_base = (uint32_t)sizeof(oepl_g5_header_t);
    uint32_t p1_base = p0_base + hdr->p0_comp_size;
    g5_flash_ctx_t fctx = { s_active_data_addr };
    g5_dec_pair_t *pair = (g5_dec_pair_t *)shared_scratch_ram;

    // Pass 2 runs in KWR mode (0x00=0x2F, 0x50=0xA0,0x07, BDZ=1 Hi-Z, DDX=00):
    //   DTM1 (0x10): 0=HOLD/W, 1=B/R  -> p1
    //   DTM2 (0x13): 0=Non-R,  1=Red  -> p0 & p1
    // Wire (p0,p1): (0,0) HOLD->(0,0) LUTW(0V), (1,0) W->(0,0) LUTW(0V),
    //               (0,1) B->(0,1) LUTK(0V+snap), (1,1) R->(1,1) LUTR(+VDHR)
    epd_hw_start_dtm1();
    bool init1 = oepl_g5_dec_init(&pair->dec1, EPD_G5_WIDTH, EPD_G5_HEIGHT, p1_base, hdr->p1_comp_size, flash_g5_read, &fctx);
    for (uint16_t y = 0; y < EPD_G5_HEIGHT; y++) {
        wd_clear();
        const uint8_t *r1 = NULL;
        bool ok1 = init1 && oepl_g5_dec_next_row(&pair->dec1, &r1);
        for (uint16_t x = 0; x < EPD_LINE_BYTES; x++) {
            EPD_WriteData(ok1 ? r1[x] : 0x00U);
        }
    }

    epd_hw_start_dtm2();
    bool init0 = oepl_g5_dec_init(&pair->dec0, EPD_G5_WIDTH, EPD_G5_HEIGHT, p0_base, hdr->p0_comp_size, flash_g5_read, &fctx);
    init1 = oepl_g5_dec_init(&pair->dec1, EPD_G5_WIDTH, EPD_G5_HEIGHT, p1_base, hdr->p1_comp_size, flash_g5_read, &fctx);
    for (uint16_t y = 0; y < EPD_G5_HEIGHT; y++) {
        wd_clear();
        const uint8_t *r0 = NULL;
        const uint8_t *r1 = NULL;
        bool ok0 = init0 && oepl_g5_dec_next_row(&pair->dec0, &r0);
        bool ok1 = init1 && oepl_g5_dec_next_row(&pair->dec1, &r1);
        for (uint16_t x = 0; x < EPD_LINE_BYTES; x++) {
            uint8_t p0 = ok0 ? r0[x] : 0x00U;
            uint8_t p1 = ok1 ? r1[x] : 0x00U;
            EPD_WriteData((uint8_t)(p0 & p1));
        }
    }
}
#endif
#endif

static void stream_bw_white_plane(void) {
    for (uint32_t i = 0; i < EPD_PLANE_SIZE; i++) {
        if ((i & 0xFFU) == 0U) wd_clear();
        EPD_WriteData(0xFFU);
    }
}

static void stream_bw_image(uint32_t data_addr, uint32_t data_size, uint8_t data_type) {
    if (data_type == DATATYPE_IMG_G5) {
        oepl_g5_header_t hdr;
        stage_read(data_addr, sizeof(hdr), (uint8_t *)&hdr);
        if (!oepl_g5_header_valid(&hdr, data_size, EPD_G5_WIDTH, EPD_G5_HEIGHT)) {
            stream_bw_white_plane();
            return;
        }
        g5_flash_ctx_t fctx = { data_addr };
        uint32_t p0_base = (uint32_t)sizeof(oepl_g5_header_t);
#if EPD_REVERSE_BYTE_ORDER
        oepl_g5_dec_t *dec = (oepl_g5_dec_t *)(shared_scratch_ram + 8192U);
        if (!oepl_g5_dec_init(dec, EPD_G5_WIDTH, EPD_G5_HEIGHT, p0_base, hdr.p0_comp_size, flash_g5_read, &fctx)) {
            stream_bw_white_plane();
            return;
        }
        for (uint16_t y = 0; y < EPD_G5_HEIGHT; y++) {
            wd_clear();
            const uint8_t *r0 = NULL;
            if (!oepl_g5_dec_next_row(dec, &r0)) {
                stream_bw_white_plane();
                return;
            }
            memcpy(&shared_scratch_ram[(uint32_t)y * EPD_LINE_BYTES], r0, EPD_LINE_BYTES);
        }
        for (uint32_t out_idx = 0; out_idx < EPD_PLANE_SIZE; out_idx++) {
            if ((out_idx & 0xFFU) == 0U) wd_clear();
            uint32_t src_idx = (EPD_PLANE_SIZE - 1UL) - out_idx;
            EPD_WriteData(epd_map_oepl_bw_byte(BOARD, out_idx, shared_scratch_ram[src_idx]));
        }
#else
        g5_dec_pair_t *pair = (g5_dec_pair_t *)shared_scratch_ram;
        if (!oepl_g5_dec_init(&pair->dec0, EPD_G5_WIDTH, EPD_G5_HEIGHT, p0_base, hdr.p0_comp_size, flash_g5_read, &fctx)) {
            stream_bw_white_plane();
            return;
        }
        uint32_t out_idx = 0;
        for (uint16_t y = 0; y < EPD_G5_HEIGHT; y++) {
            wd_clear();
            const uint8_t *r0 = NULL;
            bool ok0 = oepl_g5_dec_next_row(&pair->dec0, &r0);
            for (uint16_t x = 0; x < EPD_LINE_BYTES; x++) {
                uint8_t p0 = ok0 ? r0[x] : 0x00U;
                EPD_WriteData(epd_map_oepl_bw_byte(BOARD, out_idx++, p0));
            }
        }
#endif
        return;
    }

    uint8_t buf_p0[256];
#if EPD_REVERSE_BYTE_ORDER
    uint32_t out_idx = 0;
    while (out_idx < EPD_PLANE_SIZE) {
        wd_clear();
        uint16_t chunk = (EPD_PLANE_SIZE - out_idx > 256U) ? 256U : (uint16_t)(EPD_PLANE_SIZE - out_idx);
        uint32_t src_end = EPD_PLANE_SIZE - out_idx;
        uint32_t src_start = src_end - chunk;
        stage_read(data_addr + src_start, chunk, buf_p0);
        for (uint16_t j = 0; j < chunk; j++) {
            uint16_t rev_j = (uint16_t)(chunk - 1U - j);
            EPD_WriteData(epd_map_oepl_bw_byte(BOARD, out_idx + j, buf_p0[rev_j]));
        }
        out_idx += chunk;
    }
#else
    for (uint32_t out_idx = 0; out_idx < EPD_PLANE_SIZE; out_idx += 256U) {
        wd_clear();
        uint16_t chunk = (EPD_PLANE_SIZE - out_idx > 256U) ? 256U : (uint16_t)(EPD_PLANE_SIZE - out_idx);
        stage_read(data_addr + out_idx, chunk, buf_p0);
        for (uint16_t j = 0; j < chunk; j++) {
            EPD_WriteData(epd_map_oepl_bw_byte(BOARD, out_idx + j, buf_p0[j]));
        }
    }
#endif
}

static void set_refresh_wait_bounds(epd_refresh_mode_t mode) {
    if (mode == EPD_REFRESH_FULL_BWR) {
        s_refresh_min_ticks = 10UL * 32000UL;
        s_refresh_timeout_ticks = (uint32_t)EPD_REFRESH_TIMEOUT_S * 32000UL;
    } else if (mode == EPD_REFRESH_FAST_BWR || mode == EPD_REFRESH_SELECTIVE_BWR) {
        s_refresh_min_ticks = 6400UL; // 200 ms minimum before checking BUSY release
        s_refresh_timeout_ticks = (uint32_t)EPD_REFRESH_TIMEOUT_S * 32000UL;
    } else if (mode == EPD_REFRESH_SELECTIVE_BW || mode == EPD_REFRESH_SELECTIVE_BW_FAST) {
        s_refresh_min_ticks = 6400UL; // 200 ms minimum before checking BUSY release
        s_refresh_timeout_ticks = 15UL * 32000UL;
    } else {
        s_refresh_min_ticks = 6400UL; // 200 ms minimum before checking BUSY release
#if DEBUG_SWS_ENABLED
        s_refresh_timeout_ticks = 25UL * 32000UL;
#else
        s_refresh_timeout_ticks = 10UL * 32000UL;
#endif
    }
}

static bool predecode_g5_if_needed(const oepl_g5_header_t *hdr, bool has_color_plane, epd_refresh_mode_t mode) {
#if EPD_REVERSE_BYTE_ORDER
    if (mode != EPD_REFRESH_FULL_BWR && mode != EPD_REFRESH_FAST_BWR) return true;
    g5_flash_ctx_t fctx = { s_active_data_addr };
    oepl_g5_dec_t *dec = (oepl_g5_dec_t *)(shared_scratch_ram + 8192U);
    uint32_t p0_base = (uint32_t)sizeof(oepl_g5_header_t);
    if (!oepl_g5_dec_init(dec, EPD_G5_WIDTH, EPD_G5_HEIGHT, p0_base, hdr->p0_comp_size, flash_g5_read, &fctx)) {
        return false;
    }
    for (uint16_t y = 0; y < EPD_G5_HEIGHT; y++) {
        const uint8_t *r0 = NULL;
        if (!oepl_g5_dec_next_row(dec, &r0)) {
            return false;
        }
        memcpy(&shared_scratch_ram[(uint32_t)y * EPD_LINE_BYTES], r0, EPD_LINE_BYTES);
    }
    if (has_color_plane) {
        uint32_t p1_base = p0_base + hdr->p0_comp_size;
        if (!oepl_g5_dec_init(dec, EPD_G5_WIDTH, EPD_G5_HEIGHT, p1_base, hdr->p1_comp_size, flash_g5_read, &fctx)) {
            return false;
        }
        for (uint16_t y = 0; y < EPD_G5_HEIGHT; y++) {
            const uint8_t *r1 = NULL;
            if (!oepl_g5_dec_next_row(dec, &r1)) {
                return false;
            }
            memcpy(&shared_scratch_ram[EPD_PLANE_SIZE + (uint32_t)y * EPD_LINE_BYTES], r1, EPD_LINE_BYTES);
        }
    }
#else
    (void)hdr;
    (void)has_color_plane;
    (void)mode;
#endif
    return true;
}

static bool display_active_staged_image(bool commit_rec) {
    if (epd_is_busy()) {
        epd_wait_finish();
    }

    bool is_selective_g5 = (s_pending_type == DATATYPE_IMG_SELECTIVE_G5);
    bool is_g5 = (s_pending_type == DATATYPE_IMG_G5) || is_selective_g5;
    oepl_g5_header_t g5_hdr;
    bool has_color_plane = false;
    if (is_selective_g5) {
#if !EPD_SUPPORTS_SELECTIVE_G5
        ext_flash_sleep();
        return false;
#else
        stage_read(s_active_data_addr, sizeof(g5_hdr), (uint8_t *)&g5_hdr);
        if (!oepl_g5_header_valid(&g5_hdr, s_pending_size, EPD_G5_WIDTH, EPD_G5_HEIGHT) ||
            (g5_hdr.flags & OEPL_G5_FLAG_2BPP) == 0U) {
            ext_flash_sleep();
            return false;
        }
        epd_refresh_mode_t sel_mode = epd_select_selective_mode(g5_hdr.flags);
        set_refresh_wait_bounds(sel_mode);
        epd_update_state = 1;
        s_refresh_start_32k = pm_get_32k_tick();
#if DEBUG
        led_on(LED_RED);
#endif
        DEBUG_LOG("EPD", "sel_g5 mode=%u flags=0x%02X temp=%u",
                  (unsigned)sel_mode, (unsigned)g5_hdr.flags, (unsigned)epd_temperature);

        EPD_init_pins();
        EPD_POWER_ON();
        epd_delay_ms(5);

        epd_hw_init_panel(sel_mode, &epd_temperature);
        stream_g5_selective_staged(&g5_hdr);
        epd_hw_trigger_refresh(sel_mode, &epd_temperature);
#if defined(EPD_CTRL_UC8151)
        if (sel_mode == EPD_REFRESH_SELECTIVE_BWR) {
            // UC8151D rev=0008FE gates VS=11b (+VDHR) in KW mode; wait synchronously
            // for Pass 1 (~2.29 s) and run Pass 2 in KWR mode (0x50=0xD7, ~6.81 s) for Red.
            uint32_t t_p1 = pm_get_32k_tick();
            while (EPD_IS_BUSY() && (pm_get_32k_tick() - t_p1) < (10UL * 32000UL)) {
                wd_clear();
                epd_delay_ms(50);
            }
            epd_uc8151_init_sel_bwr_pass2();
            stream_g5_selective_uc8151_p2();
            epd_hw_trigger_refresh(EPD_REFRESH_FAST_BWR, &epd_temperature);
        }
#elif defined(EPD_CTRL_UC8176)
        if (sel_mode == EPD_REFRESH_SELECTIVE_BWR) {
            // UC8176 rev=000700 gates VS=11b (+VDHR) in KW mode; wait synchronously
            // for Pass 1 (~3.06 s) and run Pass 2 in KWR mode (~12.05 s) for Red.
            uint32_t t_p1 = pm_get_32k_tick();
            while (EPD_IS_BUSY() && (pm_get_32k_tick() - t_p1) < (10UL * 32000UL)) {
                wd_clear();
                epd_delay_ms(50);
            }
            epd_uc8176_init_sel_bwr_pass2();
            stream_g5_selective_uc8176_p2(&g5_hdr);
            epd_hw_trigger_refresh(EPD_REFRESH_FAST_BWR, &epd_temperature);
        }
#elif defined(EPD_CTRL_UC8179) && !EPD_UC8179_LEGACY_1B_CDI
        if (sel_mode == EPD_REFRESH_SELECTIVE_BWR) {
            // UC8179 (GDEY075Z08) gates VS=11b (+VDHR) in KW mode; wait synchronously
            // for Pass 1 (~5.7 s) and run Pass 2 in KWR mode (0x50=0xA0,0x07, ~7.5 s) for Red.
            uint32_t t_p1 = pm_get_32k_tick();
            while (EPD_IS_BUSY() && (pm_get_32k_tick() - t_p1) < (10UL * 32000UL)) {
                wd_clear();
                epd_delay_ms(50);
            }
            epd_uc8179_init_sel_bwr_pass2();
            stream_g5_selective_uc8179_p2(&g5_hdr);
            epd_hw_trigger_refresh(EPD_REFRESH_FAST_BWR, &epd_temperature);
        }
#endif
        ext_flash_sleep();

        epd_update_state = 1;
        s_refresh_start_32k = pm_get_32k_tick();
        g_settings.current_ver = s_pending_ver;
        g_settings.refresh_count++;
        g_settings.fast_refresh_streak++;
        settings_save();
        s_prev_bw_valid = false;
        return true;
#endif
    }
    if (is_g5) {
        stage_read(s_active_data_addr, sizeof(g5_hdr), (uint8_t *)&g5_hdr);
        if (!oepl_g5_header_valid(&g5_hdr, s_pending_size, EPD_G5_WIDTH, EPD_G5_HEIGHT)) {
            ext_flash_sleep();
            return false;
        }
        has_color_plane = (g5_hdr.flags & OEPL_G5_FLAG_2BPP) != 0U;
    } else {
        has_color_plane = (s_pending_type == DATATYPE_IMG_RAW_2BPP) &&
                          (s_pending_size >= (EPD_PLANE_SIZE * 2UL));
    }

    uint32_t prev_addr = 0UL;
    bool has_prev_bw = false;
    if (s_prev_bw_valid && !has_color_plane &&
        epd_cache_find(&s_cache, s_prev_ver, s_prev_size, s_prev_type, &prev_addr)) {
        if (s_prev_type == DATATYPE_IMG_G5) {
            oepl_g5_header_t prev_hdr;
            stage_read(prev_addr, sizeof(prev_hdr), (uint8_t *)&prev_hdr);
            has_prev_bw = oepl_g5_header_valid(&prev_hdr, s_prev_size, EPD_G5_WIDTH, EPD_G5_HEIGHT);
        } else {
            has_prev_bw = (s_prev_size >= EPD_PLANE_SIZE);
        }
    }

    epd_refresh_mode_t mode = epd_select_refresh_mode(BOARD, s_pending_lut, has_color_plane,
                                                      has_prev_bw, g_settings.fast_refresh_streak);

    if (is_g5 && !predecode_g5_if_needed(&g5_hdr, has_color_plane, mode)) {
        ext_flash_sleep();
        return false;
    }

    if (commit_rec) {
        if (!epd_cache_stage_commit(&s_cache)) {
            ext_flash_sleep();
            return false;
        }
    }

    set_refresh_wait_bounds(mode);
    epd_update_state = 1;
    s_refresh_start_32k = pm_get_32k_tick();
#if DEBUG
    led_on(LED_RED);
#endif

    DEBUG_LOG("EPD", "start lut=%u mode=%u type=0x%02X color=%u prev=%u streak=%u temp=%u",
              s_pending_lut, (unsigned)mode, s_pending_type,
              has_color_plane ? 1U : 0U, has_prev_bw ? 1U : 0U,
              (unsigned)g_settings.fast_refresh_streak, (unsigned)epd_temperature);

#if DEBUG_SWS_ENABLED
    uint32_t t_init0 = pm_get_32k_tick();
#endif
    EPD_init_pins();
    EPD_POWER_ON();
    epd_delay_ms(5);

    epd_hw_init_panel(mode, &epd_temperature);
    if (mode == EPD_REFRESH_FULL_BWR || mode == EPD_REFRESH_FAST_BWR) {
        if (is_g5) {
            stream_g5_staged(&g5_hdr);
        } else {
            epd_hw_start_dtm1();
            stream_staged_plane(0, has_color_plane);
            epd_hw_start_dtm2();
            stream_staged_plane(1, has_color_plane);
        }
    } else {
        epd_hw_start_bw_old();
        if (mode == EPD_REFRESH_PARTIAL_BW) {
            stream_bw_image(prev_addr, s_prev_size, s_prev_type);
        } else {
            stream_bw_white_plane();
        }
        epd_hw_start_bw_new();
        stream_bw_image(s_active_data_addr, s_pending_size, s_pending_type);
    }
    epd_hw_trigger_refresh(mode, &epd_temperature);
    ext_flash_sleep();

    DEBUG_LOG("EPD", "trig busy=%u init_ms=%lu",
              EPD_IS_BUSY() ? 1U : 0U,
              (unsigned long)(((pm_get_32k_tick() - t_init0) * 25UL) / 800UL));

    epd_update_state = 1;
    s_refresh_start_32k = pm_get_32k_tick();
    g_settings.current_ver = s_pending_ver;
    g_settings.refresh_count++;
    if (mode == EPD_REFRESH_FULL_BWR) {
        g_settings.fast_refresh_streak = 0U;
    } else {
        g_settings.fast_refresh_streak++;
    }
    settings_save();

    s_prev_bw_valid = !has_color_plane;
    s_prev_ver = s_pending_ver;
    s_prev_size = s_pending_size;
    s_prev_type = s_pending_type;
    return true;
}

bool epd_stage_commit_and_display(void) {
    return display_active_staged_image(true);
}

void epd_display_splash(const epd_splash_info_t *info) {
    if (epd_is_busy()) {
        epd_wait_finish();
    }

    set_refresh_wait_bounds(EPD_REFRESH_FULL_BWR);
    epd_update_state = 1;
    s_refresh_start_32k = pm_get_32k_tick();
#if DEBUG
    led_on(LED_RED);
#endif

    DEBUG_LOG("EPD", "splash start temp=%u", (unsigned)epd_temperature);

    EPD_init_pins();
    EPD_POWER_ON();
    epd_delay_ms(5);

    epd_hw_init_panel(EPD_REFRESH_FULL_BWR, &epd_temperature);

    epd_splash_info_t local;
    if (info) {
        memcpy(&local, info, sizeof(local));
    } else {
        memset(&local, 0, sizeof(local));
    }
    local.temp_c = epd_temperature;
    epd_splash_prepare(&local);

    epd_hw_start_dtm1();
    for (uint32_t i = 0; i < EPD_PLANE_SIZE; i++) {
        if ((i & 0xFFU) == 0U) wd_clear();
        uint8_t bw = epd_hw_splash_dtm1_byte(i, epd_splash_get_pixel_byte(i));
        EPD_WriteData(bw);
    }

    epd_hw_start_dtm2();
    for (uint32_t i = 0; i < EPD_PLANE_SIZE; i++) {
        if ((i & 0xFFU) == 0U) wd_clear();
        EPD_WriteData(EPD_SPLASH_DTM2_CLEAR_BYTE);
    }

    epd_hw_trigger_refresh(EPD_REFRESH_FULL_BWR, &epd_temperature);

    epd_update_state = 1;
    s_refresh_start_32k = pm_get_32k_tick();
    s_prev_bw_valid = false;
    g_settings.fast_refresh_streak = 0U;
    g_settings.refresh_count++;
    settings_save();
}

#if DEBUG_PROTO && (defined(EPD_CTRL_UC8151) || defined(EPD_CTRL_SSD1680) || defined(EPD_CTRL_SSD1683) || defined(EPD_CTRL_UC8179) || defined(EPD_CTRL_UC8176))
// Color encoding: 0=White, 1=Black, 2=Red
static uint8_t dbg_pat_pixel(uint8_t pat, uint16_t x, uint16_t y) {
    switch (pat) {
        case 0:
            return 0U;

        case 1: {
            // 9-Transition Stress Pattern A
            if (y <= 43U) {
                if (x >= 20U && x < 140U && y >= 10U && y <= 33U) return 0U; // White block on Black
                if (x >= 160U && x < 280U && y >= 10U && y <= 33U) return 2U; // Red block on Black
                if (x >= 300U && x < 380U && y >= 10U && y <= 33U) {
                    return (((x - 300U) >> 3) & 1U) ? 2U : 0U;
                }
                return 1U;
            }
            if (y >= 48U && y <= 143U) {
                uint8_t bg;
                uint16_t lx;
                if (x < 134U) { bg = 0U; lx = x; }
                else if (x < 267U) { bg = 1U; lx = (uint16_t)(x - 134U); }
                else { bg = 2U; lx = (uint16_t)(x - 267U); }
                if (y >= 72U && y <= 83U && lx >= 20U && lx < 110U) {
                    return (bg == 0U) ? 1U : 0U;
                }
                if (y >= 96U && y <= 107U && lx >= 20U && lx < 110U) {
                    return (bg == 2U) ? 1U : 2U;
                }
                return bg;
            }
            if (y >= 148U && y <= 243U && x >= 20U && x < 380U) {
                // 3x3 matrix filled BY ROW: Row 0=W, Row 1=B, Row 2=R
                uint16_t ry = (uint16_t)(y - 148U);
                if (ry < 32U) return 0U;
                if (ry < 64U) return 1U;
                return 2U;
            }
            if (y >= 248U) {
                if (x < 100U) return ((x >> 1) & 1U) ? 1U : 0U;       // 2px BW vertical
                if (x < 200U) return ((x >> 2) & 1U) ? 1U : 0U;       // 4px BW vertical
                if (x < 300U) return ((x >> 1) & 1U) ? 2U : 0U;       // 2px RW vertical
                return ((y >> 2) & 1U) ? 2U : 0U;                     // 4px RW horizontal
            }
            return 0U;
        }

        case 2: {
            // 9-Transition Stress Pattern B (orthogonal counterpart to A)
            if (y <= 43U) {
                if (x >= 20U && x < 140U && y >= 10U && y <= 33U) return 1U; // Black block on White
                if (x >= 160U && x < 280U && y >= 10U && y <= 33U) return 2U; // Red block on White
                if (x >= 300U && x < 380U && y >= 10U && y <= 33U) {
                    return (((x - 300U) >> 3) & 1U) ? 1U : 2U;
                }
                return 0U;
            }
            if (y >= 48U && y <= 143U) {
                uint8_t bg;
                uint16_t lx;
                if (x < 134U) { bg = 2U; lx = x; }      // Red (was White)
                else if (x < 267U) { bg = 0U; lx = (uint16_t)(x - 134U); } // White (was Black)
                else { bg = 1U; lx = (uint16_t)(x - 267U); }               // Black (was Red)
                if (y >= 72U && y <= 83U && lx >= 20U && lx < 110U) {
                    return (bg == 1U) ? 0U : 1U;
                }
                if (y >= 96U && y <= 107U && lx >= 20U && lx < 110U) {
                    return (bg == 0U) ? 2U : 0U;
                }
                return bg;
            }
            if (y >= 148U && y <= 243U && x >= 20U && x < 380U) {
                // 3x3 matrix filled BY COLUMN: Col 0=W, Col 1=B, Col 2=R
                uint16_t rx = (uint16_t)(x - 20U);
                if (rx < 120U) return 0U;
                if (rx < 240U) return 1U;
                return 2U;
            }
            if (y >= 248U) {
                if (x < 100U) return (((x >> 1) + 1U) & 1U) ? 1U : 0U;
                if (x < 200U) return (((x >> 2) + 1U) & 1U) ? 2U : 0U;
                if (x < 300U) return (((x >> 1) + 1U) & 1U) ? 2U : 0U;
                return (((y >> 2) + 1U) & 1U) ? 1U : 0U;
            }
            return 0U;
        }

        case 3: {
            // Simulated Real Dashboard A (mostly-white weather-like layout)
            if (y < 36U) {
                if (x >= 16U && x < 180U && y >= 10U && y < 26U) return 0U;
                if (x >= 300U && x < 384U && y >= 10U && y < 26U) return 0U;
                return 1U;
            }
            // Big black temp digit blocks (left)
            if (y >= 62U && y < 142U) {
                if (x >= 30U && x < 54U) return 1U;
                if (x >= 68U && x < 112U && (y < 82U || (y >= 94U && y < 112U) || y >= 122U)) return 1U;
                if (x >= 132U && x < 156U) return 1U;
            }
            // Red badge pill (middle-top)
            if (y >= 56U && y < 88U && x >= 190U && x < 292U) {
                if (y >= 66U && y < 78U && x >= 210U && x < 272U) return 0U;
                return 2U;
            }
            // Right forecast thin grid + small black/red icons
            if (x == 304U && y >= 42U && y < 156U) return 1U;
            if ((y == 74U || y == 104U || y == 134U) && x >= 312U && x < 390U) return 1U;
            if (x >= 320U && x < 372U) {
                if (y >= 52U && y < 66U) return 1U;
                if (y >= 82U && y < 96U) return 2U;
                if (y >= 112U && y < 126U) return 1U;
            }
            // Thin horizontal grid lines (bottom chart)
            if (y == 168U || y == 204U || y == 240U || y == 276U) return 1U;
            if (x == 16U || x == 384U) {
                if (y >= 168U && y <= 276U) return 1U;
            }
            // Red chart curve A
            if (x >= 20U && x < 380U && y >= 168U && y < 276U) {
                uint16_t tx = (uint16_t)(x - 20U);
                int16_t cy;
                if (tx < 120U) cy = (int16_t)(250 - (int16_t)(tx / 3U));
                else if (tx < 240U) cy = (int16_t)(210 - (int16_t)((tx - 120U) / 4U));
                else cy = (int16_t)(180 + (int16_t)((tx - 240U) / 3U));
                if ((int16_t)y >= cy - 2 && (int16_t)y <= cy + 2) return 2U;
            }
            // Bottom black baseline bars
            if (y >= 262U && y < 276U && x >= 40U && x < 180U && (((x - 40U) % 24U) < 10U)) return 1U;
            return 0U;
        }

        case 4: {
            // Simulated Real Dashboard B (shifted elements on white background)
            if (y < 36U) {
                if (x >= 24U && x < 210U && y >= 10U && y < 26U) return 0U;
                if (x >= 280U && x < 376U && y >= 10U && y < 26U) return 0U;
                return 1U;
            }
            // Shifted big black digits
            if (y >= 62U && y < 142U) {
                if (x >= 50U && x < 98U && (y < 82U || y >= 122U || x < 68U || x >= 80U)) return 1U;
                if (x >= 116U && x < 164U && (y < 82U || (y >= 94U && y < 112U) || x >= 146U)) return 1U;
            }
            // Moved Red badge pill (lower-mid)
            if (y >= 102U && y < 134U && x >= 194U && x < 296U) {
                if (y >= 112U && y < 124U && x >= 216U && x < 274U) return 0U;
                return 2U;
            }
            // Right forecast thin grid + swapped icons
            if (x == 304U && y >= 42U && y < 156U) return 1U;
            if ((y == 74U || y == 104U || y == 134U) && x >= 312U && x < 390U) return 1U;
            if (x >= 324U && x < 380U) {
                if (y >= 52U && y < 66U) return 2U;
                if (y >= 82U && y < 96U) return 1U;
                if (y >= 112U && y < 126U) return 2U;
            }
            // Thin horizontal grid lines
            if (y == 168U || y == 204U || y == 240U || y == 276U) return 1U;
            if (x == 16U || x == 384U) {
                if (y >= 168U && y <= 276U) return 1U;
            }
            // Red chart curve B (inverted slope vs A)
            if (x >= 20U && x < 380U && y >= 168U && y < 276U) {
                uint16_t tx = (uint16_t)(x - 20U);
                int16_t cy;
                if (tx < 140U) cy = (int16_t)(190 + (int16_t)(tx / 3U));
                else if (tx < 260U) cy = (int16_t)(236 - (int16_t)((tx - 140U) / 3U));
                else cy = (int16_t)(196 + (int16_t)((tx - 260U) / 4U));
                if ((int16_t)y >= cy - 2 && (int16_t)y <= cy + 2) return 2U;
            }
            // Bottom black baseline bars (shifted right)
            if (y >= 254U && y < 276U && x >= 210U && x < 360U && (((x - 210U) % 24U) < 12U)) return 1U;
            return 0U;
        }

        case 5: {
            // Partial BW stress: Light-Left (White BG + Black bars/text-like strokes) / Static-Right
            if (x < 200U) {
                if (y >= 16U && y < 44U && x >= 16U && x < 184U) return 1U; // Bold title bar
                // 3 rows of 6px-thick horizontal strokes + vertical bars simulating text
                if (y >= 72U && y < 84U && x >= 24U && x < 176U && (((x - 24U) % 24U) < 16U)) return 1U;
                if (y >= 110U && y < 120U && x >= 24U && x < 168U && (((x - 24U) % 16U) < 10U)) return 1U;
                if (y >= 146U && y < 152U && x >= 24U && x < 180U && (((x - 24U) % 12U) < 7U)) return 1U;
                // Solid black block + 2px/4px fine lines
                if (y >= 180U && y < 224U && x >= 24U && x < 108U) return 1U;
                if (y >= 184U && y < 220U && x >= 122U && x < 184U && (((x - 122U) & 7U) < 3U)) return 1U;
                if (y >= 252U && y < 268U && x >= 24U && x < 164U) return 1U;
                return 0U;
            }
            // Static right half (identical in pat=5 and pat=6)
            if (y >= 16U && y < 44U && x >= 216U && x < 384U) return 1U;
            if (y >= 76U && y < 116U && x >= 224U && x < 324U) return 1U;
            if (y >= 140U && y < 152U && x >= 224U && x < 376U) return 1U;
            if (y >= 180U && y < 228U && x >= 224U && x < 376U && (((x - 224U) % 32U) < 16U)) return 1U;
            if (y >= 252U && y < 268U && x >= 224U && x < 364U) return 1U;
            return 0U;
        }

        case 6: {
            // Partial BW stress: Dark-Left (Solid Black BG + White bars/strokes) / Static-Right
            if (x < 200U) {
                if (y >= 16U && y < 44U && x >= 16U && x < 184U) return 0U; // White title block on Black
                // Shifted White text-like bars inside solid Black BG (old Black strokes become B->B!)
                if (y >= 88U && y < 98U && x >= 24U && x < 176U && (((x - 24U) % 24U) < 16U)) return 0U;
                if (y >= 128U && y < 136U && x >= 24U && x < 168U && (((x - 24U) % 16U) < 10U)) return 0U;
                if (y >= 160U && y < 166U && x >= 24U && x < 180U && (((x - 24U) % 12U) < 7U)) return 0U;
                if (y >= 228U && y < 244U && x >= 24U && x < 164U) return 0U;
                return 1U;
            }
            // Static right half (100% identical to pat=5)
            if (y >= 16U && y < 44U && x >= 216U && x < 384U) return 1U;
            if (y >= 76U && y < 116U && x >= 224U && x < 324U) return 1U;
            if (y >= 140U && y < 152U && x >= 224U && x < 376U) return 1U;
            if (y >= 180U && y < 228U && x >= 224U && x < 376U && (((x - 224U) % 32U) < 16U)) return 1U;
            if (y >= 252U && y < 268U && x >= 224U && x < 364U) return 1U;
            return 0U;
        }

        case 7: {
            // Partial BW stress: Full-screen Dark Mode (worst-case global polarity flip)
            if (y >= 16U && y < 44U && x >= 24U && x < 376U) return 0U;
            if (y >= 88U && y < 98U && x >= 24U && x < 376U && (((x - 24U) % 24U) < 16U)) return 0U;
            if (y >= 128U && y < 136U && x >= 24U && x < 376U && (((x - 24U) % 16U) < 10U)) return 0U;
            if (y >= 160U && y < 166U && x >= 24U && x < 376U && (((x - 24U) % 12U) < 7U)) return 0U;
            if (y >= 228U && y < 244U && x >= 24U && x < 364U) return 0U;
            return 1U;
        }

        default:
            return 0U;
    }
}

#if defined(EPD_CTRL_UC8151)
static void uc8151_dbg_read_reg(uint8_t cmd, uint8_t *out, uint8_t len) {
    gpio_write(GPIO_EPD_CS, 0);
    EPD_ENABLE_WRITE_CMD();
    EPD_SPI_Write(cmd);
    gpio_write(GPIO_EPD_CLK, 0);
    gpio_set_output_en(GPIO_EPD_MOSI, 0);
    gpio_set_input_en(GPIO_EPD_MOSI, 1);
    EPD_ENABLE_WRITE_DATA();
    sleep_us(1);
    for (uint8_t i = 0; i < len; i++) {
        uint8_t v = 0U;
        for (uint8_t bit = 0; bit < 8U; bit++) {
            gpio_write(GPIO_EPD_CLK, 0);
            sleep_us(1);
            gpio_write(GPIO_EPD_CLK, 1);
            sleep_us(1);
            v = (uint8_t)((v << 1) | (gpio_read(GPIO_EPD_MOSI) ? 1U : 0U));
        }
        gpio_write(GPIO_EPD_CLK, 0);
        out[i] = v;
    }
    gpio_set_output_en(GPIO_EPD_MOSI, 1);
    gpio_set_input_en(GPIO_EPD_MOSI, 0);
    gpio_write(GPIO_EPD_CS, 1);
}

static uint8_t uc8151_dbg_read_tsc_temp_c(void) {
    EPD_WriteCmd(0x40);
    EPD_CheckStatus(100);
    uint8_t buf[2] = {0, 0};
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

static uint8_t uc8151_dbg_pat_pixel(uint8_t pat, uint16_t col, uint16_t y) {
    // UC8151 2.13" RAM: col=0..249 (long axis, col=249..0 L->R when upright), y=0..121 (short axis, T->B)
    if (y >= 122U) return 0U;
    if ((pat == 1U || pat == 2U) && y >= 100U) {
        if (pat == 1U) {
            if (col < 62U)  return ((col >> 1) & 1U) ? 1U : 0U;
            if (col < 124U) return ((col >> 2) & 1U) ? 1U : 0U;
            if (col < 186U) return ((col >> 1) & 1U) ? 2U : 0U;
            return ((y >> 2) & 1U) ? 2U : 0U;
        } else {
            if (col < 62U)  return (((col >> 1) + 1U) & 1U) ? 1U : 0U;
            if (col < 124U) return (((col >> 2) + 1U) & 1U) ? 2U : 0U;
            if (col < 186U) return (((col >> 1) + 1U) & 1U) ? 2U : 0U;
            return (((y >> 2) + 1U) & 1U) ? 1U : 0U;
        }
    }
    uint16_t sx = (uint16_t)(((uint32_t)col * 400U) / 250U);
    uint16_t sy = (uint16_t)(((uint32_t)y * 300U) / 122U);
    return dbg_pat_pixel(pat, sx, sy);
}

static void uc8151_dbg_stream_kwr(uint8_t pat, uint8_t plane, bool inv_dtm2) {
    if (plane == 0U) {
        epd_hw_start_dtm1(); // 0x10
    } else {
        epd_hw_start_dtm2(); // 0x13
    }
    for (uint16_t col = 0; col < EPD_WIDTH; col++) {
        wd_clear();
        for (uint16_t by = 0; by < EPD_LINE_BYTES; by++) {
            uint8_t out_b = 0U;
            uint16_t y0 = (uint16_t)(by * 8U);
            for (uint8_t bit = 0; bit < 8U; bit++) {
                uint16_t y = (uint16_t)(y0 + bit);
                uint8_t c = uc8151_dbg_pat_pixel(pat, col, y);
                uint8_t v;
                if (plane == 0U) {
                    // DTM1 (0x10): 0=Black, 1=White/Red (matching epd_pixel_map.c)
                    v = (c == 1U) ? 0U : 1U;
                } else {
                    // DTM2 (0x13): 1=Red, 0=Non-red (or inverted if inv_dtm2)
                    v = (c == 2U) ? 1U : 0U;
                    if (inv_dtm2) v ^= 1U;
                }
                out_b = (uint8_t)((out_b << 1) | v);
            }
            if (by == 15U) {
                out_b = (plane == 0U) ? (uint8_t)(out_b | 0x3FU)
                                      : (uint8_t)(inv_dtm2 ? (out_b | 0x3FU) : (out_b & 0xC0U));
            }
            EPD_WriteData(out_b);
        }
    }
}

static void uc8151_dbg_stream_kw(uint8_t pat, bool is_old_plane, bool fill_white, bool swap_planes) {
    uint8_t cmd = is_old_plane ? (swap_planes ? 0x13U : 0x10U) : (swap_planes ? 0x10U : 0x13U);
    EPD_WriteCmd(cmd);
    if (fill_white) {
        stream_bw_white_plane();
        return;
    }
    for (uint16_t col = 0; col < EPD_WIDTH; col++) {
        wd_clear();
        for (uint16_t by = 0; by < EPD_LINE_BYTES; by++) {
            uint8_t out_b = 0U;
            uint16_t y0 = (uint16_t)(by * 8U);
            for (uint8_t bit = 0; bit < 8U; bit++) {
                uint8_t c = uc8151_dbg_pat_pixel(pat, col, (uint16_t)(y0 + bit));
                uint8_t v = (c == 1U) ? 0U : 1U;
                out_b = (uint8_t)((out_b << 1) | v);
            }
            if (by == 15U) out_b |= 0x3FU;
            EPD_WriteData(out_b);
        }
    }
}

static void uc8151_dbg_stream_selective(uint8_t pat, bool is_old_plane, bool swap_planes) {
    uint8_t cmd = is_old_plane ? (swap_planes ? 0x13U : 0x10U) : (swap_planes ? 0x10U : 0x13U);
    EPD_WriteCmd(cmd);
    for (uint16_t col = 0; col < EPD_WIDTH; col++) {
        wd_clear();
        for (uint16_t by = 0; by < EPD_LINE_BYTES; by++) {
            uint8_t out_b = 0U;
            uint16_t y0 = (uint16_t)(by * 8U);
            for (uint8_t bit = 0; bit < 8U; bit++) {
                uint16_t y = (uint16_t)(y0 + bit);
                bool in_dirty = (y < 122U) && ((col >= 150U && y < 40U) || (col >= 120U && y >= 56U));
                uint8_t v = 1U; // HOLD outside: (1,1) -> LUTWW (0 V)
                if (in_dirty) {
                    uint8_t c = uc8151_dbg_pat_pixel(pat, col, y);
                    // W=(0,1) LUTBW, B=(1,0) LUTWB, R=(0,0) LUTBB
                    if (is_old_plane) {
                        v = (c == 1U) ? 1U : 0U;
                    } else {
                        v = (c == 0U) ? 1U : 0U;
                    }
                }
                out_b = (uint8_t)((out_b << 1) | v);
            }
            if (by == 15U) out_b |= 0x3FU;
            EPD_WriteData(out_b);
        }
    }
}

bool epd_debug_uc8151_refresh(const uint8_t *cfg, uint16_t len) {
    if (!cfg || len < 320U || epd_is_busy()) {
        return false;
    }

    uint8_t flags         = cfg[0];
    uint8_t pat           = cfg[1];
    uint8_t old_pat       = cfg[2];
    uint8_t pll_val       = cfg[3];
    uint8_t timeout_s     = cfg[4] ? cfg[4] : (uint8_t)EPD_REFRESH_TIMEOUT_S;
    uint8_t psr_val       = cfg[5];
    uint8_t compiled_mode = cfg[6];
    uint8_t lut_len_mode  = cfg[7];
    uint8_t extra_flags   = cfg[19];
    if (timeout_s < 5U) timeout_s = 5U;
    if (timeout_s > 60U) timeout_s = 60U;

    bool kw_mode        = (flags & 0x01U) != 0U;
    bool override_pwr   = (flags & 0x02U) != 0U;
    bool override_vcom  = (flags & 0x04U) != 0U;
    bool override_tcon  = (flags & 0x08U) != 0U;
    bool use_compiled   = (flags & 0x10U) != 0U;
    bool partial_diff   = (flags & 0x20U) != 0U;
    bool selective_mode = (flags & 0x40U) != 0U;
    bool override_cdi   = (flags & 0x80U) != 0U;
    bool override_btst  = (extra_flags & 0x01U) != 0U;
    bool psr_two_bytes  = (extra_flags & 0x02U) != 0U;
    bool swap_kw_planes = (extra_flags & 0x04U) != 0U;
    bool inv_dtm2       = (extra_flags & 0x08U) != 0U;

    epd_refresh_mode_t mode = EPD_REFRESH_FAST_BWR;
    if (use_compiled) {
        if (compiled_mode == 0U) mode = EPD_REFRESH_FULL_BWR;
        else if (compiled_mode == 1U) mode = EPD_REFRESH_FAST_BWR;
        else if (compiled_mode == 2U) mode = EPD_REFRESH_FAST_BW;
        else if (compiled_mode == 3U) mode = EPD_REFRESH_PARTIAL_BW;
        else if (compiled_mode == 4U) mode = EPD_REFRESH_SELECTIVE_BW;
        else if (compiled_mode == 5U) mode = EPD_REFRESH_SELECTIVE_BW_FAST;
        else mode = EPD_REFRESH_SELECTIVE_BWR;
        kw_mode = (mode != EPD_REFRESH_FULL_BWR && mode != EPD_REFRESH_FAST_BWR);
        if (mode == EPD_REFRESH_PARTIAL_BW) partial_diff = true;
        if (mode == EPD_REFRESH_SELECTIVE_BW ||
            mode == EPD_REFRESH_SELECTIVE_BW_FAST ||
            mode == EPD_REFRESH_SELECTIVE_BWR) {
            selective_mode = true;
        }
    }

    s_refresh_min_ticks = (use_compiled && mode == EPD_REFRESH_FULL_BWR) ? (10UL * 32000UL) : 6400UL;
    s_refresh_timeout_ticks = (uint32_t)timeout_s * 32000UL;
    epd_update_state = 1;
    s_refresh_start_32k = pm_get_32k_tick();

    EPD_init_pins();
    EPD_POWER_ON();
    epd_delay_ms(5);

    if (use_compiled) {
        epd_hw_init_panel(mode, &epd_temperature);
    } else {
        gpio_write(GPIO_EPD_RESET, 0);
        epd_delay_ms(10);
        gpio_write(GPIO_EPD_RESET, 1);
        epd_delay_ms(20);
        EPD_CheckStatus(200);

        if (override_pwr) {
            EPD_WriteCmd(0x01);
            for (uint8_t i = 0; i < 5U; i++) {
                EPD_WriteData(cfg[8U + i]);
            }
        }

        if (override_btst) {
            EPD_WriteCmd(0x06);
            EPD_WriteData(cfg[16]);
            EPD_WriteData(cfg[17]);
            EPD_WriteData(cfg[18]);
        }

        EPD_WriteCmd(0x04);
        gpio_write(GPIO_EPD_CS, 1);
        epd_delay_ms(10);
        EPD_CheckStatus(500);

        uint8_t raw_temp = uc8151_dbg_read_tsc_temp_c();
        if (raw_temp > 0U && raw_temp <= 80U) {
            epd_temperature = raw_temp;
        }

        EPD_WriteCmd(0x00);
        EPD_WriteData(psr_val ? psr_val : (kw_mode ? 0xBFU : 0xAFU));
        if (psr_two_bytes) {
            EPD_WriteData(0x0DU);
        }

        EPD_WriteCmd(0x30);
        EPD_WriteData(pll_val ? pll_val : 0x3CU);

        EPD_WriteCmd(0x61);
        EPD_WriteData(0x80);
        EPD_WriteData(0x00);
        EPD_WriteData(0xFA);

        if (override_vcom) {
            EPD_WriteCmd(0x82);
            EPD_WriteData(cfg[13]);
        }

        if (override_tcon) {
            EPD_WriteCmd(0x60);
            EPD_WriteData(cfg[14]);
        }

        EPD_WriteCmd(0x50);
        EPD_WriteData(override_cdi ? cfg[15] : (kw_mode ? 0x97U : 0x77U));

        if (lut_len_mode == 1U) {
            EPD_WriteCmdBuf(0x20, &cfg[20], 56);
            EPD_WriteCmdBuf(0x21, &cfg[80], 56);
            EPD_WriteCmdBuf(0x22, &cfg[140], 56);
            EPD_WriteCmdBuf(0x23, &cfg[200], 56);
            EPD_WriteCmdBuf(0x24, &cfg[260], 56);
        } else if (lut_len_mode == 2U) {
            EPD_WriteCmdBuf(0x20, &cfg[20], 42);
            EPD_WriteCmdBuf(0x21, &cfg[80], 42);
            EPD_WriteCmdBuf(0x22, &cfg[140], 42);
            EPD_WriteCmdBuf(0x23, &cfg[200], 42);
            EPD_WriteCmdBuf(0x24, &cfg[260], 42);
        } else if (lut_len_mode == 3U) {
            EPD_WriteCmdBuf(0x20, &cfg[20], 59);
            EPD_WriteCmdBuf(0x21, &cfg[80], 56);
            EPD_WriteCmdBuf(0x22, &cfg[140], 56);
            EPD_WriteCmdBuf(0x23, &cfg[200], 56);
            EPD_WriteCmdBuf(0x24, &cfg[260], 56);
        } else {
            // Default 0: UC8151c / IL0373 (44B on 0x20, 42B on 0x21..0x24)
            EPD_WriteCmdBuf(0x20, &cfg[20], 44);
            EPD_WriteCmdBuf(0x21, &cfg[80], 42);
            EPD_WriteCmdBuf(0x22, &cfg[140], 42);
            EPD_WriteCmdBuf(0x23, &cfg[200], 42);
            EPD_WriteCmdBuf(0x24, &cfg[260], 42);
        }
        gpio_write(GPIO_EPD_CS, 1);
    }

    if (selective_mode) {
        uc8151_dbg_stream_selective(pat, true, swap_kw_planes);
        uc8151_dbg_stream_selective(pat, false, swap_kw_planes);
    } else if (kw_mode) {
        uc8151_dbg_stream_kw(old_pat, true, !partial_diff, swap_kw_planes);
        uc8151_dbg_stream_kw(pat, false, false, swap_kw_planes);
    } else {
        uc8151_dbg_stream_kwr(pat, 0U, inv_dtm2);
        uc8151_dbg_stream_kwr(pat, 1U, inv_dtm2);
    }

    if (use_compiled) {
        epd_hw_trigger_refresh(mode, &epd_temperature);
    } else {
        EPD_WriteCmd(0x12);
        gpio_write(GPIO_EPD_CS, 1);
        uint32_t t0 = (uint32_t)clock_time();
        while (!EPD_IS_BUSY() && !clock_time_exceed(t0, 200000UL)) {
            epd_delay_ms(1);
        }
    }

    epd_update_state = 1;
    s_refresh_start_32k = pm_get_32k_tick();
    s_prev_bw_valid = false;
    return true;
}

uint16_t epd_debug_uc8151_read_info(uint8_t *out, uint16_t max_len) {
    if (!out || max_len < 82U || epd_is_busy()) {
        return 0U;
    }

    EPD_init_pins();
    EPD_POWER_ON();
    epd_delay_ms(5);

    gpio_write(GPIO_EPD_RESET, 0);
    epd_delay_ms(10);
    gpio_write(GPIO_EPD_RESET, 1);
    epd_delay_ms(20);
    EPD_CheckStatus(200);

    uc8151_dbg_read_reg(0x70, &out[0], 3U);
    uc8151_dbg_read_reg(0x71, &out[3], 1U);

    EPD_WriteCmd(0x04);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(500);

    out[4] = uc8151_dbg_read_tsc_temp_c();
    uc8151_dbg_read_reg(0x71, &out[5], 1U);

    if (out[4] > 0U && out[4] <= 80U) {
        epd_temperature = out[4];
    }

    uint8_t dummy_and_otp[73];
    uc8151_dbg_read_reg(0xA2, dummy_and_otp, sizeof(dummy_and_otp));
    memcpy(&out[6], &dummy_and_otp[1], 72U);

    epd_hw_set_sleep();
    EPD_POWER_OFF();
    EPD_isolate_pins();
    return 78U;
}

uint16_t epd_debug_uc8151_read_otp(uint16_t offset, uint8_t *out, uint16_t count) {
    if (!out || count == 0U || count > 256U || (uint32_t)offset + count > 4096UL || epd_is_busy()) {
        return 0U;
    }

    EPD_init_pins();
    EPD_POWER_ON();
    epd_delay_ms(5);

    gpio_write(GPIO_EPD_RESET, 0);
    epd_delay_ms(10);
    gpio_write(GPIO_EPD_RESET, 1);
    epd_delay_ms(20);
    EPD_CheckStatus(200);

    gpio_write(GPIO_EPD_CS, 0);
    EPD_ENABLE_WRITE_CMD();
    EPD_SPI_Write(0xA2);
    gpio_set_output_en(GPIO_EPD_MOSI, 0);
    gpio_set_input_en(GPIO_EPD_MOSI, 1);
    EPD_ENABLE_WRITE_DATA();

    uint32_t skip = (uint32_t)offset + 1UL;
    for (uint32_t i = 0; i < skip + count; i++) {
        if ((i & 0xFFU) == 0U) wd_clear();
        uint8_t v = 0U;
        for (uint8_t bit = 0; bit < 8U; bit++) {
            gpio_write(GPIO_EPD_CLK, 0);
            gpio_write(GPIO_EPD_CLK, 1);
            v = (uint8_t)((v << 1) | (gpio_read(GPIO_EPD_MOSI) ? 1U : 0U));
            gpio_write(GPIO_EPD_CLK, 0);
        }
        if (i >= skip) {
            out[i - skip] = v;
        }
    }
    gpio_set_output_en(GPIO_EPD_MOSI, 1);
    gpio_set_input_en(GPIO_EPD_MOSI, 0);
    gpio_write(GPIO_EPD_CS, 1);

    epd_hw_set_sleep();
    EPD_POWER_OFF();
    EPD_isolate_pins();
    return count;
}

static void uc8151_dbg_cfg_pin(GPIO_PinTypeDef pin, uint8_t spec) {
    GPIO_PullTypeDef pull = (GPIO_PullTypeDef)(spec & 0x03U);
    gpio_set_func(pin, AS_GPIO);
    if (spec & 0x40U) {
        gpio_write(pin, 1);
        gpio_set_output_en(pin, 1);
        gpio_set_input_en(pin, 0);
    } else if (spec & 0x20U) {
        gpio_write(pin, 0);
        gpio_set_output_en(pin, 1);
        gpio_set_input_en(pin, 0);
    } else {
        gpio_write(pin, (pull == PM_PIN_PULLUP_10K || pull == PM_PIN_PULLUP_1M) ? 1 : 0);
        gpio_set_output_en(pin, 0);
        gpio_set_input_en(pin, (spec & 0x10U) ? 1 : 0);
    }
    gpio_setup_up_down_resistor(pin, pull);
}

uint16_t epd_debug_uc8151_sleep_probe(const uint8_t *cfg, uint16_t len, uint8_t *out, uint16_t max_len) {
    if (!cfg || len < 2U || !out || max_len < 4U || epd_is_busy()) {
        return 0U;
    }

    uint8_t flags = cfg[0];
    uint8_t pin_mode = cfg[1];
    uint8_t pc5_spec = (len >= 3U) ? cfg[2] : 0U;
    uint8_t pb7_spec = (len >= 4U) ? cfg[3] : 0U;

    if (flags & 0x0FU) {
        EPD_init_pins();
        EPD_POWER_ON();
        epd_delay_ms(5);
    }

    if (flags & 0x01U) {
        gpio_write(GPIO_EPD_RESET, 0);
        epd_delay_ms(10);
        gpio_write(GPIO_EPD_RESET, 1);
        epd_delay_ms(20);
        EPD_CheckStatus(200);
    }

    if (flags & 0x02U) {
        EPD_WriteCmd(0x04);
        gpio_write(GPIO_EPD_CS, 1);
        epd_delay_ms(10);
        EPD_CheckStatus(500);
    }

    gpio_set_func(GPIO_EPD_BUSY, AS_GPIO);
    gpio_set_output_en(GPIO_EPD_BUSY, 0);
    gpio_set_input_en(GPIO_EPD_BUSY, 1);
    gpio_setup_up_down_resistor(GPIO_EPD_BUSY, PM_PIN_UP_DOWN_FLOAT);
    sleep_us(20);
    uint8_t busy_before = gpio_read(GPIO_EPD_BUSY) ? 1U : 0U;

    if (flags & 0x04U) {
        epd_hw_set_sleep();
    } else if (flags & 0x08U) {
        EPD_WriteCmd(0x07);
        EPD_WriteData(0xA5);
        epd_delay_ms(10);
        gpio_write(GPIO_EPD_CS, 1);
    }

    sleep_us(20);
    uint8_t busy_after = gpio_read(GPIO_EPD_BUSY) ? 1U : 0U;

    if (flags & 0x0FU) {
        EPD_POWER_OFF();
    }

    switch (pin_mode) {
        case 0U: // Production EPD_isolate_pins() (all float / OUT=0)
            EPD_isolate_pins();
            break;
        case 1U: // All 6 EPD pins PULLUP_10K (OUT=1, OE=0, IE=0; matches stock.bin vt[13])
            uc8151_dbg_cfg_pin(GPIO_EPD_RESET, 3U);
            uc8151_dbg_cfg_pin(GPIO_EPD_CS,    3U);
            uc8151_dbg_cfg_pin(GPIO_EPD_DC,    3U);
            uc8151_dbg_cfg_pin(GPIO_EPD_CLK,   3U);
            uc8151_dbg_cfg_pin(GPIO_EPD_MOSI,  3U);
            uc8151_dbg_cfg_pin(GPIO_EPD_BUSY,  3U);
            break;
        case 2U: // RST#/CS#/DC/CLK/MOSI=PU_10K, BUSY=PD_100K (UC8179 style)
            uc8151_dbg_cfg_pin(GPIO_EPD_RESET, 3U);
            uc8151_dbg_cfg_pin(GPIO_EPD_CS,    3U);
            uc8151_dbg_cfg_pin(GPIO_EPD_DC,    3U);
            uc8151_dbg_cfg_pin(GPIO_EPD_CLK,   3U);
            uc8151_dbg_cfg_pin(GPIO_EPD_MOSI,  3U);
            uc8151_dbg_cfg_pin(GPIO_EPD_BUSY,  2U);
            break;
        case 3U: // RST#/CS#/DC/CLK/MOSI=PU_10K, BUSY=FLOAT (IE=0)
            uc8151_dbg_cfg_pin(GPIO_EPD_RESET, 3U);
            uc8151_dbg_cfg_pin(GPIO_EPD_CS,    3U);
            uc8151_dbg_cfg_pin(GPIO_EPD_DC,    3U);
            uc8151_dbg_cfg_pin(GPIO_EPD_CLK,   3U);
            uc8151_dbg_cfg_pin(GPIO_EPD_MOSI,  3U);
            uc8151_dbg_cfg_pin(GPIO_EPD_BUSY,  0U);
            break;
        case 4U: // All 6 EPD pins PULLDOWN_100K (vt[15])
            uc8151_dbg_cfg_pin(GPIO_EPD_RESET, 2U);
            uc8151_dbg_cfg_pin(GPIO_EPD_CS,    2U);
            uc8151_dbg_cfg_pin(GPIO_EPD_DC,    2U);
            uc8151_dbg_cfg_pin(GPIO_EPD_CLK,   2U);
            uc8151_dbg_cfg_pin(GPIO_EPD_MOSI,  2U);
            uc8151_dbg_cfg_pin(GPIO_EPD_BUSY,  2U);
            break;
        case 5U: // All 6 EPD pins PULLUP_1M
            uc8151_dbg_cfg_pin(GPIO_EPD_RESET, 1U);
            uc8151_dbg_cfg_pin(GPIO_EPD_CS,    1U);
            uc8151_dbg_cfg_pin(GPIO_EPD_DC,    1U);
            uc8151_dbg_cfg_pin(GPIO_EPD_CLK,   1U);
            uc8151_dbg_cfg_pin(GPIO_EPD_MOSI,  1U);
            uc8151_dbg_cfg_pin(GPIO_EPD_BUSY,  1U);
            break;
        case 6U: // All 6 EPD pins FLOAT (OE=0, IE=0)
            uc8151_dbg_cfg_pin(GPIO_EPD_RESET, 0U);
            uc8151_dbg_cfg_pin(GPIO_EPD_CS,    0U);
            uc8151_dbg_cfg_pin(GPIO_EPD_DC,    0U);
            uc8151_dbg_cfg_pin(GPIO_EPD_CLK,   0U);
            uc8151_dbg_cfg_pin(GPIO_EPD_MOSI,  0U);
            uc8151_dbg_cfg_pin(GPIO_EPD_BUSY,  0U);
            break;
        case 7U: // Keep current EPD pins untouched
        default:
            break;
    }

    if (flags & 0x10U) {
        uc8151_dbg_cfg_pin(GPIO_PC5, pc5_spec);
    }
    if (flags & 0x20U) {
        uc8151_dbg_cfg_pin(GPIO_PB7, pb7_spec);
    }

    out[0] = busy_before;
    out[1] = busy_after;
    out[2] = pin_mode;
    out[3] = flags;
    return 4U;
}
#endif // defined(EPD_CTRL_UC8151)

#if defined(EPD_CTRL_SSD1680)
static uint8_t ssd1680_dbg_spi_read_byte(void) {
    uint8_t value = 0U;
    for (uint8_t i = 0; i < 8U; i++) {
        gpio_write(GPIO_EPD_CLK, 0);
        gpio_write(GPIO_EPD_CLK, 1);
        value = (uint8_t)((value << 1) | (gpio_read(GPIO_EPD_MOSI) ? 1U : 0U));
    }
    return value;
}

static void ssd1680_dbg_read_cmd(uint8_t cmd, uint8_t *buf, uint16_t len) {
    gpio_write(GPIO_EPD_CS, 0);
    EPD_ENABLE_WRITE_CMD();
    EPD_SPI_Write(cmd);
    gpio_set_output_en(GPIO_EPD_MOSI, 0);
    gpio_set_input_en(GPIO_EPD_MOSI, 1);
    EPD_ENABLE_WRITE_DATA();
    for (uint16_t i = 0; i < len; i++) {
        buf[i] = ssd1680_dbg_spi_read_byte();
    }
    gpio_set_output_en(GPIO_EPD_MOSI, 1);
    gpio_set_input_en(GPIO_EPD_MOSI, 0);
    gpio_write(GPIO_EPD_CS, 1);
}

static uint8_t ssd1680_dbg_pat_pixel(uint8_t pat, uint16_t x_ram, uint16_t y_ram) {
    // Map SSD1680 RAM axes (x_ram=0..151 short, y_ram=0..295 long) to 400x300 logical pattern
    if ((pat == 1U || pat == 2U) && x_ram >= 126U) {
        if (pat == 1U) {
            if (y_ram < 74U) return ((y_ram >> 1) & 1U) ? 1U : 0U;
            if (y_ram < 148U) return ((y_ram >> 2) & 1U) ? 1U : 0U;
            if (y_ram < 222U) return ((y_ram >> 1) & 1U) ? 2U : 0U;
            return ((x_ram >> 2) & 1U) ? 2U : 0U;
        } else {
            if (y_ram < 74U) return (((y_ram >> 1) + 1U) & 1U) ? 1U : 0U;
            if (y_ram < 148U) return (((y_ram >> 2) + 1U) & 1U) ? 2U : 0U;
            if (y_ram < 222U) return (((y_ram >> 1) + 1U) & 1U) ? 2U : 0U;
            return (((x_ram >> 2) + 1U) & 1U) ? 1U : 0U;
        }
    }
    uint16_t sx = (uint16_t)(((uint32_t)y_ram * 400U) / 296U);
    uint16_t sy = (uint16_t)(((uint32_t)x_ram * 300U) / 152U);
    return dbg_pat_pixel(pat, sx, sy);
}

static void ssd1680_dbg_stream_pattern(uint8_t pat, uint8_t plane, bool red_bw_bit_zero) {
    if (plane == 0U) {
        epd_hw_start_dtm1(); // 0x24
    } else {
        epd_hw_start_dtm2(); // 0x26
    }
    for (uint16_t y = 0; y < EPD_G5_HEIGHT; y++) {
        wd_clear();
        for (uint16_t bx = 0; bx < EPD_LINE_BYTES; bx++) {
            uint8_t out_b = 0U;
            uint16_t x0 = (uint16_t)(bx * 8U);
            for (uint8_t bit = 0; bit < 8U; bit++) {
                uint8_t c = ssd1680_dbg_pat_pixel(pat, (uint16_t)(x0 + bit), y);
                uint8_t v;
                if (plane == 0U) {
                    // 0x24: Black=0, White=1, Red=(red_bw_bit_zero ? 0 : 1)
                    if (c == 1U) v = 0U;
                    else if (c == 2U) v = red_bw_bit_zero ? 0U : 1U;
                    else v = 1U;
                } else {
                    // 0x26: Red=1, Non-red=0
                    v = (c == 2U) ? 1U : 0U;
                }
                out_b = (uint8_t)((out_b << 1) | v);
            }
            EPD_WriteData(out_b);
        }
    }
}

static void ssd1680_dbg_stream_pattern_bw(uint8_t pat, bool is_old_plane) {
    if (is_old_plane) {
        epd_hw_start_bw_old(); // 0x26
    } else {
        epd_hw_start_bw_new(); // 0x24
    }
    for (uint16_t y = 0; y < EPD_G5_HEIGHT; y++) {
        wd_clear();
        for (uint16_t bx = 0; bx < EPD_LINE_BYTES; bx++) {
            uint8_t out_b = 0U;
            uint16_t x0 = (uint16_t)(bx * 8U);
            for (uint8_t bit = 0; bit < 8U; bit++) {
                uint8_t c = ssd1680_dbg_pat_pixel(pat, (uint16_t)(x0 + bit), y);
                uint8_t v = (c == 1U) ? 0U : 1U;
                out_b = (uint8_t)((out_b << 1) | v);
            }
            EPD_WriteData(out_b);
        }
    }
}

static void ssd1680_dbg_stream_pattern_selective(uint8_t pat, bool is_old_plane) {
    if (is_old_plane) {
        epd_hw_start_bw_old(); // 0x26
    } else {
        epd_hw_start_bw_new(); // 0x24
    }
    for (uint16_t y = 0; y < EPD_G5_HEIGHT; y++) {
        wd_clear();
        for (uint16_t bx = 0; bx < EPD_LINE_BYTES; bx++) {
            uint8_t out_b = 0U;
            uint16_t x0 = (uint16_t)(bx * 8U);
            for (uint8_t bit = 0; bit < 8U; bit++) {
                uint16_t x = (uint16_t)(x0 + bit);
                bool in_dirty = (y >= 176U && x < 48U) || (y >= 144U && x >= 72U);
                uint8_t v = 1U; // HOLD outside: (0x26=1, 0x24=1) -> LUT3
                if (in_dirty) {
                    uint8_t c = ssd1680_dbg_pat_pixel(pat, x, y);
                    // SSD1680 Table 6-4/6-5: W=(0,1) LUT1, B=(1,0) LUT2, R=(0,0) LUT0
                    if (is_old_plane) {
                        v = (c == 1U) ? 1U : 0U;
                    } else {
                        v = (c == 0U) ? 1U : 0U;
                    }
                }
                out_b = (uint8_t)((out_b << 1) | v);
            }
            EPD_WriteData(out_b);
        }
    }
}

bool epd_debug_ssd1680_refresh(const uint8_t *cfg, uint16_t len) {
    if (!cfg || len < 166U || epd_is_busy()) {
        return false;
    }

    uint8_t flags       = cfg[0];
    uint8_t pat         = cfg[1];
    uint8_t border_val  = cfg[2];
    uint8_t ctrl1_val   = cfg[3];
    uint8_t timeout_s   = cfg[4] ? cfg[4] : (uint8_t)EPD_REFRESH_TIMEOUT_S;
    uint8_t old_pat     = cfg[5];
    uint8_t extra_flags = cfg[6];
    if (timeout_s < 5U) timeout_s = 5U;
    if (timeout_s > 60U) timeout_s = 60U;

    bool mode2_cf        = (flags & 0x01U) != 0U;
    bool override_volt   = (flags & 0x02U) != 0U;
    bool use_otp_full    = (flags & 0x04U) != 0U;
    bool set_border      = (flags & 0x08U) != 0U;
    bool red_bw_bit_zero = (flags & 0x10U) != 0U;
    bool use_compiled    = (flags & 0x20U) != 0U;
    bool partial_diff    = (flags & 0x40U) != 0U;
    bool selective_mode  = (flags & 0x80U) != 0U;
    bool sel_force_c7    = (extra_flags & 0x01U) != 0U;

    epd_refresh_mode_t mode = EPD_REFRESH_FAST_BWR;
    if (use_compiled) {
        if (extra_flags == 0U) mode = EPD_REFRESH_FULL_BWR;
        else if (extra_flags == 1U) mode = EPD_REFRESH_FAST_BWR;
        else if (extra_flags == 2U) mode = EPD_REFRESH_FAST_BW;
        else if (extra_flags == 3U) mode = EPD_REFRESH_PARTIAL_BW;
        else if (extra_flags == 4U) mode = EPD_REFRESH_SELECTIVE_BW;
        else if (extra_flags == 5U) mode = EPD_REFRESH_SELECTIVE_BW_FAST;
        else mode = EPD_REFRESH_SELECTIVE_BWR;
        if (mode == EPD_REFRESH_PARTIAL_BW) partial_diff = true;
        if (mode == EPD_REFRESH_SELECTIVE_BW ||
            mode == EPD_REFRESH_SELECTIVE_BW_FAST ||
            mode == EPD_REFRESH_SELECTIVE_BWR) {
            selective_mode = true;
        }
    }

    s_refresh_min_ticks = (use_otp_full || (use_compiled && mode == EPD_REFRESH_FULL_BWR))
                          ? (10UL * 32000UL) : 6400UL;
    s_refresh_timeout_ticks = (uint32_t)timeout_s * 32000UL;
    epd_update_state = 1;
    s_refresh_start_32k = pm_get_32k_tick();

    EPD_init_pins();
    EPD_POWER_ON();
    epd_delay_ms(5);

    if (use_compiled) {
        epd_hw_init_panel(mode, &epd_temperature);
    } else if (use_otp_full) {
        epd_hw_init_panel(EPD_REFRESH_FULL_BWR, &epd_temperature);
        if (set_border) {
            EPD_WriteCmd(0x3C);
            EPD_WriteData(border_val);
        }
        if (ctrl1_val != 0U) {
            EPD_WriteCmd(0x21);
            EPD_WriteData(ctrl1_val);
            EPD_WriteData(0x00);
        }
    } else {
        // Initialize SSD1680 identically to epd_hw_init_panel(), preserving OTP voltages and 0x01/0x11/0x44/0x45
        gpio_write(GPIO_EPD_RESET, 0);
        epd_delay_ms(20);
        gpio_write(GPIO_EPD_RESET, 1);
        epd_delay_ms(20);
        EPD_CheckStatus(200);

        EPD_WriteCmd(0x12);
        EPD_CheckStatus(200);

        EPD_WriteCmd(0x3C);
        EPD_WriteData(set_border ? border_val : ((partial_diff || selective_mode) ? 0x80 : 0x05));

        if (ctrl1_val != 0U) {
            EPD_WriteCmd(0x21);
            EPD_WriteData(ctrl1_val);
            EPD_WriteData(0x00);
        }

        EPD_WriteCmd(0x18);
        EPD_WriteData(0x80);

        EPD_WriteCmd(0x22);
        EPD_WriteData(0xB1);
        EPD_WriteCmd(0x20);
        EPD_CheckStatus(200);

        // Explicitly configure MUX (296) and RAM X/Y windows for both DEPG0266 and YS4266JS064
        EPD_WriteCmd(0x01);
        EPD_WriteData(0x27);
        EPD_WriteData(0x01);
        EPD_WriteData(0x00);

        EPD_WriteCmd(0x11);
        EPD_WriteData(0x03);

        EPD_WriteCmd(0x44);
        EPD_WriteData(0x01);
        EPD_WriteData(0x13);

        EPD_WriteCmd(0x45);
        EPD_WriteData(0x00);
        EPD_WriteData(0x00);
        EPD_WriteData(0x27);
        EPD_WriteData(0x01);

        EPD_WriteCmd(0x1B);
        uint8_t raw_temp = EPD_SPI_read();
        EPD_SPI_read();
        if (raw_temp > 0U && raw_temp <= 80U) {
            epd_temperature = raw_temp;
        }

        // Write custom 153-byte waveform LUT
        EPD_WriteCmdBuf(0x32, &cfg[7], 153);
        if (override_volt) {
            EPD_WriteCmd(0x3F);
            EPD_WriteData(cfg[160]);
            EPD_WriteCmd(0x03);
            EPD_WriteData(cfg[161]);
            EPD_WriteCmd(0x04);
            EPD_WriteData(cfg[162]);
            EPD_WriteData(cfg[163]);
            EPD_WriteData(cfg[164]);
            EPD_WriteCmd(0x2C);
            EPD_WriteData(cfg[165]);
        }
    }

    if (selective_mode) {
        ssd1680_dbg_stream_pattern_selective(pat, true);
        ssd1680_dbg_stream_pattern_selective(pat, false);
    } else if (partial_diff) {
        ssd1680_dbg_stream_pattern_bw(old_pat, true);
        ssd1680_dbg_stream_pattern_bw(pat, false);
    } else {
        ssd1680_dbg_stream_pattern(pat, 0U, red_bw_bit_zero);
        ssd1680_dbg_stream_pattern(pat, 1U, red_bw_bit_zero);
    }

    if (use_compiled) {
        epd_hw_trigger_refresh(mode, &epd_temperature);
    } else if (use_otp_full) {
        epd_hw_trigger_refresh(EPD_REFRESH_FULL_BWR, &epd_temperature);
    } else {
        uint8_t ctrl2 = (mode2_cf || partial_diff || (selective_mode && !sel_force_c7)) ? 0xCFU : 0xC7U;
        EPD_WriteCmd(0x22);
        EPD_WriteData(ctrl2);
        EPD_WriteCmd(0x20);
        uint32_t t0 = (uint32_t)clock_time();
        while (!EPD_IS_BUSY() && !clock_time_exceed(t0, 100000UL)) {
            epd_delay_ms(1);
        }
    }

    epd_update_state = 1;
    s_refresh_start_32k = pm_get_32k_tick();
    s_prev_bw_valid = false;
    return true;
}

uint16_t epd_debug_ssd1680_read_otp(uint8_t *out, uint16_t max_len) {
    if (!out || max_len < 24U || epd_is_busy()) {
        return 0U;
    }

    EPD_init_pins();
    EPD_POWER_ON();
    epd_delay_ms(5);

    gpio_write(GPIO_EPD_RESET, 0);
    epd_delay_ms(20);
    gpio_write(GPIO_EPD_RESET, 1);
    epd_delay_ms(20);
    EPD_CheckStatus(200);

    EPD_WriteCmd(0x12);
    EPD_CheckStatus(200);

    EPD_WriteCmd(0x18);
    EPD_WriteData(0x80);

    EPD_WriteCmd(0x22);
    EPD_WriteData(0xB1);
    EPD_WriteCmd(0x20);
    EPD_CheckStatus(200);

    // [0..1]   0x1B temperature (2B)
    // [2]      0x2F status (1B)
    // [3..13]  0x2D OTP display option (11B)
    // [14..23] 0x2E User ID (10B)
    ssd1680_dbg_read_cmd(0x1B, &out[0], 2U);
    ssd1680_dbg_read_cmd(0x2F, &out[2], 1U);
    ssd1680_dbg_read_cmd(0x2D, &out[3], 11U);
    ssd1680_dbg_read_cmd(0x2E, &out[14], 10U);

    if (out[0] > 0U && out[0] <= 80U) {
        epd_temperature = out[0];
    }

    epd_hw_set_sleep();
    EPD_POWER_OFF();
    EPD_isolate_pins();
    return 24U;
}

#include "nfc_wake.h"

RAM static bool s_ssd1680_dbg_skip_nfc = false;

bool epd_debug_ssd1680_skip_nfc_sleep(void) {
    return s_ssd1680_dbg_skip_nfc;
}

static GPIO_PullTypeDef ssd1680_dbg_pull(uint8_t v) {
    return (GPIO_PullTypeDef)(v & 0x03U);
}

static void ssd1680_dbg_cfg_pin(GPIO_PinTypeDef pin, uint8_t spec) {
    GPIO_PullTypeDef pull = ssd1680_dbg_pull(spec);
    gpio_set_func(pin, AS_GPIO);
    if (spec & 0x40U) {
        gpio_write(pin, 1);
        gpio_set_output_en(pin, 1);
        gpio_set_input_en(pin, 0);
    } else if (spec & 0x20U) {
        gpio_write(pin, 0);
        gpio_set_output_en(pin, 1);
        gpio_set_input_en(pin, 0);
    } else {
        gpio_set_output_en(pin, 0);
        gpio_set_input_en(pin, (spec & 0x10U) ? 1 : 0);
    }
    gpio_setup_up_down_resistor(pin, pull);
}

static uint8_t ssd1680_dbg_read_pin_in(GPIO_PinTypeDef pin) {
    gpio_set_input_en(pin, 1);
    sleep_us(5);
    uint8_t v = gpio_read(pin) ? 1U : 0U;
    gpio_set_input_en(pin, 0);
    return v;
}

uint16_t epd_debug_ssd1680_sleep_probe(const uint8_t *cfg, uint16_t len, uint8_t *out, uint16_t max_len) {
    if (!cfg || len < 2U || !out || max_len < 4U || epd_is_busy()) {
        return 0U;
    }

    uint8_t mode = cfg[0];
    uint8_t p1 = cfg[1];
    uint8_t p2 = (len >= 3U) ? cfg[2] : 0U;
    uint8_t p3 = (len >= 4U) ? cfg[3] : 0U;
    uint8_t pins = 0U;
    uint8_t pc_bits = 0U;

    switch (mode) {
        case 0U: { // Reset override, restore normal isolation & report pin levels
            s_ssd1680_dbg_skip_nfc = false;
            EPD_isolate_pins();
            nfc_wake_arm_sleep();
            pins |= (uint8_t)(ssd1680_dbg_read_pin_in(GPIO_PB7) << 0);
            pins |= (uint8_t)(ssd1680_dbg_read_pin_in(GPIO_PC5) << 1);
            pins |= (uint8_t)(ssd1680_dbg_read_pin_in(GPIO_PC6) << 2);
            pins |= (uint8_t)(ssd1680_dbg_read_pin_in(GPIO_PC4) << 3);
            pins |= (uint8_t)(ssd1680_dbg_read_pin_in(GPIO_PC0) << 4);
            pins |= (uint8_t)(ssd1680_dbg_read_pin_in(GPIO_PC1) << 5);
            pins |= (uint8_t)(ssd1680_dbg_read_pin_in(GPIO_PA1) << 6);
            pins |= (uint8_t)(ssd1680_dbg_read_pin_in(GPIO_PA7) << 7);
            for (uint8_t b = 0; b < 8U; b++) {
                if (ssd1680_dbg_read_pin_in((GPIO_PinTypeDef)(GPIO_GROUPC | (1U << b)))) {
                    pc_bits |= (uint8_t)(1U << b);
                }
            }
            break;
        }
        case 1U: // Test PB7 (GPIO_EPD_PWR_ENABLE) pull mode
            ssd1680_dbg_cfg_pin(GPIO_PB7, p1);
            break;
        case 2U: // Test PC5 pull mode, PB7 = p2 (default 3 = PU_10K)
            ssd1680_dbg_cfg_pin(GPIO_PC5, p1);
            ssd1680_dbg_cfg_pin(GPIO_PB7, (len >= 3U) ? p2 : 3U);
            break;
        case 3U: // Test NFC pins: PC6=p1, PC0/PC1=p2, PC4=p3 (skip nfc_wake_arm_sleep)
            s_ssd1680_dbg_skip_nfc = true;
            cpu_set_gpio_wakeup(GPIO_NFC_IRQ, Level_Low, 0);
            ssd1680_dbg_cfg_pin(GPIO_PC6, p1);
            ssd1680_dbg_cfg_pin(GPIO_PC0, p2);
            ssd1680_dbg_cfg_pin(GPIO_PC1, p2);
            ssd1680_dbg_cfg_pin(GPIO_PC4, p3);
            break;
        case 4U: // Test EPD pins (PB4/PB5/PB6/PD4/PD7/PA1); p2&1 sends 0x10 0x01 first
            if (p2 & 0x01U) {
                EPD_init_pins();
                EPD_POWER_ON();
                epd_delay_ms(5);
                gpio_write(GPIO_EPD_RESET, 0);
                epd_delay_ms(10);
                gpio_write(GPIO_EPD_RESET, 1);
                epd_delay_ms(10);
                EPD_CheckStatus(200);
                EPD_WriteCmd(0x10);
                EPD_WriteData(0x01);
                epd_delay_ms(5);
                EPD_POWER_OFF();
            }
            ssd1680_dbg_cfg_pin(GPIO_EPD_CS, p1);
            ssd1680_dbg_cfg_pin(GPIO_EPD_CLK, p1);
            ssd1680_dbg_cfg_pin(GPIO_EPD_MOSI, p1);
            ssd1680_dbg_cfg_pin(GPIO_EPD_RESET, p1);
            ssd1680_dbg_cfg_pin(GPIO_EPD_DC, p1);
            ssd1680_dbg_cfg_pin(GPIO_EPD_BUSY, p1);
            break;
        case 5U: // Test LED & misc pins: PD2/PD3/PA7=p1, PB0/PB1/PA0=p2
            ssd1680_dbg_cfg_pin(GPIO_PD2, p1);
            ssd1680_dbg_cfg_pin(GPIO_PD3, p1);
            ssd1680_dbg_cfg_pin(GPIO_PA7, p1);
            ssd1680_dbg_cfg_pin(GPIO_PB0, p2);
            ssd1680_dbg_cfg_pin(GPIO_PB1, p2);
            ssd1680_dbg_cfg_pin(GPIO_PA0, p2);
            break;
        case 6U: { // Nuclear: isolate all PA/PB/PC/PD pins to p1; optionally keep PB7=p2
            s_ssd1680_dbg_skip_nfc = true;
            cpu_set_gpio_wakeup(GPIO_NFC_IRQ, Level_Low, 0);
            static const uint16_t groups[4] = { GPIO_GROUPA, GPIO_GROUPB, GPIO_GROUPC, GPIO_GROUPD };
            for (uint8_t g = 0; g < 4U; g++) {
                for (uint8_t b = 0; b < 8U; b++) {
                    GPIO_PinTypeDef pin = (GPIO_PinTypeDef)(groups[g] | (1U << b));
                    ssd1680_dbg_cfg_pin(pin, p1);
                }
            }
            if (p2 != 0U) {
                ssd1680_dbg_cfg_pin(GPIO_PB7, p2);
            }
            break;
        }
        case 7U: { // Single-pin / port-mask override: p1=port(0..3), p2=mask, p3=spec
            if (p1 == 2U) {
                s_ssd1680_dbg_skip_nfc = true;
                if (p2 & 0x10U) {
                    cpu_set_gpio_wakeup(GPIO_NFC_IRQ, Level_Low, 0);
                }
            }
            uint16_t grp = (p1 == 0U) ? GPIO_GROUPA :
                           (p1 == 1U) ? GPIO_GROUPB :
                           (p1 == 2U) ? GPIO_GROUPC : GPIO_GROUPD;
            for (uint8_t b = 0; b < 8U; b++) {
                if (p2 & (1U << b)) {
                    ssd1680_dbg_cfg_pin((GPIO_PinTypeDef)(grp | (1U << b)), p3);
                }
            }
            break;
        }
        default:
            return 0U;
    }

    out[0] = mode;
    out[1] = nfc_wake_is_present() ? 1U : 0U;
    out[2] = pins;
    out[3] = pc_bits;
    return 4U;
}
#endif // defined(EPD_CTRL_SSD1680)

#if defined(EPD_CTRL_SSD1683)
static uint8_t ssd1683_dbg_spi_read_byte(void) {
    uint8_t value = 0U;
    for (uint8_t i = 0; i < 8U; i++) {
        gpio_write(GPIO_EPD_CLK, 0);
        gpio_write(GPIO_EPD_CLK, 1);
        value = (uint8_t)((value << 1) | (gpio_read(GPIO_EPD_MOSI) ? 1U : 0U));
    }
    return value;
}

static void ssd1683_dbg_read_cmd(uint8_t cmd, uint8_t *buf, uint16_t len) {
    gpio_write(GPIO_EPD_CS, 0);
    EPD_ENABLE_WRITE_CMD();
    EPD_SPI_Write(cmd);
    gpio_set_output_en(GPIO_EPD_MOSI, 0);
    gpio_set_input_en(GPIO_EPD_MOSI, 1);
    EPD_ENABLE_WRITE_DATA();
    for (uint16_t i = 0; i < len; i++) {
        buf[i] = ssd1683_dbg_spi_read_byte();
    }
    gpio_set_output_en(GPIO_EPD_MOSI, 1);
    gpio_set_input_en(GPIO_EPD_MOSI, 0);
    gpio_write(GPIO_EPD_CS, 1);
}

static void dbg_stream_pattern(uint8_t pat, uint8_t plane, bool red_bw_bit_zero) {
    if (plane == 0U) {
        epd_hw_start_dtm1();
    } else {
        epd_hw_start_dtm2();
    }
    for (uint16_t y = 0; y < EPD_HEIGHT; y++) {
        wd_clear();
        for (uint16_t bx = 0; bx < EPD_LINE_BYTES; bx++) {
            uint8_t out_b = 0U;
            uint16_t x0 = (uint16_t)(bx * 8U);
            for (uint8_t bit = 0; bit < 8U; bit++) {
                uint8_t c = dbg_pat_pixel(pat, (uint16_t)(x0 + bit), y);
                uint8_t v;
                if (plane == 0U) {
                    // 0x24: Black=0, White=1, Red=(red_bw_bit_zero ? 0 : 1)
                    if (c == 1U) v = 0U;
                    else if (c == 2U) v = red_bw_bit_zero ? 0U : 1U;
                    else v = 1U;
                } else {
                    // 0x26: Red=1, Non-red=0
                    v = (c == 2U) ? 1U : 0U;
                }
                out_b = (uint8_t)((out_b << 1) | v);
            }
            EPD_WriteData(out_b);
        }
    }
}

static void dbg_stream_pattern_bw(uint8_t pat, bool is_old_plane) {
    if (is_old_plane) {
        epd_hw_start_bw_old();
    } else {
        epd_hw_start_bw_new();
    }
    for (uint16_t y = 0; y < EPD_HEIGHT; y++) {
        wd_clear();
        for (uint16_t bx = 0; bx < EPD_LINE_BYTES; bx++) {
            uint8_t out_b = 0U;
            uint16_t x0 = (uint16_t)(bx * 8U);
            for (uint8_t bit = 0; bit < 8U; bit++) {
                uint8_t c = dbg_pat_pixel(pat, (uint16_t)(x0 + bit), y);
                // B&W RAM: 0=Black, 1=White
                uint8_t v = (c == 1U) ? 0U : 1U;
                out_b = (uint8_t)((out_b << 1) | v);
            }
            EPD_WriteData(out_b);
        }
    }
}

static void dbg_stream_pattern_selective(uint8_t pat, bool is_old_plane) {
    if (is_old_plane) {
        epd_hw_start_bw_old(); // 0x26
    } else {
        epd_hw_start_bw_new(); // 0x24
    }
    for (uint16_t y = 0; y < EPD_HEIGHT; y++) {
        wd_clear();
        for (uint16_t bx = 0; bx < EPD_LINE_BYTES; bx++) {
            uint8_t out_b = 0U;
            uint16_t x0 = (uint16_t)(bx * 8U);
            for (uint8_t bit = 0; bit < 8U; bit++) {
                uint16_t x = (uint16_t)(x0 + bit);
                bool in_dirty = (x >= 240U && y < 80U) || (x >= 200U && y >= 140U);
                uint8_t v = 1U; // HOLD outside: (0x26=1, 0x24=1) -> LUT1
                if (in_dirty) {
                    uint8_t c = dbg_pat_pixel(pat, x, y);
                    // SSD1683 0xCF: W=(0,1) LUT3, B=(1,0) LUT2, R=(0,0) LUT4
                    if (is_old_plane) {
                        v = (c == 1U) ? 1U : 0U;
                    } else {
                        v = (c == 0U) ? 1U : 0U;
                    }
                }
                out_b = (uint8_t)((out_b << 1) | v);
            }
            EPD_WriteData(out_b);
        }
    }
}

bool epd_debug_ssd1683_refresh(const uint8_t *cfg, uint16_t len) {
    if (!cfg || len < 240U || epd_is_busy()) {
        return false;
    }

    uint8_t flags      = cfg[0];
    uint8_t pat        = cfg[1];
    uint8_t border_val = cfg[2];
    uint8_t ctrl1_val  = cfg[3];
    uint8_t timeout_s  = cfg[4] ? cfg[4] : (uint8_t)EPD_REFRESH_TIMEOUT_S;
    uint8_t old_pat    = cfg[5];
    if (timeout_s < 5U) timeout_s = 5U;
    if (timeout_s > 60U) timeout_s = 60U;

    bool bw_mode          = (flags & 0x01U) != 0U;
    bool override_volt    = (flags & 0x02U) != 0U;
    bool use_otp_full     = (flags & 0x04U) != 0U;
    bool set_border       = (flags & 0x08U) != 0U;
    bool red_bw_bit_zero  = (flags & 0x10U) != 0U;
    bool use_compiled     = (flags & 0x20U) != 0U;
    bool partial_diff     = (flags & 0x40U) != 0U;
    bool selective_mode   = (flags & 0x80U) != 0U;

    s_refresh_min_ticks = use_otp_full ? (10UL * 32000UL) : 6400UL;
    s_refresh_timeout_ticks = (uint32_t)timeout_s * 32000UL;
    epd_update_state = 1;
    s_refresh_start_32k = pm_get_32k_tick();

    EPD_init_pins();
    EPD_POWER_ON();
    epd_delay_ms(5);

    if (use_compiled) {
        epd_hw_init_panel(EPD_REFRESH_FAST_BWR, &epd_temperature);
    } else if (use_otp_full) {
        epd_hw_init_panel(EPD_REFRESH_FULL_BWR, &epd_temperature);
        if (set_border) {
            EPD_WriteCmd(0x3C);
            EPD_WriteData(border_val);
        }
        if (ctrl1_val != 0U) {
            EPD_WriteCmd(0x21);
            EPD_WriteData(ctrl1_val);
            EPD_WriteData(0x80);
        }
    } else {
        // Initialize SSD1683 identically to epd_hw_init_panel(), loading OTP voltages first
        gpio_write(GPIO_EPD_RESET, 0);
        epd_delay_ms(10);
        gpio_write(GPIO_EPD_RESET, 1);
        epd_delay_ms(10);
        EPD_CheckStatus(200);

        EPD_WriteCmd(0x12);
        EPD_CheckStatus(200);

        EPD_WriteCmd(0x01);
        EPD_WriteData(0x2B);
        EPD_WriteData(0x01);
        EPD_WriteData(0x00);

        EPD_WriteCmd(0x11);
        EPD_WriteData(0x03);

        EPD_WriteCmd(0x44);
        EPD_WriteData(0x00);
        EPD_WriteData(0x31);

        EPD_WriteCmd(0x45);
        EPD_WriteData(0x00);
        EPD_WriteData(0x00);
        EPD_WriteData(0x2B);
        EPD_WriteData(0x01);

        EPD_WriteCmd(0x3C);
        EPD_WriteData(set_border ? border_val : ((partial_diff || selective_mode) ? 0x80 : 0x05));

        EPD_WriteCmd(0x21);
        EPD_WriteData(ctrl1_val);
        EPD_WriteData(0x80);

        EPD_WriteCmd(0x18);
        EPD_WriteData(0x80);

        EPD_WriteCmd(0x22);
        EPD_WriteData(0xB1);
        EPD_WriteCmd(0x20);
        EPD_CheckStatus(200);

        EPD_WriteCmd(0x1B);
        uint8_t raw_temp = EPD_SPI_read();
        EPD_SPI_read();
        if (raw_temp > 0 && raw_temp <= 80) {
            epd_temperature = raw_temp;
        }

        // Write custom 227-byte waveform LUT
        EPD_WriteCmdBuf(0x32, &cfg[7], 227);
        if (override_volt) {
            EPD_WriteCmd(0x3F);
            EPD_WriteData(cfg[234]);
            EPD_WriteCmd(0x03);
            EPD_WriteData(cfg[235]);
            EPD_WriteCmd(0x04);
            EPD_WriteData(cfg[236]);
            EPD_WriteData(cfg[237]);
            EPD_WriteData(cfg[238]);
            EPD_WriteCmd(0x2C);
            EPD_WriteData(cfg[239]);
        }
    }

    if (selective_mode) {
        dbg_stream_pattern_selective(pat, true);
        dbg_stream_pattern_selective(pat, false);
    } else if (partial_diff) {
        dbg_stream_pattern_bw(old_pat, true);
        dbg_stream_pattern_bw(pat, false);
    } else {
        dbg_stream_pattern(pat, 0U, red_bw_bit_zero);
        dbg_stream_pattern(pat, 1U, red_bw_bit_zero);
    }

    if (use_compiled) {
        epd_hw_trigger_refresh(EPD_REFRESH_FAST_BWR, &epd_temperature);
    } else if (use_otp_full) {
        epd_hw_trigger_refresh(EPD_REFRESH_FULL_BWR, &epd_temperature);
    } else {
        EPD_WriteCmd(0x22);
        EPD_WriteData((bw_mode || partial_diff || selective_mode) ? 0xCF : 0xC7);
        EPD_WriteCmd(0x20);
        uint32_t t0 = (uint32_t)clock_time();
        while (!EPD_IS_BUSY() && !clock_time_exceed(t0, 100000UL)) {
            epd_delay_ms(1);
        }
    }

    epd_update_state = 1;
    s_refresh_start_32k = pm_get_32k_tick();
    s_prev_bw_valid = false;
    return true;
}

uint16_t epd_debug_ssd1683_read_otp(uint8_t *out, uint16_t max_len) {
    if (!out || max_len < 24U || epd_is_busy()) {
        return 0U;
    }

    EPD_init_pins();
    EPD_POWER_ON();
    epd_delay_ms(5);

    gpio_write(GPIO_EPD_RESET, 0);
    epd_delay_ms(10);
    gpio_write(GPIO_EPD_RESET, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(200);

    EPD_WriteCmd(0x12);
    EPD_CheckStatus(200);

    EPD_WriteCmd(0x18);
    EPD_WriteData(0x80);

    EPD_WriteCmd(0x22);
    EPD_WriteData(0xB1);
    EPD_WriteCmd(0x20);
    EPD_CheckStatus(200);

    // [0..1]   0x1B temperature (2B)
    // [2]      0x2F status (1B)
    // [3..13]  0x2D OTP display option (11B)
    // [14..23] 0x2E User ID (10B)
    ssd1683_dbg_read_cmd(0x1B, &out[0], 2U);
    ssd1683_dbg_read_cmd(0x2F, &out[2], 1U);
    ssd1683_dbg_read_cmd(0x2D, &out[3], 11U);
    ssd1683_dbg_read_cmd(0x2E, &out[14], 10U);

    if (out[0] > 0 && out[0] <= 80) {
        epd_temperature = out[0];
    }

    epd_hw_set_sleep();
    EPD_POWER_OFF();
    EPD_isolate_pins();
    return 24U;
}

static void ssd1683_dbg_iso_pin(GPIO_PinTypeDef pin, uint8_t out_val, GPIO_PullTypeDef pull) {
    gpio_set_func(pin, AS_GPIO);
    gpio_write(pin, out_val);
    gpio_set_output_en(pin, 0);
    gpio_set_input_en(pin, 0);
    gpio_setup_up_down_resistor(pin, pull);
}

uint16_t epd_debug_ssd1683_sleep_probe(const uint8_t *cfg, uint16_t len, uint8_t *out, uint16_t max_len) {
    if (!cfg || len < 3U || !out || max_len < 4U || epd_is_busy()) {
        return 0U;
    }

    uint8_t flags = cfg[0];
    uint8_t pin_mode = cfg[1];
    uint8_t sleep_arg = cfg[2];

    EPD_init_pins();
    EPD_POWER_ON();
    epd_delay_ms(5);

    if (flags & 0x01U) {
        gpio_write(GPIO_EPD_RESET, 0);
        epd_delay_ms(10);
        gpio_write(GPIO_EPD_RESET, 1);
        epd_delay_ms(10);
        EPD_CheckStatus(200);
        EPD_WriteCmd(0x12);
        EPD_CheckStatus(200);
    }

    if (flags & 0x04U) {
        EPD_WriteCmd(0x18);
        EPD_WriteData(0x80);
        EPD_WriteCmd(0x22);
        EPD_WriteData(0xB1);
        EPD_WriteCmd(0x20);
        EPD_CheckStatus(200);
    }

    gpio_set_func(GPIO_EPD_BUSY, AS_GPIO);
    gpio_set_output_en(GPIO_EPD_BUSY, 0);
    gpio_set_input_en(GPIO_EPD_BUSY, 1);
    gpio_setup_up_down_resistor(GPIO_EPD_BUSY, PM_PIN_UP_DOWN_FLOAT);
    sleep_us(20);
    uint8_t busy_before = gpio_read(GPIO_EPD_BUSY) ? 1U : 0U;

    if (flags & 0x02U) {
        EPD_WriteCmd(0x10);
        EPD_WriteData(sleep_arg);
        epd_delay_ms(5);
    }

    uint8_t busy_after = gpio_read(GPIO_EPD_BUSY) ? 1U : 0U;

    EPD_POWER_OFF();
    switch (pin_mode) {
        case 1U: // Legacy pre-fix
            ssd1683_dbg_iso_pin(GPIO_EPD_BUSY,  0U, PM_PIN_UP_DOWN_FLOAT);
            ssd1683_dbg_iso_pin(GPIO_EPD_RESET, 1U, PM_PIN_PULLUP_1M);
            ssd1683_dbg_iso_pin(GPIO_EPD_CS,    1U, PM_PIN_PULLUP_1M);
            ssd1683_dbg_iso_pin(GPIO_EPD_DC,    0U, PM_PIN_UP_DOWN_FLOAT);
            ssd1683_dbg_iso_pin(GPIO_EPD_CLK,   0U, PM_PIN_UP_DOWN_FLOAT);
            ssd1683_dbg_iso_pin(GPIO_EPD_MOSI,  0U, PM_PIN_UP_DOWN_FLOAT);
            break;
        case 2U: // endor0420 stock.bin (0x5CD4): all 6 EPD pins PULLUP_10K
            ssd1683_dbg_iso_pin(GPIO_EPD_BUSY,  1U, PM_PIN_PULLUP_10K);
            ssd1683_dbg_iso_pin(GPIO_EPD_RESET, 1U, PM_PIN_PULLUP_10K);
            ssd1683_dbg_iso_pin(GPIO_EPD_CS,    1U, PM_PIN_PULLUP_10K);
            ssd1683_dbg_iso_pin(GPIO_EPD_DC,    1U, PM_PIN_PULLUP_10K);
            ssd1683_dbg_iso_pin(GPIO_EPD_CLK,   1U, PM_PIN_PULLUP_10K);
            ssd1683_dbg_iso_pin(GPIO_EPD_MOSI,  1U, PM_PIN_PULLUP_10K);
            break;
        case 3U: // SPI PULLUP_10K, BUSY FLOAT (IE=0)
            ssd1683_dbg_iso_pin(GPIO_EPD_BUSY,  0U, PM_PIN_UP_DOWN_FLOAT);
            ssd1683_dbg_iso_pin(GPIO_EPD_RESET, 1U, PM_PIN_PULLUP_10K);
            ssd1683_dbg_iso_pin(GPIO_EPD_CS,    1U, PM_PIN_PULLUP_10K);
            ssd1683_dbg_iso_pin(GPIO_EPD_DC,    1U, PM_PIN_PULLUP_10K);
            ssd1683_dbg_iso_pin(GPIO_EPD_CLK,   1U, PM_PIN_PULLUP_10K);
            ssd1683_dbg_iso_pin(GPIO_EPD_MOSI,  1U, PM_PIN_PULLUP_10K);
            break;
        case 4U: // SPI PULLUP_10K, BUSY PULLDOWN_100K (current uncommitted regression)
            ssd1683_dbg_iso_pin(GPIO_EPD_BUSY,  0U, PM_PIN_PULLDOWN_100K);
            ssd1683_dbg_iso_pin(GPIO_EPD_RESET, 1U, PM_PIN_PULLUP_10K);
            ssd1683_dbg_iso_pin(GPIO_EPD_CS,    1U, PM_PIN_PULLUP_10K);
            ssd1683_dbg_iso_pin(GPIO_EPD_DC,    1U, PM_PIN_PULLUP_10K);
            ssd1683_dbg_iso_pin(GPIO_EPD_CLK,   1U, PM_PIN_PULLUP_10K);
            ssd1683_dbg_iso_pin(GPIO_EPD_MOSI,  1U, PM_PIN_PULLUP_10K);
            break;
        case 5U: // RESET#/CS#/BUSY PULLUP_10K, DC/CLK/MOSI PULLDOWN_100K
            ssd1683_dbg_iso_pin(GPIO_EPD_BUSY,  1U, PM_PIN_PULLUP_10K);
            ssd1683_dbg_iso_pin(GPIO_EPD_RESET, 1U, PM_PIN_PULLUP_10K);
            ssd1683_dbg_iso_pin(GPIO_EPD_CS,    1U, PM_PIN_PULLUP_10K);
            ssd1683_dbg_iso_pin(GPIO_EPD_DC,    0U, PM_PIN_PULLDOWN_100K);
            ssd1683_dbg_iso_pin(GPIO_EPD_CLK,   0U, PM_PIN_PULLDOWN_100K);
            ssd1683_dbg_iso_pin(GPIO_EPD_MOSI,  0U, PM_PIN_PULLDOWN_100K);
            break;
        case 6U: // All 6 EPD pins FLOAT (IE=0)
            ssd1683_dbg_iso_pin(GPIO_EPD_BUSY,  0U, PM_PIN_UP_DOWN_FLOAT);
            ssd1683_dbg_iso_pin(GPIO_EPD_RESET, 0U, PM_PIN_UP_DOWN_FLOAT);
            ssd1683_dbg_iso_pin(GPIO_EPD_CS,    0U, PM_PIN_UP_DOWN_FLOAT);
            ssd1683_dbg_iso_pin(GPIO_EPD_DC,    0U, PM_PIN_UP_DOWN_FLOAT);
            ssd1683_dbg_iso_pin(GPIO_EPD_CLK,   0U, PM_PIN_UP_DOWN_FLOAT);
            ssd1683_dbg_iso_pin(GPIO_EPD_MOSI,  0U, PM_PIN_UP_DOWN_FLOAT);
            break;
        case 0U:
        default:
            EPD_isolate_pins();
            break;
    }

    out[0] = busy_before;
    out[1] = busy_after;
    out[2] = sleep_arg;
    out[3] = pin_mode;
    return 4U;
}
#endif // defined(EPD_CTRL_SSD1683)

#if defined(EPD_CTRL_UC8179)
static uint8_t dbg_pat_pixel_scaled(uint8_t pat, uint16_t x, uint16_t y) {
#if EPD_IS_750
    if ((pat == 1U || pat == 2U) && y >= 397U) {
        // Keep bottom fine-stripe band at native 2px/4px pitch on 800x480
        if (pat == 1U) {
            if (x < 200U) return ((x >> 1) & 1U) ? 1U : 0U;
            if (x < 400U) return ((x >> 2) & 1U) ? 1U : 0U;
            if (x < 600U) return ((x >> 1) & 1U) ? 2U : 0U;
            return ((y >> 2) & 1U) ? 2U : 0U;
        } else {
            if (x < 200U) return (((x >> 1) + 1U) & 1U) ? 1U : 0U;
            if (x < 400U) return (((x >> 2) + 1U) & 1U) ? 2U : 0U;
            if (x < 600U) return (((x >> 1) + 1U) & 1U) ? 2U : 0U;
            return (((y >> 2) + 1U) & 1U) ? 1U : 0U;
        }
    }
    uint16_t sx = (uint16_t)(x >> 1);
    uint16_t sy = (uint16_t)(((uint32_t)y * 5U) >> 3);
    return dbg_pat_pixel(pat, sx, sy);
#else
    return dbg_pat_pixel(pat, x, y);
#endif
}

static void uc8179_dbg_read_reg(uint8_t cmd, uint8_t *out, uint8_t len) {
    EPD_WriteCmd(cmd);
    gpio_set_output_en(GPIO_EPD_MOSI, 0);
    gpio_set_input_en(GPIO_EPD_MOSI, 1);
    EPD_ENABLE_WRITE_DATA();
    for (uint8_t i = 0; i < len; i++) {
        uint8_t v = 0U;
        for (uint8_t bit = 0; bit < 8U; bit++) {
            gpio_write(GPIO_EPD_CLK, 0);
            gpio_write(GPIO_EPD_CLK, 1);
            v = (uint8_t)((v << 1) | (gpio_read(GPIO_EPD_MOSI) ? 1U : 0U));
            gpio_write(GPIO_EPD_CLK, 0);
        }
        out[i] = v;
    }
    gpio_set_output_en(GPIO_EPD_MOSI, 1);
    gpio_set_input_en(GPIO_EPD_MOSI, 0);
    gpio_write(GPIO_EPD_CS, 1);
}

static uint8_t uc8179_dbg_read_tsc_temp_c(void) {
    EPD_WriteCmd(0x40);
    gpio_write(GPIO_EPD_CS, 1);
    EPD_CheckStatus(100);

#if EPD_UC8179_LEGACY_1B_CDI
    uint8_t buf[2] = {0, 0};
    gpio_set_output_en(GPIO_EPD_MOSI, 0);
    gpio_set_input_en(GPIO_EPD_MOSI, 1);
    EPD_ENABLE_WRITE_DATA();
    gpio_write(GPIO_EPD_CLK, 0);
    for (uint8_t i = 0; i < 2U; i++) {
        gpio_write(GPIO_EPD_CS, 0);
        sleep_us(1);
        uint8_t v = 0U;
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
#else
    return EPD_SPI_read();
#endif
}

static void uc8179_dbg_stream_kwr(uint8_t pat, uint8_t plane) {
    if (plane == 0U) {
        epd_hw_start_dtm1();
    } else {
        epd_hw_start_dtm2();
    }
    for (uint16_t y = 0; y < EPD_HEIGHT; y++) {
        wd_clear();
        for (uint16_t bx = 0; bx < EPD_LINE_BYTES; bx++) {
            uint8_t out_b = 0U;
            uint16_t x0 = (uint16_t)(bx * 8U);
            for (uint8_t bit = 0; bit < 8U; bit++) {
                uint8_t c = dbg_pat_pixel_scaled(pat, (uint16_t)(x0 + bit), y);
                uint8_t v;
                if (plane == 0U) {
                    // DTM1 (0x10): 1=Black, 0=White/Red (matching epd_pixel_map.c)
                    v = (c == 1U) ? 1U : 0U;
                } else {
                    // DTM2 (0x13): 1=Red, 0=Non-red
                    v = (c == 2U) ? 1U : 0U;
                }
                out_b = (uint8_t)((out_b << 1) | v);
            }
            EPD_WriteData(out_b);
        }
    }
}

static void uc8179_dbg_stream_kw(uint8_t pat, bool is_old_plane, bool fill_white) {
    if (is_old_plane) {
        epd_hw_start_bw_old();
    } else {
        epd_hw_start_bw_new();
    }
    if (fill_white) {
        stream_bw_white_plane();
        return;
    }
    for (uint16_t y = 0; y < EPD_HEIGHT; y++) {
        wd_clear();
        for (uint16_t bx = 0; bx < EPD_LINE_BYTES; bx++) {
            uint8_t out_b = 0U;
            uint16_t x0 = (uint16_t)(bx * 8U);
            for (uint8_t bit = 0; bit < 8U; bit++) {
                uint8_t c = dbg_pat_pixel_scaled(pat, (uint16_t)(x0 + bit), y);
                // KW DDX=11: 0=Black, 1=White
                uint8_t v = (c == 1U) ? 0U : 1U;
                out_b = (uint8_t)((out_b << 1) | v);
            }
            EPD_WriteData(out_b);
        }
    }
}

static void uc8179_dbg_init_custom(const uint8_t *cfg, bool kw_mode) {
    uint8_t flags         = cfg[0];
    uint8_t pll_val       = cfg[3];
    uint8_t psr_val       = cfg[5];
    bool override_pwr     = (flags & 0x02U) != 0U;
    bool override_vcom    = (flags & 0x04U) != 0U;
    bool override_tcon    = (flags & 0x08U) != 0U;
    bool override_cdi     = (flags & 0x80U) != 0U;

    gpio_write(GPIO_EPD_RESET, 0);
    epd_delay_ms(10);
    gpio_write(GPIO_EPD_RESET, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(200);

    if (override_pwr) {
        EPD_WriteCmd(0x01);
        for (uint8_t i = 0; i < 5U; i++) {
            EPD_WriteData(cfg[8U + i]);
        }
    } else if (kw_mode) {
        EPD_WriteCmd(0x01);
#if EPD_UC8179_LEGACY_1B_CDI
        EPD_WriteData(0x03);
        EPD_WriteData(0x00);
        EPD_WriteData(0x3F);
        EPD_WriteData(0x3F);
        EPD_WriteData(0x0F);
#else
        EPD_WriteData(0x07);
        EPD_WriteData(0x07);
        EPD_WriteData(0x3F);
        EPD_WriteData(0x3F);
#endif
    } else {
#if !EPD_UC8179_LEGACY_1B_CDI
        EPD_WriteCmd(0x01);
        EPD_WriteData(0x07);
        EPD_WriteData(0x07);
        EPD_WriteData(0x3F);
        EPD_WriteData(0x3F);
        EPD_WriteData(0x0E);
#endif
    }

    EPD_WriteCmd(0x04);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(500);

    uint8_t raw_temp = uc8179_dbg_read_tsc_temp_c();
    if (raw_temp > 0U && raw_temp <= 80U) {
        epd_temperature = raw_temp;
    }

    EPD_WriteCmd(0x00);
    if (psr_val != 0U) {
        EPD_WriteData(psr_val);
    } else if (kw_mode) {
        EPD_WriteData(0x3F);
    } else {
#if EPD_UC8179_LEGACY_1B_CDI
        EPD_WriteData(0xAF);
#else
        EPD_WriteData(0x2F);
#endif
    }

    EPD_WriteCmd(0x30);
#if EPD_UC8179_LEGACY_1B_CDI
    EPD_WriteData(pll_val ? pll_val : 0x3CU);
#else
    EPD_WriteData(pll_val ? pll_val : 0x06U);
#endif

    if (override_vcom) {
        EPD_WriteCmd(0x82);
        EPD_WriteData(cfg[13]);
    } else if (kw_mode) {
        EPD_WriteCmd(0x82);
#if EPD_UC8179_LEGACY_1B_CDI
        EPD_WriteData(0x1D);
#else
        EPD_WriteData(0x22);
#endif
    } else {
#if !EPD_UC8179_LEGACY_1B_CDI
        EPD_WriteCmd(0x82);
        EPD_WriteData(0x22);
#endif
    }

    if (override_tcon) {
        EPD_WriteCmd(0x60);
        EPD_WriteData(cfg[14]);
    }

    EPD_WriteCmd(0x50);
    if (override_cdi) {
        EPD_WriteData(cfg[15]);
#if !EPD_UC8179_LEGACY_1B_CDI
        EPD_WriteData(cfg[16]);
#endif
    } else if (kw_mode) {
#if EPD_UC8179_LEGACY_1B_CDI
        EPD_WriteData(0xB7);
#else
        EPD_WriteData(0x21);
        EPD_WriteData(0x07);
#endif
    } else {
#if EPD_UC8179_LEGACY_1B_CDI
        EPD_WriteData(0x87);
#else
        EPD_WriteData(0x20);
        EPD_WriteData(0x07);
#endif
    }

    if (kw_mode) {
        EPD_WriteCmdBuf(0x20, &cfg[20], 42);
        EPD_WriteCmdBuf(0x21, &cfg[80], 42);
        EPD_WriteCmdBuf(0x22, &cfg[140], 42);
        EPD_WriteCmdBuf(0x23, &cfg[200], 42);
        EPD_WriteCmdBuf(0x24, &cfg[260], 42);
    } else {
        EPD_WriteCmdBuf(0x20, &cfg[20], 60);
        EPD_WriteCmdBuf(0x22, &cfg[140], 60);
#if EPD_UC8179_LEGACY_1B_CDI
        EPD_WriteCmdBuf(0x23, &cfg[200], 42);
        EPD_WriteCmdBuf(0x24, &cfg[260], 42);
#else
        EPD_WriteCmdBuf(0x23, &cfg[200], 60);
        EPD_WriteCmdBuf(0x24, &cfg[260], 60);
#endif
    }
    gpio_write(GPIO_EPD_CS, 1);
}

bool epd_debug_uc8179_refresh(const uint8_t *cfg, uint16_t len) {
    if (!cfg || len < 320U || epd_is_busy()) {
        return false;
    }

    uint8_t flags         = cfg[0];
    uint8_t pat           = cfg[1];
    uint8_t old_pat       = cfg[2];
    uint8_t timeout_s     = cfg[4] ? cfg[4] : (uint8_t)EPD_REFRESH_TIMEOUT_S;
    uint8_t compiled_mode = cfg[6];
    if (timeout_s < 5U) timeout_s = 5U;
    if (timeout_s > 60U) timeout_s = 60U;

    bool kw_mode       = (flags & 0x01U) != 0U;
    bool use_compiled  = (flags & 0x10U) != 0U;
    bool partial_diff  = (flags & 0x20U) != 0U;

    epd_refresh_mode_t mode = EPD_REFRESH_FAST_BWR;
    if (use_compiled) {
        if (compiled_mode == 0U) mode = EPD_REFRESH_FULL_BWR;
        else if (compiled_mode == 1U) mode = EPD_REFRESH_FAST_BWR;
        else if (compiled_mode == 2U) mode = EPD_REFRESH_FAST_BW;
        else mode = EPD_REFRESH_PARTIAL_BW;
        kw_mode = (mode == EPD_REFRESH_FAST_BW || mode == EPD_REFRESH_PARTIAL_BW);
        if (mode == EPD_REFRESH_PARTIAL_BW) {
            partial_diff = true;
        }
    }

    s_refresh_min_ticks = (use_compiled && mode == EPD_REFRESH_FULL_BWR) ? (10UL * 32000UL) : 6400UL;
    s_refresh_timeout_ticks = (uint32_t)timeout_s * 32000UL;
    epd_update_state = 1;
    s_refresh_start_32k = pm_get_32k_tick();

    EPD_init_pins();
    EPD_POWER_ON();
    epd_delay_ms(5);

    if (use_compiled) {
        epd_hw_init_panel(mode, &epd_temperature);
    } else {
        uc8179_dbg_init_custom(cfg, kw_mode);
    }

    if (kw_mode) {
        uc8179_dbg_stream_kw(old_pat, true, !partial_diff);
        uc8179_dbg_stream_kw(pat, false, false);
    } else {
        uc8179_dbg_stream_kwr(pat, 0U);
        uc8179_dbg_stream_kwr(pat, 1U);
    }

    if (use_compiled) {
        epd_hw_trigger_refresh(mode, &epd_temperature);
    } else {
        EPD_WriteCmd(0x12);
        gpio_write(GPIO_EPD_CS, 1);
        uint32_t t0 = (uint32_t)clock_time();
        while (!EPD_IS_BUSY() && !clock_time_exceed(t0, 200000UL)) {
            epd_delay_ms(1);
        }
    }

    epd_update_state = 1;
    s_refresh_start_32k = pm_get_32k_tick();
    s_prev_bw_valid = false;
    return true;
}

bool epd_debug_uc8179_partial_window(const uint8_t *buf, uint16_t len, uint8_t *flg_out) {
    if (!buf || len < 336U || len > SHARED_SCRATCH_RAM_SIZE || epd_is_busy()) {
        return false;
    }

    uint16_t x_start = (uint16_t)buf[320] | ((uint16_t)buf[321] << 8);
    uint16_t y_start = (uint16_t)buf[322] | ((uint16_t)buf[323] << 8);
    uint16_t width   = (uint16_t)buf[324] | ((uint16_t)buf[325] << 8);
    uint16_t height  = (uint16_t)buf[326] | ((uint16_t)buf[327] << 8);
    uint8_t  pt_flags = buf[328];

    if ((x_start & 7U) != 0U || (width & 7U) != 0U || width < 8U || height < 1U ||
        ((uint32_t)x_start + width) > EPD_WIDTH || ((uint32_t)y_start + height) > EPD_HEIGHT) {
        return false;
    }

    uint8_t flags         = buf[0];
    uint8_t timeout_s     = buf[4] ? buf[4] : (uint8_t)EPD_REFRESH_TIMEOUT_S;
    uint8_t compiled_mode = buf[6];
    if (timeout_s < 5U) timeout_s = 5U;
    if (timeout_s > 60U) timeout_s = 60U;

    bool kw_mode              = (flags & 0x01U) != 0U;
    bool use_compiled         = (flags & 0x10U) != 0U;
    bool pt_scan              = (pt_flags & 0x01U) != 0U;
    bool order_90_before_91   = (pt_flags & 0x02U) != 0U;
    bool fill_old_white       = (pt_flags & 0x04U) != 0U;
    bool skip_ptin            = (pt_flags & 0x08U) != 0U;
    bool use_tres_gsst        = (pt_flags & 0x10U) != 0U;
    bool send_dsp             = (pt_flags & 0x20U) != 0U;
    bool ptl_7byte            = (pt_flags & 0x40U) != 0U;
    bool full_frame_selective = (pt_flags & 0x80U) != 0U;

    uint8_t bg_p0 = (buf[331] & 0x01U) ? buf[329] : 0xFFU;
    uint8_t bg_p1 = (buf[331] & 0x01U) ? buf[330] : 0xFFU;

    epd_refresh_mode_t mode = EPD_REFRESH_PARTIAL_BW;
    if (use_compiled) {
        if (compiled_mode == 0U) mode = EPD_REFRESH_FULL_BWR;
        else if (compiled_mode == 1U) mode = EPD_REFRESH_FAST_BWR;
        else if (compiled_mode == 2U) mode = EPD_REFRESH_FAST_BW;
        else mode = EPD_REFRESH_PARTIAL_BW;
        kw_mode = (mode == EPD_REFRESH_FAST_BW || mode == EPD_REFRESH_PARTIAL_BW);
    }

    uint32_t plane_bytes = (uint32_t)(width >> 3) * (uint32_t)height;
    uint32_t expected_planes = (kw_mode && fill_old_white) ? 1UL : 2UL;
    if ((uint32_t)len < (336UL + expected_planes * plane_bytes)) {
        return false;
    }

    s_refresh_min_ticks = 6400UL;
    s_refresh_timeout_ticks = (uint32_t)timeout_s * 32000UL;
    epd_update_state = 1;
    s_refresh_start_32k = pm_get_32k_tick();

    EPD_init_pins();
    EPD_POWER_ON();
    epd_delay_ms(5);

    if (use_compiled) {
        epd_hw_init_panel(mode, &epd_temperature);
    } else {
        uc8179_dbg_init_custom(buf, kw_mode);
    }

    if (!full_frame_selective) {
        if (use_tres_gsst) {
            EPD_WriteCmd(0x61); // TRES
            EPD_WriteData((uint8_t)((width >> 8) & 0x03U));
            EPD_WriteData((uint8_t)(width & 0xF8U));
            EPD_WriteData((uint8_t)((height >> 8) & 0x03U));
            EPD_WriteData((uint8_t)(height & 0xFFU));
            gpio_write(GPIO_EPD_CS, 1);
            epd_delay_ms(2);

            EPD_WriteCmd(0x65); // GSST
            EPD_WriteData((uint8_t)((x_start >> 8) & 0x03U));
            EPD_WriteData((uint8_t)(x_start & 0xF8U));
            EPD_WriteData((uint8_t)((y_start >> 8) & 0x03U));
            EPD_WriteData((uint8_t)(y_start & 0xFFU));
            gpio_write(GPIO_EPD_CS, 1);
            epd_delay_ms(2);
        }

        if (!skip_ptin) {
            uint16_t x_end = (uint16_t)(x_start + width - 1U);
            uint16_t y_end = (uint16_t)(y_start + height - 1U);
            if (!order_90_before_91) {
                EPD_WriteCmd(0x91); // PTIN
                gpio_write(GPIO_EPD_CS, 1);
                epd_delay_ms(2);
            }
            EPD_WriteCmd(0x90); // PTL
            if (ptl_7byte) {
                EPD_WriteData((uint8_t)(x_start & 0xF8U));
                EPD_WriteData((uint8_t)((x_end & 0xF8U) | 0x07U));
            } else {
                EPD_WriteData((uint8_t)((x_start >> 8) & 0x03U));
                EPD_WriteData((uint8_t)(x_start & 0xF8U));
                EPD_WriteData((uint8_t)((x_end >> 8) & 0x03U));
                EPD_WriteData((uint8_t)((x_end & 0xF8U) | 0x07U));
            }
            EPD_WriteData((uint8_t)((y_start >> 8) & 0x03U));
            EPD_WriteData((uint8_t)(y_start & 0xFFU));
            EPD_WriteData((uint8_t)((y_end >> 8) & 0x03U));
            EPD_WriteData((uint8_t)(y_end & 0xFFU));
            EPD_WriteData(pt_scan ? 0x01U : 0x00U);
            gpio_write(GPIO_EPD_CS, 1);
            epd_delay_ms(2);
            if (order_90_before_91) {
                EPD_WriteCmd(0x91); // PTIN
                gpio_write(GPIO_EPD_CS, 1);
                epd_delay_ms(2);
            }
        }
    }

    uint8_t flg = 0U;
    uc8179_dbg_read_reg(0x71, &flg, 1U);
    if (flg_out) *flg_out = flg;

    const uint8_t *p0 = &buf[336];
    const uint8_t *p1 = (kw_mode && fill_old_white) ? p0 : &buf[336UL + plane_bytes];

    if (full_frame_selective) {
        uint16_t bx_start = (uint16_t)(x_start >> 3);
        uint16_t bx_w     = (uint16_t)(width >> 3);
        uint16_t bx_end   = (uint16_t)(bx_start + bx_w);
        uint16_t y_end_ex = (uint16_t)(y_start + height);

        if (kw_mode) {
            epd_hw_start_bw_old();
        } else {
            epd_hw_start_dtm1();
        }
        for (uint16_t y = 0; y < EPD_HEIGHT; y++) {
            wd_clear();
            bool in_y = (y >= y_start && y < y_end_ex);
            const uint8_t *row0 = in_y ? (p0 + (uint32_t)(y - y_start) * bx_w) : NULL;
            for (uint16_t bx = 0; bx < EPD_LINE_BYTES; bx++) {
                uint8_t v = bg_p0;
                if (in_y && bx >= bx_start && bx < bx_end) {
                    v = (kw_mode && fill_old_white) ? 0xFFU : row0[bx - bx_start];
                }
                EPD_WriteData(v);
            }
        }
        if (send_dsp) {
            EPD_WriteCmd(0x11);
            gpio_write(GPIO_EPD_CS, 1);
        }

        if (kw_mode) {
            epd_hw_start_bw_new();
        } else {
            epd_hw_start_dtm2();
        }
        for (uint16_t y = 0; y < EPD_HEIGHT; y++) {
            wd_clear();
            bool in_y = (y >= y_start && y < y_end_ex);
            const uint8_t *row1 = in_y ? (p1 + (uint32_t)(y - y_start) * bx_w) : NULL;
            for (uint16_t bx = 0; bx < EPD_LINE_BYTES; bx++) {
                uint8_t v = bg_p1;
                if (in_y && bx >= bx_start && bx < bx_end) {
                    v = row1[bx - bx_start];
                }
                EPD_WriteData(v);
            }
        }
        if (send_dsp) {
            EPD_WriteCmd(0x11);
            gpio_write(GPIO_EPD_CS, 1);
        }
    } else {
        if (kw_mode) {
            epd_hw_start_bw_old();
        } else {
            epd_hw_start_dtm1();
        }
        for (uint32_t i = 0; i < plane_bytes; i++) {
            if ((i & 0xFFU) == 0U) wd_clear();
            EPD_WriteData((kw_mode && fill_old_white) ? 0xFFU : p0[i]);
        }
        if (send_dsp) {
            EPD_WriteCmd(0x11);
            gpio_write(GPIO_EPD_CS, 1);
        }

        if (kw_mode) {
            epd_hw_start_bw_new();
        } else {
            epd_hw_start_dtm2();
        }
        for (uint32_t i = 0; i < plane_bytes; i++) {
            if ((i & 0xFFU) == 0U) wd_clear();
            EPD_WriteData(p1[i]);
        }
        if (send_dsp) {
            EPD_WriteCmd(0x11);
            gpio_write(GPIO_EPD_CS, 1);
        }
    }

    if (use_compiled) {
        epd_hw_trigger_refresh(mode, &epd_temperature);
    } else {
        EPD_WriteCmd(0x12);
        gpio_write(GPIO_EPD_CS, 1);
        uint32_t t0 = (uint32_t)clock_time();
        while (!EPD_IS_BUSY() && !clock_time_exceed(t0, 200000UL)) {
            epd_delay_ms(1);
        }
    }

    epd_update_state = 1;
    s_refresh_start_32k = pm_get_32k_tick();
    s_prev_bw_valid = false;
    return true;
}

uint16_t epd_debug_uc8179_probe_ptl(uint8_t *out, uint16_t max_len) {
    if (!out || max_len < 12U || epd_is_busy()) {
        return 0U;
    }

    static const uint8_t kPtl9[9] = {0x02, 0x88, 0x03, 0x1F, 0x00, 0xD0, 0x01, 0xDF, 0x00};
    static const uint8_t kPtl7[7] = {0x40, 0xBF, 0x00, 0xD0, 0x01, 0xDF, 0x00};

    EPD_init_pins();
    EPD_POWER_ON();
    epd_delay_ms(5);

    gpio_write(GPIO_EPD_RESET, 0);
    epd_delay_ms(10);
    gpio_write(GPIO_EPD_RESET, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(200);

    // [0] right after RESET
    uc8179_dbg_read_reg(0x71, &out[0], 1U);

    // [1] after 0x91 PTIN (pre-PON)
    EPD_WriteCmd(0x91);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(2);
    uc8179_dbg_read_reg(0x71, &out[1], 1U);

    // [2] after 0x92 PTOUT
    EPD_WriteCmd(0x92);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(2);
    uc8179_dbg_read_reg(0x71, &out[2], 1U);

    // [3] after 0x04 PON
    EPD_WriteCmd(0x04);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(500);
    uc8179_dbg_read_reg(0x71, &out[3], 1U);

    // [4] after 0x91 (post-PON, default KWR PSR)
    EPD_WriteCmd(0x91);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(2);
    uc8179_dbg_read_reg(0x71, &out[4], 1U);

    // [5] after 9-byte 0x90
    EPD_WriteCmdBuf(0x90, kPtl9, sizeof(kPtl9));
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(2);
    uc8179_dbg_read_reg(0x71, &out[5], 1U);

    // [6] after 0x92
    EPD_WriteCmd(0x92);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(2);
    uc8179_dbg_read_reg(0x71, &out[6], 1U);

    // [7] 9-byte 0x90 then CS=1 2ms then 0x91 (reversed order)
    EPD_WriteCmdBuf(0x90, kPtl9, sizeof(kPtl9));
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(2);
    EPD_WriteCmd(0x91);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(2);
    uc8179_dbg_read_reg(0x71, &out[7], 1U);

    // [8] 0x92, 0x00=0x3F (KW mode), CS=1 2ms, 0x91
    EPD_WriteCmd(0x92);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(2);
    EPD_WriteCmd(0x00);
    EPD_WriteData(0x3F);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(2);
    EPD_WriteCmd(0x91);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(2);
    uc8179_dbg_read_reg(0x71, &out[8], 1U);

    // [9] 7-byte IL0371 0x90, CS=1 2ms, 0x91
    EPD_WriteCmdBuf(0x90, kPtl7, sizeof(kPtl7));
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(2);
    EPD_WriteCmd(0x91);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(2);
    uc8179_dbg_read_reg(0x71, &out[9], 1U);

    // [10] 0x92, 0x61 TRES (152x272), 0x65 GSST (648, 208), 0x91
    EPD_WriteCmd(0x92);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(2);
    EPD_WriteCmd(0x61);
    EPD_WriteData(0x00);
    EPD_WriteData(0x98);
    EPD_WriteData(0x01);
    EPD_WriteData(0x10);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(2);
    EPD_WriteCmd(0x65);
    EPD_WriteData(0x02);
    EPD_WriteData(0x88);
    EPD_WriteData(0x00);
    EPD_WriteData(0xD0);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(2);
    EPD_WriteCmd(0x91);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(2);
    uc8179_dbg_read_reg(0x71, &out[10], 1U);

    // [11] after 0x10 + 16x 0x00 + 0x11 DSP
    EPD_WriteCmd(0x10);
    for (uint8_t i = 0; i < 16U; i++) {
        EPD_WriteData(0x00);
    }
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(1);
    EPD_WriteCmd(0x11);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(2);
    uc8179_dbg_read_reg(0x71, &out[11], 1U);

    epd_hw_set_sleep();
    EPD_POWER_OFF();
    EPD_isolate_pins();
    return 12U;
}

static void uc8179_dbg_iso_pin(GPIO_PinTypeDef pin, uint8_t out_val, GPIO_PullTypeDef pull) {
    gpio_set_func(pin, AS_GPIO);
    gpio_write(pin, out_val);
    gpio_set_output_en(pin, 0);
    gpio_set_input_en(pin, 0);
    gpio_setup_up_down_resistor(pin, pull);
}

static void uc8179_dbg_init_no_reset(void) {
    gpio_write(GPIO_EPD_RESET, 1);
    gpio_set_func(GPIO_EPD_RESET, AS_GPIO);
    gpio_set_output_en(GPIO_EPD_RESET, 1);
    gpio_set_input_en(GPIO_EPD_RESET, 0);
    gpio_setup_up_down_resistor(GPIO_EPD_RESET, PM_PIN_PULLUP_1M);

    gpio_write(GPIO_EPD_CS, 1);
    gpio_set_func(GPIO_EPD_CS, AS_GPIO);
    gpio_set_output_en(GPIO_EPD_CS, 1);
    gpio_set_input_en(GPIO_EPD_CS, 0);
    gpio_setup_up_down_resistor(GPIO_EPD_CS, PM_PIN_PULLUP_1M);

    gpio_write(GPIO_EPD_DC, 1);
    gpio_set_func(GPIO_EPD_DC, AS_GPIO);
    gpio_set_output_en(GPIO_EPD_DC, 1);
    gpio_set_input_en(GPIO_EPD_DC, 0);
    gpio_setup_up_down_resistor(GPIO_EPD_DC, PM_PIN_PULLUP_1M);

    gpio_write(GPIO_EPD_CLK, 0);
    gpio_set_func(GPIO_EPD_CLK, AS_GPIO);
    gpio_set_output_en(GPIO_EPD_CLK, 1);
    gpio_set_input_en(GPIO_EPD_CLK, 0);
    gpio_setup_up_down_resistor(GPIO_EPD_CLK, PM_PIN_PULLUP_1M);

    gpio_write(GPIO_EPD_MOSI, 0);
    gpio_set_func(GPIO_EPD_MOSI, AS_GPIO);
    gpio_set_output_en(GPIO_EPD_MOSI, 1);
    gpio_set_input_en(GPIO_EPD_MOSI, 0);
    gpio_setup_up_down_resistor(GPIO_EPD_MOSI, PM_PIN_PULLUP_1M);

    gpio_set_func(GPIO_EPD_BUSY, AS_GPIO);
    gpio_set_output_en(GPIO_EPD_BUSY, 0);
    gpio_set_input_en(GPIO_EPD_BUSY, 1);
    gpio_setup_up_down_resistor(GPIO_EPD_BUSY, EPD_BUSY_PULL_MODE);
}

uint16_t epd_debug_uc8179_sleep_probe(const uint8_t *cfg, uint16_t len, uint8_t *out, uint16_t max_len) {
    if (!cfg || len < 3U || !out || max_len < 8U || epd_is_busy()) {
        return 0U;
    }

    uint8_t flags = cfg[0];
    uint8_t pin_mode = cfg[1];
    uint8_t post_delay_ms = cfg[2];
    uint8_t hit = 0U;
    uint8_t hit_cmd = 0U;
    uint8_t hit_arg = 0U;
    uint8_t rev[3] = {0, 0, 0};
    uint8_t flg = 0U;

    if (flags & 0x01U) {
        EPD_init_pins();
        gpio_write(GPIO_EPD_CS, 1);
        gpio_write(GPIO_EPD_RESET, 0);
        epd_delay_ms(10);
        gpio_write(GPIO_EPD_RESET, 1);
        epd_delay_ms(10);
        EPD_CheckStatus(500);
    } else {
        uc8179_dbg_init_no_reset();
    }

    if (flags & 0x04U) {
        uint8_t cmd = (len >= 4U) ? cfg[3] : 0x07U;
        for (uint16_t arg = 0U; arg <= 0xFFU; arg++) {
            wd_clear();
            EPD_WriteCmd(cmd);
            EPD_WriteData((uint8_t)arg);
            gpio_write(GPIO_EPD_CS, 1);
            sleep_us(200);
            uc8179_dbg_read_reg(0x70, rev, 3U);
            if (rev[2] != 0x13U) {
                hit = 1U;
                hit_cmd = cmd;
                hit_arg = (uint8_t)arg;
                break;
            }
        }
    } else if (flags & 0x08U) {
        uint8_t start_op = (len >= 4U) ? cfg[3] : 0x05U;
        uint8_t end_op = (len >= 5U) ? cfg[4] : 0x0FU;
        bool has_arg = (len >= 6U);
        uint8_t arg = has_arg ? cfg[5] : 0U;
        for (uint16_t op = start_op; op <= end_op; op++) {
            if (op == 0x04U || op == 0x10U || op == 0x12U || op == 0x13U || op == 0x17U) {
                continue;
            }
            wd_clear();
            EPD_WriteCmd((uint8_t)op);
            if (has_arg) {
                EPD_WriteData(arg);
            }
            gpio_write(GPIO_EPD_CS, 1);
            sleep_us(200);
            uc8179_dbg_read_reg(0x70, rev, 3U);
            if (rev[2] != 0x13U) {
                hit = 1U;
                hit_cmd = (uint8_t)op;
                hit_arg = arg;
                break;
            }
        }
    } else {
        uint16_t pos = 3U;
        while (pos < len) {
            wd_clear();
            uint8_t ins = cfg[pos];
            if (ins == 0x01U) {
                if (pos + 3U > len) break;
                uint8_t cmd = cfg[pos + 1U];
                uint8_t n = cfg[pos + 2U];
                if (pos + 3U + n > len) break;
                EPD_WriteCmd(cmd);
                for (uint8_t i = 0U; i < n; i++) {
                    EPD_WriteData(cfg[pos + 3U + i]);
                }
                gpio_write(GPIO_EPD_CS, 1);
                pos = (uint16_t)(pos + 3U + n);
            } else if (ins == 0x02U) {
                if (pos + 2U > len) break;
                epd_delay_ms(cfg[pos + 1U]);
                pos = (uint16_t)(pos + 2U);
            } else if (ins == 0x03U) {
                if (pos + 2U > len) break;
                EPD_CheckStatus((int)cfg[pos + 1U] * 10);
                pos = (uint16_t)(pos + 2U);
            } else if (ins == 0x04U) {
                if (pos + 3U > len) break;
                gpio_write(GPIO_EPD_CS, 1);
                gpio_write(GPIO_EPD_RESET, 0);
                epd_delay_ms(cfg[pos + 1U]);
                gpio_write(GPIO_EPD_RESET, 1);
                epd_delay_ms(cfg[pos + 2U]);
                EPD_CheckStatus(500);
                pos = (uint16_t)(pos + 3U);
            } else if (ins == 0x05U) {
                if (pos + 3U > len) break;
                gpio_write(GPIO_EPD_CS, 0);
                gpio_write(GPIO_EPD_CLK, 0);
                EPD_ENABLE_WRITE_CMD();
                EPD_SPI_Write(cfg[pos + 1U]);
                gpio_write(GPIO_EPD_CS, 1);
                sleep_us(10);
                gpio_write(GPIO_EPD_CS, 0);
                gpio_write(GPIO_EPD_CLK, 0);
                EPD_ENABLE_WRITE_DATA();
                EPD_SPI_Write(cfg[pos + 2U]);
                gpio_write(GPIO_EPD_CS, 1);
                pos = (uint16_t)(pos + 3U);
            } else {
                break;
            }
        }
    }

    if (post_delay_ms > 0U) {
        epd_delay_ms(post_delay_ms);
    }

    if (flags & 0x02U) {
        uc8179_dbg_read_reg(0x70, rev, 3U);
        uc8179_dbg_read_reg(0x71, &flg, 1U);
    }

    uint8_t busy_after = EPD_IS_BUSY() ? 1U : 0U;

    switch (pin_mode) {
        case 1U:
            uc8179_dbg_iso_pin(GPIO_EPD_BUSY,  0U, PM_PIN_UP_DOWN_FLOAT);
            uc8179_dbg_iso_pin(GPIO_EPD_RESET, 1U, PM_PIN_PULLUP_10K);
            uc8179_dbg_iso_pin(GPIO_EPD_CS,    1U, PM_PIN_PULLUP_10K);
            uc8179_dbg_iso_pin(GPIO_EPD_DC,    0U, PM_PIN_UP_DOWN_FLOAT);
            uc8179_dbg_iso_pin(GPIO_EPD_CLK,   0U, PM_PIN_UP_DOWN_FLOAT);
            uc8179_dbg_iso_pin(GPIO_EPD_MOSI,  0U, PM_PIN_UP_DOWN_FLOAT);
            break;
        case 2U:
            uc8179_dbg_iso_pin(GPIO_EPD_BUSY,  0U, PM_PIN_UP_DOWN_FLOAT);
            uc8179_dbg_iso_pin(GPIO_EPD_RESET, 1U, PM_PIN_PULLUP_1M);
            uc8179_dbg_iso_pin(GPIO_EPD_CS,    1U, PM_PIN_PULLUP_1M);
            uc8179_dbg_iso_pin(GPIO_EPD_DC,    1U, PM_PIN_PULLUP_1M);
            uc8179_dbg_iso_pin(GPIO_EPD_CLK,   1U, PM_PIN_PULLUP_1M);
            uc8179_dbg_iso_pin(GPIO_EPD_MOSI,  1U, PM_PIN_PULLUP_1M);
            break;
        case 3U:
            uc8179_dbg_iso_pin(GPIO_EPD_BUSY,  0U, PM_PIN_UP_DOWN_FLOAT);
            uc8179_dbg_iso_pin(GPIO_EPD_RESET, 1U, PM_PIN_PULLUP_10K);
            uc8179_dbg_iso_pin(GPIO_EPD_CS,    1U, PM_PIN_PULLUP_10K);
            uc8179_dbg_iso_pin(GPIO_EPD_DC,    0U, PM_PIN_PULLDOWN_100K);
            uc8179_dbg_iso_pin(GPIO_EPD_CLK,   0U, PM_PIN_PULLDOWN_100K);
            uc8179_dbg_iso_pin(GPIO_EPD_MOSI,  0U, PM_PIN_PULLDOWN_100K);
            break;
        case 4U:
            uc8179_dbg_iso_pin(GPIO_EPD_BUSY,  0U, PM_PIN_UP_DOWN_FLOAT);
            uc8179_dbg_iso_pin(GPIO_EPD_RESET, 0U, PM_PIN_PULLDOWN_100K);
            uc8179_dbg_iso_pin(GPIO_EPD_CS,    1U, PM_PIN_PULLUP_10K);
            uc8179_dbg_iso_pin(GPIO_EPD_DC,    1U, PM_PIN_PULLUP_10K);
            uc8179_dbg_iso_pin(GPIO_EPD_CLK,   1U, PM_PIN_PULLUP_10K);
            uc8179_dbg_iso_pin(GPIO_EPD_MOSI,  1U, PM_PIN_PULLUP_10K);
            break;
        case 5U:
            uc8179_dbg_iso_pin(GPIO_EPD_BUSY,  0U, PM_PIN_UP_DOWN_FLOAT);
            uc8179_dbg_iso_pin(GPIO_EPD_RESET, 0U, PM_PIN_UP_DOWN_FLOAT);
            uc8179_dbg_iso_pin(GPIO_EPD_CS,    0U, PM_PIN_UP_DOWN_FLOAT);
            uc8179_dbg_iso_pin(GPIO_EPD_DC,    0U, PM_PIN_UP_DOWN_FLOAT);
            uc8179_dbg_iso_pin(GPIO_EPD_CLK,   0U, PM_PIN_UP_DOWN_FLOAT);
            uc8179_dbg_iso_pin(GPIO_EPD_MOSI,  0U, PM_PIN_UP_DOWN_FLOAT);
            break;
        case 6U:
            uc8179_dbg_iso_pin(GPIO_EPD_BUSY,  1U, PM_PIN_PULLUP_10K);
            uc8179_dbg_iso_pin(GPIO_EPD_RESET, 1U, PM_PIN_PULLUP_10K);
            uc8179_dbg_iso_pin(GPIO_EPD_CS,    1U, PM_PIN_PULLUP_10K);
            uc8179_dbg_iso_pin(GPIO_EPD_DC,    1U, PM_PIN_PULLUP_10K);
            uc8179_dbg_iso_pin(GPIO_EPD_CLK,   1U, PM_PIN_PULLUP_10K);
            uc8179_dbg_iso_pin(GPIO_EPD_MOSI,  1U, PM_PIN_PULLUP_10K);
            break;
        case 7U:
            uc8179_dbg_iso_pin(GPIO_EPD_BUSY,  0U, PM_PIN_UP_DOWN_FLOAT);
            uc8179_dbg_iso_pin(GPIO_EPD_RESET, 1U, PM_PIN_PULLUP_1M);
            uc8179_dbg_iso_pin(GPIO_EPD_CS,    1U, PM_PIN_PULLUP_1M);
            uc8179_dbg_iso_pin(GPIO_EPD_DC,    0U, PM_PIN_UP_DOWN_FLOAT);
            uc8179_dbg_iso_pin(GPIO_EPD_CLK,   0U, PM_PIN_UP_DOWN_FLOAT);
            uc8179_dbg_iso_pin(GPIO_EPD_MOSI,  0U, PM_PIN_UP_DOWN_FLOAT);
            break;
        case 0U:
        default:
            EPD_isolate_pins();
            break;
    }

    out[0] = hit;
    out[1] = hit_cmd;
    out[2] = hit_arg;
    out[3] = rev[0];
    out[4] = rev[1];
    out[5] = rev[2];
    out[6] = flg;
    out[7] = busy_after;
    return 8U;
}

uint16_t epd_debug_uc8179_read_info(uint8_t *out, uint16_t max_len) {
    if (!out || max_len < 12U || epd_is_busy()) {
        return 0U;
    }

    EPD_init_pins();
    EPD_POWER_ON();
    epd_delay_ms(5);

    gpio_write(GPIO_EPD_RESET, 0);
    epd_delay_ms(10);
    gpio_write(GPIO_EPD_RESET, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(200);

    // [0..6] 0x70 REV (7 B), [7] 0x71 FLG pre-PON, [8] 0x40 TSC temp, [9] 0x71 FLG post-PON
    uc8179_dbg_read_reg(0x70, &out[0], 7U);
    uc8179_dbg_read_reg(0x71, &out[7], 1U);

    EPD_WriteCmd(0x04);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(500);

    out[8] = uc8179_dbg_read_tsc_temp_c();
    uc8179_dbg_read_reg(0x71, &out[9], 1U);

    if (out[8] > 0U && out[8] <= 80U) {
        epd_temperature = out[8];
    }

    epd_hw_set_sleep();
    EPD_POWER_OFF();
    EPD_isolate_pins();
    return 10U;
}

uint16_t epd_debug_uc8179_read_otp(uint16_t offset, uint8_t *out, uint16_t count) {
    if (!out || count == 0U || count > 256U || (uint32_t)offset + count > 4096UL || epd_is_busy()) {
        return 0U;
    }

    EPD_init_pins();
    EPD_POWER_ON();
    epd_delay_ms(5);

    gpio_write(GPIO_EPD_RESET, 0);
    epd_delay_ms(10);
    gpio_write(GPIO_EPD_RESET, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(200);

    EPD_WriteCmd(0xA2);
    gpio_set_output_en(GPIO_EPD_MOSI, 0);
    gpio_set_input_en(GPIO_EPD_MOSI, 1);
    EPD_ENABLE_WRITE_DATA();

    // Skip 1 dummy byte + 'offset' bytes, then capture 'count' bytes
    uint32_t skip = (uint32_t)offset + 1UL;
    for (uint32_t i = 0; i < skip + count; i++) {
        if ((i & 0xFFU) == 0U) wd_clear();
        uint8_t v = 0U;
        for (uint8_t bit = 0; bit < 8U; bit++) {
            gpio_write(GPIO_EPD_CLK, 0);
            gpio_write(GPIO_EPD_CLK, 1);
            v = (uint8_t)((v << 1) | (gpio_read(GPIO_EPD_MOSI) ? 1U : 0U));
            gpio_write(GPIO_EPD_CLK, 0);
        }
        if (i >= skip) {
            out[i - skip] = v;
        }
    }
    gpio_set_output_en(GPIO_EPD_MOSI, 1);
    gpio_set_input_en(GPIO_EPD_MOSI, 0);
    gpio_write(GPIO_EPD_CS, 1);

    epd_hw_set_sleep();
    EPD_POWER_OFF();
    EPD_isolate_pins();
    return count;
}
#endif // defined(EPD_CTRL_UC8179)

#if defined(EPD_CTRL_UC8176)
static void uc8176_dbg_read_reg(uint8_t cmd, uint8_t *out, uint16_t len) {
    gpio_write(GPIO_EPD_CS, 0);
    EPD_ENABLE_WRITE_CMD();
    EPD_SPI_Write(cmd);
    gpio_set_output_en(GPIO_EPD_MOSI, 0);
    gpio_set_input_en(GPIO_EPD_MOSI, 1);
    EPD_ENABLE_WRITE_DATA();
    for (uint16_t i = 0; i < len; i++) {
        uint8_t v = 0U;
        for (uint8_t bit = 0; bit < 8U; bit++) {
            gpio_write(GPIO_EPD_CLK, 0);
            gpio_write(GPIO_EPD_CLK, 1);
            v = (uint8_t)((v << 1) | (gpio_read(GPIO_EPD_MOSI) ? 1U : 0U));
            gpio_write(GPIO_EPD_CLK, 0);
        }
        out[i] = v;
    }
    gpio_set_output_en(GPIO_EPD_MOSI, 1);
    gpio_set_input_en(GPIO_EPD_MOSI, 0);
    gpio_write(GPIO_EPD_CS, 1);
}

static uint8_t uc8176_dbg_read_tsc_temp_c(void) {
    EPD_WriteCmd(0x40);
    gpio_write(GPIO_EPD_CS, 1);
    EPD_CheckStatus(100);
    uint8_t raw = EPD_SPI_read();
    EPD_SPI_read();
    return raw;
}

static void uc8176_dbg_stream_kwr(uint8_t pat, uint8_t plane) {
    if (plane == 0U) {
        epd_hw_start_dtm1(); // 0x10: 0=Black, 1=White/Red
    } else {
        epd_hw_start_dtm2(); // 0x13: 0=Red, 1=Non-red
    }
    for (uint16_t y = 0; y < EPD_HEIGHT; y++) {
        wd_clear();
        for (uint16_t bx = 0; bx < EPD_LINE_BYTES; bx++) {
            uint8_t out_b = 0U;
            uint16_t x0 = (uint16_t)(bx * 8U);
            for (uint8_t bit = 0; bit < 8U; bit++) {
                uint8_t c = dbg_pat_pixel(pat, (uint16_t)(x0 + bit), y);
                uint8_t v;
                if (plane == 0U) {
                    v = (c == 1U) ? 0U : 1U;
                } else {
                    v = (c == 2U) ? 0U : 1U;
                }
                out_b = (uint8_t)((out_b << 1) | v);
            }
            EPD_WriteData(out_b);
        }
    }
}

static void uc8176_dbg_stream_kw(uint8_t pat, bool is_old_plane, bool fill_white) {
    if (is_old_plane) {
        epd_hw_start_bw_old(); // 0x10
    } else {
        epd_hw_start_bw_new(); // 0x13
    }
    for (uint16_t y = 0; y < EPD_HEIGHT; y++) {
        wd_clear();
        for (uint16_t bx = 0; bx < EPD_LINE_BYTES; bx++) {
            if (fill_white) {
                EPD_WriteData(0xFFU);
                continue;
            }
            uint8_t out_b = 0U;
            uint16_t x0 = (uint16_t)(bx * 8U);
            for (uint8_t bit = 0; bit < 8U; bit++) {
                uint8_t c = dbg_pat_pixel(pat, (uint16_t)(x0 + bit), y);
                // KW RAM: 0=Black, 1=White
                uint8_t v = (c == 1U) ? 0U : 1U;
                out_b = (uint8_t)((out_b << 1) | v);
            }
            EPD_WriteData(out_b);
        }
    }
}

static void uc8176_dbg_stream_selective(uint8_t pat, bool is_old_plane) {
    if (is_old_plane) {
        epd_hw_start_bw_old(); // 0x10 (OLD)
    } else {
        epd_hw_start_bw_new(); // 0x13 (NEW)
    }
    for (uint16_t y = 0; y < EPD_HEIGHT; y++) {
        wd_clear();
        for (uint16_t bx = 0; bx < EPD_LINE_BYTES; bx++) {
            uint8_t out_b = 0U;
            uint16_t x0 = (uint16_t)(bx * 8U);
            for (uint8_t bit = 0; bit < 8U; bit++) {
                uint16_t x = (uint16_t)(x0 + bit);
                bool in_dirty = (x >= 240U && y < 80U) || (x >= 200U && y >= 140U);
                uint8_t v = 1U; // HOLD outside: (OLD=1, NEW=1) -> 0x21 LUTWW
                if (in_dirty) {
                    uint8_t c = dbg_pat_pixel(pat, x, y);
                    // UC8176 KW DDX=01: W=(OLD=0,NEW=1) 0x22, B=(OLD=1,NEW=0) 0x23, R=(OLD=0,NEW=0) 0x24
                    if (is_old_plane) {
                        v = (c == 1U) ? 1U : 0U;
                    } else {
                        v = (c == 0U) ? 1U : 0U;
                    }
                }
                out_b = (uint8_t)((out_b << 1) | v);
            }
            EPD_WriteData(out_b);
        }
    }
}

bool epd_debug_uc8176_refresh(const uint8_t *cfg, uint16_t len) {
    if (!cfg || len < 320U || epd_is_busy()) {
        return false;
    }

    uint8_t flags         = cfg[0];
    uint8_t pat           = cfg[1];
    uint8_t old_pat       = cfg[2];
    uint8_t pll_val       = cfg[3];
    uint8_t timeout_s     = cfg[4] ? cfg[4] : (uint8_t)EPD_REFRESH_TIMEOUT_S;
    uint8_t psr_val       = cfg[5];
    uint8_t compiled_mode = cfg[6];
    uint8_t lut_len_mode  = cfg[7];
    uint8_t extra_flags   = cfg[19];

    if (timeout_s < 5U) timeout_s = 5U;
    if (timeout_s > 60U) timeout_s = 60U;

    bool kw_mode        = (flags & 0x01U) != 0U;
    bool override_pwr   = (flags & 0x02U) != 0U;
    bool override_vcom  = (flags & 0x04U) != 0U;
    bool override_tcon  = (flags & 0x08U) != 0U;
    bool use_compiled   = (flags & 0x10U) != 0U;
    bool partial_diff   = (flags & 0x20U) != 0U;
    bool selective_mode = (flags & 0x40U) != 0U;
    bool override_cdi   = (flags & 0x80U) != 0U;
    bool override_btst  = (extra_flags & 0x01U) != 0U;
    bool psr_two_bytes  = (extra_flags & 0x02U) != 0U;

    epd_refresh_mode_t mode = EPD_REFRESH_FAST_BWR;
    if (use_compiled) {
        if (compiled_mode == 0U) mode = EPD_REFRESH_FULL_BWR;
        else if (compiled_mode == 1U) mode = EPD_REFRESH_FAST_BWR;
        else if (compiled_mode == 2U) mode = EPD_REFRESH_FAST_BW;
        else if (compiled_mode == 3U) mode = EPD_REFRESH_PARTIAL_BW;
        else if (compiled_mode == 4U) mode = EPD_REFRESH_SELECTIVE_BW;
        else if (compiled_mode == 5U) mode = EPD_REFRESH_SELECTIVE_BW_FAST;
        else mode = EPD_REFRESH_SELECTIVE_BWR;
        kw_mode = (mode != EPD_REFRESH_FULL_BWR && mode != EPD_REFRESH_FAST_BWR);
        if (mode == EPD_REFRESH_PARTIAL_BW) partial_diff = true;
        if (mode == EPD_REFRESH_SELECTIVE_BW ||
            mode == EPD_REFRESH_SELECTIVE_BW_FAST ||
            mode == EPD_REFRESH_SELECTIVE_BWR) {
            selective_mode = true;
        }
    }

    s_refresh_min_ticks = (use_compiled && mode == EPD_REFRESH_FULL_BWR) ? (10UL * 32000UL) : 6400UL;
    s_refresh_timeout_ticks = (uint32_t)timeout_s * 32000UL;
    epd_update_state = 1;
    s_refresh_start_32k = pm_get_32k_tick();

    EPD_init_pins();
    EPD_POWER_ON();
    epd_delay_ms(5);

    if (use_compiled) {
        epd_hw_init_panel(mode, &epd_temperature);
    } else {
        epd_delay_ms(10);
        gpio_write(GPIO_EPD_RESET, 0);
        epd_delay_ms(10);
        gpio_write(GPIO_EPD_RESET, 1);
        epd_delay_ms(10);
        EPD_CheckStatus(200);

        if (override_pwr) {
            EPD_WriteCmd(0x01);
            EPD_WriteData(cfg[8]);
            EPD_WriteData(cfg[9]);
            EPD_WriteData(cfg[10]);
            EPD_WriteData(cfg[11]);
            EPD_WriteData(cfg[12]);
        }

        if (override_btst) {
            EPD_WriteCmd(0x06);
            EPD_WriteData(cfg[16]);
            EPD_WriteData(cfg[17]);
            EPD_WriteData(cfg[18]);
        }

        EPD_WriteCmd(0x04);
        gpio_write(GPIO_EPD_CS, 1);
        epd_delay_ms(10);
        EPD_CheckStatus(500);

        uint8_t raw_temp = uc8176_dbg_read_tsc_temp_c();
        if (raw_temp > 0U && raw_temp <= 80U) {
            epd_temperature = raw_temp;
        }

        EPD_WriteCmd(0x00);
        EPD_WriteData(psr_val ? psr_val : (kw_mode ? 0x3FU : 0x2FU));
        if (psr_two_bytes) {
            EPD_WriteData(0x0DU);
        }

        EPD_WriteCmd(0x30);
        EPD_WriteData(pll_val ? pll_val : 0x3CU);

        EPD_WriteCmd(0x61);
        EPD_WriteData(0x01);
        EPD_WriteData(0x90);
        EPD_WriteData(0x01);
        EPD_WriteData(0x2C);

        if (override_vcom) {
            EPD_WriteCmd(0x82);
            EPD_WriteData(cfg[13]);
        }

        if (override_tcon) {
            EPD_WriteCmd(0x60);
            EPD_WriteData(cfg[14]);
        }

        EPD_WriteCmd(0x50);
        EPD_WriteData(override_cdi ? cfg[15] : (kw_mode ? 0xD7U : 0x77U));

        if (lut_len_mode == 1U) {
            // 42B (6 groups x 7B) on 0x20..0x24
            EPD_WriteCmdBuf(0x20, &cfg[20], 42);
            EPD_WriteCmdBuf(0x21, &cfg[80], 42);
            EPD_WriteCmdBuf(0x22, &cfg[140], 42);
            EPD_WriteCmdBuf(0x23, &cfg[200], 42);
            EPD_WriteCmdBuf(0x24, &cfg[260], 42);
        } else if (lut_len_mode == 2U) {
            // 59B (56B + 3B XON at cfg[76..78]) on 0x20, 56B on 0x21..0x24
            EPD_WriteCmdBuf(0x20, &cfg[20], 59);
            EPD_WriteCmdBuf(0x21, &cfg[80], 56);
            EPD_WriteCmdBuf(0x22, &cfg[140], 56);
            EPD_WriteCmdBuf(0x23, &cfg[200], 56);
            EPD_WriteCmdBuf(0x24, &cfg[260], 56);
        } else if (lut_len_mode == 3U) {
            // 45B (42B + 3B XON at cfg[62..64]) on 0x20, 42B on 0x21..0x24
            EPD_WriteCmdBuf(0x20, &cfg[20], 45);
            EPD_WriteCmdBuf(0x21, &cfg[80], 42);
            EPD_WriteCmdBuf(0x22, &cfg[140], 42);
            EPD_WriteCmdBuf(0x23, &cfg[200], 42);
            EPD_WriteCmdBuf(0x24, &cfg[260], 42);
        } else {
            // Default 0: 56B (8 groups x 7B) on 0x20..0x24
            EPD_WriteCmdBuf(0x20, &cfg[20], 56);
            EPD_WriteCmdBuf(0x21, &cfg[80], 56);
            EPD_WriteCmdBuf(0x22, &cfg[140], 56);
            EPD_WriteCmdBuf(0x23, &cfg[200], 56);
            EPD_WriteCmdBuf(0x24, &cfg[260], 56);
        }
        gpio_write(GPIO_EPD_CS, 1);
    }

    if (selective_mode) {
        uc8176_dbg_stream_selective(pat, true);
        uc8176_dbg_stream_selective(pat, false);
    } else if (kw_mode) {
        uc8176_dbg_stream_kw(old_pat, true, !partial_diff);
        uc8176_dbg_stream_kw(pat, false, false);
    } else {
        uc8176_dbg_stream_kwr(pat, 0U);
        uc8176_dbg_stream_kwr(pat, 1U);
    }

    if (use_compiled) {
        epd_hw_trigger_refresh(mode, &epd_temperature);
    } else {
        EPD_WriteCmd(0x12);
        gpio_write(GPIO_EPD_CS, 1);
        uint32_t t0 = (uint32_t)clock_time();
        while (!EPD_IS_BUSY() && !clock_time_exceed(t0, 200000UL)) {
            epd_delay_ms(1);
        }
    }

    epd_update_state = 1;
    s_refresh_start_32k = pm_get_32k_tick();
    s_prev_bw_valid = false;
    return true;
}

uint16_t epd_debug_uc8176_read_info(uint8_t *out, uint16_t max_len) {
    if (!out || max_len < 82U || epd_is_busy()) {
        return 0U;
    }

    EPD_init_pins();
    EPD_POWER_ON();
    epd_delay_ms(5);

    epd_delay_ms(10);
    gpio_write(GPIO_EPD_RESET, 0);
    epd_delay_ms(10);
    gpio_write(GPIO_EPD_RESET, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(200);

    // [0..2] 0x70 REV, [3] pre-PON 0x71 FLG, [4] 0x40 TSC temp, [5] post-PON 0x71 FLG,
    // [6..77] OTP 0x000..0x047 (after skipping 1 dummy byte)
    uc8176_dbg_read_reg(0x70, &out[0], 3U);
    uc8176_dbg_read_reg(0x71, &out[3], 1U);

    EPD_WriteCmd(0x04);
    gpio_write(GPIO_EPD_CS, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(500);

    out[4] = uc8176_dbg_read_tsc_temp_c();
    uc8176_dbg_read_reg(0x71, &out[5], 1U);

    if (out[4] > 0U && out[4] <= 80U) {
        epd_temperature = out[4];
    }

    uint8_t dummy_and_otp[73];
    uc8176_dbg_read_reg(0xA2, dummy_and_otp, sizeof(dummy_and_otp));
    memcpy(&out[6], &dummy_and_otp[1], 72U);

    epd_hw_set_sleep();
    EPD_POWER_OFF();
    EPD_isolate_pins();
    return 78U;
}

uint16_t epd_debug_uc8176_read_otp(uint16_t offset, uint8_t *out, uint16_t count) {
    if (!out || count == 0U || count > 256U || (uint32_t)offset + count > 4096UL || epd_is_busy()) {
        return 0U;
    }

    EPD_init_pins();
    EPD_POWER_ON();
    epd_delay_ms(5);

    epd_delay_ms(10);
    gpio_write(GPIO_EPD_RESET, 0);
    epd_delay_ms(10);
    gpio_write(GPIO_EPD_RESET, 1);
    epd_delay_ms(10);
    EPD_CheckStatus(200);

    gpio_write(GPIO_EPD_CS, 0);
    EPD_ENABLE_WRITE_CMD();
    EPD_SPI_Write(0xA2);
    gpio_set_output_en(GPIO_EPD_MOSI, 0);
    gpio_set_input_en(GPIO_EPD_MOSI, 1);
    EPD_ENABLE_WRITE_DATA();

    // 1 dummy byte + skip 'offset' bytes, then capture 'count' bytes
    uint32_t skip = (uint32_t)offset + 1UL;
    for (uint32_t i = 0; i < skip + count; i++) {
        if ((i & 0xFFU) == 0U) wd_clear();
        uint8_t v = 0U;
        for (uint8_t bit = 0; bit < 8U; bit++) {
            gpio_write(GPIO_EPD_CLK, 0);
            gpio_write(GPIO_EPD_CLK, 1);
            v = (uint8_t)((v << 1) | (gpio_read(GPIO_EPD_MOSI) ? 1U : 0U));
            gpio_write(GPIO_EPD_CLK, 0);
        }
        if (i >= skip) {
            out[i - skip] = v;
        }
    }
    gpio_set_output_en(GPIO_EPD_MOSI, 1);
    gpio_set_input_en(GPIO_EPD_MOSI, 0);
    gpio_write(GPIO_EPD_CS, 1);

    epd_hw_set_sleep();
    EPD_POWER_OFF();
    EPD_isolate_pins();
    return count;
}
#endif // defined(EPD_CTRL_UC8176)
#endif // DEBUG_PROTO && (defined(EPD_CTRL_UC8151) || defined(EPD_CTRL_SSD1680) || defined(EPD_CTRL_SSD1683) || defined(EPD_CTRL_UC8179) || defined(EPD_CTRL_UC8176))
