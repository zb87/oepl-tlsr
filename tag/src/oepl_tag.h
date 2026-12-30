#ifndef _OEPL_TAG_H_
#define _OEPL_TAG_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "oepl_proto.h"

#ifdef __cplusplus
extern "C" {
#endif

// Channels scanned in priority order
#define OEPL_NUM_CHANNELS 6

// Check-in retry and AP scanning recovery timing (seconds)
#define OEPL_DEFAULT_CHECKIN_SEC       40UL
#define OEPL_RETRY_MIN_INTERVAL_SEC    5UL
#define OEPL_RETRY_MAX_INTERVAL_SEC    40UL
#define OEPL_OFFLINE_SCAN_THRESHOLD_S  300UL
#define OEPL_SCAN_BACKOFF_BASE_SEC     40UL
#define OEPL_SCAN_BACKOFF_STEPS        3UL
#define OEPL_SCAN_BACKOFF_MAX_SEC      1800UL

// Pre-TX Clear Channel Assessment (CCA) & randomized backoff profiles
#define OEPL_CCA_ASYNC_MAX_BACKOFFS    4U
#define OEPL_CCA_ASYNC_MIN_MS          50UL
#define OEPL_CCA_ASYNC_MAX_MS          150UL

#define OEPL_CCA_SCAN_MAX_BACKOFFS     2U
#define OEPL_CCA_SCAN_MIN_MS           40UL
#define OEPL_CCA_SCAN_MAX_MS           120UL

#define OEPL_CCA_SYNC_MAX_BACKOFFS     2U
#define OEPL_CCA_SYNC_MIN_MS           2UL
#define OEPL_CCA_SYNC_MAX_MS           4UL

typedef enum {
    OEPL_STAGE_IMAGE = 0,
    OEPL_STAGE_OTA   = 1,
} oepl_stage_target_t;

typedef struct {
    // Radio HAL
    void     (*rf_set_channel)(uint8_t ch);
    void     (*rf_set_tx_power)(int8_t dbm);
    bool     (*rf_tx)(const uint8_t *mpdu, uint8_t len);
    bool     (*rf_tx_busy)(void);
    uint8_t  (*rf_rx)(uint8_t *mpdu_out, uint8_t max_len, int8_t *rssi_out, uint8_t *lqi_out);
    void     (*rf_sleep)(void);
    void     (*rf_wake)(void);
    bool     (*rf_cca_clear)(void);

    // Time & sleep HAL
    uint32_t (*millis)(void);
    void     (*delay_ms)(uint32_t ms);
    void     (*watchdog_clear)(void);

    // Telemetry HAL
    uint16_t (*get_battery_mv)(void);
    int8_t   (*get_temperature_c)(void);

    // Storage & action callbacks
    void     (*save_ap_link)(uint8_t ch, const uint8_t ap_mac[8]);
    bool     (*image_cache_hit)(uint64_t ver, uint32_t size, uint8_t datatype, uint8_t lut);
    bool     (*image_stage_begin)(uint64_t ver, uint32_t size, uint8_t datatype, uint8_t lut);
    bool     (*image_stage_write_block)(uint8_t block_id, const uint8_t *data, uint16_t len);
    bool     (*image_stage_commit)(void);

    bool     (*ota_begin)(uint32_t size);
    bool     (*ota_write_block)(uint8_t block_id, const uint8_t *data, uint16_t len);
    bool     (*ota_verify)(uint32_t size);
    void     (*ota_abort)(void);
    void     (*ota_activate_and_reboot)(void);

    void     (*on_cmd_reboot)(void);
    void     (*on_cmd_reset_settings)(void);
    void     (*on_cmd_deepsleep)(void);
    void     (*on_cmd_led_flash)(const uint8_t *pattern, size_t len);
    void     (*on_cmd_set_tx_power)(int8_t dbm);

    // Optional debug protocol callbacks (DATATYPE_DEBUG_DATA = 0xD0 & PKT_TAG_RETURN_DATA)
    void     (*on_debug_cmd)(uint8_t opcode, uint64_t ver, const uint8_t *data, uint16_t len);
    bool     (*on_debug_stream_begin)(uint8_t opcode, uint64_t ver, uint32_t total_size);
    bool     (*on_debug_stream_block)(uint8_t opcode, uint64_t ver, uint8_t block_id, const uint8_t *data, uint16_t len);
    void     (*on_debug_stream_commit)(uint8_t opcode, uint64_t ver, uint32_t total_size);
    void     (*on_flush_return_data)(void *tag_ctx, const void *tag_hal);
} oepl_tag_hal_t;

typedef struct {
    uint8_t  self_mac[8];
    uint8_t  ap_mac[8];
    uint32_t last_checkin_sec;
    uint32_t missed_checkins;
    uint32_t offline_sec;          // Cumulative timed retry seconds since first missed check-in
    uint32_t pending_offline_sec;  // Retry sleep scheduled on previous linked miss (credited on next TIMED wakeup)
    uint32_t scan_misses;          // Consecutive failed cycles in AP scanning mode
    uint32_t prng_state;           // Per-tag xorshift32 PRNG state for CCA backoff jitter
    uint32_t cca_backoffs;         // Cumulative CCA busy backoffs since cold boot
    uint64_t current_ver;
    uint64_t tx_ok_mask;     // Sliding bitmask of last <=64 ACK-required TX attempts (bit 0 = newest)
    uint16_t sw_version;
    uint16_t image_type;     // Optional Telink IMAGE_TYPE reported in adr.reserved[2..3] (0 = unreported)
    uint16_t cca_forced_tx;  // Cumulative TX attempts forced after exhausting CCA max_backoffs
    uint8_t  tx_sample_cnt;  // Number of valid samples in tx_ok_mask (0..64)
    uint8_t  channel;
    bool     ap_linked;
    uint8_t  hw_type;
    uint8_t  capabilities;
    uint8_t  last_lqi;
    int8_t   last_rssi;
    int8_t   baseline_tx_dbm;
    uint8_t  seq;
    bool     force_scan;
    bool     deepsleep_requested;
} oepl_tag_ctx_t;

typedef struct {
    bool     checked_in;
    bool     image_updated;
    bool     debug_handled;
    bool     deepsleep_requested;
    uint32_t next_checkin_sec;
} oepl_cycle_result_t;

void oepl_tag_init(oepl_tag_ctx_t *ctx, const uint8_t self_mac[8], uint8_t hw_type,
                   uint16_t sw_version, uint8_t capabilities,
                   uint8_t saved_channel, const uint8_t saved_ap_mac[8], uint64_t current_ver);

void oepl_tag_set_tx_power(oepl_tag_ctx_t *ctx, int8_t dbm);
void oepl_tag_set_image_type(oepl_tag_ctx_t *ctx, uint16_t image_type);

// Compute current sliding-window TX success rate (0..100%), or -1 if no samples recorded yet
int oepl_tag_tx_success_pct(const oepl_tag_ctx_t *ctx);

// Decode OEPL avail_data_info.nextCheckIn into sleep seconds (with 40s default and sane bounds)
uint32_t oepl_decode_next_checkin_sec(uint16_t next_checkin);

// Compute retry sleep duration (seconds) after a missed linked check-in: previous interval clamped to [5, 40]s
uint32_t oepl_compute_retry_sec(uint32_t last_checkin_sec);

// Compute AP scanning mode exponential backoff in seconds (3 attempts per tier: 40x3 -> 80x3 -> 160x3 -> ... -> 1800 max)
uint32_t oepl_compute_backoff_sec(uint32_t scan_misses);

// Compute sleep duration after EPD refresh finishes: check in immediately (0s) after an image update
uint32_t oepl_post_refresh_sleep_sec(bool image_updated, uint32_t next_checkin_sec);

// Run a complete check-in cycle (optional channel scan + AVAIL_DATA_REQ + block transfer + action)
oepl_cycle_result_t oepl_tag_run_cycle(oepl_tag_ctx_t *ctx, const oepl_tag_hal_t *hal,
                                       uint8_t wakeup_reason, uint8_t *block_buf_4158);

// Send a single or multi-part PKT_TAG_RETURN_DATA uplink to the AP (chunks into <=90 B frames)
bool oepl_tag_send_return_data(oepl_tag_ctx_t *ctx, const oepl_tag_hal_t *hal,
                               uint64_t data_ver, uint8_t data_type,
                               const uint8_t *data, size_t len);

#ifdef __cplusplus
}
#endif

#endif // _OEPL_TAG_H_
