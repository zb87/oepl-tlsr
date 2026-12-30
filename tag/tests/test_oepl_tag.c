#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "debug_proto.h"
#include "epd_cache.h"
#include "epd_pixel_map.h"
#include "led_pattern.h"
#include "oepl_g5.h"
#include "oepl_mac.h"
#include "oepl_proto.h"
#include "oepl_radio_v2.h"
#include "oepl_tag.h"
#include "ota_flash.h"

// ---------------------------------------------------------------------------
// Mock RF & V2 link connecting real AP (oepl_mac.c) to real Tag (oepl_tag.c)
// ---------------------------------------------------------------------------

#define AIR_QUEUE_CAP 64

struct air_frame {
    uint8_t channel;
    uint8_t len;
    uint8_t data[OEPL_RADIO_MAX_PKT_LEN];
};

static struct air_frame s_ap_to_tag[AIR_QUEUE_CAP];
static int s_a2t_head = 0, s_a2t_tail = 0;

static struct air_frame s_tag_to_ap[AIR_QUEUE_CAP];
static int s_t2a_head = 0, s_t2a_tail = 0;

static uint32_t s_now_ms = 1000;
static uint8_t  s_ap_channel = 27;
static uint8_t  s_tag_channel = 27;
static int8_t   s_tag_tx_power = 3;
static int      s_drop_every_n_parts = 0;
static int      s_part_tx_counter = 0;
static int      s_drop_next_t2a_pkts = 0;
static bool     s_drop_avail_data_req = false;

// CCA mock state
#define MAX_DELAY_HIST 64
static int      s_cca_busy_remaining = 0;
static bool     s_cca_always_busy = false;
static int      s_cca_calls = 0;
static bool     s_cca_inject_stale_rx = false;
static uint32_t s_delay_hist[MAX_DELAY_HIST];
static int      s_delay_hist_len = 0;
static int      s_flush_ret_calls = 0;
static bool     s_flush_ret_rf_asleep = false;

uint32_t g_radio_rx_frames = 0;
uint32_t g_radio_tx_frames = 0;

// Captured AP events
static int      s_ap_checkins = 0;
static int      s_ap_xfer_completes = 0;
static uint64_t s_ap_last_xfer_ver = 0;
static uint8_t  s_ap_last_wakeup_reason = 0;
static uint8_t  s_ap_last_hw_type = 0;
static uint16_t s_ap_last_vbat = 0;
static uint8_t  s_ap_last_tx_pwr_enc = 0;
static uint8_t  s_ap_last_tx_ok_enc = 0;
static uint8_t  s_ap_last_img_type_lo = 0;
static uint8_t  s_ap_last_img_type_hi = 0;
static int8_t   s_tag_tx_power_history[8];
static int      s_tag_tx_power_hist_len = 0;

struct captured_tag_ret {
    uint8_t mac[8];
    uint64_t data_ver;
    uint8_t data_type;
    uint8_t part_id;
    uint8_t len;
    uint8_t data[OEPL_TAG_RETURN_DATA_SIZE];
};
#define MAX_CAP_TAG_RET 32
static struct captured_tag_ret s_ap_tag_rets[MAX_CAP_TAG_RET];
static int s_ap_tag_ret_cnt = 0;

// Tag staging & OTA mock storage
static uint8_t  s_img_flash[128 * 1024];
static uint32_t s_img_size = 0;
static uint64_t s_img_ver = 0;
static uint8_t  s_img_type = 0;
static uint8_t  s_img_lut = 0;
static bool     s_img_committed = false;

static uint8_t  s_ota_flash[128 * 1024];
static uint32_t s_ota_size = 0;
static bool     s_ota_verified = false;
static bool     s_ota_activated = false;

static int      s_cmd_reboot_calls = 0;
static int      s_cmd_reset_calls = 0;
static int      s_cmd_deepsleep_calls = 0;
static int      s_cmd_led_calls = 0;
static int      s_cmd_tx_pwr_calls = 0;
static int8_t   s_last_cmd_tx_pwr = 0;
static uint8_t  s_last_led_pat[16];
static size_t   s_last_led_len = 0;
static bool     s_rf_asleep = false;
static int      s_rf_sleep_calls = 0;
static int      s_rf_wake_calls = 0;

// Mock AP block feeder
static const uint8_t *s_ap_pending_payload = NULL;
static uint32_t       s_ap_pending_size = 0;
static uint64_t       s_ap_pending_ver = 0;

static uint8_t s_host_v2_seq = 1;
static uint32_t s_last_hb_ms = 0;
static void queue_ap_v2_rx(const uint8_t *wire, size_t len);

static void ap_send_v2_cmd(uint8_t type, const void *pld, size_t len) {
    uint8_t wire[V2_MAX_FRAME_COBS + 1];
    size_t wn = v2BuildFrame(type, s_host_v2_seq++, 0, pld, len, wire);
    oepl_mac_on_uart_bytes(wire, wn);
}

static void feed_ap_block(uint64_t ver, uint8_t block_id) {
    if (!s_ap_pending_payload || ver != s_ap_pending_ver) return;
    uint32_t off = (uint32_t)block_id * OEPL_BLOCK_DATA_SIZE;
    if (off >= s_ap_pending_size) return;
    uint32_t rem = s_ap_pending_size - off;
    uint32_t blk_len = (rem > OEPL_BLOCK_DATA_SIZE) ? OEPL_BLOCK_DATA_SIZE : rem;

    uint8_t pld[sizeof(struct v2DataChunk) + V2_CHUNK_MAX];
    for (uint32_t pos = 0; pos < blk_len; pos += V2_CHUNK_MAX) {
        uint32_t n = blk_len - pos;
        if (n > V2_CHUNK_MAX) n = V2_CHUNK_MAX;
        struct v2DataChunk *dc = (struct v2DataChunk *)pld;
        dc->dataVer = ver;
        dc->offset = off + pos;
        dc->totalSize = s_ap_pending_size;
        memcpy(dc->bytes, s_ap_pending_payload + off + pos, n);
        uint8_t wire[V2_MAX_FRAME_COBS + 1];
        size_t wn = v2BuildFrame(V2_DATA_CHUNK, s_host_v2_seq++, 0, pld, sizeof(struct v2DataChunk) + n, wire);
        queue_ap_v2_rx(wire, wn);
    }
}

static uint8_t s_uart_acc[V2_MAX_FRAME_COBS];
static size_t  s_uart_acc_len = 0;

struct pending_v2_rx {
    uint8_t data[V2_MAX_FRAME_COBS + 1];
    size_t  len;
};
static struct pending_v2_rx s_v2_ack_q[32];
static int s_v2_ack_head = 0, s_v2_ack_tail = 0;

static void queue_ap_v2_rx(const uint8_t *wire, size_t len) {
    int next = (s_v2_ack_head + 1) % 32;
    if (next != s_v2_ack_tail) {
        memcpy(s_v2_ack_q[s_v2_ack_head].data, wire, len);
        s_v2_ack_q[s_v2_ack_head].len = len;
        s_v2_ack_head = next;
    }
}

static void drain_ap_v2_rx(void) {
    while (s_v2_ack_tail != s_v2_ack_head) {
        struct pending_v2_rx item = s_v2_ack_q[s_v2_ack_tail];
        s_v2_ack_tail = (s_v2_ack_tail + 1) % 32;
        oepl_mac_on_uart_bytes(item.data, item.len);
    }
}

static void handle_ap_v2_tx(const uint8_t *raw, size_t raw_len) {
    const struct v2Header *h = (const struct v2Header *)raw;
    const uint8_t *pld = raw + sizeof(struct v2Header);
    const size_t len = (raw_len >= sizeof(struct v2Header) + 2) ? (raw_len - sizeof(struct v2Header) - 2) : 0;
    if (h->flags & V2_FLAG_RESPONSE) return;

    // Queue ACK to be delivered asynchronously after v2_poll() returns
    uint8_t ack[V2_MAX_FRAME_COBS + 1];
    size_t an = v2BuildFrame(V2_ACK, h->seq, V2_FLAG_RESPONSE, NULL, 0, ack);
    queue_ap_v2_rx(ack, an);

    if (h->type == V2_CHECKIN) {
        const struct v2Checkin *ci = (const struct v2Checkin *)pld;
        struct oepl_avail_data_req adr;
        memcpy(&adr, ci->adr, sizeof(adr));
        s_ap_checkins++;
        s_ap_last_wakeup_reason = adr.wakeupReason;
        s_ap_last_hw_type = adr.hwType;
        s_ap_last_vbat = adr.batteryMv;
        s_ap_last_tx_pwr_enc = adr.reserved[0];
        s_ap_last_tx_ok_enc = adr.reserved[1];
        s_ap_last_img_type_lo = adr.reserved[OEPL_ADR_IMAGE_TYPE_LO_IDX];
        s_ap_last_img_type_hi = adr.reserved[OEPL_ADR_IMAGE_TYPE_HI_IDX];
    } else if (h->type == V2_DATA_NEEDED) {
        const struct v2DataNeeded *dn = (const struct v2DataNeeded *)pld;
        feed_ap_block(dn->dataVer, dn->blockId);
    } else if (h->type == V2_XFER_COMPLETE) {
        const struct v2XferEnd *xe = (const struct v2XferEnd *)pld;
        s_ap_xfer_completes++;
        s_ap_last_xfer_ver = xe->dataVer;
    } else if (h->type == V2_TAG_RETURN_DATA && len >= sizeof(struct v2TagReturnData) + OEPL_TAG_RETURN_HDR_SIZE) {
        const struct v2TagReturnData *ev = (const struct v2TagReturnData *)pld;
        const struct oepl_tag_return_data *trd = (const struct oepl_tag_return_data *)ev->data;
        size_t dlen = len - sizeof(struct v2TagReturnData) - OEPL_TAG_RETURN_HDR_SIZE;
        if (dlen > OEPL_TAG_RETURN_DATA_SIZE) dlen = OEPL_TAG_RETURN_DATA_SIZE;
        if (s_ap_tag_ret_cnt < MAX_CAP_TAG_RET) {
            struct captured_tag_ret *slot = &s_ap_tag_rets[s_ap_tag_ret_cnt++];
            memcpy(slot->mac, ev->mac, 8);
            slot->data_ver = trd->dataVer;
            slot->data_type = trd->dataType;
            slot->part_id = trd->partId;
            slot->len = (uint8_t)dlen;
            if (dlen > 0) memcpy(slot->data, trd->data, dlen);
        }
    }
}

// Required oepl_mac HAL symbols
bool oepl_hal_rf_tx_busy(void) { return false; }

bool oepl_hal_rf_tx(const uint8_t *mpdu, uint8_t len) {
    if (mpdu[sizeof(struct oepl_mac_frame_normal)] == PKT_BLOCK_PART && s_drop_every_n_parts > 0) {
        s_part_tx_counter++;
        if ((s_part_tx_counter % s_drop_every_n_parts) == 0) {
            return true; // Simulated RF packet loss
        }
    }
    int next = (s_a2t_head + 1) % AIR_QUEUE_CAP;
    if (next != s_a2t_tail) {
        s_ap_to_tag[s_a2t_head].channel = s_ap_channel;
        s_ap_to_tag[s_a2t_head].len = len;
        memcpy(s_ap_to_tag[s_a2t_head].data, mpdu, len);
        s_a2t_head = next;
    }
    return true;
}

void oepl_hal_rf_set_channel(uint8_t channel) { s_ap_channel = channel; }
void oepl_hal_rf_set_tx_power(int8_t dbm) { (void)dbm; }
void oepl_hal_uart_set_baud(uint32_t baud) { (void)baud; }
void oepl_hal_uart_flush_rx(void) {}

void oepl_hal_uart_write(const uint8_t *data, size_t len) {
    for (size_t i = 0; i < len; i++) {
        uint8_t c = data[i];
        if (c == 0x00) {
            if (s_uart_acc_len > 0) {
                uint8_t raw[V2_MAX_FRAME_RAW];
                int dec = v2CobsDecode(s_uart_acc, s_uart_acc_len, raw, sizeof(raw));
                if (dec >= 5 && v2CheckFrame(raw, (size_t)dec)) {
                    handle_ap_v2_tx(raw, (size_t)dec);
                }
                s_uart_acc_len = 0;
            }
        } else if (s_uart_acc_len < sizeof(s_uart_acc)) {
            s_uart_acc[s_uart_acc_len++] = c;
        }
    }
}

uint32_t oepl_hal_millis(void) { return s_now_ms; }
uint32_t oepl_hal_micros(void) { return s_now_ms * 1000UL; }
void oepl_hal_delay_ms(uint32_t ms) { s_now_ms += ms; }
uint8_t oepl_hal_reset_reason(void) { return 0; }
void oepl_hal_flash_read(uint32_t addr, uint8_t *buf, size_t len) {
    (void)addr;
    memset(buf, 0xFF, len);
}
void oepl_hal_flash_write(uint32_t addr, const uint8_t *buf, size_t len) {
    (void)addr;
    (void)buf;
    (void)len;
}
void oepl_hal_flash_erase_sector(uint32_t addr) { (void)addr; }
void oepl_hal_wd_clear(void) {}
void oepl_hal_rf_set_paused(bool paused) { (void)paused; }
void oepl_hal_reboot(void) {}

// Pump AP while tag polls time/RX
static void pump_air(void) {
    if ((s_now_ms - s_last_hb_ms) >= 1000UL) {
        s_last_hb_ms = s_now_ms;
        ap_send_v2_cmd(V2_HEARTBEAT, NULL, 0);
    }
    drain_ap_v2_rx();
    while (s_t2a_tail != s_t2a_head) {
        struct air_frame f = s_tag_to_ap[s_t2a_tail];
        s_t2a_tail = (s_t2a_tail + 1) % AIR_QUEUE_CAP;
        if (f.channel == s_ap_channel) {
            oepl_mac_on_rf_rx(f.data, f.len, -45, 220);
        }
    }
    oepl_mac_poll();
    drain_ap_v2_rx();
}

static void flush_ap_v2_events(void) {
    for (int i = 0; i < 8; i++) {
        oepl_mac_poll();
        drain_ap_v2_rx();
    }
}

// Tag HAL callbacks
static void tag_rf_set_channel(uint8_t ch) { s_tag_channel = ch; }
static void tag_rf_set_tx_power(int8_t dbm) {
    s_tag_tx_power = dbm;
    if (s_tag_tx_power_hist_len < 8) {
        s_tag_tx_power_history[s_tag_tx_power_hist_len++] = dbm;
    }
}
static bool tag_rf_tx_busy(void) { return false; }
static void tag_rf_sleep(void) { s_rf_asleep = true; s_rf_sleep_calls++; }
static void tag_rf_wake(void) { s_rf_asleep = false; s_rf_wake_calls++; }

static void inject_stale_foreign_frame(void) {
    uint8_t foreign[sizeof(struct oepl_mac_frame_normal) + 1];
    memset(foreign, 0, sizeof(foreign));
    struct oepl_mac_frame_normal *hdr = (struct oepl_mac_frame_normal *)foreign;
    hdr->fcs.frameType = OEPL_FRAME_TYPE_DATA;
    hdr->fcs.panIdCompressed = 1;
    hdr->fcs.destAddrType = OEPL_ADDR_MODE_LONG;
    hdr->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
    hdr->pan = OEPL_PROTO_PAN_ID;
    memset(hdr->dst, 0xEE, 8);
    memset(hdr->src, 0xDD, 8);
    foreign[sizeof(struct oepl_mac_frame_normal)] = PKT_PONG;
    int next = (s_a2t_head + 1) % AIR_QUEUE_CAP;
    if (next != s_a2t_tail) {
        s_ap_to_tag[s_a2t_head].channel = s_tag_channel;
        s_ap_to_tag[s_a2t_head].len = (uint8_t)sizeof(foreign);
        memcpy(s_ap_to_tag[s_a2t_head].data, foreign, sizeof(foreign));
        s_a2t_head = next;
    }
}

static bool tag_rf_cca_clear(void) {
    assert(!s_rf_asleep);
    s_cca_calls++;
    if (s_cca_inject_stale_rx) {
        inject_stale_foreign_frame();
    }
    if (s_cca_always_busy) {
        return false;
    }
    if (s_cca_busy_remaining > 0) {
        s_cca_busy_remaining--;
        return false;
    }
    return true;
}

static void tag_on_flush_return_check_awake(void *ctx, const void *hal) {
    (void)ctx;
    (void)hal;
    s_flush_ret_calls++;
    s_flush_ret_rf_asleep = s_rf_asleep;
}

static bool tag_rf_tx(const uint8_t *mpdu, uint8_t len) {
    assert(!s_rf_asleep);
    if (s_drop_avail_data_req && len > sizeof(struct oepl_mac_frame_bcast) &&
        mpdu[sizeof(struct oepl_mac_frame_bcast)] == PKT_AVAIL_DATA_REQ) {
        return true;
    }
    if (s_drop_next_t2a_pkts > 0) {
        s_drop_next_t2a_pkts--;
        return true;
    }
    int next = (s_t2a_head + 1) % AIR_QUEUE_CAP;
    if (next != s_t2a_tail) {
        s_tag_to_ap[s_t2a_head].channel = s_tag_channel;
        s_tag_to_ap[s_t2a_head].len = len;
        memcpy(s_tag_to_ap[s_t2a_head].data, mpdu, len);
        s_t2a_head = next;
    }
    pump_air();
    return true;
}

static uint8_t tag_rf_rx(uint8_t *mpdu_out, uint8_t max_len, int8_t *rssi_out, uint8_t *lqi_out) {
    assert(!s_rf_asleep);
    pump_air();
    if (s_a2t_tail == s_a2t_head) {
        s_now_ms += 2;
        pump_air();
        return 0;
    }
    struct air_frame f = s_ap_to_tag[s_a2t_tail];
    s_a2t_tail = (s_a2t_tail + 1) % AIR_QUEUE_CAP;
    if (f.channel != s_tag_channel) return 0;
    uint8_t n = (f.len > max_len) ? max_len : f.len;
    memcpy(mpdu_out, f.data, n);
    if (rssi_out) *rssi_out = -48;
    if (lqi_out) *lqi_out = 210;
    return n;
}

static uint32_t tag_millis(void) { return s_now_ms; }
static void tag_delay_ms(uint32_t ms) {
    if (s_delay_hist_len < MAX_DELAY_HIST) {
        s_delay_hist[s_delay_hist_len++] = ms;
    }
    uint32_t rem = ms;
    while (rem > 0U) {
        uint32_t step = (rem > 5U) ? 5U : rem;
        s_now_ms += step;
        rem -= step;
        pump_air();
    }
}
static void tag_wd_clear(void) {}
static uint16_t tag_get_vbat(void) { return 2980; }
static int8_t tag_get_temp(void) { return 23; }

static bool tag_stage_begin(uint64_t ver, uint32_t size, uint8_t datatype, uint8_t lut) {
    assert(s_rf_asleep);
    s_img_ver = ver;
    s_img_size = size;
    s_img_type = datatype;
    s_img_lut = lut;
    s_img_committed = false;
    memset(s_img_flash, 0xFF, sizeof(s_img_flash));
    return true;
}

static bool tag_stage_write(uint8_t block_id, const uint8_t *data, uint16_t len) {
    assert(s_rf_asleep);
    memcpy(s_img_flash + ((size_t)block_id * OEPL_BLOCK_DATA_SIZE), data, len);
    return true;
}

static bool tag_stage_commit(void) {
    assert(s_rf_asleep);
    s_img_committed = true;
    return true;
}

static bool tag_ota_begin(uint32_t size) {
    assert(s_rf_asleep);
    s_ota_size = size;
    s_ota_verified = false;
    s_ota_activated = false;
    memset(s_ota_flash, 0xFF, sizeof(s_ota_flash));
    return size >= 64 && size <= sizeof(s_ota_flash);
}

