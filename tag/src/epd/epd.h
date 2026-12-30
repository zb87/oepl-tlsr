#ifndef _EPD_H_
#define _EPD_H_

#include <stdbool.h>
#include <stdint.h>
#include "epd_splash.h"

extern uint8_t epd_update_state;
extern uint8_t epd_temperature;

void epd_init(void);
void epd_restore_retention_pins(void);
bool epd_is_busy(void);
uint32_t epd_get_sleep_hint_ms(bool *arm_busy_wakeup_out);
uint8_t epd_get_temp(void);
uint8_t epd_state_handler(void);
void epd_set_sleep(void);
void epd_wait_finish(void);

// Rotating flash image staging & cache helpers
bool epd_stage_try_cached(uint64_t data_ver, uint32_t data_size, uint8_t data_type, uint8_t lut);
bool epd_stage_begin(uint64_t data_ver, uint32_t data_size, uint8_t data_type, uint8_t lut);
bool epd_stage_write_block(uint8_t block_id, const uint8_t *data, uint16_t len);
bool epd_stage_commit_and_display(void);

// Display splash/info screen
void epd_display_splash(const epd_splash_info_t *info);

#if DEBUG_PROTO && defined(EPD_CTRL_UC8151)
// On-the-fly UC8151 / IL0373 waveform tuning & OTP inspection helpers
bool epd_debug_uc8151_refresh(const uint8_t *cfg, uint16_t len);
uint16_t epd_debug_uc8151_read_info(uint8_t *out, uint16_t max_len);
uint16_t epd_debug_uc8151_read_otp(uint16_t offset, uint8_t *out, uint16_t count);
uint16_t epd_debug_uc8151_sleep_probe(const uint8_t *cfg, uint16_t len, uint8_t *out, uint16_t max_len);
#endif

#if DEBUG_PROTO && defined(EPD_CTRL_SSD1680)
// On-the-fly SSD1680 waveform tuning & OTP inspection helpers
bool epd_debug_ssd1680_refresh(const uint8_t *cfg, uint16_t len);
uint16_t epd_debug_ssd1680_read_otp(uint8_t *out, uint16_t max_len);
uint16_t epd_debug_ssd1680_sleep_probe(const uint8_t *cfg, uint16_t len, uint8_t *out, uint16_t max_len);
bool epd_debug_ssd1680_skip_nfc_sleep(void);
#endif

#if DEBUG_PROTO && defined(EPD_CTRL_SSD1683)
// On-the-fly SSD1683 waveform tuning & OTP inspection helpers
bool epd_debug_ssd1683_refresh(const uint8_t *cfg, uint16_t len);
uint16_t epd_debug_ssd1683_read_otp(uint8_t *out, uint16_t max_len);
uint16_t epd_debug_ssd1683_sleep_probe(const uint8_t *cfg, uint16_t len, uint8_t *out, uint16_t max_len);
#endif

#if DEBUG_PROTO && defined(EPD_CTRL_UC8179)
// On-the-fly UC8179 / 1-byte-CDI waveform tuning & controller info helpers
bool epd_debug_uc8179_refresh(const uint8_t *cfg, uint16_t len);
bool epd_debug_uc8179_partial_window(const uint8_t *buf, uint16_t len, uint8_t *flg_out);
uint16_t epd_debug_uc8179_read_info(uint8_t *out, uint16_t max_len);
uint16_t epd_debug_uc8179_read_otp(uint16_t offset, uint8_t *out, uint16_t count);
uint16_t epd_debug_uc8179_probe_ptl(uint8_t *out, uint16_t max_len);
uint16_t epd_debug_uc8179_sleep_probe(const uint8_t *cfg, uint16_t len, uint8_t *out, uint16_t max_len);
#endif

#if DEBUG_PROTO && defined(EPD_CTRL_UC8176)
// On-the-fly UC8176 waveform tuning & OTP inspection helpers
bool epd_debug_uc8176_refresh(const uint8_t *cfg, uint16_t len);
uint16_t epd_debug_uc8176_read_info(uint8_t *out, uint16_t max_len);
uint16_t epd_debug_uc8176_read_otp(uint16_t offset, uint8_t *out, uint16_t count);
#endif

#endif // _EPD_H_
