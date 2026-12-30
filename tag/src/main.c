#include <string.h>

#include "board_config.h"
#include "battery.h"
#include "debug_proto.h"
#include "debug_uart.h"
#include "epd/epd.h"
#include "epd/epd_spi.h"
#include "ext_flash.h"
#include "flash_hal.h"
#include "led.h"
#include "nfc_wake.h"
#include "oepl_proto.h"
#include "oepl_tag.h"
#include "ota_flash.h"
#include "radio_802154.h"
#include "settings.h"

#include "proj/common/compiler.h"
#include "platform/chip_8258/driver_8258.h"
#include "platform/chip_8258/gpio_default.h"

#define MAX_SLEEP_CHUNK_S 3600UL
#define RET_LAYOUT_MAGIC  0x4F45504CUL

_attribute_custom_bss_ static uint8_t s_block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];

RAM static uint32_t       s_ret_magic = 0;
RAM static uint32_t       s_ret_fw_ver = 0;
RAM static oepl_tag_ctx_t s_tag_ctx;
RAM static uint32_t s_sleep_remaining_s = 0;
RAM static uint32_t s_last_sleep_s = 0;
RAM static bool     s_indefinite_sleep = false;
RAM static bool     s_pending_splash = false;

static uint32_t s_ms_accum = 0;
static uint32_t s_rem_ticks = 0;
static uint32_t s_last_tick = 0;

static uint32_t hal_millis(void) {
    uint32_t now = (uint32_t)clock_time();
    uint32_t delta = now - s_last_tick;
    s_last_tick = now;
    s_rem_ticks += delta;
    if (s_rem_ticks >= 16000UL) {
        uint32_t add = s_rem_ticks / 16000UL;
        s_ms_accum += add;
        s_rem_ticks -= add * 16000UL;
    }
    return s_ms_accum;
}

static void hal_delay_ms(uint32_t ms) {
    if (ms >= 5UL) {
        (void)hal_millis();
        radio_hw_suspend_pause();
        uint32_t sleep_rem = ms - 2UL;
        while (sleep_rem > 0UL) {
            wd_clear();
            uint32_t chunk = (sleep_rem > 1000UL) ? 1000UL : sleep_rem;
            if (chunk >= 5UL) {
                uint32_t wake_tick = (uint32_t)clock_time() + chunk * CLOCK_16M_SYS_TIMER_CLK_1MS;
                unsigned char r = irq_disable();
                cpu_sleep_wakeup(SUSPEND_MODE, PM_WAKEUP_TIMER, wake_tick);
                irq_restore(r);
            } else {
                sleep_us(chunk * 1000UL);
            }
            sleep_rem -= chunk;
        }
        radio_hw_suspend_resume_rx();
        s_ms_accum += ms;
        s_last_tick = (uint32_t)clock_time();
        return;
    }
    uint32_t start = hal_millis();
    while ((hal_millis() - start) < ms) {
        wd_clear();
        sleep_us(500);
    }
}

static void hal_rf_sleep(void) {
    radio_hw_sleep();
}

static void hal_rf_wake(void) {
    radio_hw_init(s_tag_ctx.channel, s_tag_ctx.baseline_tx_dbm);
    irq_enable();
}

static void hal_wd_clear(void) {
    wd_clear();
}

static int8_t hal_get_temp_c(void) {
    return (int8_t)epd_get_temp();
}

static void hal_save_ap_link(uint8_t ch, const uint8_t ap_mac[8]) {
    g_settings.ap_channel = ch;
    memcpy(g_settings.ap_mac, ap_mac, 8);
    settings_save();
}

static bool hal_image_cache_hit(uint64_t ver, uint32_t size, uint8_t datatype, uint8_t lut) {
    return epd_stage_try_cached(ver, size, datatype, lut);
}

static bool hal_image_stage_begin(uint64_t ver, uint32_t size, uint8_t datatype, uint8_t lut) {
    return epd_stage_begin(ver, size, datatype, lut);
}

static bool hal_image_stage_write_block(uint8_t block_id, const uint8_t *data, uint16_t len) {
    return epd_stage_write_block(block_id, data, len);
}

static bool hal_image_stage_commit(void) {
    return epd_stage_commit_and_display();
}

static void hal_cmd_reboot(void) {
    analog_write(0x7e, 0);
    analog_write(0x7f, 0);
    start_reboot();
}

static void hal_cmd_reset_settings(void) {
    settings_reset();
    s_pending_splash = true;
}

static void hal_cmd_deepsleep(void) {
    s_indefinite_sleep = true;
    s_sleep_remaining_s = 0;
}

static void hal_cmd_led_flash(const uint8_t *pattern, size_t len) {
    led_run_oepl_pattern(pattern, len);
}