static bool tag_ota_write(uint8_t block_id, const uint8_t *data, uint16_t len) {
    assert(s_rf_asleep);
    size_t off = (size_t)block_id * OEPL_BLOCK_DATA_SIZE;
    if (off + len > sizeof(s_ota_flash)) return false;
    memcpy(s_ota_flash + off, data, len);
    if (block_id == 0 && len > 0x08) {
        s_ota_flash[0x08] = 0xFF; // Simulate held boot byte
    }
    return true;
}

static void mock_ota_read(uint32_t addr, uint32_t len, uint8_t *buf) {
    memcpy(buf, s_ota_flash + addr, len);
}

static bool tag_ota_verify(uint32_t size) {
    assert(s_rf_asleep);
    s_ota_verified = ota_validate_image(0, size, 0x1141, 0x0243, mock_ota_read);
    return s_ota_verified;
}

static void tag_ota_abort(void) { memset(s_ota_flash, 0xFF, sizeof(s_ota_flash)); }
static void tag_ota_activate(void) { s_ota_activated = true; }
static void tag_cmd_reboot(void) { s_cmd_reboot_calls++; }
static void tag_cmd_reset(void) { s_cmd_reset_calls++; }
static void tag_cmd_deepsleep(void) { s_cmd_deepsleep_calls++; }
static void tag_cmd_led(const uint8_t *pat, size_t len) {
    assert(s_rf_asleep);
    s_cmd_led_calls++;
    s_last_led_len = (len > sizeof(s_last_led_pat)) ? sizeof(s_last_led_pat) : len;
    if (pat && s_last_led_len > 0) memcpy(s_last_led_pat, pat, s_last_led_len);
}
static void tag_cmd_tx_pwr(int8_t dbm) {
    assert(s_rf_asleep);
    s_cmd_tx_pwr_calls++;
    s_last_cmd_tx_pwr = dbm;
}

// ap_send_v2_cmd defined above

static void reset_sim(uint8_t ap_ch) {
    s_a2t_head = s_a2t_tail = 0;
    s_t2a_head = s_t2a_tail = 0;
    s_v2_ack_head = s_v2_ack_tail = 0;
    s_uart_acc_len = 0;
    s_now_ms = 1000;
    s_last_hb_ms = s_now_ms;
    s_ap_channel = ap_ch;
    s_drop_next_t2a_pkts = 0;
    s_drop_avail_data_req = false;
    s_ap_last_tx_ok_enc = 0;
    s_ap_last_img_type_lo = 0;
    s_ap_last_img_type_hi = 0;
    s_ap_checkins = 0;
    s_ap_xfer_completes = 0;
    s_ap_last_xfer_ver = 0;
    s_drop_every_n_parts = 0;
    s_part_tx_counter = 0;
    s_img_committed = false;
    s_ota_verified = false;
    s_ota_activated = false;
    s_cmd_reboot_calls = s_cmd_reset_calls = s_cmd_deepsleep_calls = s_cmd_led_calls = s_cmd_tx_pwr_calls = 0;
    s_ap_last_tx_pwr_enc = 0;
    s_tag_tx_power_hist_len = 0;
    s_rf_asleep = false;
    s_rf_sleep_calls = 0;
    s_rf_wake_calls = 0;
    s_cca_busy_remaining = 0;
    s_cca_always_busy = false;
    s_cca_calls = 0;
    s_cca_inject_stale_rx = false;
    s_delay_hist_len = 0;
    s_flush_ret_calls = 0;
    s_flush_ret_rf_asleep = false;

    static const uint8_t ap_mac[8] = {0x11, 0x22, 0x33, 0xFE, 0xFF, 0x44, 0x55, 0x66};
    oepl_mac_init(ap_mac, ap_ch, 10);
    oepl_mac_on_uart_bytes((const uint8_t *)"FRM1", 4);
    struct v2Hello h = {.protoMajor = V2_PROTO_MAJOR, .protoMinor = V2_PROTO_MINOR, .wantedCaps = 0xFF};
    ap_send_v2_cmd(V2_HELLO, &h, sizeof(h));
}

static oepl_tag_hal_t make_hal(void) {
    oepl_tag_hal_t hal = {
        .rf_set_channel = tag_rf_set_channel,
        .rf_set_tx_power = tag_rf_set_tx_power,
        .rf_tx = tag_rf_tx,
        .rf_tx_busy = tag_rf_tx_busy,
        .rf_rx = tag_rf_rx,
        .rf_sleep = tag_rf_sleep,
        .rf_wake = tag_rf_wake,
        .rf_cca_clear = tag_rf_cca_clear,
        .millis = tag_millis,
        .delay_ms = tag_delay_ms,
        .watchdog_clear = tag_wd_clear,
        .get_battery_mv = tag_get_vbat,
        .get_temperature_c = tag_get_temp,
        .image_stage_begin = tag_stage_begin,
        .image_stage_write_block = tag_stage_write,
        .image_stage_commit = tag_stage_commit,
        .ota_begin = tag_ota_begin,
        .ota_write_block = tag_ota_write,
        .ota_verify = tag_ota_verify,
        .ota_abort = tag_ota_abort,
        .ota_activate_and_reboot = tag_ota_activate,
        .on_cmd_reboot = tag_cmd_reboot,
        .on_cmd_reset_settings = tag_cmd_reset,
        .on_cmd_deepsleep = tag_cmd_deepsleep,
        .on_cmd_led_flash = tag_cmd_led,
        .on_cmd_set_tx_power = tag_cmd_tx_pwr,
    };
    return hal;
}

// ---------------------------------------------------------------------------
// Test 1: Pixel mapping across all 4 boards (especially M3Na 250x122 rot)
// ---------------------------------------------------------------------------
static void test_pixel_mapping(void) {
    // M3Na (UC8151 250x122, hwType=0x45 rotate_buffer=3 -> eff_rot=1):
    // Landscape (sx=0, sy=0) -> StreamingQuantizer dx=127, dy=0 -> p0[15] bit 0 (0x01)
    // On UC8151, sx=0 is col=249 -> out_idx = 249*16 + 0 = 3984, sy=0 is bit 7 (MSB)
    assert(epd_oepl_src_index(BOARD_HANSHOW_E31HA, 3984, 4000) == 15);
    // p0=0x01 (Black at sy=0), p1=0x00 -> DTM1 bit 7 must be 0 (Black), bits 6..0 = 1 (White) -> 0x7F
    assert(epd_map_oepl_byte(BOARD_HANSHOW_E31HA, 0, 3984, 0x01, 0x00) == 0x7F);
    // Red pixel at (sx=249, sy=121): StreamingQuantizer dx=6, dy=249 -> p1[249*16 + 0] bit 1 (0x02)
    // UC8151 col=0, row_byte=15 (out_idx=15): bit 6 (121 % 8 = 1 -> MSB-1 = 0x40)
    assert(epd_oepl_src_index(BOARD_HANSHOW_E31HA, 15, 4000) == 249 * 16);
    assert(epd_map_oepl_byte(BOARD_HANSHOW_E31HA, 0, 15, 0x00, 0x02) == 0xFF); // White on DTM1, pad bits 1
    assert(epd_map_oepl_byte(BOARD_HANSHOW_E31HA, 1, 15, 0x00, 0x02) == 0x40); // Red bit 6 set, pad bits 0

    // XM3Na (SSD1680 2.66" 296x152): sequential, DTM1 (0x24) 0=Black/1=White, DTM2 (0x26) 1=Red/0=Non-red
    assert(epd_oepl_src_index(BOARD_HANSHOW_E31A, 0, 5624) == 0);
    assert(epd_oepl_src_index(BOARD_HANSHOW_E31A, 5623, 5624) == 5623);
    assert(epd_map_oepl_byte(BOARD_HANSHOW_E31A, 0, 0, 0xF0, 0x00) == 0x0F);
    assert(epd_map_oepl_byte(BOARD_HANSHOW_E31A, 0, 0, 0xFF, 0x0F) == 0x0F);
    assert(epd_map_oepl_byte(BOARD_HANSHOW_E31A, 1, 0, 0x00, 0xAA) == 0xAA);

    // XL3Na (UC8176): DTM1 0=Black/1=White, DTM2 0=Red/1=Non-red
    assert(epd_map_oepl_byte(BOARD_HANSHOW_E31PA, 0, 0, 0xF0, 0x00) == 0x0F);
    assert(epd_map_oepl_byte(BOARD_HANSHOW_E31PA, 1, 0, 0x00, 0xAA) == 0x55);

    // Endor-0420 (SSD1683): DTM1 0=Black/1=White, DTM2 1=Red/0=Non-red
    assert(epd_map_oepl_byte(BOARD_ENDOR_0420, 0, 0, 0xF0, 0x00) == 0x0F);
    assert(epd_map_oepl_byte(BOARD_ENDOR_0420, 1, 0, 0x00, 0xAA) == 0xAA);

    // Endor-0750 (1-byte CDI 0x50=0x87): DTM1 0=White/1=Black, DTM2 1=Red/0=Non-red
    assert(epd_map_oepl_byte(BOARD_ENDOR_0750, 0, 0, 0xF0, 0x00) == 0xF0);
    assert(epd_map_oepl_byte(BOARD_ENDOR_0750, 0, 0, 0xFF, 0x0F) == 0xF0);
    assert(epd_map_oepl_byte(BOARD_ENDOR_0750, 1, 0, 0x00, 0xAA) == 0xAA);

    // Endor-0750-NFC (UC8179 NFC variant): DTM1 0=White/1=Black, DTM2 1=Red/0=Non-red
    assert(epd_oepl_src_index(BOARD_ENDOR_0750_NFC, 0, 48000) == 0);
    assert(epd_map_oepl_byte(BOARD_ENDOR_0750_NFC, 0, 0, 0xF0, 0x00) == 0xF0);
    assert(epd_map_oepl_byte(BOARD_ENDOR_0750_NFC, 0, 0, 0xFF, 0x0F) == 0xF0);
    assert(epd_map_oepl_byte(BOARD_ENDOR_0750_NFC, 1, 0, 0x00, 0xAA) == 0xAA);

    // B&W fast/partial byte mapping (0=Black, 1=White) across all 6 boards
    assert(epd_map_oepl_bw_byte(BOARD_HANSHOW_E31HA, 3984, 0x01) == 0x7F);
    assert(epd_map_oepl_bw_byte(BOARD_HANSHOW_E31HA, 15, 0x00) == 0xFF);
    assert(epd_map_oepl_bw_byte(BOARD_HANSHOW_E31A, 0, 0xF0) == 0x0F);
    assert(epd_map_oepl_bw_byte(BOARD_HANSHOW_E31PA, 0, 0xF0) == 0x0F);
    assert(epd_map_oepl_bw_byte(BOARD_ENDOR_0420, 0, 0xF0) == 0x0F);
    assert(epd_map_oepl_bw_byte(BOARD_ENDOR_0750, 0, 0xF0) == 0x0F);
    assert(epd_map_oepl_bw_byte(BOARD_ENDOR_0750_NFC, 0, 0xF0) == 0x0F);

    // Refresh mode selection policy
    assert(epd_select_refresh_mode(BOARD_ENDOR_0420, EPD_LUT_DEFAULT, false, true, 0) == EPD_REFRESH_FULL_BWR);
    assert(epd_select_refresh_mode(BOARD_ENDOR_0420, EPD_LUT_NO_REPEATS, false, true, 0) == EPD_REFRESH_FULL_BWR);
    assert(epd_select_refresh_mode(BOARD_ENDOR_0420, EPD_LUT_FAST_NO_REDS, true, true, 0) == EPD_REFRESH_FULL_BWR);
    assert(epd_select_refresh_mode(BOARD_ENDOR_0420, EPD_LUT_FAST, true, true, 0) == EPD_REFRESH_FULL_BWR);
    assert(epd_select_refresh_mode(BOARD_ENDOR_0420, EPD_LUT_FAST_NO_REDS, false, true, 0) == EPD_REFRESH_FAST_BW);
    assert(epd_select_refresh_mode(BOARD_ENDOR_0420, EPD_LUT_FAST, false, false, 0) == EPD_REFRESH_FAST_BW);
    assert(epd_select_refresh_mode(BOARD_ENDOR_0420, EPD_LUT_FAST, false, true, 0) == EPD_REFRESH_PARTIAL_BW);
    assert(epd_select_refresh_mode(BOARD_ENDOR_0420, EPD_LUT_FAST, false, true, EPD_FAST_REFRESH_FULL_INTERVAL - 1U) == EPD_REFRESH_PARTIAL_BW);
    assert(epd_select_refresh_mode(BOARD_ENDOR_0420, EPD_LUT_FAST, false, true, EPD_FAST_REFRESH_FULL_INTERVAL) == EPD_REFRESH_FULL_BWR);
    assert(epd_select_refresh_mode(BOARD_ENDOR_0420, EPD_LUT_FAST_NO_REDS, false, false, EPD_FAST_REFRESH_FULL_INTERVAL) == EPD_REFRESH_FULL_BWR);

    // Fast BWR LUT policy: supported on endor0420, 1bpp fallback to Fast BW, full-OTP every 10 refreshes
    assert(epd_select_refresh_mode(BOARD_ENDOR_0420, EPD_LUT_FAST_BWR, true, true, 0) == EPD_REFRESH_FAST_BWR);
    assert(epd_select_refresh_mode(BOARD_ENDOR_0420, EPD_LUT_FAST_BWR, true, false, EPD_FAST_REFRESH_FULL_INTERVAL - 1U) == EPD_REFRESH_FAST_BWR);
    assert(epd_select_refresh_mode(BOARD_ENDOR_0420, EPD_LUT_FAST_BWR, true, true, EPD_FAST_REFRESH_FULL_INTERVAL) == EPD_REFRESH_FULL_BWR);
    assert(epd_select_refresh_mode(BOARD_ENDOR_0420, EPD_LUT_FAST_BWR, false, true, 0) == EPD_REFRESH_FAST_BW);
    assert(epd_select_refresh_mode(BOARD_ENDOR_0750, EPD_LUT_FAST_BWR, true, true, 0) == EPD_REFRESH_FAST_BWR);
    assert(epd_select_refresh_mode(BOARD_ENDOR_0750_NFC, EPD_LUT_FAST_BWR, true, true, 0) == EPD_REFRESH_FAST_BWR);
    assert(epd_select_refresh_mode(BOARD_ENDOR_0750, EPD_LUT_FAST_BWR, true, true, EPD_FAST_REFRESH_FULL_INTERVAL) == EPD_REFRESH_FULL_BWR);
    assert(epd_select_refresh_mode(BOARD_HANSHOW_E31PA, EPD_LUT_FAST_BWR, true, true, 0) == EPD_REFRESH_FAST_BWR);
    assert(epd_select_refresh_mode(BOARD_HANSHOW_E31PA, EPD_LUT_FAST_BWR, true, false, EPD_FAST_REFRESH_FULL_INTERVAL - 1U) == EPD_REFRESH_FAST_BWR);
    assert(epd_select_refresh_mode(BOARD_HANSHOW_E31PA, EPD_LUT_FAST_BWR, true, true, EPD_FAST_REFRESH_FULL_INTERVAL) == EPD_REFRESH_FULL_BWR);
    assert(epd_select_refresh_mode(BOARD_HANSHOW_E31PA, EPD_LUT_FAST_BWR, false, true, 0) == EPD_REFRESH_FAST_BW);
    assert(epd_select_refresh_mode(BOARD_HANSHOW_E31A, EPD_LUT_FAST_BWR, true, true, 0) == EPD_REFRESH_FAST_BWR);
    assert(epd_select_refresh_mode(BOARD_HANSHOW_E31A, EPD_LUT_FAST_BWR, true, false, EPD_FAST_REFRESH_FULL_INTERVAL - 1U) == EPD_REFRESH_FAST_BWR);
    assert(epd_select_refresh_mode(BOARD_HANSHOW_E31A, EPD_LUT_FAST_BWR, true, true, EPD_FAST_REFRESH_FULL_INTERVAL) == EPD_REFRESH_FULL_BWR);
    assert(epd_select_refresh_mode(BOARD_HANSHOW_E31A, EPD_LUT_FAST_BWR, false, true, 0) == EPD_REFRESH_FAST_BW);
    assert(epd_select_refresh_mode(BOARD_HANSHOW_E31HA, EPD_LUT_FAST_BWR, true, true, 0) == EPD_REFRESH_FAST_BWR);
    assert(epd_select_refresh_mode(BOARD_HANSHOW_E31HA, EPD_LUT_FAST_BWR, true, false, EPD_FAST_REFRESH_FULL_INTERVAL - 1U) == EPD_REFRESH_FAST_BWR);
    assert(epd_select_refresh_mode(BOARD_HANSHOW_E31HA, EPD_LUT_FAST_BWR, true, true, EPD_FAST_REFRESH_FULL_INTERVAL) == EPD_REFRESH_FULL_BWR);
    assert(epd_select_refresh_mode(BOARD_HANSHOW_E31HA, EPD_LUT_FAST_BWR, false, true, 0) == EPD_REFRESH_FAST_BW);
    assert(epd_select_refresh_mode(BOARD_ENDOR_0750, EPD_LUT_FAST_BWR, false, true, 0) == EPD_REFRESH_FAST_BW);

    printf("PASS: test_pixel_mapping\n");
}

// ---------------------------------------------------------------------------
// Test 2: Sleep interval decoding & backoff
// ---------------------------------------------------------------------------
static void test_sleep_and_backoff(void) {
    assert(oepl_decode_next_checkin_sec(0) == 40);
    assert(oepl_decode_next_checkin_sec(5) == 300);
    assert(oepl_decode_next_checkin_sec(0x8000 | 120) == 120);
    assert(oepl_decode_next_checkin_sec(0x8000 | 3) == 5); // clamped min

    assert(oepl_compute_retry_sec(0) == 40);
    assert(oepl_compute_retry_sec(3) == 5);
    assert(oepl_compute_retry_sec(5) == 5);
    assert(oepl_compute_retry_sec(15) == 15);
    assert(oepl_compute_retry_sec(40) == 40);
    assert(oepl_compute_retry_sec(41) == 40);
    assert(oepl_compute_retry_sec(600) == 40);

    assert(oepl_compute_backoff_sec(0) == 40);
    assert(oepl_compute_backoff_sec(1) == 40);
    assert(oepl_compute_backoff_sec(2) == 40);
    assert(oepl_compute_backoff_sec(3) == 40);
    assert(oepl_compute_backoff_sec(4) == 80);
    assert(oepl_compute_backoff_sec(5) == 80);
    assert(oepl_compute_backoff_sec(6) == 80);
    assert(oepl_compute_backoff_sec(7) == 160);
    assert(oepl_compute_backoff_sec(8) == 160);
    assert(oepl_compute_backoff_sec(9) == 160);
    assert(oepl_compute_backoff_sec(10) == 320);
    assert(oepl_compute_backoff_sec(11) == 320);
    assert(oepl_compute_backoff_sec(12) == 320);
    assert(oepl_compute_backoff_sec(13) == 640);
    assert(oepl_compute_backoff_sec(14) == 640);
    assert(oepl_compute_backoff_sec(15) == 640);
    assert(oepl_compute_backoff_sec(16) == 1280);
    assert(oepl_compute_backoff_sec(17) == 1280);
    assert(oepl_compute_backoff_sec(18) == 1280);
    assert(oepl_compute_backoff_sec(19) == 1800);
    assert(oepl_compute_backoff_sec(100) == 1800);
    assert(oepl_compute_backoff_sec(100000) == 1800);

    // Verify nextCheckIn == 0 resets to AP default (40s) even after a custom interval
    oepl_tag_ctx_t ctx;
    static const uint8_t mac[8] = {0xAA, 0xBB, 0xCC, 0xFE, 0xFF, 0x01, 0x02, 0x03};
    oepl_tag_init(&ctx, mac, 0x63, 0x0100, 0x02, 27, mac, 0ULL);
    assert(ctx.last_checkin_sec == 40);

    reset_sim(20);
    oepl_tag_hal_t hal = make_hal();
    uint8_t block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];
    oepl_tag_init(&ctx, mac, 0x63, 0x0100, 0x02, 20, NULL, 0ULL);

    struct v2SetPending sp;
    memset(&sp, 0, sizeof(sp));
    memcpy(sp.mac, mac, 8);
    sp.dataType = DATATYPE_NOUPDATE;
    sp.nextCheckin = 0x8005;
    sp.ttlMin = 10;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));

    oepl_cycle_result_t r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_FIRSTBOOT, block_buf);
    assert(r.checked_in);
    assert(r.next_checkin_sec == 5);
    assert(ctx.last_checkin_sec == 5);

    struct v2CancelPending cp;
    memset(&cp, 0, sizeof(cp));
    memcpy(cp.mac, mac, 8);
    ap_send_v2_cmd(V2_CANCEL_PENDING, &cp, sizeof(cp));
    r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    assert(r.checked_in);
    assert(r.next_checkin_sec == 40);
    assert(ctx.last_checkin_sec == 40);

    printf("PASS: test_sleep_and_backoff\n");
}

