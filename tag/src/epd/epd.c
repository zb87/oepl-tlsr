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
#ifndef GPIO_EPD_PWR_ENABLE
    // Always-powered EPD: ensure controller enters deep sleep even if splash is skipped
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
    } else if (mode == EPD_REFRESH_FAST_BWR) {
        s_refresh_min_ticks = 6400UL; // 200 ms minimum before checking BUSY release
#if DEBUG_SWS_ENABLED
        s_refresh_timeout_ticks = 25UL * 32000UL;
#else
        s_refresh_timeout_ticks = 15UL * 32000UL;
#endif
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
    if (mode != EPD_REFRESH_FULL_BWR) return true;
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

    bool is_g5 = (s_pending_type == DATATYPE_IMG_G5);
    oepl_g5_header_t g5_hdr;
    bool has_color_plane = false;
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

    uint32_t t_init0 = pm_get_32k_tick();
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