static void hal_cmd_set_tx_power(int8_t dbm) {
    g_settings.tx_power_enc = (uint8_t)(OEPL_ADR_TX_POWER_OFFSET + dbm);
    settings_save();
}

static const oepl_tag_hal_t s_hal = {
    .rf_set_channel          = radio_hw_set_channel,
    .rf_set_tx_power         = radio_hw_set_tx_power,
    .rf_tx                   = radio_hw_tx_start,
    .rf_tx_busy              = radio_hw_tx_busy,
    .rf_rx                   = radio_hw_rx_dequeue,
    .rf_sleep                = hal_rf_sleep,
    .rf_wake                 = hal_rf_wake,
    .rf_cca_clear            = radio_hw_cca_clear,
    .millis                  = hal_millis,
    .delay_ms                = hal_delay_ms,
    .watchdog_clear          = hal_wd_clear,
    .get_battery_mv          = battery_get_mv,
    .get_temperature_c       = hal_get_temp_c,
    .save_ap_link            = hal_save_ap_link,
    .image_cache_hit         = hal_image_cache_hit,
    .image_stage_begin       = hal_image_stage_begin,
    .image_stage_write_block = hal_image_stage_write_block,
    .image_stage_commit      = hal_image_stage_commit,
    .ota_begin               = ota_begin,
    .ota_write_block         = ota_write_block,
    .ota_verify              = ota_finalize_and_verify,
    .ota_abort               = ota_abort,
    .ota_activate_and_reboot = ota_activate_and_reboot,
    .on_cmd_reboot           = hal_cmd_reboot,
    .on_cmd_reset_settings   = hal_cmd_reset_settings,
    .on_cmd_deepsleep        = hal_cmd_deepsleep,
    .on_cmd_led_flash        = hal_cmd_led_flash,
    .on_cmd_set_tx_power     = hal_cmd_set_tx_power,
    .on_debug_cmd            = debug_proto_handle_cmd,
    .on_debug_stream_begin   = debug_proto_handle_stream_begin,
    .on_debug_stream_block   = debug_proto_handle_stream_block,
    .on_debug_stream_commit  = debug_proto_handle_stream_commit,
    .on_flush_return_data    = debug_proto_flush,
};

_attribute_ram_code_ void irq_handler(void) {
    uint16_t src_rf = rf_irq_src_get();
    if (src_rf & FLD_RF_IRQ_TX) {
        rf_irq_clr_src(FLD_RF_IRQ_TX);
        radio_hw_tx_irq();
    }
    if (src_rf & FLD_RF_IRQ_RX) {
        rf_irq_clr_src(FLD_RF_IRQ_RX);
        radio_hw_rx_irq();
    }
}

static void render_splash_now(void) {
    epd_splash_info_t info;
    memcpy(info.mac, s_tag_ctx.self_mac, 8);
    info.channel = s_tag_ctx.channel;
    info.ap_linked = s_tag_ctx.ap_linked;
    info.nfc_present = nfc_wake_is_present();
    info.active_bank = ota_get_active_bank();
    info.battery_mv = battery_get_mv();
    info.temp_c = epd_get_temp();
    info.refresh_count = g_settings.refresh_count;
    epd_display_splash(&info);
}