// ---------------------------------------------------------------------------
// Test 3: Full RF loopback against oepl_mac.c (scan + multi-block + packet loss)
// ---------------------------------------------------------------------------
static void test_rf_loopback_with_ap(void) {
    reset_sim(20); // AP on non-default channel 20 to verify scan
    oepl_tag_hal_t hal = make_hal();
    oepl_tag_ctx_t ctx;
    uint8_t block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];
    static const uint8_t tag_mac[8] = {0xAA, 0xBB, 0xCC, 0xFE, 0xFF, 0x01, 0x02, 0x03};

    oepl_tag_init(&ctx, tag_mac, 0x63, 0x0100, 0x02, 0, NULL, 0);

    // 1. Cold boot scan -> finds AP on ch 20, receives NOUPDATE
    oepl_cycle_result_t r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_FIRSTBOOT, block_buf);
    assert(r.checked_in);
    assert(!r.image_updated);
    assert(ctx.ap_linked && ctx.channel == 20);
    assert(s_ap_last_hw_type == 0x63);
    assert(s_ap_last_vbat == 2980);

    // 2. Queue a 9,500-byte (3-block) RAW_2BPP image and simulate dropping every 5th PKT_BLOCK_PART
    s_rf_asleep = false;
    uint8_t img[9500];
    for (size_t i = 0; i < sizeof(img); i++) {
        img[i] = (uint8_t)((i * 37U) ^ 0x5AU);
    }
    s_ap_pending_payload = img;
    s_ap_pending_size = sizeof(img);
    s_ap_pending_ver = 0x1122334455667788ULL;
    s_drop_every_n_parts = 5;

    struct v2SetPending sp = {0};
    memcpy(sp.mac, tag_mac, 8);
    sp.dataVer = s_ap_pending_ver;
    sp.dataSize = s_ap_pending_size;
    sp.dataType = DATATYPE_IMG_RAW_2BPP;
    sp.dataTypeArg = EPD_LUT_FAST;
    sp.ttlMin = 10;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));

    r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(r.checked_in);
    assert(r.image_updated);
    assert(s_img_committed);
    assert(s_img_ver == s_ap_pending_ver);
    assert(s_img_size == sizeof(img));
    assert(s_img_type == DATATYPE_IMG_RAW_2BPP);
    assert(s_img_lut == EPD_LUT_FAST);
    assert(memcmp(s_img_flash, img, sizeof(img)) == 0);
    assert(s_ap_xfer_completes == 1);
    assert(s_ap_last_xfer_ver == s_ap_pending_ver);

    // 3. Re-queue same dataVer -> tag still refreshes display and ACKs AP
    s_rf_asleep = false;
    s_img_committed = false;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));
    r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(r.checked_in);
    assert(r.image_updated);
    assert(s_img_committed);
    assert(s_ap_xfer_completes == 2);

    // 4. Queue CMD_DO_LEDFLASH with 12-byte pattern
    s_rf_asleep = false;
    uint8_t led_pat[12] = {1, 255, 4, 2, 1, 2, 3, 1, 0, 0, 0, 2};
    s_ap_pending_payload = led_pat;
    s_ap_pending_size = sizeof(led_pat);
    s_ap_pending_ver = 0xC0DE000400000001ULL;
    s_drop_every_n_parts = 0;

    memset(&sp, 0, sizeof(sp));
    memcpy(sp.mac, tag_mac, 8);
    sp.dataVer = s_ap_pending_ver;
    sp.dataSize = sizeof(led_pat);
    sp.dataType = DATATYPE_COMMAND_DATA;
    sp.dataTypeArg = CMD_DO_LEDFLASH;
    sp.ttlMin = 10;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));

    r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_NFC, block_buf);
    assert(r.checked_in);
    assert(s_ap_last_wakeup_reason == WAKEUP_REASON_NFC);
    assert(s_cmd_led_calls == 1);
    assert(s_last_led_len == 12);
    assert(memcmp(s_last_led_pat, led_pat, 12) == 0);

    // 5. Queue CMD_DO_DEEPSLEEP (0-byte inline command)
    s_rf_asleep = false;
    s_ap_pending_payload = NULL;
    s_ap_pending_size = 0;
    sp.dataVer = 0xC0DE000300000002ULL;
    sp.dataSize = 0;
    sp.dataTypeArg = CMD_DO_DEEPSLEEP;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));
    r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    assert(r.deepsleep_requested);
    assert(s_cmd_deepsleep_calls == 1);

    printf("PASS: test_rf_loopback_with_ap\n");
}

// ---------------------------------------------------------------------------
// Test 4: Dual-bank OTA image validation + over-the-air streaming
// ---------------------------------------------------------------------------
static void build_fake_telink_fw(uint8_t *buf, uint32_t total_size, uint16_t mfr, uint16_t img_type) {
    memset(buf, 0xAA, total_size);
    buf[0x06] = 0x5D;
    buf[0x07] = 0x02;
    buf[0x08] = 0x4B; // 'K'
    buf[0x09] = 0x4E; // 'N'
    buf[0x0A] = 0x4C; // 'L'
    buf[0x0B] = 0x54; // 'T'
    buf[0x12] = (uint8_t)(mfr & 0xFF);
    buf[0x13] = (uint8_t)(mfr >> 8);
    buf[0x14] = (uint8_t)(img_type & 0xFF);
    buf[0x15] = (uint8_t)(img_type >> 8);
    buf[0x18] = (uint8_t)(total_size & 0xFF);
    buf[0x19] = (uint8_t)((total_size >> 8) & 0xFF);
    buf[0x1A] = (uint8_t)((total_size >> 16) & 0xFF);
    buf[0x1B] = (uint8_t)((total_size >> 24) & 0xFF);

    uint32_t crc = ota_crc32_update(0xFFFFFFFFUL, buf, total_size - 4U);
    buf[total_size - 4] = (uint8_t)(crc & 0xFF);
    buf[total_size - 3] = (uint8_t)((crc >> 8) & 0xFF);
    buf[total_size - 2] = (uint8_t)((crc >> 16) & 0xFF);
    buf[total_size - 1] = (uint8_t)((crc >> 24) & 0xFF);
}

static void test_ota_validation_and_stream(void) {
    reset_sim(27);
    oepl_tag_hal_t hal = make_hal();
    oepl_tag_ctx_t ctx;
    uint8_t block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];
    static const uint8_t tag_mac[8] = {0xAA, 0xBB, 0xCC, 0xFE, 0xFF, 0x01, 0x02, 0x04};
    oepl_tag_init(&ctx, tag_mac, 0x63, 0x0100, 0x00, 27, NULL, 0);

    uint8_t fw[5120];
    build_fake_telink_fw(fw, sizeof(fw), 0x1141, 0x0243);

    // Wrong board IMAGE_TYPE must fail verification and NOT activate
    uint8_t bad_fw[5120];
    build_fake_telink_fw(bad_fw, sizeof(bad_fw), 0x1141, 0x0231);
    s_ap_pending_payload = bad_fw;
    s_ap_pending_size = sizeof(bad_fw);
    s_ap_pending_ver = 0xF0000001ULL;

    struct v2SetPending sp = {0};
    memcpy(sp.mac, tag_mac, 8);
    sp.dataVer = s_ap_pending_ver;
    sp.dataSize = sizeof(bad_fw);
    sp.dataType = DATATYPE_FW_UPDATE;
    sp.ttlMin = 10;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));
    oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    assert(!s_ota_verified);
    assert(!s_ota_activated);

    // Valid firmware must pass verification with byte 0x08 held at 0xFF and activate
    s_rf_asleep = false;
    s_ap_pending_payload = fw;
    s_ap_pending_size = sizeof(fw);
    s_ap_pending_ver = 0xF0000002ULL;
    sp.dataVer = s_ap_pending_ver;
    sp.dataSize = sizeof(fw);
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));
    oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    assert(s_ota_verified);
    assert(s_ota_activated);
    assert(s_ota_flash[0x08] == 0xFF); // Held until activation

    printf("PASS: test_ota_validation_and_stream\n");
}

struct mem_writer {
    uint8_t *buf;
    size_t   cap;
    size_t   len;
};

static bool mem_write_cb(void *ctx, const uint8_t *data, uint16_t len) {
    struct mem_writer *w = (struct mem_writer *)ctx;
    if (w->len + len > w->cap) return false;
    memcpy(w->buf + w->len, data, len);
    w->len += len;
    return true;
}

static int mem_read_cb(void *ctx, uint32_t offset, uint8_t *buf, uint16_t len) {
    const uint8_t *src = (const uint8_t *)ctx;
    memcpy(buf, src + offset, len);
    return (int)len;
}

static void test_g5_compression_and_rf_loopback(void) {
    // Build a realistic 800x480 BWR UI pattern (96,000 B raw)
    enum { W = 800, H = 480, ROW_B = W / 8, PLANE_B = ROW_B * H };
    uint8_t *p0 = (uint8_t *)calloc(1, PLANE_B);
    uint8_t *p1 = (uint8_t *)calloc(1, PLANE_B);
    assert(p0 && p1);

    for (int y = 0; y < H; y++) {
        if (y == 40 || y == 41 || y == 440) {
            memset(p0 + y * ROW_B, 0xFF, ROW_B);
        } else if (y >= 80 && y < 240) {
            for (int x = 4; x < 40; x++) {
                p0[y * ROW_B + x] = (uint8_t)((y & 4) ? 0xAA : 0x55);
            }
        }
        if (y >= 260 && y < 380) {
            memset(p1 + y * ROW_B + 50, 0xFF, 30);
        }
    }

    uint8_t *comp = (uint8_t *)malloc(PLANE_B * 2U);
    assert(comp);
    oepl_g5_header_t hdr;
    memset(&hdr, 0, sizeof(hdr));
    hdr.magic[0] = OEPL_G5_MAGIC_0;
    hdr.magic[1] = OEPL_G5_MAGIC_1;
    hdr.flags = OEPL_G5_FLAG_2BPP;
    hdr.width = W;
    hdr.height = H;

    struct mem_writer mw = {comp + sizeof(hdr), PLANE_B * 2U - sizeof(hdr), 0};
    oepl_g5_enc_t enc;

    assert(oepl_g5_enc_init(&enc, W, H, mem_write_cb, &mw));
    for (int y = 0; y < H; y++) assert(oepl_g5_enc_push_row(&enc, p0 + y * ROW_B));
    uint32_t p0_sz = 0;
    assert(oepl_g5_enc_finish(&enc, &p0_sz));
    hdr.p0_comp_size = p0_sz;

    assert(oepl_g5_enc_init(&enc, W, H, mem_write_cb, &mw));
    for (int y = 0; y < H; y++) assert(oepl_g5_enc_push_row(&enc, p1 + y * ROW_B));
    uint32_t p1_sz = 0;
    assert(oepl_g5_enc_finish(&enc, &p1_sz));
    hdr.p1_comp_size = p1_sz;

    memcpy(comp, &hdr, sizeof(hdr));
    uint32_t comp_total = (uint32_t)sizeof(hdr) + p0_sz + p1_sz;
    assert(comp_total < 8192U); // Should compress 96 KB -> a few KB

    // Deliver compressed G5 payload over full RF loopback with packet loss
    reset_sim(27);
    oepl_tag_hal_t hal = make_hal();
    oepl_tag_ctx_t ctx;
    uint8_t block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];
    static const uint8_t tag_mac[8] = {0xAA, 0xBB, 0xCC, 0xFE, 0xFF, 0x01, 0x02, 0x05};
    oepl_tag_init(&ctx, tag_mac, 0x36, 0x0101, CAP_NFC_WAKE | CAP_SUPPORTS_COMPRESSION, 27, NULL, 0);

    s_ap_pending_payload = comp;
    s_ap_pending_size = comp_total;
    s_ap_pending_ver = 0x6531000000000001ULL;
    s_drop_every_n_parts = 7;

    struct v2SetPending sp = {0};
    memcpy(sp.mac, tag_mac, 8);
    sp.dataVer = s_ap_pending_ver;
    sp.dataSize = comp_total;
    sp.dataType = DATATYPE_IMG_G5;
    sp.dataTypeArg = EPD_LUT_DEFAULT;
    sp.ttlMin = 10;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));

    oepl_cycle_result_t r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(r.checked_in);
    assert(r.image_updated);
    assert(s_img_committed);
    assert(s_img_type == DATATYPE_IMG_G5);
    assert(s_img_size == comp_total);

    // Decode staged s_img_flash and verify exact pixel-for-pixel match
    oepl_g5_header_t rx_hdr;
    memcpy(&rx_hdr, s_img_flash, sizeof(rx_hdr));
    assert(oepl_g5_header_valid(&rx_hdr, s_img_size, W, H));

    oepl_g5_dec_t dec0, dec1;
    assert(oepl_g5_dec_init(&dec0, W, H, sizeof(rx_hdr), rx_hdr.p0_comp_size, mem_read_cb, s_img_flash));
    assert(oepl_g5_dec_init(&dec1, W, H, sizeof(rx_hdr) + rx_hdr.p0_comp_size, rx_hdr.p1_comp_size, mem_read_cb, s_img_flash));
    for (int y = 0; y < H; y++) {
        const uint8_t *r0 = NULL;
        const uint8_t *r1 = NULL;
        assert(oepl_g5_dec_next_row(&dec0, &r0));
        assert(oepl_g5_dec_next_row(&dec1, &r1));
        assert(memcmp(r0, p0 + y * ROW_B, ROW_B) == 0);
        assert(memcmp(r1, p1 + y * ROW_B, ROW_B) == 0);
    }

    free(comp);
    free(p0);
    free(p1);
    printf("PASS: test_g5_compression_and_rf_loopback (96000B -> %uB)\n", comp_total);

    // Also verify 152x296 (XM3Na 2.66" BWR, 5624 B per plane) G5 encode/decode round-trip
    {
        enum { W266 = 152, H266 = 296, ROW266 = W266 / 8, PLANE266 = ROW266 * H266 };
        uint8_t *p0_266 = (uint8_t *)calloc(1, PLANE266);
        uint8_t *p1_266 = (uint8_t *)calloc(1, PLANE266);
        assert(p0_266 && p1_266);
        for (int y = 0; y < H266; y++) {
            if (y == 24 || y == 124) memset(p0_266 + y * ROW266, 0xFF, ROW266);
            if (y >= 150 && y < 220) memset(p1_266 + y * ROW266 + 4, 0xAA, 8);
        }
        uint8_t *c266 = (uint8_t *)malloc(PLANE266 * 2U);
        assert(c266);
        oepl_g5_header_t h266;
        memset(&h266, 0, sizeof(h266));
        h266.magic[0] = OEPL_G5_MAGIC_0;
        h266.magic[1] = OEPL_G5_MAGIC_1;
        h266.flags = OEPL_G5_FLAG_2BPP;
        h266.width = W266;
        h266.height = H266;
        struct mem_writer mw266 = {c266 + sizeof(h266), PLANE266 * 2U - sizeof(h266), 0};
        oepl_g5_enc_t enc266;
        uint32_t p0_sz266 = 0, p1_sz266 = 0;
        assert(oepl_g5_enc_init(&enc266, W266, H266, mem_write_cb, &mw266));
        for (int y = 0; y < H266; y++) assert(oepl_g5_enc_push_row(&enc266, p0_266 + y * ROW266));
        assert(oepl_g5_enc_finish(&enc266, &p0_sz266));
        h266.p0_comp_size = p0_sz266;
        assert(oepl_g5_enc_init(&enc266, W266, H266, mem_write_cb, &mw266));
        for (int y = 0; y < H266; y++) assert(oepl_g5_enc_push_row(&enc266, p1_266 + y * ROW266));
        assert(oepl_g5_enc_finish(&enc266, &p1_sz266));
        h266.p1_comp_size = p1_sz266;
        uint32_t tot266 = (uint32_t)sizeof(h266) + p0_sz266 + p1_sz266;
        memcpy(c266, &h266, sizeof(h266));
        assert(tot266 < PLANE266 * 2U);
        assert(oepl_g5_header_valid(&h266, tot266, W266, H266));

        oepl_g5_dec_t d0, d1;
        assert(oepl_g5_dec_init(&d0, W266, H266, sizeof(h266), h266.p0_comp_size, mem_read_cb, c266));
        assert(oepl_g5_dec_init(&d1, W266, H266, sizeof(h266) + h266.p0_comp_size, h266.p1_comp_size, mem_read_cb, c266));
        for (int y = 0; y < H266; y++) {
            const uint8_t *r0 = NULL;
            const uint8_t *r1 = NULL;
            assert(oepl_g5_dec_next_row(&d0, &r0));
            assert(oepl_g5_dec_next_row(&d1, &r1));
            assert(memcmp(r0, p0_266 + y * ROW266, ROW266) == 0);
            assert(memcmp(r1, p1_266 + y * ROW266, ROW266) == 0);
        }
        free(c266);
        free(p0_266);
        free(p1_266);
    }
}

// ---------------------------------------------------------------------------
// Test 6: Real epd_cache.c append-only rotating partitions + dataVer cache hit
// ---------------------------------------------------------------------------
struct mock_nor_flash {
    uint8_t *mem;
    uint32_t size;
    uint32_t erases;
};

static void nor_read_cb(void *ctx, uint32_t addr, uint32_t len, uint8_t *buf) {
    struct mock_nor_flash *f = (struct mock_nor_flash *)ctx;
    assert(addr + len <= f->size);
    memcpy(buf, f->mem + addr, len);
}

static void nor_write_cb(void *ctx, uint32_t addr, uint32_t len, const uint8_t *buf) {
    struct mock_nor_flash *f = (struct mock_nor_flash *)ctx;
    assert(addr + len <= f->size);
    for (uint32_t i = 0; i < len; i++) {
        // Real NOR flash can only clear bits (1 -> 0) without an erase
        assert((f->mem[addr + i] & buf[i]) == buf[i]);
        f->mem[addr + i] &= buf[i];
    }
}

static void nor_erase_cb(void *ctx, uint32_t sector_addr) {
    struct mock_nor_flash *f = (struct mock_nor_flash *)ctx;
    assert((sector_addr & 0xFFFUL) == 0UL);
    assert(sector_addr + 4096UL <= f->size);
    memset(f->mem + sector_addr, 0xFF, 4096UL);
    f->erases++;
}

static epd_cache_ctx_t s_real_cache;
static struct mock_nor_flash s_nor_internal;
static uint8_t s_nor_mem_128k[128 * 1024];
static int s_real_cache_hits = 0;
static uint32_t s_real_displayed_addr = 0;
static uint32_t s_real_displayed_size = 0;

static bool real_cache_hit_cb(uint64_t ver, uint32_t size, uint8_t datatype, uint8_t lut) {
    assert(s_rf_asleep);
    (void)lut;
    uint32_t addr = 0;
    if (epd_cache_find(&s_real_cache, ver, size, datatype, &addr)) {
        s_real_cache_hits++;
        s_real_displayed_addr = addr;
        s_real_displayed_size = size;
        return true;
    }
    return false;
}

static bool real_cache_begin_cb(uint64_t ver, uint32_t size, uint8_t datatype, uint8_t lut) {
    assert(s_rf_asleep);
    return epd_cache_stage_begin(&s_real_cache, ver, size, datatype, lut, NULL);
}

static bool real_cache_write_cb(uint8_t block_id, const uint8_t *data, uint16_t len) {
    assert(s_rf_asleep);
    return epd_cache_stage_write_block(&s_real_cache, block_id, data, len);
}

static bool real_cache_commit_cb(void) {
    assert(s_rf_asleep);
    if (!epd_cache_stage_commit(&s_real_cache)) return false;
    s_real_displayed_addr = s_real_cache.pending_data_addr;
    s_real_displayed_size = s_real_cache.pending_hdr.data_size;
    return true;
}

static void test_rotating_cache_slots(void) {
    reset_sim(27);
    memset(s_nor_mem_128k, 0xFF, sizeof(s_nor_mem_128k));
    s_nor_internal.mem = s_nor_mem_128k;
    s_nor_internal.size = sizeof(s_nor_mem_128k);
    s_nor_internal.erases = 0;
    s_real_cache_hits = 0;

    // 4 x 32 KB rotating partitions (1 active + up to 3 locked)
    epd_cache_init(&s_real_cache, 0x00000UL, 32768UL, 4U,
                   nor_read_cb, nor_write_cb, nor_erase_cb, &s_nor_internal);

    oepl_tag_hal_t hal = make_hal();
    hal.image_cache_hit = real_cache_hit_cb;
    hal.image_stage_begin = real_cache_begin_cb;
    hal.image_stage_write_block = real_cache_write_cb;
    hal.image_stage_commit = real_cache_commit_cb;

    oepl_tag_ctx_t ctx;
    uint8_t block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];
    static const uint8_t tag_mac[8] = {0xAA, 0xBB, 0xCC, 0xFE, 0xFF, 0x01, 0x02, 0x06};
    oepl_tag_init(&ctx, tag_mac, 0x63, 0x0101, CAP_SUPPORTS_COMPRESSION, 27, NULL, 0);

    // Push 3 x 10 KB compressed images -> all 3 MUST append into Partition 0 with ONLY 1 partition erase (8 sectors)!
    uint8_t img_a[10000], img_b[10000], img_c[10000], img_d[10000];
    for (int i = 0; i < 10000; i++) {
        img_a[i] = (uint8_t)((i * 13 + 1) & 0xFF);
        img_b[i] = (uint8_t)((i * 29 + 2) & 0xFF);
        img_c[i] = (uint8_t)((i * 47 + 3) & 0xFF);
        img_d[i] = (uint8_t)((i * 61 + 4) & 0xFF);
    }

    struct v2SetPending sp = {0};
    memcpy(sp.mac, tag_mac, 8);
    sp.dataSize = 10000;
    sp.dataType = DATATYPE_IMG_G5;
    sp.ttlMin = 10;

    const uint8_t *first_batch[3] = {img_a, img_b, img_c};
    for (int k = 0; k < 3; k++) {
        s_rf_asleep = false;
        s_ap_pending_payload = first_batch[k];
        s_ap_pending_size = 10000;
        s_ap_pending_ver = 0xCA000001ULL + (uint64_t)k;
        sp.dataVer = s_ap_pending_ver;
        ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));
        oepl_cycle_result_t r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
        flush_ap_v2_events();
        assert(r.image_updated);
    }
    assert(s_nor_internal.erases == 8U); // Partition 0 erased ONCE (8 x 4KB = 32KB), 0 erases for appends!
    assert(s_real_cache.active_part == 0U);
    // Verify Telink ROM boot_guard at +0x08 of Partition 0 is strictly 0x00000000
    assert(s_nor_mem_128k[8] == 0 && s_nor_mem_128k[9] == 0 &&
           s_nor_mem_128k[10] == 0 && s_nor_mem_128k[11] == 0);

    // 4th 10 KB image won't fit in Partition 0 (3*10024 + 64 = 30136, remaining 2632 < 10024)
    // -> must lock Partition 0 and rotate to Partition 1!
    s_rf_asleep = false;
    s_ap_pending_payload = img_d;
    s_ap_pending_ver = 0xCA000004ULL;
    sp.dataVer = s_ap_pending_ver;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));
    oepl_cycle_result_t r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(r.image_updated);
    assert(s_real_cache.active_part == 1U);
    assert(s_nor_internal.erases == 16U);
    const epd_part_hdr_t *p0_hdr = (const epd_part_hdr_t *)(s_nor_mem_128k + 0);
    const epd_part_hdr_t *p1_hdr = (const epd_part_hdr_t *)(s_nor_mem_128k + 32768);
    assert(p0_hdr->state == EPD_PART_STATE_LOCKED);
    assert(p1_hdr->state == EPD_PART_STATE_ACTIVE);

    // Re-push img_a (sitting inside LOCKED Partition 0!) -> cache hit, 0 RF downloads, 0 erases!
    s_rf_asleep = false;
    s_ap_pending_payload = NULL;
    s_ap_pending_ver = 0xCA000001ULL;
    sp.dataVer = s_ap_pending_ver;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));
    r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(r.image_updated);
    assert(s_real_cache_hits == 1);
    assert(s_nor_internal.erases == 16U);
    assert(s_real_displayed_size == 10000U);
    assert(memcmp(s_nor_mem_128k + s_real_displayed_addr, img_a, 10000) == 0);

    // Re-pushing the exact same current_ver still refreshes from cache without downloading
    s_rf_asleep = false;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));
    r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(r.image_updated);
    assert(s_real_cache_hits == 2);
    assert(s_nor_internal.erases == 16U);

    // Fill partitions 1, 2, 3 with 12 KB images and wrap back to evict oldest locked Partition 0!
    uint8_t img_big[12000];
    memset(img_big, 0x5A, sizeof(img_big));
    for (int k = 0; k < 6; k++) {
        s_rf_asleep = false;
        s_ap_pending_payload = img_big;
        s_ap_pending_size = sizeof(img_big);
        s_ap_pending_ver = 0xCB000001ULL + (uint64_t)k;
        sp.dataSize = sizeof(img_big);
        sp.dataVer = s_ap_pending_ver;
        ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));
        r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
        flush_ap_v2_events();
        assert(r.image_updated);
    }
    // P1 holds 10KB+12KB, P2 holds 2x12KB, P3 holds 2x12KB, 6th 12KB image evicts oldest locked P0!
    assert(s_real_cache.active_part == 0U);
    assert(!epd_cache_find(&s_real_cache, 0xCA000001ULL, 10000U, DATATYPE_IMG_G5, NULL));

    // Cold reboot recovery + dirty-tail power-loss safety:
    // Simulate crashed download in Partition 0 (write 128 non-FF bytes at active_write_off without commit)
    uint32_t dirty_addr = s_real_cache.active_write_off;
    uint8_t dirty[128];
    memset(dirty, 0x11, sizeof(dirty));
    nor_write_cb(&s_nor_internal, dirty_addr, sizeof(dirty), dirty);
    // Re-init cache from cold boot (scanned = false)
    epd_cache_init(&s_real_cache, 0x00000UL, 32768UL, 4U,
                   nor_read_cb, nor_write_cb, nor_erase_cb, &s_nor_internal);
    uint32_t new_addr = 0;
    assert(epd_cache_stage_begin(&s_real_cache, 0xCC000001ULL, 1024U, DATATYPE_IMG_G5, 0, &new_addr));
    // Dirty tail forced rotation to oldest locked Partition 1 instead of overwriting non-0xFF flash!
    assert(s_real_cache.active_part == 1U);
    assert(epd_cache_stage_write_block(&s_real_cache, 0U, img_big, 1024U));
    assert(epd_cache_stage_commit(&s_real_cache));
    assert(epd_cache_find(&s_real_cache, 0xCC000001ULL, 1024U, DATATYPE_IMG_G5, &new_addr));

    // Also verify 16 x 128 KB external flash layout (2 MB)
    uint8_t *ext_mem = (uint8_t *)malloc(2U * 1024U * 1024U);
    assert(ext_mem);
    memset(ext_mem, 0xFF, 2U * 1024U * 1024U);
    struct mock_nor_flash nor_ext = {ext_mem, 2U * 1024U * 1024U, 0};
    epd_cache_ctx_t ext_cache;
    epd_cache_init(&ext_cache, 0x000000UL, 128U * 1024U, 16U,
                   nor_read_cb, nor_write_cb, nor_erase_cb, &nor_ext);
    for (int k = 0; k < 17; k++) {
        uint32_t addr = 0;
        // 96 KB image per partition -> 1 per 128 KB partition -> forces 17th to evict Partition 0
        assert(epd_cache_stage_begin(&ext_cache, 0xDD000001ULL + (uint64_t)k, 96000U, DATATYPE_IMG_RAW_2BPP, 0, &addr));
        assert(epd_cache_stage_commit(&ext_cache));
    }
    assert(ext_cache.active_part == 0U);
    assert(!epd_cache_find(&ext_cache, 0xDD000001ULL, 96000U, DATATYPE_IMG_RAW_2BPP, NULL));
    assert(epd_cache_find(&ext_cache, 0xDD000002ULL, 96000U, DATATYPE_IMG_RAW_2BPP, NULL));
    free(ext_mem);

    printf("PASS: test_rotating_cache_slots\n");
}

static void test_tx_power_command_and_reporting(void) {
    reset_sim(27);
    oepl_tag_hal_t hal = make_hal();
    oepl_tag_ctx_t ctx;
    uint8_t block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];
    static const uint8_t tag_mac[8] = {0xAA, 0xBB, 0xCC, 0xFE, 0xFF, 0x01, 0x02, 0x09};
    static const uint8_t ap_mac[8] = {0x11, 0x22, 0x33, 0xFE, 0xFF, 0x44, 0x55, 0x66};
    oepl_tag_init(&ctx, tag_mac, 0x63, 0x0100, 0x00, 27, ap_mac, 0);
    assert(ctx.last_rssi == 0);
    assert(ctx.last_lqi == 0);
    assert(ctx.baseline_tx_dbm == 3);

    // 1. Send CMD_DO_SET_TX_POWER (+8 dBm)
    uint8_t pwr_pld[1] = {(uint8_t)8};
    s_ap_pending_payload = pwr_pld;
    s_ap_pending_size = sizeof(pwr_pld);
    s_ap_pending_ver = 0xC0DE000600000001ULL;
    struct v2SetPending sp = {0};
    memcpy(sp.mac, tag_mac, 8);
    sp.dataVer = s_ap_pending_ver;
    sp.dataSize = sizeof(pwr_pld);
    sp.dataType = DATATYPE_COMMAND_DATA;
    sp.dataTypeArg = CMD_DO_SET_TX_POWER;
    sp.ttlMin = 10;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));

    oepl_cycle_result_t r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(r.checked_in);
    assert(s_cmd_tx_pwr_calls == 1);
    assert(s_last_cmd_tx_pwr == 8);
    assert(ctx.baseline_tx_dbm == 8);
    assert(s_ap_last_tx_pwr_enc == (uint8_t)(OEPL_ADR_TX_POWER_OFFSET + 3));
    assert(ctx.last_rssi == -48);
    assert(ctx.last_lqi == 210);

    // 2. Next cycle: attempt 0 uses +8 dBm and reports +8 dBm
    s_rf_asleep = false;
    s_tag_tx_power_hist_len = 0;
    r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    assert(r.checked_in);
    assert(s_tag_tx_power_hist_len >= 1 && s_tag_tx_power_history[0] == 8);
    assert(s_ap_last_tx_pwr_enc == (uint8_t)(OEPL_ADR_TX_POWER_OFFSET + 8));

    // 3. Configure baseline 0 dBm, then simulate missed check-in -> attempt 0 uses 0 dBm, attempt 1 uses +10 dBm
    oepl_tag_set_tx_power(&ctx, 0);
    s_ap_channel = 11; // mismatch so AP ignores check-in
    s_rf_asleep = false;
    s_tag_tx_power_hist_len = 0;
    r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    assert(!r.checked_in);
    assert(s_tag_tx_power_hist_len == 2);
    assert(s_tag_tx_power_history[0] == 0);
    assert(s_tag_tx_power_history[1] == 10);

    printf("PASS: test_tx_power_command_and_reporting\n");
}

static void test_tx_success_rate_tracking(void) {
    reset_sim(27);
    oepl_tag_hal_t hal = make_hal();
    oepl_tag_ctx_t ctx;
    uint8_t block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];
    static const uint8_t tag_mac[8] = {0xAA, 0xBB, 0xCC, 0xFE, 0xFF, 0x01, 0x02, 0x10};
    static const uint8_t ap_mac[8] = {0x11, 0x22, 0x33, 0xFE, 0xFF, 0x44, 0x55, 0x66};
    oepl_tag_init(&ctx, tag_mac, 0x63, 0x0106, 0x00, 27, ap_mac, 0);

    // 1. Cold boot: no completed samples yet -> -1 and reserved[1] == 0 on first check-in
    assert(oepl_tag_tx_success_pct(&ctx) == -1);
    oepl_cycle_result_t r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_BOOT, block_buf);
    flush_ap_v2_events();
    assert(r.checked_in);
    assert(s_ap_last_tx_ok_enc == 0U);
    assert(ctx.tx_sample_cnt == 1U);
    assert(oepl_tag_tx_success_pct(&ctx) == 100);

    // 2. Second check-in reports 100% (encoded as 101)
    s_rf_asleep = false;
    r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(r.checked_in);
    assert(s_ap_last_tx_ok_enc == (uint8_t)(OEPL_ADR_TX_SUCCESS_OFFSET + 100));
    assert(ctx.tx_sample_cnt == 2U);

    // 3. Drop attempt 0 of check-in -> attempt 1 reports 2/3 (67%), then succeeds -> 3/4 (75%)
    s_rf_asleep = false;
    s_drop_next_t2a_pkts = 1;
    r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(r.checked_in);
    assert(s_ap_last_tx_ok_enc == (uint8_t)(OEPL_ADR_TX_SUCCESS_OFFSET + 67));
    assert(ctx.tx_sample_cnt == 4U);
    assert(oepl_tag_tx_success_pct(&ctx) == 75);

    // 4. Full missed check-in cycle (2 failed attempts) -> 3/6 (50%)
    s_rf_asleep = false;
    s_drop_next_t2a_pkts = 2;
    r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    assert(!r.checked_in);
    assert(ctx.tx_sample_cnt == 6U);
    assert(oepl_tag_tx_success_pct(&ctx) == 50);

    // 5. Sliding 64-sample window evicts old failures after 64 consecutive successes
    for (int i = 0; i < 64; i++) {
        s_rf_asleep = false;
        r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
        flush_ap_v2_events();
        assert(r.checked_in);
    }
    assert(ctx.tx_sample_cnt == 64U);
    assert(oepl_tag_tx_success_pct(&ctx) == 100);

    // 6. Setting SAME TX power does NOT reset; changing TX power DOES reset
    oepl_tag_set_tx_power(&ctx, 3);
    assert(ctx.tx_sample_cnt == 64U);
    oepl_tag_set_tx_power(&ctx, 6);
    assert(ctx.tx_sample_cnt == 0U);
    assert(oepl_tag_tx_success_pct(&ctx) == -1);

    // 7. Channel change via scan resets window, while same-channel re-scan preserves it
    s_rf_asleep = false;
    r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(r.checked_in && ctx.tx_sample_cnt == 1U);
    ctx.force_scan = true;
    s_rf_asleep = false;
    r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(r.checked_in && ctx.channel == 27 && ctx.tx_sample_cnt == 2U);

    // Switch AP to channel 15 and force scan -> channel changes, stats reset before check-in TX
    s_ap_channel = 15;
    oepl_hal_rf_set_channel(15);
    struct v2SetConfig sc = {15, V2_NO_SUBGHZ_CHANNEL, 10, 0, 0, 0};
    ap_send_v2_cmd(V2_SET_CONFIG, &sc, sizeof(sc));
    ctx.force_scan = true;
    s_rf_asleep = false;
    r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(r.checked_in && ctx.channel == 15);
    assert(s_ap_last_tx_ok_enc == 0U);  // reset on channel change before sending AVAIL_DATA_REQ
    assert(ctx.tx_sample_cnt == 1U);    // then recorded this successful check-in

    printf("PASS: test_tx_success_rate_tracking\n");
}