static void enter_retention_sleep(uint32_t sleep_s) {
    radio_hw_sleep();
    ext_flash_sleep();
#if DEBUG_PROTO && defined(EPD_CTRL_SSD1680)
    bool skip_nfc = epd_debug_ssd1680_skip_nfc_sleep();
    if (!skip_nfc) {
        nfc_wake_arm_sleep();
    }
#else
    nfc_wake_arm_sleep();
#endif

    SleepWakeupSrc_TypeDef wake_src = (SleepWakeupSrc_TypeDef)(PM_WAKEUP_TIMER);
#if DEBUG_PROTO && defined(EPD_CTRL_SSD1680)
    if (nfc_wake_is_present() && !skip_nfc) {
        wake_src = (SleepWakeupSrc_TypeDef)(wake_src | PM_WAKEUP_PAD);
    }
#else
    if (nfc_wake_is_present()) {
        wake_src = (SleepWakeupSrc_TypeDef)(wake_src | PM_WAKEUP_PAD);
    }
#endif

    // Keep digital GPIO outputs (EPD RESET#, CS#, power gate) latched
    // in SUSPEND_MODE while the display controller is actively refreshing.
    if (epd_is_busy()) {
        bool arm_busy = false;
        uint32_t hint_ms = epd_get_sleep_hint_ms(&arm_busy);
        if (hint_ms == 0UL) {
            return;
        }
        if (arm_busy) {
            wake_src = (SleepWakeupSrc_TypeDef)(wake_src | PM_WAKEUP_PAD);
            cpu_set_gpio_wakeup(GPIO_EPD_BUSY, EPD_BUSY_WAKEUP_LEVEL, 1);
        } else {
            cpu_set_gpio_wakeup(GPIO_EPD_BUSY, EPD_BUSY_WAKEUP_LEVEL, 0);
        }
        uint32_t wake_tick = (uint32_t)clock_time() + hint_ms * CLOCK_16M_SYS_TIMER_CLK_1MS;
        unsigned char r = irq_disable();
        cpu_sleep_wakeup(SUSPEND_MODE, wake_src, wake_tick);
        irq_restore(r);
        cpu_set_gpio_wakeup(GPIO_EPD_BUSY, EPD_BUSY_WAKEUP_LEVEL, 0);
        if (nfc_wake_is_present() && nfc_wake_check_and_clear()) {
            s_sleep_remaining_s = 0;
            s_indefinite_sleep = false;
        }
        s_last_tick = (uint32_t)clock_time();
        return;
    }

    cpu_set_gpio_wakeup(GPIO_EPD_BUSY, EPD_BUSY_WAKEUP_LEVEL, 0);

    if (s_indefinite_sleep) {
        if (nfc_wake_is_present()) {
            cpu_sleep_wakeup(DEEPSLEEP_MODE, PM_WAKEUP_PAD, 0);
        } else {
            cpu_sleep_wakeup(SHUTDOWN_MODE, 0, 0);
        }
        return;
    }

    if (sleep_s == 0UL) {
        return;
    }

    if (sleep_s <= 60UL) {
        uint32_t wake_tick = (uint32_t)clock_time() + sleep_s * 1000UL * CLOCK_16M_SYS_TIMER_CLK_1MS;
        cpu_sleep_wakeup(DEEPSLEEP_MODE_RET_SRAM_LOW16K, wake_src, wake_tick);
    } else {
        pm_long_sleep_wakeup(DEEPSLEEP_MODE_RET_SRAM_LOW16K, wake_src, sleep_s * 32000UL);
    }
}