static void test_missed_checkin_and_scan_recovery(void) {
    oepl_tag_hal_t hal = make_hal();
    uint8_t block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];

    // Subtest A: Fast 15s tag retries at 15s for >300s, then scans and finds AP on new channel 15
    {
        reset_sim(27);
        oepl_tag_ctx_t ctx;
        static const uint8_t tag_mac[8] = {0xAA, 0xBB, 0xCC, 0xFE, 0xFF, 0x01, 0x02, 0x11};
        oepl_tag_init(&ctx, tag_mac, 0x63, 0x0107, 0x02, 27, NULL, 0ULL);

        struct v2SetPending sp = {0};
        memcpy(sp.mac, tag_mac, 8);
        sp.dataType = DATATYPE_NOUPDATE;
        sp.nextCheckin = 0x800F; // 15s
        sp.ttlMin = 10;
        ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));

        oepl_cycle_result_t r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_FIRSTBOOT, block_buf);
        assert(r.checked_in);
        assert(r.next_checkin_sec == 15);
        assert(ctx.last_checkin_sec == 15);
        assert(ctx.ap_linked && ctx.channel == 27);

        // Move AP to channel 15
        s_ap_channel = 15;
        oepl_hal_rf_set_channel(15);
        struct v2SetConfig sc = {15, V2_NO_SUBGHZ_CHANNEL, 10, 0, 0, 0};
        ap_send_v2_cmd(V2_SET_CONFIG, &sc, sizeof(sc));

        // 21 timed cycles: offline_sec reaches 20 * 15 = 300s (not > 300s yet), stays linked on ch 27
        for (int i = 0; i < 21; i++) {
            s_rf_asleep = false;
            r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
            assert(!r.checked_in);
            assert(ctx.ap_linked);
            assert(ctx.channel == 27);
            assert(r.next_checkin_sec == 15);
            assert(ctx.pending_offline_sec == 15);
            assert(ctx.offline_sec == (uint32_t)(i * 15));
            assert(ctx.scan_misses == 0);
        }

        // Cycle 22 (t = 315s > 300s): enters AP scanning mode, finds AP on ch 15, and checks in
        s_rf_asleep = false;
        r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
        flush_ap_v2_events();
        assert(r.checked_in);
        assert(ctx.ap_linked);
        assert(ctx.channel == 15);
        assert(ctx.offline_sec == 0);
        assert(ctx.pending_offline_sec == 0);
        assert(ctx.scan_misses == 0);
        assert(ctx.missed_checkins == 0);
    }

    // Subtest B: Slow 600s tag caps retry at 40s for >300s, then enters scan mode with 3x tiered backoff
    {
        reset_sim(27);
        oepl_tag_ctx_t ctx;
        static const uint8_t tag_mac[8] = {0xAA, 0xBB, 0xCC, 0xFE, 0xFF, 0x01, 0x02, 0x12};
        oepl_tag_init(&ctx, tag_mac, 0x63, 0x0107, 0x02, 27, NULL, 0ULL);

        struct v2SetPending sp = {0};
        memcpy(sp.mac, tag_mac, 8);
        sp.dataType = DATATYPE_NOUPDATE;
        sp.nextCheckin = 10; // 10 min = 600s
        sp.ttlMin = 10;
        ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));

        oepl_cycle_result_t r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_FIRSTBOOT, block_buf);
        assert(r.checked_in);
        assert(r.next_checkin_sec == 600);
        assert(ctx.last_checkin_sec == 600);

        // Make AP unreachable across all scan channels
        s_ap_channel = 99;

        // 8 linked retries: offline_sec reaches 7 * 40 = 280s (<= 300s)
        for (int i = 0; i < 8; i++) {
            s_rf_asleep = false;
            r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
            assert(!r.checked_in);
            assert(ctx.ap_linked);
            assert(r.next_checkin_sec == 40);
            assert(ctx.pending_offline_sec == 40);
            assert(ctx.offline_sec == (uint32_t)(i * 40));
            assert(ctx.scan_misses == 0);
        }

        // Next cycle reaches 320s > 300s -> enters AP scanning mode and follows exact backoff sequence
        static const uint32_t k_expected_backoff[20] = {
            40, 40, 40,
            80, 80, 80,
            160, 160, 160,
            320, 320, 320,
            640, 640, 640,
            1280, 1280, 1280,
            1800, 1800
        };
        for (int k = 0; k < 20; k++) {
            s_rf_asleep = false;
            r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
            assert(!r.checked_in);
            assert(!ctx.ap_linked);
            assert(ctx.pending_offline_sec == 0);
            assert(ctx.scan_misses == (uint32_t)(k + 1));
            assert(r.next_checkin_sec == k_expected_backoff[k]);
        }

        // Bring AP back on ch 20 and wake via NFC -> immediate recovery
        s_ap_channel = 20;
        oepl_hal_rf_set_channel(20);
        struct v2SetConfig sc = {20, V2_NO_SUBGHZ_CHANNEL, 10, 0, 0, 0};
        ap_send_v2_cmd(V2_SET_CONFIG, &sc, sizeof(sc));

        s_rf_asleep = false;
        r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_NFC, block_buf);
        flush_ap_v2_events();
        assert(r.checked_in);
        assert(ctx.ap_linked);
        assert(ctx.channel == 20);
        assert(ctx.offline_sec == 0);
        assert(ctx.pending_offline_sec == 0);
        assert(ctx.scan_misses == 0);
        assert(ctx.missed_checkins == 0);
    }

    // Subtest C: Unlinked cold boot enters AP scan mode immediately with 40, 40, 40, 80
    {
        reset_sim(27);
        s_ap_channel = 99;
        oepl_tag_ctx_t ctx;
        static const uint8_t tag_mac[8] = {0xAA, 0xBB, 0xCC, 0xFE, 0xFF, 0x01, 0x02, 0x13};
        oepl_tag_init(&ctx, tag_mac, 0x63, 0x0107, 0x02, 0, NULL, 0ULL);
        assert(!ctx.ap_linked);

        static const uint32_t k_cold_expected[4] = {40, 40, 40, 80};
        for (int i = 0; i < 4; i++) {
            s_rf_asleep = false;
            oepl_cycle_result_t r = oepl_tag_run_cycle(
                &ctx, &hal, (i == 0) ? WAKEUP_REASON_FIRSTBOOT : WAKEUP_REASON_TIMED, block_buf);
            assert(!r.checked_in);
            assert(!ctx.ap_linked);
            assert(ctx.scan_misses == (uint32_t)(i + 1));
            assert(r.next_checkin_sec == k_cold_expected[i]);
        }
    }

    // Subtest D: NFC wakeup during linked retry does not inflate offline_sec; mid-retry recovery resets state
    {
        reset_sim(27);
        oepl_tag_ctx_t ctx;
        static const uint8_t tag_mac[8] = {0xAA, 0xBB, 0xCC, 0xFE, 0xFF, 0x01, 0x02, 0x14};
        static const uint8_t ap_mac[8]  = {0x11, 0x22, 0x33, 0xFE, 0xFF, 0x44, 0x55, 0x66};
        oepl_tag_init(&ctx, tag_mac, 0x63, 0x0107, 0x02, 27, ap_mac, 0ULL);

        s_ap_channel = 99;

        s_rf_asleep = false;
        oepl_cycle_result_t r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
        assert(!r.checked_in);
        assert(ctx.offline_sec == 0);
        assert(ctx.pending_offline_sec == 40);
        assert(r.next_checkin_sec == 40);

        // Early NFC tap must not credit the unfinished 40s timer sleep
        s_rf_asleep = false;
        r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_NFC, block_buf);
        assert(!r.checked_in);
        assert(ctx.offline_sec == 0);
        assert(ctx.pending_offline_sec == 40);
        assert(r.next_checkin_sec == 40);

        // Full timed wakeup credits 40s
        s_rf_asleep = false;
        r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
        assert(!r.checked_in);
        assert(ctx.offline_sec == 40);
        assert(ctx.pending_offline_sec == 40);

        // AP returns before 300s -> check-in succeeds and resets offline tracking
        s_ap_channel = 27;
        s_rf_asleep = false;
        r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
        flush_ap_v2_events();
        assert(r.checked_in);
        assert(ctx.ap_linked);
        assert(ctx.offline_sec == 0);
        assert(ctx.pending_offline_sec == 0);
        assert(ctx.missed_checkins == 0);
        assert(ctx.scan_misses == 0);
    }

    // Subtest E: PONG received during AP scan, but AVAIL_DATA_REQ dropped -> stays in scan mode with backoff
    {
        reset_sim(27);
        oepl_tag_ctx_t ctx;
        static const uint8_t tag_mac[8] = {0xAA, 0xBB, 0xCC, 0xFE, 0xFF, 0x01, 0x02, 0x15};
        oepl_tag_init(&ctx, tag_mac, 0x63, 0x0107, 0x02, 0, NULL, 0ULL);

        s_drop_avail_data_req = true;
        static const uint32_t k_pong_only_expected[4] = {40, 40, 40, 80};
        for (int i = 0; i < 4; i++) {
            s_rf_asleep = false;
            oepl_cycle_result_t r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
            assert(!r.checked_in);
            assert(!ctx.ap_linked);
            assert(ctx.pending_offline_sec == 0);
            assert(ctx.scan_misses == (uint32_t)(i + 1));
            assert(r.next_checkin_sec == k_pong_only_expected[i]);
        }

        s_drop_avail_data_req = false;
        s_rf_asleep = false;
        oepl_cycle_result_t r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
        flush_ap_v2_events();
        assert(r.checked_in);
        assert(ctx.ap_linked);
        assert(ctx.scan_misses == 0);
        assert(ctx.offline_sec == 0);
    }

    printf("PASS: test_missed_checkin_and_scan_recovery\n");
}

static void test_post_refresh_and_led_pattern(void) {
    assert(oepl_post_refresh_sleep_sec(true, 300UL) == 0UL);
    assert(oepl_post_refresh_sleep_sec(true, 40UL) == 0UL);
    assert(oepl_post_refresh_sleep_sec(false, 300UL) == 300UL);
    assert(oepl_post_refresh_sleep_sec(false, 40UL) == 40UL);

    assert(LED_FLASH_DURATION_MS == 15000UL);

    led_flash_step_t steps[3];
    size_t n = led_parse_oepl_steps(NULL, 0, steps);
    assert(n == 1);
    assert(steps[0].color_mask == LED_MASK_BLUE);
    assert(steps[0].on_ms == 150 && steps[0].off_ms == 150);

    // AP UI default short pattern: 01 00 01 (red)
    const uint8_t short_red[] = {0x01, 0x00, 0x01};
    n = led_parse_oepl_steps(short_red, sizeof(short_red), steps);
    assert(n == 1);
    assert(steps[0].color_mask == LED_MASK_RED);
    assert(steps[0].on_ms == 150 && steps[0].off_ms == 150);

    // Short pattern with zero color falls back to green
    const uint8_t short_zero[] = {0x00, 0x05};
    n = led_parse_oepl_steps(short_zero, sizeof(short_zero), steps);
    assert(n == 1);
    assert(steps[0].color_mask == LED_MASK_GREEN);

    // 12-byte OEPL pattern with 2 active steps
    const uint8_t pat12[12] = {
        0x01, 0x0F,
        0x01, 2, 3,   // red 200ms on, 300ms off
        0x04, 25, 0,  // blue 2500ms -> clamped 2000ms on, 0ms off
        0x00, 0, 0,   // skipped
        1             // repeat ignored; firmware loops for 15s
    };
    n = led_parse_oepl_steps(pat12, sizeof(pat12), steps);
    assert(n == 2);
    assert(steps[0].color_mask == LED_MASK_RED && steps[0].on_ms == 200 && steps[0].off_ms == 300);
    assert(steps[1].color_mask == LED_MASK_BLUE && steps[1].on_ms == 2000 && steps[1].off_ms == 0);

    // All-zero 12-byte pattern falls back to default blue blink
    const uint8_t pat_zero[12] = {0};
    n = led_parse_oepl_steps(pat_zero, sizeof(pat_zero), steps);
    assert(n == 1);
    assert(steps[0].color_mask == LED_MASK_BLUE);
    assert(steps[0].on_ms == 150 && steps[0].off_ms == 150);

    printf("PASS: test_post_refresh_and_led_pattern\n");
}

static void test_debug_protocol_rf_loopback(void) {
    reset_sim(27);
    s_ap_tag_ret_cnt = 0;
    memset(s_ap_tag_rets, 0, sizeof(s_ap_tag_rets));
    debug_proto_init();

    oepl_tag_hal_t hal = make_hal();
    hal.on_debug_cmd = debug_proto_handle_cmd;
    hal.on_debug_stream_begin = debug_proto_handle_stream_begin;
    hal.on_debug_stream_block = debug_proto_handle_stream_block;
    hal.on_debug_stream_commit = debug_proto_handle_stream_commit;
    hal.on_flush_return_data = debug_proto_flush;

    oepl_tag_ctx_t ctx;
    uint8_t block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];
    static const uint8_t tag_mac[8] = {0xAA, 0xBB, 0xCC, 0xFE, 0xFF, 0x01, 0x02, 0xD0};
    oepl_tag_init(&ctx, tag_mac, 0x63, 0x0108, CAP_SUPPORTS_COMPRESSION, 27, NULL, 0ULL);
    debug_proto_set_context(&ctx, &hal);

    // 1. 0-byte DEBUG_OP_PING with fast nextCheckIn (2s -> NOT clamped to 5s)
    const uint64_t ver_ping = 0xDB6000F000000001ULL;
    s_ap_pending_payload = NULL;
    s_ap_pending_size = 0;
    s_ap_pending_ver = ver_ping;
    struct v2SetPending sp = {0};
    memcpy(sp.mac, tag_mac, 8);
    sp.dataVer = ver_ping;
    sp.dataSize = 0;
    sp.dataType = DATATYPE_DEBUG_DATA;
    sp.dataTypeArg = DEBUG_OP_PING;
    sp.nextCheckin = 0x8002; // 2s
    sp.ttlMin = 10;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));

    oepl_cycle_result_t r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_BOOT, block_buf);
    flush_ap_v2_events();
    assert(r.checked_in && r.debug_handled && r.next_checkin_sec == 2);
    assert(s_ap_tag_ret_cnt == 1);
    assert(s_ap_tag_rets[0].data_ver == ver_ping);
    assert(s_ap_tag_rets[0].data_type == TAG_RET_DEBUG_RESP);
    assert(s_ap_tag_rets[0].part_id == TAG_RET_PART_FINAL);
    assert(strstr((const char *)s_ap_tag_rets[0].data, "pong proto=1") != NULL);

    // 2. Single-block (220 B) echo via custom opcode 0x01 -> multi-chunk uplink (220 B -> 3 chunks)
    uint8_t echo_pld[220];
    for (size_t i = 0; i < sizeof(echo_pld); i++) {
        echo_pld[i] = (uint8_t)('A' + (i % 26));
    }
    const uint64_t ver_echo = 0xDB60000100000002ULL;
    s_ap_pending_payload = echo_pld;
    s_ap_pending_size = sizeof(echo_pld);
    s_ap_pending_ver = ver_echo;
    memset(&sp, 0, sizeof(sp));
    memcpy(sp.mac, tag_mac, 8);
    sp.dataVer = ver_echo;
    sp.dataSize = sizeof(echo_pld);
    sp.dataType = DATATYPE_DEBUG_DATA;
    sp.dataTypeArg = 0x01;
    sp.ttlMin = 10;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));

    s_ap_tag_ret_cnt = 0;
    s_rf_asleep = false;
    r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(r.checked_in && r.debug_handled);
    assert(s_ap_tag_ret_cnt == 3);
    uint8_t reasm[220];
    size_t reasm_len = 0;
    for (int i = 0; i < 3; i++) {
        assert(s_ap_tag_rets[i].data_ver == ver_echo);
        assert((s_ap_tag_rets[i].part_id & TAG_RET_PART_MASK) == (uint8_t)i);
        if (i < 2) assert((s_ap_tag_rets[i].part_id & TAG_RET_PART_FINAL) == 0);
        else assert((s_ap_tag_rets[i].part_id & TAG_RET_PART_FINAL) != 0);
        memcpy(reasm + reasm_len, s_ap_tag_rets[i].data, s_ap_tag_rets[i].len);
        reasm_len += s_ap_tag_rets[i].len;
    }
    assert(reasm_len == sizeof(echo_pld));
    assert(memcmp(reasm, echo_pld, sizeof(echo_pld)) == 0);

    // 3. Multi-block (9000 B, 3 blocks) streaming via opcode 0x10
    uint8_t big_pld[9000];
    uint32_t expect_sum = 0;
    for (size_t i = 0; i < sizeof(big_pld); i++) {
        big_pld[i] = (uint8_t)((i * 37U + 13U) & 0xFFU);
        expect_sum = (expect_sum * 33UL) ^ (uint32_t)big_pld[i];
    }
    const uint64_t ver_stream = 0xDB60001000000003ULL;
    s_ap_pending_payload = big_pld;
    s_ap_pending_size = sizeof(big_pld);
    s_ap_pending_ver = ver_stream;
    memset(&sp, 0, sizeof(sp));
    memcpy(sp.mac, tag_mac, 8);
    sp.dataVer = ver_stream;
    sp.dataSize = sizeof(big_pld);
    sp.dataType = DATATYPE_DEBUG_DATA;
    sp.dataTypeArg = 0x10;
    sp.ttlMin = 10;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));

    s_ap_tag_ret_cnt = 0;
    s_rf_asleep = false;
    r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(r.checked_in && r.debug_handled);
    assert(s_ap_tag_ret_cnt == 1);
    char expect_resp[80];
    snprintf(expect_resp, sizeof(expect_resp), "stream op=0x10 bytes=9000 sum=0x%08lX", (unsigned long)expect_sum);
    assert(s_ap_tag_rets[0].len == strlen(expect_resp));
    assert(memcmp(s_ap_tag_rets[0].data, expect_resp, strlen(expect_resp)) == 0);

    // 4. Async retention log flush on DATATYPE_NOUPDATE check-in
    assert(debug_proto_queue_log("EPD done OK ms=1234 busy=0"));
    s_ap_tag_ret_cnt = 0;
    s_rf_asleep = false;
    r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(r.checked_in && !r.debug_handled);
    assert(s_ap_tag_ret_cnt == 1);
    assert(s_ap_tag_rets[0].data_type == TAG_RET_DEBUG_LOG);
    assert(strncmp((const char *)s_ap_tag_rets[0].data, "EPD done OK ms=1234 busy=0", 26) == 0);

    // 5. Fast-poll session via DEBUG_OP_SET_POLL (interval=2s, duration=5s)
    const uint8_t poll_pld[4] = {0x02, 0x00, 0x05, 0x00};
    const uint64_t ver_poll = 0xDB6000F100000004ULL;
    s_ap_pending_payload = poll_pld;
    s_ap_pending_size = sizeof(poll_pld);
    s_ap_pending_ver = ver_poll;
    memset(&sp, 0, sizeof(sp));
    memcpy(sp.mac, tag_mac, 8);
    sp.dataVer = ver_poll;
    sp.dataSize = sizeof(poll_pld);
    sp.dataType = DATATYPE_DEBUG_DATA;
    sp.dataTypeArg = DEBUG_OP_SET_POLL;
    sp.ttlMin = 10;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));

    s_ap_tag_ret_cnt = 0;
    s_rf_asleep = false;
    r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(r.checked_in && r.debug_handled);
    assert(debug_proto_apply_sleep_override(40, 0) == 2);
    assert(debug_proto_apply_sleep_override(40, 2) == 2);
    assert(debug_proto_apply_sleep_override(40, 2) == 2);
    assert(debug_proto_apply_sleep_override(40, 1) == 40); // expired back to normal interval

    printf("PASS: test_debug_protocol_rf_loopback\n");
}

static void test_selective_g5_multi_region_loopback(void) {
    assert(epd_select_selective_mode(OEPL_G5_FLAG_2BPP | OEPL_G5_FLAG_SELECTIVE_BWR) == EPD_REFRESH_SELECTIVE_BWR);
    assert(epd_select_selective_mode(OEPL_G5_FLAG_2BPP | OEPL_G5_FLAG_SELECTIVE_FAST) == EPD_REFRESH_SELECTIVE_BW_FAST);
    assert(epd_select_selective_mode(OEPL_G5_FLAG_2BPP) == EPD_REFRESH_SELECTIVE_BW);

    // 800x480 multi-region selective G5: 2 disjoint dirty rectangles
    // Rect 1 (top-right clock): White(1,0) & Black(0,1)
    // Rect 2 (sensor card):     White(1,0), Black(0,1), Red(1,1)
    // Everywhere else:          HOLD(0,0)
    const uint16_t W = 800U, H = 480U, ROW = 100U;
    const uint32_t PLANE = (uint32_t)ROW * H;
    uint8_t *p0 = (uint8_t *)calloc(1, PLANE);
    uint8_t *p1 = (uint8_t *)calloc(1, PLANE);
    assert(p0 && p1);

    for (uint16_t y = 8; y < 32; y++) {
        for (uint16_t x = 664; x < 792; x++) {
            uint8_t mask = (uint8_t)(0x80U >> (x & 7U));
            uint32_t idx = (uint32_t)y * ROW + (x >> 3);
            if (((x + y) & 4U) == 0U) p0[idx] |= mask; // WHITE
            else p1[idx] |= mask;                      // BLACK
        }
    }
    for (uint16_t y = 208; y < 480; y++) {
        for (uint16_t x = 648; x < 800; x++) {
            uint8_t mask = (uint8_t)(0x80U >> (x & 7U));
            uint32_t idx = (uint32_t)y * ROW + (x >> 3);
            if (y < 240) { p0[idx] |= mask; p1[idx] |= mask; } // RED
            else if (x < 720) p0[idx] |= mask;                 // WHITE
            else p1[idx] |= mask;                              // BLACK
        }
    }

    uint8_t *sel_buf = (uint8_t *)malloc(PLANE * 2U);
    assert(sel_buf);
    oepl_g5_header_t hdr;
    memset(&hdr, 0, sizeof(hdr));
    hdr.magic[0] = OEPL_G5_MAGIC_0;
    hdr.magic[1] = OEPL_G5_MAGIC_1;
    hdr.flags = (uint8_t)(OEPL_G5_FLAG_2BPP | OEPL_G5_FLAG_SELECTIVE_BWR);
    hdr.width = W;
    hdr.height = H;
    struct mem_writer mw = {sel_buf + sizeof(hdr), PLANE * 2U - sizeof(hdr), 0};
    oepl_g5_enc_t enc;
    uint32_t c0_sz = 0, c1_sz = 0;
    assert(oepl_g5_enc_init(&enc, W, H, mem_write_cb, &mw));
    for (uint16_t y = 0; y < H; y++) assert(oepl_g5_enc_push_row(&enc, p0 + (uint32_t)y * ROW));
    assert(oepl_g5_enc_finish(&enc, &c0_sz));
    hdr.p0_comp_size = c0_sz;
    assert(oepl_g5_enc_init(&enc, W, H, mem_write_cb, &mw));
    for (uint16_t y = 0; y < H; y++) assert(oepl_g5_enc_push_row(&enc, p1 + (uint32_t)y * ROW));
    assert(oepl_g5_enc_finish(&enc, &c1_sz));
    hdr.p1_comp_size = c1_sz;
    memcpy(sel_buf, &hdr, sizeof(hdr));
    uint32_t total_sz = (uint32_t)sizeof(hdr) + c0_sz + c1_sz;
    assert(total_sz < 2048U);
    assert(oepl_g5_header_valid(&hdr, total_sz, W, H));

    // Verify RF loopback downloads DATATYPE_IMG_SELECTIVE_G5 and bypasses cache-hit callback
    reset_sim(27);
    const uint8_t tag_mac[8] = {0x19, 0x7B, 0x46, 0xFE, 0xFF, 0x38, 0xC1, 0xA4};
    oepl_tag_ctx_t ctx;
    oepl_tag_init(&ctx, tag_mac, 0x36, 0x0117,
                  (uint8_t)(CAP_SUPPORTS_COMPRESSION | CAP_SUPPORTS_SELECTIVE),
                  27, NULL, 0x1111111111111111ULL);
    static uint8_t block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];
    oepl_tag_hal_t hal = make_hal();
    hal.image_cache_hit = real_cache_hit_cb;
    s_real_cache_hits = 0;

    s_ap_pending_payload = sel_buf;
    s_ap_pending_size = total_sz;
    s_ap_pending_ver = 0x1111111111111111ULL; // Same ver as current_ver — must STILL bypass cache!
    struct v2SetPending sp;
    memset(&sp, 0, sizeof(sp));
    memcpy(sp.mac, tag_mac, 8);
    sp.dataVer = s_ap_pending_ver;
    sp.dataSize = total_sz;
    sp.dataType = DATATYPE_IMG_SELECTIVE_G5;
    sp.dataTypeArg = EPD_LUT_FAST_BWR;
    sp.ttlMin = 10;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));

    s_rf_asleep = false;
    oepl_cycle_result_t r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(r.checked_in && r.image_updated);
    assert(s_real_cache_hits == 0);
    assert(s_img_size == total_sz);
    assert(memcmp(s_img_flash, sel_buf, total_sz) == 0);

    // Verify inverted HW stream truth table on decoded rows:
    // HOLD(0,0)->(1,1), WHITE(1,0)->(0,1), BLACK(0,1)->(1,0), RED(1,1)->(0,0)
    oepl_g5_dec_t d0, d1;
    assert(oepl_g5_dec_init(&d0, W, H, sizeof(hdr), c0_sz, mem_read_cb, s_img_flash));
    assert(oepl_g5_dec_init(&d1, W, H, sizeof(hdr) + c0_sz, c1_sz, mem_read_cb, s_img_flash));
    for (uint16_t y = 0; y < H; y++) {
        const uint8_t *r0 = NULL, *r1 = NULL;
        assert(oepl_g5_dec_next_row(&d0, &r0));
        assert(oepl_g5_dec_next_row(&d1, &r1));
        assert(memcmp(r0, p0 + (uint32_t)y * ROW, ROW) == 0);
        assert(memcmp(r1, p1 + (uint32_t)y * ROW, ROW) == 0);
        if (y == 100U) {
            assert((uint8_t)(~r0[0]) == 0xFFU && (uint8_t)(~r1[0]) == 0xFFU); // HOLD -> (1,1)
        } else if (y == 220U) {
            assert((uint8_t)(~r0[82]) == 0x00U && (uint8_t)(~r1[82]) == 0x00U); // RED -> (0,0)
        }
    }

    free(sel_buf);
    free(p0);
    free(p1);
    printf("PASS: test_selective_g5_multi_region_loopback (96000B -> %luB)\n", (unsigned long)total_sz);
}

static void test_selective_g5_endor0420_ssd1683(void) {
    // 400x300 multi-region selective G5 for endor0420 (SSD1683 0xCF):
    //   wire (0,0) HOLD  -> (0x26=1, 0x24=1) = LUT1 (0 V)
    //   wire (0,1) BLACK -> (0x26=1, 0x24=0) = LUT2 (VSH1)
    //   wire (1,0) WHITE -> (0x26=0, 0x24=1) = LUT3 (VSL)
    //   wire (1,1) RED   -> (0x26=0, 0x24=0) = LUT4 (VSH2 / 0 V)
    const uint16_t W = 400U, H = 300U, ROW = 50U;
    const uint32_t PLANE = (uint32_t)ROW * H;
    uint8_t *p0 = (uint8_t *)calloc(1, PLANE);
    uint8_t *p1 = (uint8_t *)calloc(1, PLANE);
    assert(p0 && p1);

    // Rect 1: clock [264..391, 8..47] (B/W/R)
    for (uint16_t y = 8; y < 48; y++) {
        for (uint16_t x = 264; x < 392; x++) {
            uint8_t mask = (uint8_t)(0x80U >> (x & 7U));
            uint32_t idx = (uint32_t)y * ROW + (x >> 3);
            if (x < 304) { p0[idx] |= mask; }                     // WHITE (1,0)
            else if (x < 344) { p1[idx] |= mask; }                // BLACK (0,1)
            else { p0[idx] |= mask; p1[idx] |= mask; }            // RED   (1,1)
        }
    }
    // Rect 2: sensor card [216..391, 136..287]
    for (uint16_t y = 136; y < 288; y++) {
        for (uint16_t x = 216; x < 392; x++) {
            uint8_t mask = (uint8_t)(0x80U >> (x & 7U));
            uint32_t idx = (uint32_t)y * ROW + (x >> 3);
            if (x < 272) p0[idx] |= mask;                         // WHITE (1,0)
            else if (x < 336) p1[idx] |= mask;                    // BLACK (0,1)
            else { p0[idx] |= mask; p1[idx] |= mask; }            // RED   (1,1)
        }
    }

    uint8_t *sel_buf = (uint8_t *)malloc(PLANE * 2U);
    assert(sel_buf);
    oepl_g5_header_t hdr;
    memset(&hdr, 0, sizeof(hdr));
    hdr.magic[0] = OEPL_G5_MAGIC_0;
    hdr.magic[1] = OEPL_G5_MAGIC_1;
    hdr.flags = (uint8_t)(OEPL_G5_FLAG_2BPP | OEPL_G5_FLAG_SELECTIVE_BWR);
    hdr.width = W;
    hdr.height = H;
    struct mem_writer mw = {sel_buf + sizeof(hdr), PLANE * 2U - sizeof(hdr), 0};
    oepl_g5_enc_t enc;
    uint32_t c0_sz = 0, c1_sz = 0;
    assert(oepl_g5_enc_init(&enc, W, H, mem_write_cb, &mw));
    for (uint16_t y = 0; y < H; y++) assert(oepl_g5_enc_push_row(&enc, p0 + (uint32_t)y * ROW));
    assert(oepl_g5_enc_finish(&enc, &c0_sz));
    hdr.p0_comp_size = c0_sz;
    assert(oepl_g5_enc_init(&enc, W, H, mem_write_cb, &mw));
    for (uint16_t y = 0; y < H; y++) assert(oepl_g5_enc_push_row(&enc, p1 + (uint32_t)y * ROW));
    assert(oepl_g5_enc_finish(&enc, &c1_sz));
    hdr.p1_comp_size = c1_sz;
    memcpy(sel_buf, &hdr, sizeof(hdr));
    uint32_t total_sz = (uint32_t)sizeof(hdr) + c0_sz + c1_sz;
    assert(total_sz < 1024U);
    assert(oepl_g5_header_valid(&hdr, total_sz, W, H));

    reset_sim(27);
    const uint8_t tag_mac[8] = {0x64, 0xEE, 0x53, 0xFE, 0xFF, 0x38, 0xC1, 0xA4};
    oepl_tag_ctx_t ctx;
    oepl_tag_init(&ctx, tag_mac, 0x63, 0x011A,
                  (uint8_t)(CAP_SUPPORTS_COMPRESSION | CAP_SUPPORTS_SELECTIVE),
                  27, NULL, 0x2222222222222222ULL);
    static uint8_t block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];
    oepl_tag_hal_t hal = make_hal();
    hal.image_cache_hit = real_cache_hit_cb;
    s_real_cache_hits = 0;

    s_ap_pending_payload = sel_buf;
    s_ap_pending_size = total_sz;
    s_ap_pending_ver = 0x2222222222222222ULL;
    struct v2SetPending sp;
    memset(&sp, 0, sizeof(sp));
    memcpy(sp.mac, tag_mac, 8);
    sp.dataVer = s_ap_pending_ver;
    sp.dataSize = total_sz;
    sp.dataType = DATATYPE_IMG_SELECTIVE_G5;
    sp.dataTypeArg = EPD_LUT_FAST_BWR;
    sp.ttlMin = 10;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));

    s_rf_asleep = false;
    oepl_cycle_result_t r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(r.checked_in && r.image_updated);
    assert(s_real_cache_hits == 0);
    assert(s_img_size == total_sz);
    assert(memcmp(s_img_flash, sel_buf, total_sz) == 0);

    // Check SSD1683 0xCF inverted (0x26 = ~p0, 0x24 = ~p1) truth table
    oepl_g5_dec_t d0, d1;
    assert(oepl_g5_dec_init(&d0, W, H, sizeof(hdr), c0_sz, mem_read_cb, s_img_flash));
    assert(oepl_g5_dec_init(&d1, W, H, sizeof(hdr) + c0_sz, c1_sz, mem_read_cb, s_img_flash));
    for (uint16_t y = 0; y < H; y++) {
        const uint8_t *r0 = NULL, *r1 = NULL;
        assert(oepl_g5_dec_next_row(&d0, &r0));
        assert(oepl_g5_dec_next_row(&d1, &r1));
        if (y == 100U) {
            assert((uint8_t)(~r0[0]) == 0xFFU && (uint8_t)(~r1[0]) == 0xFFU);   // HOLD  -> (1,1) LUT1
        } else if (y == 200U) {
            assert((uint8_t)(~r0[30]) == 0x00U && (uint8_t)(~r1[30]) == 0xFFU); // WHITE -> (0,1) LUT3
            assert((uint8_t)(~r0[38]) == 0xFFU && (uint8_t)(~r1[38]) == 0x00U); // BLACK -> (1,0) LUT2
            assert((uint8_t)(~r0[45]) == 0x00U && (uint8_t)(~r1[45]) == 0x00U); // RED   -> (0,0) LUT4
        }
    }

    free(sel_buf);
    free(p0);
    free(p1);
    printf("PASS: test_selective_g5_endor0420_ssd1683 (30000B -> %luB)\n", (unsigned long)total_sz);
}

static void test_selective_g5_xl3na_uc8176(void) {
    // 400x300 multi-region selective G5 for xl3na (UC8176 rev=000700 two-pass SelG5-BWR):
    //   Pass 1 (KW  0x3F 0x0D, DDX=01): OLD=~p0, NEW=~p1
    //     HOLD(0,0)->(1,1) LUTWW(0V), W(1,0)->(0,1) LUTBW(W), B(0,1)->(1,0) LUTWB(B), R(1,1)->(0,0) LUTBB(R-prep)
    //   Pass 2 (KWR 0x2F 0x0D, DDX=11, CDI=0xF7): DTM1=~p1, DTM2=~(p0&p1)
    //     HOLD(0,0)->(1,1) LUTW(0V), W(1,0)->(1,1) LUTW(0V), B(0,1)->(0,1) LUTB(0V+10f+B), R(1,1)->(0,0) LUTR(+VDHR)
    const uint16_t W = 400U, H = 300U, ROW = 50U;
    const uint32_t PLANE = (uint32_t)ROW * H;
    uint8_t *p0 = (uint8_t *)calloc(1, PLANE);
    uint8_t *p1 = (uint8_t *)calloc(1, PLANE);
    assert(p0 && p1);

    // Rect 1: clock [264..391, 8..47]
    for (uint16_t y = 8; y < 48; y++) {
        for (uint16_t x = 264; x < 392; x++) {
            uint8_t mask = (uint8_t)(0x80U >> (x & 7U));
            uint32_t idx = (uint32_t)y * ROW + (x >> 3);
            if (x < 304) { p0[idx] |= mask; }
            else if (x < 344) { p1[idx] |= mask; }
            else { p0[idx] |= mask; p1[idx] |= mask; }
        }
    }
    // Rect 2: sensor card [216..391, 136..287]
    for (uint16_t y = 136; y < 288; y++) {
        for (uint16_t x = 216; x < 392; x++) {
            uint8_t mask = (uint8_t)(0x80U >> (x & 7U));
            uint32_t idx = (uint32_t)y * ROW + (x >> 3);
            if (x < 272) p0[idx] |= mask;
            else if (x < 336) p1[idx] |= mask;
            else { p0[idx] |= mask; p1[idx] |= mask; }
        }
    }

    uint8_t *sel_buf = (uint8_t *)malloc(PLANE * 2U);
    assert(sel_buf);
    oepl_g5_header_t hdr;
    memset(&hdr, 0, sizeof(hdr));
    hdr.magic[0] = OEPL_G5_MAGIC_0;
    hdr.magic[1] = OEPL_G5_MAGIC_1;
    hdr.flags = (uint8_t)(OEPL_G5_FLAG_2BPP | OEPL_G5_FLAG_SELECTIVE_BWR);
    hdr.width = W;
    hdr.height = H;
    struct mem_writer mw = {sel_buf + sizeof(hdr), PLANE * 2U - sizeof(hdr), 0};
    oepl_g5_enc_t enc;
    uint32_t c0_sz = 0, c1_sz = 0;
    assert(oepl_g5_enc_init(&enc, W, H, mem_write_cb, &mw));
    for (uint16_t y = 0; y < H; y++) assert(oepl_g5_enc_push_row(&enc, p0 + (uint32_t)y * ROW));
    assert(oepl_g5_enc_finish(&enc, &c0_sz));
    hdr.p0_comp_size = c0_sz;
    assert(oepl_g5_enc_init(&enc, W, H, mem_write_cb, &mw));
    for (uint16_t y = 0; y < H; y++) assert(oepl_g5_enc_push_row(&enc, p1 + (uint32_t)y * ROW));
    assert(oepl_g5_enc_finish(&enc, &c1_sz));
    hdr.p1_comp_size = c1_sz;
    memcpy(sel_buf, &hdr, sizeof(hdr));
    uint32_t total_sz = (uint32_t)sizeof(hdr) + c0_sz + c1_sz;
    assert(total_sz < 1024U);
    assert(oepl_g5_header_valid(&hdr, total_sz, W, H));

    reset_sim(27);
    const uint8_t tag_mac[8] = {0x03, 0x18, 0x01, 0xFE, 0xFF, 0x6D, 0xA0, 0x48};
    oepl_tag_ctx_t ctx;
    oepl_tag_init(&ctx, tag_mac, 0x63, 0x011B,
                  (uint8_t)(CAP_SUPPORTS_COMPRESSION | CAP_SUPPORTS_SELECTIVE),
                  27, NULL, 0x3333333333333333ULL);
    static uint8_t block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];
    oepl_tag_hal_t hal = make_hal();
    hal.image_cache_hit = real_cache_hit_cb;
    s_real_cache_hits = 0;

    s_ap_pending_payload = sel_buf;
    s_ap_pending_size = total_sz;
    s_ap_pending_ver = 0x3333333333333333ULL;
    struct v2SetPending sp;
    memset(&sp, 0, sizeof(sp));
    memcpy(sp.mac, tag_mac, 8);
    sp.dataVer = s_ap_pending_ver;
    sp.dataSize = total_sz;
    sp.dataType = DATATYPE_IMG_SELECTIVE_G5;
    sp.dataTypeArg = EPD_LUT_FAST_BWR;
    sp.ttlMin = 10;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));

    s_rf_asleep = false;
    oepl_cycle_result_t r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(r.checked_in && r.image_updated);
    assert(s_real_cache_hits == 0);
    assert(s_img_size == total_sz);
    assert(memcmp(s_img_flash, sel_buf, total_sz) == 0);

    // Check Pass 1 (OLD=~p0, NEW=~p1) and Pass 2 (DTM1=~p1, DTM2=~(p0&p1)) truth tables
    oepl_g5_dec_t d0, d1;
    assert(oepl_g5_dec_init(&d0, W, H, sizeof(hdr), c0_sz, mem_read_cb, s_img_flash));
    assert(oepl_g5_dec_init(&d1, W, H, sizeof(hdr) + c0_sz, c1_sz, mem_read_cb, s_img_flash));
    for (uint16_t y = 0; y < H; y++) {
        const uint8_t *r0 = NULL, *r1 = NULL;
        assert(oepl_g5_dec_next_row(&d0, &r0));
        assert(oepl_g5_dec_next_row(&d1, &r1));
        if (y == 100U) {
            uint8_t p0b = r0[0], p1b = r1[0];
            assert((uint8_t)(~p0b) == 0xFFU && (uint8_t)(~p1b) == 0xFFU);                // P1 HOLD -> (1,1) LUTWW
            assert((uint8_t)(~p1b) == 0xFFU && (uint8_t)(~(p0b & p1b)) == 0xFFU);        // P2 HOLD -> (1,1) LUTW
        } else if (y == 200U) {
            uint8_t wp0 = r0[30], wp1 = r1[30];
            uint8_t bp0 = r0[38], bp1 = r1[38];
            uint8_t rp0 = r0[45], rp1 = r1[45];
            // Pass 1
            assert((uint8_t)(~wp0) == 0x00U && (uint8_t)(~wp1) == 0xFFU);                // W -> (0,1) LUTBW
            assert((uint8_t)(~bp0) == 0xFFU && (uint8_t)(~bp1) == 0x00U);                // B -> (1,0) LUTWB
            assert((uint8_t)(~rp0) == 0x00U && (uint8_t)(~rp1) == 0x00U);                // R -> (0,0) LUTBB
            // Pass 2
            assert((uint8_t)(~wp1) == 0xFFU && (uint8_t)(~(wp0 & wp1)) == 0xFFU);        // W -> (1,1) LUTW (0V)
            assert((uint8_t)(~bp1) == 0x00U && (uint8_t)(~(bp0 & bp1)) == 0xFFU);        // B -> (0,1) LUTB
            assert((uint8_t)(~rp1) == 0x00U && (uint8_t)(~(rp0 & rp1)) == 0x00U);        // R -> (0,0) LUTR
        }
    }

    free(sel_buf);
    free(p0);
    free(p1);
    printf("PASS: test_selective_g5_xl3na_uc8176 (30000B -> %luB)\n", (unsigned long)total_sz);
}