int main(void) {
    cpu_wakeup_init();
    bool is_retention = (pm_get_mcu_status() == MCU_STATUS_DEEPRET_BACK);

    clock_init(SYS_CLK_TYPE);
    if (is_retention && (s_ret_magic != RET_LAYOUT_MAGIC || s_ret_fw_ver != FILE_VERSION)) {
        // Prior firmware called start_reboot() without clearing deep-retention analog flags
        // (0x7e/0x7f), causing cstartup to skip COPY_DATA/ZERO_BSS across a firmware change.
        // Clear both flags and soft-reboot once into a clean cold boot.
        analog_write(0x7e, 0);
        analog_write(0x7f, 0);
        start_reboot();
    }
    reg_clk_en0 = DEBUG_UART_ENABLED ? FLD_CLK0_UART_EN : 0;
    if (!is_retention || DEBUG_SWS_ENABLED) {
        reg_clk_en0 |= FLD_CLK0_SWIRE_EN;
    }
    reg_clk_en1 &= ~FLD_CLK1_AES_EN;
    reg_clk_en2 &= ~(FLD_CLK2_AIF_EN | FLD_CLK2_AUD_EN | FLD_CLK2_DFIFO_EN);

    gpio_init(!is_retention);
    s_last_tick = (uint32_t)clock_time();

    wd_set_interval_ms(4000);
    wd_start();

    uint8_t wakeup_reason = WAKEUP_REASON_TIMED;

    if (!is_retention) {
        flash_unlock();

        clock_32k_init(CLK_32K_RC);
        rc_32k_cal();
        pm_select_internal_32k_rc();

        bool had_cfg = settings_load();
        // SWS programmer attach window
        WaitMs(had_cfg ? 250 : 1500);

        debug_uart_init();
        DEBUG_LOG("BOOT", "TLSR-OEPL %s (hwType 0x%02X)", DEV_NAME, OEPL_HW_TYPE);

        led_init();
        battery_init();
        ext_flash_init();
        epd_init();
        bool nfc_ok = nfc_wake_init(true);

        uint8_t self_mac[8];
        radio_hw_get_mac(self_mac);

        oepl_tag_init(&s_tag_ctx, self_mac, OEPL_HW_TYPE, OEPL_TAG_SW_VERSION,
                      (uint8_t)((nfc_ok ? CAP_NFC_WAKE : 0U) |
                                CAP_SUPPORTS_COMPRESSION |
                                (EPD_SUPPORTS_SELECTIVE_G5 ? CAP_SUPPORTS_SELECTIVE : 0U)),
                      g_settings.ap_channel, g_settings.ap_mac, g_settings.current_ver);
        oepl_tag_set_image_type(&s_tag_ctx, IMAGE_TYPE);
        if (g_settings.tx_power_enc >= (uint8_t)(OEPL_ADR_TX_POWER_OFFSET + OEPL_TX_POWER_MIN_DBM) &&
            g_settings.tx_power_enc <= (uint8_t)(OEPL_ADR_TX_POWER_OFFSET + OEPL_TX_POWER_MAX_DBM)) {
            oepl_tag_set_tx_power(&s_tag_ctx, (int8_t)((int)g_settings.tx_power_enc - OEPL_ADR_TX_POWER_OFFSET));
        }

        led_blink(LED_GREEN, 60);
        wakeup_reason = had_cfg ? WAKEUP_REASON_BOOT : WAKEUP_REASON_FIRSTBOOT;
        s_sleep_remaining_s = 0;
        s_last_sleep_s = 0;
        s_indefinite_sleep = false;
        s_pending_splash = true;
        s_ret_magic = RET_LAYOUT_MAGIC;
        s_ret_fw_ver = FILE_VERSION;
        debug_proto_init();
    } else {
        debug_uart_init();
        led_restore_retention();
        epd_restore_retention_pins();

        if (nfc_wake_is_present() && nfc_wake_check_and_clear()) {
            wakeup_reason = WAKEUP_REASON_NFC;
            s_sleep_remaining_s = 0;
            s_indefinite_sleep = false;
        }
    }

    while (1) {
        wd_clear();

        if (epd_is_busy()) {
            epd_state_handler();
            if (epd_is_busy()) {
                enter_retention_sleep(0UL);
                continue;
            }
        }

        if (s_sleep_remaining_s > 0UL || s_indefinite_sleep) {
            if (s_indefinite_sleep) {
                enter_retention_sleep(MAX_SLEEP_CHUNK_S);
                continue;
            }
            uint32_t chunk_s = (s_sleep_remaining_s > MAX_SLEEP_CHUNK_S) ? MAX_SLEEP_CHUNK_S : s_sleep_remaining_s;
            s_sleep_remaining_s -= chunk_s;
            enter_retention_sleep(chunk_s);
            continue;
        }

        // Active RF check-in cycle
        debug_proto_set_context(&s_tag_ctx, &s_hal);
        radio_hw_init(s_tag_ctx.channel, s_tag_ctx.baseline_tx_dbm);
        irq_enable();

        oepl_cycle_result_t res = oepl_tag_run_cycle(&s_tag_ctx, &s_hal, wakeup_reason, s_block_buf);
        radio_hw_sleep();
        DEBUG_LOG("TAG", "cycle chk=%u upd=%u next=%lu last=%lu off=%lu scan=%lu cca=%lu/%u",
                  res.checked_in ? 1U : 0U, res.image_updated ? 1U : 0U,
                  (unsigned long)res.next_checkin_sec,
                  (unsigned long)s_tag_ctx.last_checkin_sec,
                  (unsigned long)s_tag_ctx.offline_sec,
                  (unsigned long)s_tag_ctx.scan_misses,
                  (unsigned long)s_tag_ctx.cca_backoffs,
                  (unsigned)s_tag_ctx.cca_forced_tx);
        wakeup_reason = WAKEUP_REASON_TIMED;

        if (s_pending_splash && !res.image_updated && !res.deepsleep_requested) {
            s_pending_splash = false;
            render_splash_now();
        } else {
            s_pending_splash = false;
        }

        if (res.deepsleep_requested) {
            s_indefinite_sleep = true;
            s_sleep_remaining_s = 0;
            s_last_sleep_s = 0;
            enter_retention_sleep(MAX_SLEEP_CHUNK_S);
            continue;
        }

        if (epd_is_busy()) {
            uint32_t next_s = oepl_post_refresh_sleep_sec(res.image_updated || res.debug_handled,
                                                          res.next_checkin_sec);
            s_sleep_remaining_s = debug_proto_apply_sleep_override(next_s, s_last_sleep_s);
            s_last_sleep_s = 0;
            enter_retention_sleep(0UL);
            continue;
        }

        uint32_t total_s = debug_proto_apply_sleep_override(res.next_checkin_sec, s_last_sleep_s);
        s_last_sleep_s = total_s;
        uint32_t first_chunk_s = (total_s > MAX_SLEEP_CHUNK_S) ? MAX_SLEEP_CHUNK_S : total_s;
        s_sleep_remaining_s = total_s - first_chunk_s;
        enter_retention_sleep(first_chunk_s);
    }

    return 0;
}