static void test_selective_g5_endor0750_nfc_uc8179(void) {
    // 800x480 multi-region selective G5 for endor0750-nfc (UC8179 two-pass SelG5-BWR):
    //   Pass 1 (KW  0x3F, CDI=0xA1,0x07 Hi-Z, DDX=01): OLD=~p0, NEW=~p1
    //     HOLD(0,0)->(1,1) LUTWW(0V), W(1,0)->(0,1) LUTKW(W), B(0,1)->(1,0) LUTWK(B), R(1,1)->(0,0) LUTKK(R-prep)
    //   Pass 2 (KWR 0x2F, CDI=0xA0,0x07 Hi-Z, DDX=00): DTM1=p1, DTM2=p0&p1
    //     HOLD(0,0)->(0,0) LUTW(0V), W(1,0)->(0,0) LUTW(0V), B(0,1)->(0,1) LUTK(0V+snap), R(1,1)->(1,1) LUTR(+VDHR)
    const uint16_t W = 800U, H = 480U, ROW = 100U;
    const uint32_t PLANE = (uint32_t)ROW * H;
    uint8_t *p0 = (uint8_t *)calloc(1, PLANE);
    uint8_t *p1 = (uint8_t *)calloc(1, PLANE);
    assert(p0 && p1);

    // Rect 1: clock [544..783, 16..83]
    for (uint16_t y = 16; y < 84; y++) {
        for (uint16_t x = 544; x < 784; x++) {
            uint8_t mask = (uint8_t)(0x80U >> (x & 7U));
            uint32_t idx = (uint32_t)y * ROW + (x >> 3);
            if (x < 624) { p0[idx] |= mask; }
            else if (x < 704) { p1[idx] |= mask; }
            else { p0[idx] |= mask; p1[idx] |= mask; }
        }
    }
    // Rect 2: sensor card [448..783, 216..463]
    for (uint16_t y = 216; y < 464; y++) {
        for (uint16_t x = 448; x < 784; x++) {
            uint8_t mask = (uint8_t)(0x80U >> (x & 7U));
            uint32_t idx = (uint32_t)y * ROW + (x >> 3);
            if (x < 560) p0[idx] |= mask;
            else if (x < 672) p1[idx] |= mask;
            else { p0[idx] |= mask; p1[idx] |= mask; }
        }
    }

    uint8_t *sel_buf = (uint8_t *)malloc(PLANE * 2U);
    assert(sel_buf);
    oepl_g5_header_t hdr;
    memset(&hdr, 0, sizeof(hdr));
    hdr.magic[0] = OEPL_G5_MAGIC_0;
    hdr.magic[1] = OEPL_G5_MAGIC_1;
    hdr.flags = (uint8_t)(OEPL_G5_FLAG_2BPP | OEPL_G5_FLAG_SELECTIVE_BWR);
    hdr.width = W;
    hdr.height = H;
    struct mem_writer mw = {sel_buf + sizeof(hdr), PLANE * 2U - sizeof(hdr), 0};
    oepl_g5_enc_t enc;
    uint32_t c0_sz = 0, c1_sz = 0;
    assert(oepl_g5_enc_init(&enc, W, H, mem_write_cb, &mw));
    for (uint16_t y = 0; y < H; y++) assert(oepl_g5_enc_push_row(&enc, p0 + (uint32_t)y * ROW));
    assert(oepl_g5_enc_finish(&enc, &c0_sz));
    hdr.p0_comp_size = c0_sz;
    assert(oepl_g5_enc_init(&enc, W, H, mem_write_cb, &mw));
    for (uint16_t y = 0; y < H; y++) assert(oepl_g5_enc_push_row(&enc, p1 + (uint32_t)y * ROW));
    assert(oepl_g5_enc_finish(&enc, &c1_sz));
    hdr.p1_comp_size = c1_sz;
    memcpy(sel_buf, &hdr, sizeof(hdr));
    uint32_t total_sz = (uint32_t)sizeof(hdr) + c0_sz + c1_sz;
    assert(total_sz < 1024U);
    assert(oepl_g5_header_valid(&hdr, total_sz, W, H));

    reset_sim(27);
    const uint8_t tag_mac[8] = {0xDC, 0xB4, 0xD8, 0xFE, 0xFF, 0x38, 0xC1, 0xA4};
    oepl_tag_ctx_t ctx;
    oepl_tag_init(&ctx, tag_mac, 0x36, 0x011C,
                  (uint8_t)(CAP_SUPPORTS_COMPRESSION | CAP_SUPPORTS_SELECTIVE),
                  27, NULL, 0x4444444444444444ULL);
    static uint8_t block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];
    oepl_tag_hal_t hal = make_hal();
    hal.image_cache_hit = real_cache_hit_cb;
    s_real_cache_hits = 0;

    s_ap_pending_payload = sel_buf;
    s_ap_pending_size = total_sz;
    s_ap_pending_ver = 0x4444444444444444ULL;
    struct v2SetPending sp;
    memset(&sp, 0, sizeof(sp));
    memcpy(sp.mac, tag_mac, 8);
    sp.dataVer = s_ap_pending_ver;
    sp.dataSize = total_sz;
    sp.dataType = DATATYPE_IMG_SELECTIVE_G5;
    sp.dataTypeArg = EPD_LUT_FAST_BWR;
    sp.ttlMin = 10;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));

    s_rf_asleep = false;
    oepl_cycle_result_t r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(r.checked_in && r.image_updated);
    assert(s_real_cache_hits == 0);
    assert(s_img_size == total_sz);
    assert(memcmp(s_img_flash, sel_buf, total_sz) == 0);

    // Check Pass 1 (OLD=~p0, NEW=~p1) and Pass 2 (DTM1=p1, DTM2=p0&p1) truth tables
    oepl_g5_dec_t d0, d1;
    assert(oepl_g5_dec_init(&d0, W, H, sizeof(hdr), c0_sz, mem_read_cb, s_img_flash));
    assert(oepl_g5_dec_init(&d1, W, H, sizeof(hdr) + c0_sz, c1_sz, mem_read_cb, s_img_flash));
    for (uint16_t y = 0; y < H; y++) {
        const uint8_t *r0 = NULL, *r1 = NULL;
        assert(oepl_g5_dec_next_row(&d0, &r0));
        assert(oepl_g5_dec_next_row(&d1, &r1));
        if (y == 150U) {
            uint8_t p0b = r0[0], p1b = r1[0];
            assert((uint8_t)(~p0b) == 0xFFU && (uint8_t)(~p1b) == 0xFFU);         // P1 HOLD -> (1,1) LUTWW
            assert(p1b == 0x00U && (uint8_t)(p0b & p1b) == 0x00U);               // P2 HOLD -> (0,0) LUTW
        } else if (y == 300U) {
            uint8_t wp0 = r0[62], wp1 = r1[62]; // x=496..503 (W)
            uint8_t bp0 = r0[77], bp1 = r1[77]; // x=616..623 (B)
            uint8_t rp0 = r0[90], rp1 = r1[90]; // x=720..727 (R)
            // Pass 1 (DDX=01)
            assert((uint8_t)(~wp0) == 0x00U && (uint8_t)(~wp1) == 0xFFU);        // W -> (0,1) LUTKW
            assert((uint8_t)(~bp0) == 0xFFU && (uint8_t)(~bp1) == 0x00U);        // B -> (1,0) LUTWK
            assert((uint8_t)(~rp0) == 0x00U && (uint8_t)(~rp1) == 0x00U);        // R -> (0,0) LUTKK
            // Pass 2 (DDX=00)
            assert(wp1 == 0x00U && (uint8_t)(wp0 & wp1) == 0x00U);               // W -> (0,0) LUTW (0V)
            assert(bp1 == 0xFFU && (uint8_t)(bp0 & bp1) == 0x00U);               // B -> (1,0) LUTK
            assert(rp1 == 0xFFU && (uint8_t)(rp0 & rp1) == 0xFFU);               // R -> (1,1) LUTR
        }
    }

    free(sel_buf);
    free(p0);
    free(p1);
    printf("PASS: test_selective_g5_endor0750_nfc_uc8179 (96000B -> %luB)\n", (unsigned long)total_sz);
}

static void test_selective_g5_xm3na_ssd1680(void) {
    // 152x296 multi-region selective G5 for xm3na (SSD1680 single-pass 0xCF Mode 2):
    //   stream_g5_selective_staged() writes OLD (0x26) = ~p0, NEW (0x24) = ~p1:
    //     HOLD(0,0)->(1,1) LUT3(0V), W(1,0)->(0,1) LUT1(VSL), B(0,1)->(1,0) LUT2(VSH1), R(1,1)->(0,0) LUT0(VSH2)
    const uint16_t W = 152U, H = 296U, ROW = 19U;
    const uint32_t PLANE = (uint32_t)ROW * H; // 5624 B
    uint8_t *p0 = (uint8_t *)calloc(1, PLANE);
    uint8_t *p1 = (uint8_t *)calloc(1, PLANE);
    assert(p0 && p1);

    // Region 1: header clock strip [x=16..47, y=0..87]
    for (uint16_t y = 0; y < 88; y++) {
        for (uint16_t x = 16; x < 48; x++) {
            uint8_t mask = (uint8_t)(0x80U >> (x & 7U));
            uint32_t idx = (uint32_t)y * ROW + (x >> 3);
            if (x < 24) p0[idx] |= mask;
            else if (x < 32) p1[idx] |= mask;
            else { p0[idx] |= mask; p1[idx] |= mask; }
        }
    }
    // Region 2: lower card [x=32..143, y=152..283]
    for (uint16_t y = 152; y < 284; y++) {
        for (uint16_t x = 32; x < 144; x++) {
            uint8_t mask = (uint8_t)(0x80U >> (x & 7U));
            uint32_t idx = (uint32_t)y * ROW + (x >> 3);
            if (x < 72) p0[idx] |= mask;
            else if (x < 112) p1[idx] |= mask;
            else { p0[idx] |= mask; p1[idx] |= mask; }
        }
    }

    uint8_t *sel_buf = (uint8_t *)malloc(PLANE * 2U);
    assert(sel_buf);
    oepl_g5_header_t hdr;
    memset(&hdr, 0, sizeof(hdr));
    hdr.magic[0] = OEPL_G5_MAGIC_0;
    hdr.magic[1] = OEPL_G5_MAGIC_1;
    hdr.flags = (uint8_t)(OEPL_G5_FLAG_2BPP | OEPL_G5_FLAG_SELECTIVE_BWR);
    hdr.width = W;
    hdr.height = H;
    struct mem_writer mw = {sel_buf + sizeof(hdr), PLANE * 2U - sizeof(hdr), 0};
    oepl_g5_enc_t enc;
    uint32_t c0_sz = 0, c1_sz = 0;
    assert(oepl_g5_enc_init(&enc, W, H, mem_write_cb, &mw));
    for (uint16_t y = 0; y < H; y++) assert(oepl_g5_enc_push_row(&enc, p0 + (uint32_t)y * ROW));
    assert(oepl_g5_enc_finish(&enc, &c0_sz));
    hdr.p0_comp_size = c0_sz;
    assert(oepl_g5_enc_init(&enc, W, H, mem_write_cb, &mw));
    for (uint16_t y = 0; y < H; y++) assert(oepl_g5_enc_push_row(&enc, p1 + (uint32_t)y * ROW));
    assert(oepl_g5_enc_finish(&enc, &c1_sz));
    hdr.p1_comp_size = c1_sz;
    memcpy(sel_buf, &hdr, sizeof(hdr));
    uint32_t total_sz = (uint32_t)sizeof(hdr) + c0_sz + c1_sz;
    assert(total_sz < 512U);
    assert(oepl_g5_header_valid(&hdr, total_sz, W, H));

    reset_sim(27);
    const uint8_t tag_mac[8] = {0xC5, 0x1F, 0x09, 0x42, 0xE4, 0x55, 0x01, 0x6E};
    oepl_tag_ctx_t ctx;
    oepl_tag_init(&ctx, tag_mac, 0x56, 0x011D,
                  (uint8_t)(CAP_SUPPORTS_COMPRESSION | CAP_SUPPORTS_SELECTIVE),
                  27, NULL, 0x5555555555555555ULL);
    static uint8_t block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];
    oepl_tag_hal_t hal = make_hal();
    hal.image_cache_hit = real_cache_hit_cb;
    s_real_cache_hits = 0;

    s_ap_pending_payload = sel_buf;
    s_ap_pending_size = total_sz;
    s_ap_pending_ver = 0x5555555555555555ULL;
    struct v2SetPending sp;
    memset(&sp, 0, sizeof(sp));
    memcpy(sp.mac, tag_mac, 8);
    sp.dataVer = s_ap_pending_ver;
    sp.dataSize = total_sz;
    sp.dataType = DATATYPE_IMG_SELECTIVE_G5;
    sp.dataTypeArg = EPD_LUT_FAST_BWR;
    sp.ttlMin = 10;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));

    s_rf_asleep = false;
    oepl_cycle_result_t r = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(r.checked_in && r.image_updated);
    assert(s_real_cache_hits == 0);
    assert(s_img_size == total_sz);
    assert(memcmp(s_img_flash, sel_buf, total_sz) == 0);

    // Check SSD1680 0xCF Mode 2 truth table: OLD (0x26) = ~p0, NEW (0x24) = ~p1
    oepl_g5_dec_t d0, d1;
    assert(oepl_g5_dec_init(&d0, W, H, sizeof(hdr), c0_sz, mem_read_cb, s_img_flash));
    assert(oepl_g5_dec_init(&d1, W, H, sizeof(hdr) + c0_sz, c1_sz, mem_read_cb, s_img_flash));
    for (uint16_t y = 0; y < H; y++) {
        const uint8_t *r0 = NULL, *r1 = NULL;
        assert(oepl_g5_dec_next_row(&d0, &r0));
        assert(oepl_g5_dec_next_row(&d1, &r1));
        if (y == 120U) {
            assert((uint8_t)(~r0[0]) == 0xFFU && (uint8_t)(~r1[0]) == 0xFFU);    // HOLD -> (1,1) LUT3 (0V)
        } else if (y == 200U) {
            uint8_t wp0 = r0[6],  wp1 = r1[6];  // x=48..55 (W)
            uint8_t bp0 = r0[10], bp1 = r1[10]; // x=80..87 (B)
            uint8_t rp0 = r0[15], rp1 = r1[15]; // x=120..127 (R)
            assert((uint8_t)(~wp0) == 0x00U && (uint8_t)(~wp1) == 0xFFU);       // W -> (0,1) LUT1 (VSL)
            assert((uint8_t)(~bp0) == 0xFFU && (uint8_t)(~bp1) == 0x00U);       // B -> (1,0) LUT2 (VSH1)
            assert((uint8_t)(~rp0) == 0x00U && (uint8_t)(~rp1) == 0x00U);       // R -> (0,0) LUT0 (VSH2)
        }
    }

    free(sel_buf);
    free(p0);
    free(p1);
    printf("PASS: test_selective_g5_xm3na_ssd1680 (11248B -> %luB)\n", (unsigned long)total_sz);
}

static void test_selective_g5_m3na_uc8151(void) {
    // UC8151D rev=0008FE (2.13" 128x250 padded, reverse byte + bitrev8, byte-15 padding):
    // Pass 1 (KW 0xFF 0x0D / CDI 0xD7): OLD (0x10) = ~bitrev(p0), NEW (0x13) = ~bitrev(p1), pad |= 0x3F
    //   HOLD (0,0) -> (1,1) LUTWW(0V), W (1,0) -> (0,1) LUTBW, B (0,1) -> (1,0) LUTWB, R (1,1) -> (0,0) LUTBB(R-prep)
    // Pass 2 (KWR 0xEF 0x0D / CDI 0xD7): DTM1 (0x10) = (~p1)|p0 (pad |= 0x3F), DTM2 (0x13) = p0&p1 (pad &= 0xC0)
    //   HOLD (0,0) -> (1,0) LUTW(0V), W (1,0) -> (1,0) LUTW(0V), B (0,1) -> (0,0) LUTB, R (1,1) -> (1,1) LUTR(+VDHR)
    const uint16_t W = 128U, H = 250U;
    const uint32_t row_bytes = W / 8U; // 16 B
    const uint32_t plane_sz = row_bytes * H; // 4000 B
    uint8_t *p0 = (uint8_t *)calloc(1, plane_sz);
    uint8_t *p1 = (uint8_t *)calloc(1, plane_sz);
    assert(p0 && p1);

    // Populate row y_g5=100 across active bytes x_g5=1..15 (leaving x_g5=0 padded)
    p0[100U * row_bytes + 4U]  = 0x00U; p1[100U * row_bytes + 4U]  = 0x00U; // HOLD
    p0[100U * row_bytes + 6U]  = 0xF0U; p1[100U * row_bytes + 6U]  = 0x00U; // W (4 px)
    p0[100U * row_bytes + 8U]  = 0x00U; p1[100U * row_bytes + 8U]  = 0xAAU; // B
    p0[100U * row_bytes + 10U] = 0xC3U; p1[100U * row_bytes + 10U] = 0xC3U; // R
    // Edge byte x_g5=0 maps to out_idx byte 15 (bits [5:0] masked to HOLD!)
    p0[100U * row_bytes + 0U]  = 0xFFU; p1[100U * row_bytes + 0U]  = 0xFFU;

    uint8_t *sel_buf = (uint8_t *)malloc(plane_sz * 2U);
    assert(sel_buf);
    oepl_g5_header_t hdr;
    memset(&hdr, 0, sizeof(hdr));
    hdr.magic[0] = OEPL_G5_MAGIC_0;
    hdr.magic[1] = OEPL_G5_MAGIC_1;
    hdr.flags = (uint8_t)(OEPL_G5_FLAG_2BPP | OEPL_G5_FLAG_SELECTIVE_BWR);
    hdr.width = W;
    hdr.height = H;
    struct mem_writer mw = {sel_buf + sizeof(hdr), plane_sz * 2U - sizeof(hdr), 0};
    oepl_g5_enc_t enc;
    uint32_t c0_sz = 0, c1_sz = 0;
    assert(oepl_g5_enc_init(&enc, W, H, mem_write_cb, &mw));
    for (uint16_t y = 0; y < H; y++) assert(oepl_g5_enc_push_row(&enc, p0 + (uint32_t)y * row_bytes));
    assert(oepl_g5_enc_finish(&enc, &c0_sz));
    hdr.p0_comp_size = c0_sz;
    assert(oepl_g5_enc_init(&enc, W, H, mem_write_cb, &mw));
    for (uint16_t y = 0; y < H; y++) assert(oepl_g5_enc_push_row(&enc, p1 + (uint32_t)y * row_bytes));
    assert(oepl_g5_enc_finish(&enc, &c1_sz));
    hdr.p1_comp_size = c1_sz;
    memcpy(sel_buf, &hdr, sizeof(hdr));
    uint32_t total_sz = (uint32_t)sizeof(hdr) + c0_sz + c1_sz;

    assert(oepl_g5_header_valid(&hdr, total_sz, W, H));
    assert(epd_select_selective_mode(hdr.flags) == EPD_REFRESH_SELECTIVE_BWR);
    assert(epd_select_selective_mode(OEPL_G5_FLAG_2BPP) == EPD_REFRESH_SELECTIVE_BW);
    assert(epd_select_selective_mode(OEPL_G5_FLAG_2BPP | OEPL_G5_FLAG_SELECTIVE_FAST) == EPD_REFRESH_SELECTIVE_BW_FAST);

    // Decode into raw planes and verify reverse-byte + bitrev8 + byte-15 padding for Pass 1 & Pass 2
    uint8_t *d0_raw = (uint8_t *)calloc(1, plane_sz);
    uint8_t *d1_raw = (uint8_t *)calloc(1, plane_sz);
    assert(d0_raw && d1_raw);
    oepl_g5_dec_t dec;
    assert(oepl_g5_dec_init(&dec, W, H, sizeof(hdr), c0_sz, mem_read_cb, sel_buf));
    for (uint16_t y = 0; y < H; y++) {
        const uint8_t *row = NULL;
        assert(oepl_g5_dec_next_row(&dec, &row));
        memcpy(&d0_raw[y * row_bytes], row, row_bytes);
    }
    assert(oepl_g5_dec_init(&dec, W, H, sizeof(hdr) + c0_sz, c1_sz, mem_read_cb, sel_buf));
    for (uint16_t y = 0; y < H; y++) {
        const uint8_t *row = NULL;
        assert(oepl_g5_dec_next_row(&dec, &row));
        memcpy(&d1_raw[y * row_bytes], row, row_bytes);
    }
    assert(memcmp(d0_raw, p0, plane_sz) == 0 && memcmp(d1_raw, p1, plane_sz) == 0);

    // Check specific reversed output indices for row y_g5=100 (col = 249 - 100 = 149)
    const uint32_t out_row = 149U * row_bytes;
    const struct { uint32_t x_byte; uint8_t p1_old, p1_new, p2_d1, p2_d2; } cases[] = {
        { 4U,  0xFFU, 0xFFU, 0xFFU, 0x00U }, // HOLD
        { 6U,  0xF0U, 0xFFU, 0xFFU, 0x00U }, // W: bitrev(0xF0)=0x0F -> ~0x0F=0xF0
        { 8U,  0xFFU, 0xAAU, 0xAAU, 0x00U }, // B: bitrev(0xAA)=0x55 -> ~0x55=0xAA
        { 10U, 0x3CU, 0x3CU, 0xFFU, 0xC3U }, // R: bitrev(0xC3)=0xC3 -> ~0xC3=0x3C
        { 0U,  0x3FU, 0x3FU, 0xFFU, 0xC0U }, // Byte-15 pad: bits[5:0] forced HOLD (DTM1=1, DTM2=0)
    };
    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); i++) {
        uint32_t out_idx = out_row + (15U - cases[i].x_byte);
        uint32_t src_idx = (plane_sz - 1UL) - out_idx;
        uint8_t rp0 = epd_bitrev8(d0_raw[src_idx]);
        uint8_t rp1 = epd_bitrev8(d1_raw[src_idx]);
        uint8_t o_old = (uint8_t)(~rp0);
        uint8_t o_new = (uint8_t)(~rp1);
        uint8_t o_d1  = (uint8_t)((uint8_t)(~rp1) | rp0);
        uint8_t o_d2  = (uint8_t)(rp0 & rp1);
        if ((out_idx & 0x0FU) == 15U) {
            o_old |= 0x3FU; o_new |= 0x3FU; o_d1 |= 0x3FU; o_d2 &= 0xC0U;
        }
        assert(o_old == cases[i].p1_old);
        assert(o_new == cases[i].p1_new);
        assert(o_d1  == cases[i].p2_d1);
        assert(o_d2  == cases[i].p2_d2);
    }

    free(d0_raw);
    free(d1_raw);
    free(sel_buf);
    free(p0);
    free(p1);
    printf("PASS: test_selective_g5_m3na_uc8151 (8000B -> %luB)\n", (unsigned long)total_sz);
}

// ---------------------------------------------------------------------------
// CCA & Randomized Backoff Tests
// ---------------------------------------------------------------------------

static void test_cca_idle_checkin(void) {
    reset_sim(27);
    const uint8_t tag_mac[8] = {0x64, 0xEE, 0x53, 0xFE, 0xFF, 0x38, 0xC1, 0xA4};
    const uint8_t ap_mac[8]  = {0x11, 0x22, 0x33, 0xFE, 0xFF, 0x44, 0x55, 0x66};
    oepl_tag_ctx_t ctx;
    oepl_tag_init(&ctx, tag_mac, 0x63, 0x011F, CAP_SUPPORTS_COMPRESSION, 27, ap_mac, 0ULL);
    oepl_tag_hal_t hal = make_hal();
    static uint8_t block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];

    oepl_cycle_result_t res = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(res.checked_in);
    assert(s_cca_calls == 1);
    assert(s_delay_hist_len == 0);
    assert(ctx.cca_backoffs == 0);
    assert(ctx.cca_forced_tx == 0);
    assert(s_tag_tx_power == 3);
    assert(oepl_tag_tx_success_pct(&ctx) == 100);
    printf("PASS: test_cca_idle_checkin\n");
}

static void test_cca_busy_backoff_and_recover(void) {
    reset_sim(27);
    const uint8_t tag_mac[8] = {0x64, 0xEE, 0x53, 0xFE, 0xFF, 0x38, 0xC1, 0xA4};
    const uint8_t ap_mac[8]  = {0x11, 0x22, 0x33, 0xFE, 0xFF, 0x44, 0x55, 0x66};
    oepl_tag_ctx_t ctx;
    oepl_tag_init(&ctx, tag_mac, 0x63, 0x011F, CAP_SUPPORTS_COMPRESSION, 27, ap_mac, 0ULL);
    oepl_tag_hal_t hal = make_hal();
    static uint8_t block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];

    s_cca_busy_remaining = 2;
    s_cca_inject_stale_rx = true;
    oepl_cycle_result_t res = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(res.checked_in);
    assert(s_cca_calls == 3);
    assert(s_delay_hist_len == 2);
    for (int i = 0; i < 2; i++) {
        assert(s_delay_hist[i] >= OEPL_CCA_ASYNC_MIN_MS && s_delay_hist[i] <= OEPL_CCA_ASYNC_MAX_MS);
    }
    assert(ctx.cca_backoffs == 2);
    assert(ctx.cca_forced_tx == 0);
    // Backoff must NOT escalate TX power or record TX failure
    assert(s_tag_tx_power == 3);
    assert(s_tag_tx_power_hist_len == 1 && s_tag_tx_power_history[0] == 3);
    assert(oepl_tag_tx_success_pct(&ctx) == 100);
    // Stale RX frames injected during CCA must have been drained before TX
    assert(s_a2t_head == s_a2t_tail);
    printf("PASS: test_cca_busy_backoff_and_recover\n");
}

static void test_cca_persistent_busy_forces_tx(void) {
    reset_sim(27);
    const uint8_t tag_mac[8] = {0x64, 0xEE, 0x53, 0xFE, 0xFF, 0x38, 0xC1, 0xA4};
    const uint8_t ap_mac[8]  = {0x11, 0x22, 0x33, 0xFE, 0xFF, 0x44, 0x55, 0x66};
    oepl_tag_ctx_t ctx;
    oepl_tag_init(&ctx, tag_mac, 0x63, 0x011F, CAP_SUPPORTS_COMPRESSION, 27, ap_mac, 0ULL);
    oepl_tag_hal_t hal = make_hal();
    static uint8_t block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];

    s_cca_always_busy = true;
    oepl_cycle_result_t res = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(res.checked_in);
    assert(s_cca_calls == (int)(OEPL_CCA_ASYNC_MAX_BACKOFFS + 1U));
    assert(s_delay_hist_len == (int)OEPL_CCA_ASYNC_MAX_BACKOFFS);
    for (int i = 0; i < s_delay_hist_len; i++) {
        assert(s_delay_hist[i] >= OEPL_CCA_ASYNC_MIN_MS && s_delay_hist[i] <= OEPL_CCA_ASYNC_MAX_MS);
    }
    assert(ctx.cca_backoffs == OEPL_CCA_ASYNC_MAX_BACKOFFS);
    assert(ctx.cca_forced_tx == 1);
    assert(s_tag_tx_power == 3);
    assert(oepl_tag_tx_success_pct(&ctx) == 100);
    printf("PASS: test_cca_persistent_busy_forces_tx\n");
}

static void test_cca_prng_mac_divergence_and_zero_guard(void) {
    // Close homelab MACs: 6E0155E442F979C5 vs 6E0155E442091FC5 (little-endian)
    const uint8_t mac_a[8] = {0xC5, 0x79, 0xF9, 0x42, 0xE4, 0x55, 0x01, 0x6E};
    const uint8_t mac_b[8] = {0xC5, 0x1F, 0x09, 0x42, 0xE4, 0x55, 0x01, 0x6E};
    const uint8_t ap_mac[8] = {0x11, 0x22, 0x33, 0xFE, 0xFF, 0x44, 0x55, 0x66};
    static uint8_t block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];
    oepl_tag_hal_t hal = make_hal();

    uint32_t seq_a[4], seq_b[4];
    oepl_tag_ctx_t ctx_a, ctx_b;

    reset_sim(27);
    s_now_ms = 5000;
    s_cca_always_busy = true;
    oepl_tag_init(&ctx_a, mac_a, 0x56, 0x011F, CAP_SUPPORTS_COMPRESSION, 27, ap_mac, 0ULL);
    assert(ctx_a.prng_state != 0UL);
    oepl_tag_run_cycle(&ctx_a, &hal, WAKEUP_REASON_TIMED, block_buf);
    assert(s_delay_hist_len == 4);
    memcpy(seq_a, s_delay_hist, sizeof(seq_a));

    reset_sim(27);
    s_now_ms = 5000;
    s_cca_always_busy = true;
    oepl_tag_init(&ctx_b, mac_b, 0x56, 0x011F, CAP_SUPPORTS_COMPRESSION, 27, ap_mac, 0ULL);
    assert(ctx_b.prng_state != 0UL);
    assert(ctx_b.prng_state != ctx_a.prng_state);
    oepl_tag_run_cycle(&ctx_b, &hal, WAKEUP_REASON_TIMED, block_buf);
    assert(s_delay_hist_len == 4);
    memcpy(seq_b, s_delay_hist, sizeof(seq_b));

    bool differs = false;
    for (int i = 0; i < 4; i++) {
        if (seq_a[i] != seq_b[i]) differs = true;
    }
    assert(differs);

    // Zero-state guard: force prng_state = 0 and millis = 0, verify recovery & varying delays
    reset_sim(27);
    s_now_ms = 0;
    s_last_hb_ms = 0;
    s_cca_always_busy = true;
    oepl_tag_init(&ctx_a, mac_a, 0x56, 0x011F, CAP_SUPPORTS_COMPRESSION, 27, ap_mac, 0ULL);
    ctx_a.prng_state = 0UL;
    oepl_tag_run_cycle(&ctx_a, &hal, WAKEUP_REASON_TIMED, block_buf);
    assert(ctx_a.prng_state != 0UL);
    assert(s_delay_hist_len == 4);
    bool varies = false;
    for (int i = 1; i < 4; i++) {
        if (s_delay_hist[i] != s_delay_hist[0]) varies = true;
    }
    assert(varies);
    printf("PASS: test_cca_prng_mac_divergence_and_zero_guard\n");
}

static bool tag_stage_begin_fail(uint64_t ver, uint32_t size, uint8_t datatype, uint8_t lut) {
    (void)ver; (void)size; (void)datatype; (void)lut;
    assert(s_rf_asleep);
    return false;
}

static void test_cca_profiles_scan_sync_return_and_fail_flush(void) {
    static uint8_t block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];
    const uint8_t tag_mac[8] = {0x64, 0xEE, 0x53, 0xFE, 0xFF, 0x38, 0xC1, 0xA4};
    const uint8_t ap_mac[8]  = {0x11, 0x22, 0x33, 0xFE, 0xFF, 0x44, 0x55, 0x66};
    oepl_tag_hal_t hal = make_hal();
    oepl_tag_ctx_t ctx;

    // 1. Scan profile: persistent busy across 6 channels (no AP on channel 11/etc. if AP on 27? set AP ch=27, busy forces PING on 27 after 2 backoffs)
    reset_sim(27);
    s_cca_always_busy = true;
    oepl_tag_init(&ctx, tag_mac, 0x63, 0x011F, CAP_SUPPORTS_COMPRESSION, 0, NULL, 0ULL);
    oepl_cycle_result_t res = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(res.checked_in);
    // First 2 delays are Scan profile [40, 120]; next 4 are Async check-in [50, 150]
    assert(s_delay_hist_len == 6);
    for (int i = 0; i < 2; i++) {
        assert(s_delay_hist[i] >= OEPL_CCA_SCAN_MIN_MS && s_delay_hist[i] <= OEPL_CCA_SCAN_MAX_MS);
    }
    for (int i = 2; i < 6; i++) {
        assert(s_delay_hist[i] >= OEPL_CCA_ASYNC_MIN_MS && s_delay_hist[i] <= OEPL_CCA_ASYNC_MAX_MS);
    }
    assert(ctx.cca_forced_tx == 2);

    // 2. Return data (Async profile): 1 busy backoff in [50, 150]
    reset_sim(27);
    s_ap_tag_ret_cnt = 0;
    s_cca_busy_remaining = 1;
    s_cca_inject_stale_rx = true;
    oepl_tag_init(&ctx, tag_mac, 0x63, 0x011F, CAP_SUPPORTS_COMPRESSION, 27, ap_mac, 0ULL);
    const uint8_t payload[] = "hello-cca";
    assert(oepl_tag_send_return_data(&ctx, &hal, 0x1234ULL, TAG_RET_DEBUG_RESP, payload, sizeof(payload) - 1));
    assert(s_delay_hist_len == 1);
    assert(s_delay_hist[0] >= OEPL_CCA_ASYNC_MIN_MS && s_delay_hist[0] <= OEPL_CCA_ASYNC_MAX_MS);
    assert(s_ap_tag_ret_cnt == 1);

    // 3. Sync profile (download_one_block + send_xfer_complete): delays strictly in [2, 4] + stale RX drain
    reset_sim(27);
    static uint8_t img[512];
    for (size_t i = 0; i < sizeof(img); i++) img[i] = (uint8_t)(i * 13U);
    s_ap_pending_payload = img;
    s_ap_pending_size = sizeof(img);
    s_ap_pending_ver = 0xCAFE0001ULL;
    struct v2SetPending sp;
    memset(&sp, 0, sizeof(sp));
    memcpy(sp.mac, tag_mac, 8);
    sp.dataVer = s_ap_pending_ver;
    sp.dataSize = sizeof(img);
    sp.dataType = DATATYPE_IMG_RAW_1BPP;
    sp.dataTypeArg = 0;
    sp.ttlMin = 10;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));

    // Busy for check-in (0), then test Sync path by setting s_cca_busy_remaining right on block/xfer:
    // Actually trigger busy=2 on check-in + verify normal flow, then test download_one_block+xfer_complete directly via persistent busy=0?
    // Better: make s_cca_always_busy=true during image download so EVERY Sync call backs off 2x in [2, 4] ms!
    oepl_tag_init(&ctx, tag_mac, 0x63, 0x011F, CAP_SUPPORTS_COMPRESSION, 27, ap_mac, 0ULL);
    s_cca_always_busy = true;
    s_cca_inject_stale_rx = true;
    uint32_t t_before = s_now_ms;
    res = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(res.checked_in && res.image_updated);
    assert(s_img_committed && memcmp(s_img_flash, img, sizeof(img)) == 0);
    // 4 async delays (check-in) + 2 sync delays (PKT_BLOCK_REQUEST) + 2 sync delays (PKT_XFER_COMPLETE) = 8
    assert(s_delay_hist_len == 8);
    for (int i = 0; i < 4; i++) {
        assert(s_delay_hist[i] >= OEPL_CCA_ASYNC_MIN_MS && s_delay_hist[i] <= OEPL_CCA_ASYNC_MAX_MS);
    }
    for (int i = 4; i < 8; i++) {
        assert(s_delay_hist[i] >= OEPL_CCA_SYNC_MIN_MS && s_delay_hist[i] <= OEPL_CCA_SYNC_MAX_MS);
    }
    assert(s_now_ms >= t_before + 4 * 50 + 4 * 2);

    // 4. Image download failure must wake RF before calling on_flush_return_data
    reset_sim(27);
    s_ap_pending_payload = img;
    s_ap_pending_size = sizeof(img);
    s_ap_pending_ver = 0xCAFE0002ULL;
    sp.dataVer = s_ap_pending_ver;
    ap_send_v2_cmd(V2_SET_PENDING, &sp, sizeof(sp));
    oepl_tag_hal_t hal_fail = make_hal();
    hal_fail.image_stage_begin = tag_stage_begin_fail;
    hal_fail.on_flush_return_data = tag_on_flush_return_check_awake;
    oepl_tag_init(&ctx, tag_mac, 0x63, 0x011F, CAP_SUPPORTS_COMPRESSION, 27, ap_mac, 0ULL);
    res = oepl_tag_run_cycle(&ctx, &hal_fail, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(res.checked_in && !res.image_updated);
    assert(s_flush_ret_calls == 1);
    assert(!s_flush_ret_rf_asleep);
    assert(ctx.cca_forced_tx == 0);
    printf("PASS: test_cca_profiles_scan_sync_return_and_fail_flush\n");
}

static void test_cca_null_callback_compat(void) {
    reset_sim(27);
    const uint8_t tag_mac[8] = {0x64, 0xEE, 0x53, 0xFE, 0xFF, 0x38, 0xC1, 0xA4};
    const uint8_t ap_mac[8]  = {0x11, 0x22, 0x33, 0xFE, 0xFF, 0x44, 0x55, 0x66};
    oepl_tag_ctx_t ctx;
    oepl_tag_init(&ctx, tag_mac, 0x63, 0x011F, CAP_SUPPORTS_COMPRESSION, 27, ap_mac, 0ULL);
    oepl_tag_hal_t hal = make_hal();
    hal.rf_cca_clear = NULL;
    s_cca_always_busy = true; // Should be ignored when callback is NULL
    static uint8_t block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];

    oepl_cycle_result_t res = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(res.checked_in);
    assert(s_cca_calls == 0);
    assert(s_delay_hist_len == 0);
    assert(ctx.cca_backoffs == 0);
    assert(ctx.cca_forced_tx == 0);
    printf("PASS: test_cca_null_callback_compat\n");
}

static void test_image_type_adr_reporting(void) {
    reset_sim(27);
    const uint8_t tag_mac[8] = {0x64, 0xEE, 0x53, 0xFE, 0xFF, 0x38, 0xD1, 0x01};
    const uint8_t ap_mac[8]  = {0x11, 0x22, 0x33, 0xFE, 0xFF, 0x44, 0x55, 0x66};
    static uint8_t block_buf[OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE];

    oepl_tag_ctx_t ctx;
    oepl_tag_init(&ctx, tag_mac, 0x63, 0x0121, CAP_SUPPORTS_COMPRESSION, 27, ap_mac, 0ULL);
    oepl_tag_hal_t hal = make_hal();

    // Default unset image_type must encode as 0x0000
    s_ap_last_img_type_lo = 0xAA;
    s_ap_last_img_type_hi = 0xBB;
    oepl_cycle_result_t res = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(res.checked_in);
    assert(s_ap_last_img_type_lo == 0x00U && s_ap_last_img_type_hi == 0x00U);

    // Explicit IMAGE_TYPE (e.g. endor0420 = 0x0243) must encode little-endian in reserved[2..3]
    oepl_tag_set_image_type(&ctx, 0x0243U);
    res = oepl_tag_run_cycle(&ctx, &hal, WAKEUP_REASON_TIMED, block_buf);
    flush_ap_v2_events();
    assert(res.checked_in);
    assert(s_ap_last_img_type_lo == 0x43U && s_ap_last_img_type_hi == 0x02U);
    printf("PASS: test_image_type_adr_reporting\n");
}

int main(void) {
    test_pixel_mapping();
    test_sleep_and_backoff();
    test_rf_loopback_with_ap();
    test_ota_validation_and_stream();
    test_g5_compression_and_rf_loopback();
    test_rotating_cache_slots();
    test_tx_power_command_and_reporting();
    test_tx_success_rate_tracking();
    test_missed_checkin_and_scan_recovery();
    test_post_refresh_and_led_pattern();
    test_debug_protocol_rf_loopback();
    test_selective_g5_multi_region_loopback();
    test_selective_g5_endor0420_ssd1683();
    test_selective_g5_xl3na_uc8176();
    test_selective_g5_endor0750_nfc_uc8179();
    test_selective_g5_xm3na_ssd1680();
    test_selective_g5_m3na_uc8151();
    test_cca_idle_checkin();
    test_cca_busy_backoff_and_recover();
    test_cca_persistent_busy_forces_tx();
    test_cca_prng_mac_divergence_and_zero_guard();
    test_cca_profiles_scan_sync_return_and_fail_flush();
    test_cca_null_callback_compat();
    test_image_type_adr_reporting();
    printf("ALL HOST TESTS PASSED\n");
    return 0;
}
