#include "oepl_mac.h"

#include <string.h>

#include "block_cache.h"
#include "board_ewn8258.h"
#include "radio_802154.h"
#include "tlsr_ota.h"
#include "v2_link.h"
#include "version_cfg.h"

#define BURST_MARGIN_MS         1
#define BLOCK_DATA_SLACK_MS     130
#define PLEASE_WAIT_CACHED_MS   3
#define PLEASE_WAIT_COMING_MS   15
#define PLEASE_WAIT_DOWNLOAD_MS 25
#define CONCURRENT_REQ_DELAY_MS 1500UL
#define DEFER_CHECKIN_BASE_SEC  8U
#define DEFER_CHECKIN_STEP_SEC  3U
#define HOUSEKEEPING_PERIOD_MS  60000UL

#define AP_SCAN_STARTUP_JITTER_MIN_MS 50UL
#define AP_SCAN_STARTUP_JITTER_MAX_MS 350UL
#define AP_SCAN_PROBES_PER_CH         3U
#define AP_SCAN_LISTEN_MS             250UL
#define AP_SCAN_RETRY_DELAY_MS        10000UL
#define AP_SCAN_REPLY_MIN_MS          10UL
#define AP_SCAN_REPLY_MAX_MS          150UL
#define AP_SCAN_TIE_REPLY_MIN_MS      10UL
#define AP_SCAN_TIE_REPLY_MAX_MS      50UL
#define AP_SCAN_REPLY_QUEUE_CAP       4
#define AP_SCAN_NUM_CHANNELS          6U

static const uint8_t s_valid_channels[] = {11, 15, 20, 25, 26, 27};
static const uint8_t s_scan_order[AP_SCAN_NUM_CHANNELS] = {27, 26, 25, 20, 15, 11};

enum ap_scan_state {
    AP_SCAN_IDLE = 0,
    AP_SCAN_WAIT_START,
    AP_SCAN_PROBING,
};

struct ap_scan_reply_slot {
    bool active;
    uint8_t dst[8];
    uint16_t pan;
    uint8_t channel;
    uint8_t state;
    uint8_t nonce;
    uint32_t send_at_ms;
};

static uint8_t s_self_mac[8];
static uint8_t s_cur_channel = OEPL_DEFAULT_CHANNEL;
static int8_t s_cur_power = OEPL_DEFAULT_TX_POWER_DBM;
static uint8_t s_lock_mode = 0;  // 0=open, 1=locked, 2=learning
static uint8_t s_seq = 0;

static bool s_auto_mode = false;
static bool s_auto_locked = false;
static enum ap_scan_state s_scan_state = AP_SCAN_IDLE;
static uint8_t s_scan_list[AP_SCAN_NUM_CHANNELS];
static uint8_t s_scan_idx = 0;
static uint8_t s_scan_probes_sent = 0;
static uint8_t s_scan_nonce = 0;
static bool s_scan_ch_busy = false;
static uint32_t s_scan_timer_ms = 0;
static uint32_t s_rng_state = 0xA3C59AC3UL;
static struct ap_scan_reply_slot s_scan_replies[AP_SCAN_REPLY_QUEUE_CAP];

static struct oepl_pending_data s_pending[OEPL_MAX_PENDING_MACS];
static uint8_t s_allow_list[OEPL_MAX_ALLOW_LIST][8];
static uint16_t s_allow_count = 0;

static uint8_t s_last_ack_mac[8];
struct last_tag_return_key {
    bool valid;
    uint8_t mac[8];
    uint64_t data_ver;
    uint8_t part_id;
    uint8_t data_type;
};
static struct last_tag_return_key s_last_tag_return;
static uint32_t s_last_block_req_ms = 0;
static uint8_t s_last_block_mac[8];
static bool s_has_block_mac = false;
static uint8_t s_defer_idx = 0;

static struct oepl_block_request s_req_data;
static uint8_t s_dst_mac[8];
static uint16_t s_dst_pan = OEPL_PROTO_PAN_ID;
static uint32_t s_block_start_ms = 0;
static uint32_t s_next_block_attempt_ms = 0;
static uint16_t s_status_late_skipped = 0;

// Burst state
static uint8_t s_burst_parts[OEPL_BLOCK_MAX_PARTS];
static int s_burst_slot = -1;
static uint8_t s_burst_len = 0;
static uint8_t s_burst_pos = 0;
static bool s_burst_active = false;
static bool s_req_is_retry = false;
static int16_t s_burst_late_ms = 0;

static uint32_t s_housekeeping_ms = 0;
static uint8_t s_ascii_cmd[4];
static struct tlsr_ota_ctx s_ota;

static void on_ota_state_change(bool active) {
    if (active) {
        s_burst_active = false;
        s_block_start_ms = 0;
        cache_pin(-1);
    }
    oepl_hal_rf_set_paused(active);
}

static void uart_puts(const char *s) {
    size_t len = 0;
    while (s[len] != '\0') len++;
    if (len > 0) {
        oepl_hal_uart_write((const uint8_t *)s, len);
    }
}

static void uart_put_hex8(uint8_t v) {
    static const char hex[] = "0123456789ABCDEF";
    uint8_t buf[2] = {(uint8_t)hex[(v >> 4) & 0x0F], (uint8_t)hex[v & 0x0F]};
    oepl_hal_uart_write(buf, 2);
}

static void uart_put_hex16(uint16_t v) {
    uart_put_hex8((uint8_t)(v >> 8));
    uart_put_hex8((uint8_t)(v & 0xFF));
}

static bool is_valid_channel(uint8_t ch) {
    for (size_t i = 0; i < sizeof(s_valid_channels); i++) {
        if (s_valid_channels[i] == ch) {
            return true;
        }
    }
    return false;
}

static uint16_t radio_caps(void) {
    return (uint16_t)(V2_CAP_FRAMING | V2_CAP_BLOCK_CACHE | V2_CAP_TAG_RETURN_DATA |
                      V2_CAP_ALLOW_LIST | V2_CAP_OTA);
}

static int find_pending_slot(const uint8_t mac[8]) {
    for (int i = 0; i < OEPL_MAX_PENDING_MACS; i++) {
        if (s_pending[i].attemptsLeft > 0 && memcmp(s_pending[i].targetMac, mac, 8) == 0) {
            return i;
        }
    }
    return -1;
}

static int find_free_pending_slot(void) {
    for (int i = 0; i < OEPL_MAX_PENDING_MACS; i++) {
        if (s_pending[i].attemptsLeft == 0) {
            return i;
        }
    }
    return -1;
}

static void count_slots(uint16_t *pending_data, uint16_t *pending_idle) {
    uint16_t pd = 0;
    uint16_t pi = 0;
    for (int i = 0; i < OEPL_MAX_PENDING_MACS; i++) {
        if (s_pending[i].attemptsLeft > 0) {
            if (s_pending[i].availdatainfo.dataType == DATATYPE_NOUPDATE) {
                pi++;
            } else {
                pd++;
            }
        }
    }
    if (pending_data) *pending_data = pd;
    if (pending_idle) *pending_idle = pi;
}

static void drop_unused_data(uint64_t ver) {
    if (ver == 0) {
        return;
    }
    for (int i = 0; i < OEPL_MAX_PENDING_MACS; i++) {
        if (s_pending[i].attemptsLeft > 0 &&
            s_pending[i].availdatainfo.dataType != DATATYPE_NOUPDATE &&
            s_pending[i].availdatainfo.dataVer == ver) {
            return;
        }
    }
    cache_drop_ver(ver);
}

static void clear_active_xfer_for_mac(const uint8_t mac[8]) {
    if (s_has_block_mac && memcmp(mac, s_last_block_mac, 8) == 0) {
        s_has_block_mac = false;
        s_req_data.blockId = 0xFF;
        s_req_data.ver = 0;
        s_req_is_retry = false;
    }
}

static bool other_tag_xfer_active(const uint8_t mac[8], uint32_t now) {
    if (s_burst_active && memcmp(mac, s_dst_mac, 8) != 0) {
        return true;
    }
    return s_has_block_mac &&
           memcmp(mac, s_last_block_mac, 8) != 0 &&
           (now - s_last_block_req_ms) <= CONCURRENT_REQ_DELAY_MS;
}

static void delete_pending_for_mac(const uint8_t mac[8]) {
    clear_active_xfer_for_mac(mac);
    for (int i = 0; i < OEPL_MAX_PENDING_MACS; i++) {
        if (s_pending[i].attemptsLeft > 0 && memcmp(s_pending[i].targetMac, mac, 8) == 0) {
            const uint64_t ver = s_pending[i].availdatainfo.dataVer;
            s_pending[i].attemptsLeft = 0;
            drop_unused_data(ver);
        }
    }
}

static int find_allow_mac(const uint8_t mac[8]) {
    for (uint16_t i = 0; i < s_allow_count; i++) {
        if (memcmp(s_allow_list[i], mac, 8) == 0) {
            return (int)i;
        }
    }
    return -1;
}

static bool allow_add(const uint8_t mac[8]) {
    if (find_allow_mac(mac) >= 0) {
        return true;
    }
    if (s_allow_count >= OEPL_MAX_ALLOW_LIST) {
        return false;
    }
    memcpy(s_allow_list[s_allow_count++], mac, 8);
    return true;
}

static void allow_remove(const uint8_t mac[8]) {
    const int idx = find_allow_mac(mac);
    if (idx < 0) {
        return;
    }
    s_allow_count--;
    if ((uint16_t)idx < s_allow_count) {
        memcpy(s_allow_list[idx], s_allow_list[s_allow_count], 8);
    }
}

static bool tag_accepted(uint8_t pkt_type, const uint8_t *mpdu, uint8_t len) {
    if (s_lock_mode == 0) {
        return true;
    }
    const uint8_t *src = NULL;
    if (pkt_type == PKT_PING || pkt_type == PKT_AVAIL_DATA_REQ ||
        pkt_type == PKT_AVAIL_DATA_SHORTREQ || pkt_type == PKT_TAG_RETURN_DATA) {
        if (len < sizeof(struct oepl_mac_frame_bcast) + 1) return false;
        src = ((const struct oepl_mac_frame_bcast *)mpdu)->src;
    } else {
        if (len < sizeof(struct oepl_mac_frame_normal) + 1) return false;
        src = ((const struct oepl_mac_frame_normal *)mpdu)->src;
    }
    if (find_allow_mac(src) >= 0) {
        return true;
    }
    if (s_lock_mode == 2 && pkt_type == PKT_AVAIL_DATA_REQ &&
        len >= sizeof(struct oepl_mac_frame_bcast) + 1 + sizeof(struct oepl_avail_data_req)) {
        const struct oepl_avail_data_req *adr =
            (const struct oepl_avail_data_req *)(mpdu + sizeof(struct oepl_mac_frame_bcast) + 1);
        if (adr->wakeupReason == WAKEUP_REASON_FIRSTBOOT) {
            return true;
        }
    }
    return false;
}

static void send_ascii_info(void) {
    uint16_t pd = 0, pi = 0;
    count_slots(&pd, &pi);
    uart_puts("TYP>");
    uart_put_hex8(OEPL_AP_HW_TYPE);
    uart_puts("VER>");
    uart_put_hex16(OEPL_AP_FW_VERSION);
    uart_puts("MAC>");
    for (int i = 0; i < 8; i++) {
        uart_put_hex8(s_self_mac[i]);
    }
    uart_puts("ZCH>");
    uart_put_hex8(s_cur_channel);
    uart_puts("ZPW>");
    uart_put_hex8((uint8_t)s_cur_power);
    uart_puts("PEN>");
    uart_put_hex8((uint8_t)(pd > 0xFF ? 0xFF : pd));
    uart_puts("NOP>");
    uart_put_hex8((uint8_t)(pi > 0xFF ? 0xFF : pi));
    uart_puts("CAP>");
    uart_put_hex16(radio_caps());
}

static void process_ascii_byte(uint8_t ch) {
    s_ascii_cmd[0] = s_ascii_cmd[1];
    s_ascii_cmd[1] = s_ascii_cmd[2];
    s_ascii_cmd[2] = s_ascii_cmd[3];
    s_ascii_cmd[3] = ch;

    if (memcmp(s_ascii_cmd, "RDY?", 4) == 0) {
        uart_puts("ACK>");
    } else if (memcmp(s_ascii_cmd, "NFO?", 4) == 0) {
        uart_puts("ACK>");
        send_ascii_info();
    } else if (memcmp(s_ascii_cmd, "FRM1", 4) == 0) {
        memset(s_ascii_cmd, 0, sizeof(s_ascii_cmd));
        uart_puts("ACK>");
        oepl_hal_delay_ms(V2_SWITCH_DELAY_MS);
        oepl_hal_uart_set_baud(V2_BAUD);
        oepl_hal_uart_flush_rx();
        v2_start();
    }
}

static void build_bcast_hdr(struct oepl_mac_frame_bcast *hdr) {
    memset(hdr, 0, sizeof(*hdr));
    hdr->fcs.frameType = OEPL_FRAME_TYPE_DATA;
    hdr->fcs.destAddrType = OEPL_ADDR_MODE_SHORT;
    hdr->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
    hdr->seq = s_seq++;
    hdr->dstPan = 0xFFFFU;
    hdr->dstAddr = 0xFFFFU;
    hdr->srcPan = OEPL_PROTO_PAN_ID;
    memcpy(hdr->src, s_self_mac, 8);
}

static uint32_t prng_next(void) {
    uint32_t x = s_rng_state;
    if (x == 0UL) {
        x = 0xA3C59AC3UL;
    }
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    s_rng_state = x;
    return x;
}

static uint32_t rand_range(uint32_t min_val, uint32_t max_val) {
    if (max_val <= min_val) {
        return min_val;
    }
    const uint32_t span = (max_val - min_val) + 1UL;
    return min_val + (prng_next() % span);
}

static void seed_prng(const uint8_t mac[8]) {
    uint32_t s = oepl_hal_micros() ^ 0x6D2B79F5UL;
    for (int i = 0; i < 8; i++) {
        s ^= ((uint32_t)mac[i]) << ((i & 3) * 8);
        s = (s << 5) | (s >> 27);
    }
    s_rng_state = (s != 0UL) ? s : 0xA3C59AC3UL;
}

static void build_scan_list(uint8_t hint_channel) {
    size_t out = 0;
    if (is_valid_channel(hint_channel)) {
        s_scan_list[out++] = hint_channel;
    }
    for (size_t i = 0; i < AP_SCAN_NUM_CHANNELS && out < AP_SCAN_NUM_CHANNELS; i++) {
        if (s_scan_order[i] == hint_channel) {
            continue;
        }
        s_scan_list[out++] = s_scan_order[i];
    }
}

static void start_auto_scan(uint8_t hint_channel, bool immediate_jitter) {
    s_burst_active = false;
    s_block_start_ms = 0;
    cache_pin(-1);
    s_auto_mode = true;
    s_auto_locked = false;
    build_scan_list(hint_channel);
    s_scan_idx = 0;
    s_scan_probes_sent = 0;
    s_scan_ch_busy = false;
    s_scan_state = AP_SCAN_WAIT_START;
    const uint32_t now = oepl_hal_millis();
    const uint32_t wait_ms = immediate_jitter
        ? rand_range(AP_SCAN_STARTUP_JITTER_MIN_MS, AP_SCAN_STARTUP_JITTER_MAX_MS)
        : AP_SCAN_RETRY_DELAY_MS;
    s_scan_timer_ms = now + wait_ms;
}

static void schedule_scan_reply(const uint8_t dst[8], uint16_t pan, uint8_t channel,
                                uint8_t state, uint8_t nonce, uint32_t delay_ms) {
    const uint32_t now = oepl_hal_millis();
    int slot = -1;
    for (int i = 0; i < AP_SCAN_REPLY_QUEUE_CAP; i++) {
        if (s_scan_replies[i].active && memcmp(s_scan_replies[i].dst, dst, 8) == 0) {
            slot = i;
            break;
        }
    }
    if (slot < 0) {
        for (int i = 0; i < AP_SCAN_REPLY_QUEUE_CAP; i++) {
            if (!s_scan_replies[i].active) {
                slot = i;
                break;
            }
        }
    }
    if (slot < 0) {
        slot = 0;
    }
    s_scan_replies[slot].active = true;
    memcpy(s_scan_replies[slot].dst, dst, 8);
    s_scan_replies[slot].pan = pan ? pan : OEPL_PROTO_PAN_ID;
    s_scan_replies[slot].channel = channel;
    s_scan_replies[slot].state = state;
    s_scan_replies[slot].nonce = nonce;
    s_scan_replies[slot].send_at_ms = now + delay_ms;
}

static void send_scan_req(uint8_t channel) {
    uint8_t mpdu[sizeof(struct oepl_mac_frame_bcast) + 1 + sizeof(struct oepl_ap_chan_scan)];
    build_bcast_hdr((struct oepl_mac_frame_bcast *)mpdu);
    mpdu[sizeof(struct oepl_mac_frame_bcast)] = PKT_AP_CHAN_SCAN_REQ;
    struct oepl_ap_chan_scan *sc =
        (struct oepl_ap_chan_scan *)(mpdu + sizeof(struct oepl_mac_frame_bcast) + 1);
    sc->channel = channel;
    sc->state = OEPL_AP_SCAN_STATE_SCANNING;
    sc->nonce = ++s_scan_nonce;
    oepl_add_crc(sc, sizeof(*sc));
    oepl_hal_rf_tx(mpdu, (uint8_t)sizeof(mpdu));
}

static void build_normal_hdr(struct oepl_mac_frame_normal *hdr, const uint8_t dst[8], uint16_t pan);

static void send_scan_resp(const struct ap_scan_reply_slot *r) {
    uint8_t mpdu[sizeof(struct oepl_mac_frame_normal) + 1 + sizeof(struct oepl_ap_chan_scan)];
    build_normal_hdr((struct oepl_mac_frame_normal *)mpdu, r->dst, r->pan);
    mpdu[sizeof(struct oepl_mac_frame_normal)] = PKT_AP_CHAN_SCAN_RESP;
    struct oepl_ap_chan_scan *sc =
        (struct oepl_ap_chan_scan *)(mpdu + sizeof(struct oepl_mac_frame_normal) + 1);
    sc->channel = r->channel;
    sc->state = r->state;
    sc->nonce = r->nonce;
    oepl_add_crc(sc, sizeof(*sc));
    oepl_hal_rf_tx(mpdu, (uint8_t)sizeof(mpdu));
}

static void flush_scan_replies(uint32_t now) {
    for (int i = 0; i < AP_SCAN_REPLY_QUEUE_CAP; i++) {
        if (!s_scan_replies[i].active) {
            continue;
        }
        if ((int32_t)(now - s_scan_replies[i].send_at_ms) >= 0) {
            if (oepl_hal_rf_tx_busy()) {
                return;
            }
            send_scan_resp(&s_scan_replies[i]);
            s_scan_replies[i].active = false;
            return;
        }
    }
}

static void ap_scan_step(uint32_t now) {
    if (!s_auto_mode || s_auto_locked) {
        return;
    }
    if (s_scan_state == AP_SCAN_WAIT_START) {
        if ((int32_t)(now - s_scan_timer_ms) >= 0) {
            s_scan_idx = 0;
            s_scan_probes_sent = 0;
            s_scan_ch_busy = false;
            s_cur_channel = s_scan_list[0];
            oepl_hal_rf_set_channel(s_cur_channel);
            s_scan_state = AP_SCAN_PROBING;
            s_scan_timer_ms = now;
        }
        return;
    }
    if (s_scan_state == AP_SCAN_PROBING) {
        if (s_scan_ch_busy) {
            s_scan_ch_busy = false;
            s_scan_probes_sent = 0;
            s_scan_idx++;
            if (s_scan_idx < AP_SCAN_NUM_CHANNELS) {
                s_cur_channel = s_scan_list[s_scan_idx];
                oepl_hal_rf_set_channel(s_cur_channel);
                s_scan_timer_ms = now;
            } else {
                build_scan_list(0);
                s_scan_state = AP_SCAN_WAIT_START;
                s_scan_timer_ms = now + AP_SCAN_RETRY_DELAY_MS;
            }
            return;
        }
        if ((int32_t)(now - s_scan_timer_ms) >= 0) {
            if (s_scan_probes_sent < AP_SCAN_PROBES_PER_CH) {
                if (!oepl_hal_rf_tx_busy()) {
                    send_scan_req(s_scan_list[s_scan_idx]);
                    s_scan_probes_sent++;
                    s_scan_timer_ms = now + AP_SCAN_LISTEN_MS;
                }
            } else {
                s_cur_channel = s_scan_list[s_scan_idx];
                s_auto_locked = true;
                s_scan_state = AP_SCAN_IDLE;
            }
        }
    }
}

static bool is_passive_ap_downlink(uint8_t pkt_type) {
    return pkt_type == PKT_PONG ||
           pkt_type == PKT_AVAIL_DATA_INFO ||
           pkt_type == PKT_BLOCK_REQUEST_ACK ||
           pkt_type == PKT_XFER_COMPLETE_ACK ||
           pkt_type == PKT_CANCEL_XFER ||
           pkt_type == PKT_TAG_RETURN_DATA_ACK;
}

static void build_normal_hdr(struct oepl_mac_frame_normal *hdr, const uint8_t dst[8], uint16_t pan) {
    memset(hdr, 0, sizeof(*hdr));
    hdr->fcs.frameType = OEPL_FRAME_TYPE_DATA;
    hdr->fcs.panIdCompressed = 1;
    hdr->fcs.destAddrType = OEPL_ADDR_MODE_LONG;
    hdr->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
    hdr->seq = s_seq++;
    hdr->pan = pan;
    memcpy(hdr->dst, dst, 8);
    memcpy(hdr->src, s_self_mac, 8);
}

static void send_simple_pkt(uint8_t pkt_type, const uint8_t dst[8], uint16_t pan) {
    uint8_t mpdu[sizeof(struct oepl_mac_frame_normal) + 1];
    build_normal_hdr((struct oepl_mac_frame_normal *)mpdu, dst, pan);
    mpdu[sizeof(struct oepl_mac_frame_normal)] = pkt_type;
    oepl_hal_rf_tx(mpdu, (uint8_t)sizeof(mpdu));
}

static void send_pong(const uint8_t *mpdu, uint8_t len) {
    if (len < sizeof(struct oepl_mac_frame_bcast) + 1) {
        return;
    }
    const struct oepl_mac_frame_bcast *rx = (const struct oepl_mac_frame_bcast *)mpdu;
    uint8_t tx[sizeof(struct oepl_mac_frame_normal) + 2];
    build_normal_hdr((struct oepl_mac_frame_normal *)tx, rx->src,
                     rx->srcPan ? rx->srcPan : OEPL_PROTO_PAN_ID);
    tx[sizeof(struct oepl_mac_frame_normal)] = PKT_PONG;
    tx[sizeof(struct oepl_mac_frame_normal) + 1] = s_cur_channel;
    oepl_hal_rf_tx(tx, (uint8_t)sizeof(tx));
}

static uint8_t count_requested_parts(void) {
    uint8_t total = 0;
    for (uint8_t c = 0; c < OEPL_BLOCK_MAX_PARTS; c++) {
        if (s_req_data.requestedParts[c / 8] & (1u << (c % 8))) {
            total++;
        }
    }
    return total;
}

static void send_burst_part(uint8_t part_no) {
    uint8_t mpdu[sizeof(struct oepl_mac_frame_normal) + 1 + sizeof(struct oepl_block_part) + OEPL_BLOCK_PART_DATA_SIZE];
    struct oepl_mac_frame_normal *hdr = (struct oepl_mac_frame_normal *)mpdu;
    build_normal_hdr(hdr, s_dst_mac, s_dst_pan);
    mpdu[sizeof(struct oepl_mac_frame_normal)] = PKT_BLOCK_PART;
    struct oepl_block_part *bp = (struct oepl_block_part *)(mpdu + sizeof(struct oepl_mac_frame_normal) + 1);
    bp->blockId = s_req_data.blockId;
    bp->blockPart = part_no;
    memcpy(bp->data, cache_buffer(s_burst_slot) + ((size_t)part_no * OEPL_BLOCK_PART_DATA_SIZE),
           OEPL_BLOCK_PART_DATA_SIZE);
    oepl_add_crc(bp, sizeof(struct oepl_block_part) + OEPL_BLOCK_PART_DATA_SIZE);
    oepl_hal_rf_tx(mpdu, (uint8_t)sizeof(mpdu));
}

static void start_burst(int slot, int32_t late_ms) {
    uint8_t requested = count_requested_parts();
    if (requested == 0) {
        s_req_data.requestedParts[0] |= 0x01;
        requested = 1;
    }
    uint8_t frames = requested;
    if (s_req_is_retry) {
        frames = (uint8_t)((requested * 2 > OEPL_BLOCK_MAX_PARTS) ? OEPL_BLOCK_MAX_PARTS : (requested * 2));
        if (frames < requested) {
            frames = requested;
        }
    }
    s_burst_len = 0;
    while (s_burst_len < frames) {
        for (uint8_t c = 0; c < OEPL_BLOCK_MAX_PARTS && s_burst_len < frames; c++) {
            if (s_req_data.requestedParts[c / 8] & (1u << (c % 8))) {
                s_burst_parts[s_burst_len++] = c;
            }
        }
    }
    s_burst_pos = 0;
    s_burst_late_ms = (int16_t)(late_ms + BURST_MARGIN_MS);
    s_burst_slot = slot;
    cache_pin(slot);
    cache_touch(slot);
    s_burst_active = true;
}

static void burst_step(void) {
    if (!s_burst_active || oepl_hal_rf_tx_busy()) {
        return;
    }
    send_burst_part(s_burst_parts[s_burst_pos++]);
    if (s_burst_pos < s_burst_len) {
        return;
    }
    s_burst_active = false;
    cache_pin(-1);
    if (s_has_block_mac && memcmp(s_dst_mac, s_last_block_mac, 8) == 0) {
        s_last_block_req_ms = oepl_hal_millis();
    }

    struct v2BlockServed bs;
    memset(&bs, 0, sizeof(bs));
    memcpy(bs.mac, s_dst_mac, 8);
    bs.dataVer = s_req_data.ver;
    bs.blockId = s_req_data.blockId;
    bs.partsRequested = count_requested_parts();
    bs.framesSent = s_burst_len;
    bs.lateMs = s_burst_late_ms;
    v2_queue_event(V2_BLOCK_SERVED, &bs, sizeof(bs), false);
}

static void process_avail_data_req(const uint8_t *mpdu, uint8_t len, int8_t rssi, uint8_t lqi,
                                   bool is_short, bool is_old) {
    if (len < sizeof(struct oepl_mac_frame_bcast) + 1) {
        return;
    }
    const struct oepl_mac_frame_bcast *rx_hdr = (const struct oepl_mac_frame_bcast *)mpdu;
    struct oepl_avail_data_req adr;
    memset(&adr, 0, sizeof(adr));

    if (!is_short) {
        const uint8_t *pld = mpdu + sizeof(struct oepl_mac_frame_bcast) + 1;
        const size_t pld_len = len - sizeof(struct oepl_mac_frame_bcast) - 1;
        if (is_old) {
            if (pld_len < sizeof(struct oepl_old_avail_data_req)) return;
            memcpy(&adr, pld, sizeof(struct oepl_old_avail_data_req));
            if (!oepl_check_crc(&adr, sizeof(struct oepl_old_avail_data_req))) return;
        } else {
            if (pld_len < sizeof(struct oepl_avail_data_req)) return;
            memcpy(&adr, pld, sizeof(struct oepl_avail_data_req));
            if (!oepl_check_crc(&adr, sizeof(struct oepl_avail_data_req))) return;
        }
    }

    uint8_t tx[sizeof(struct oepl_mac_frame_normal) + 1 + sizeof(struct oepl_avail_data_info)];
    memset(tx, 0, sizeof(tx));
    const uint16_t pan = (rx_hdr->dstPan != 0xFFFF && rx_hdr->dstPan != 0)
                             ? rx_hdr->dstPan
                             : (rx_hdr->srcPan ? rx_hdr->srcPan : OEPL_PROTO_PAN_ID);
    build_normal_hdr((struct oepl_mac_frame_normal *)tx, rx_hdr->src, pan);
    tx[sizeof(struct oepl_mac_frame_normal)] = PKT_AVAIL_DATA_INFO;
    struct oepl_avail_data_info *info =
        (struct oepl_avail_data_info *)(tx + sizeof(struct oepl_mac_frame_normal) + 1);

    const uint32_t now = oepl_hal_millis();
    const int slot = find_pending_slot(rx_hdr->src);
    bool deferred = false;
    uint64_t deferred_ver = 0;
    if (slot >= 0) {
        if (s_pending[slot].availdatainfo.dataType != DATATYPE_NOUPDATE &&
            other_tag_xfer_active(rx_hdr->src, now)) {
            // Another tag is actively downloading: stagger this tag cleanly instead of
            // starting a concurrent transfer that will be aborted mid-flight.
            const uint16_t defer_sec =
                (uint16_t)(DEFER_CHECKIN_BASE_SEC + ((s_defer_idx++ & 0x03u) * DEFER_CHECKIN_STEP_SEC));
            info->dataType = DATATYPE_NOUPDATE;
            info->nextCheckIn = (uint16_t)(0x8000u | defer_sec);
            deferred = true;
            deferred_ver = s_pending[slot].availdatainfo.dataVer;
        } else {
            memcpy(info, &s_pending[slot].availdatainfo, sizeof(*info));
            if (info->dataType != DATATYPE_NOUPDATE) {
                memcpy(s_last_block_mac, rx_hdr->src, 8);
                s_last_block_req_ms = now;
                s_has_block_mac = true;
            }
        }
    } else {
        info->dataType = DATATYPE_NOUPDATE;
    }
    oepl_add_crc(info, sizeof(*info));
    oepl_hal_rf_tx(tx, (uint8_t)sizeof(tx));
    memset(s_last_ack_mac, 0, sizeof(s_last_ack_mac));

    struct v2Checkin ci;
    memset(&ci, 0, sizeof(ci));
    memcpy(ci.mac, rx_hdr->src, 8);
    ci.timestampUs = oepl_hal_micros();
    ci.rssi = rssi;
    ci.lqi = lqi;
    ci.radio = V2_RADIO_24GHZ;
    ci.channel = s_cur_channel;
    ci.pan = pan;
    ci.kind = is_short ? V2_CHECKIN_SHORT : V2_CHECKIN_FULL;
    ci.answeredVer = deferred ? deferred_ver
                              : ((info->dataType == DATATYPE_NOUPDATE) ? 0 : info->dataVer);
    ci.answeredType = info->dataType;
    memcpy(ci.adr, &adr, sizeof(ci.adr));
    v2_queue_event(V2_CHECKIN, &ci, sizeof(ci), false);
}

static void process_block_request(const uint8_t *mpdu, uint8_t len, bool is_partial_pkt) {
    if (len < sizeof(struct oepl_mac_frame_normal) + 1 + sizeof(struct oepl_block_request)) {
        return;
    }
    const struct oepl_mac_frame_normal *rx_hdr = (const struct oepl_mac_frame_normal *)mpdu;
    const struct oepl_block_request *req =
        (const struct oepl_block_request *)(mpdu + sizeof(struct oepl_mac_frame_normal) + 1);
    if (!oepl_check_crc(req, sizeof(*req))) {
        return;
    }

    if (s_burst_active && memcmp(rx_hdr->src, s_dst_mac, 8) == 0) {
        s_burst_active = false;
        cache_pin(-1);
    }

    const uint32_t now = oepl_hal_millis();
    if (s_has_block_mac && memcmp(rx_hdr->src, s_last_block_mac, 8) == 0) {
        s_last_block_req_ms = now;
    } else if (!s_has_block_mac || (now - s_last_block_req_ms) > CONCURRENT_REQ_DELAY_MS) {
        memcpy(s_last_block_mac, rx_hdr->src, 8);
        s_last_block_req_ms = now;
        s_has_block_mac = true;
    } else {
        send_simple_pkt(PKT_CANCEL_XFER, rx_hdr->src, rx_hdr->pan);
        return;
    }

    if (find_pending_slot(rx_hdr->src) < 0) {
        send_simple_pkt(PKT_CANCEL_XFER, rx_hdr->src, rx_hdr->pan);
        return;
    }

    const bool same_block = (req->blockId == s_req_data.blockId && req->ver == s_req_data.ver);
    const int cache_slot = cache_find(req->ver, req->blockId);
    const bool cached = cache_complete(cache_slot);
    const bool in_progress = !cached && (cache_slot >= 0) && (v2_ms_since_last_frame() <= 100);
    const bool coming = in_progress || (!cached && same_block && ((now - s_next_block_attempt_ms) <= 300));
    s_req_is_retry = is_partial_pkt || same_block;

    memcpy(&s_req_data, req, sizeof(s_req_data));
    memcpy(s_dst_mac, rx_hdr->src, 8);
    s_dst_pan = rx_hdr->pan;

    uint8_t tx[sizeof(struct oepl_mac_frame_normal) + 1 + sizeof(struct oepl_block_request_ack)];
    build_normal_hdr((struct oepl_mac_frame_normal *)tx, rx_hdr->src, rx_hdr->pan);
    tx[sizeof(struct oepl_mac_frame_normal)] = PKT_BLOCK_REQUEST_ACK;
    struct oepl_block_request_ack *ack =
        (struct oepl_block_request_ack *)(tx + sizeof(struct oepl_mac_frame_normal) + 1);
    ack->pleaseWaitMs = cached ? PLEASE_WAIT_CACHED_MS : (coming ? PLEASE_WAIT_COMING_MS : PLEASE_WAIT_DOWNLOAD_MS);
    oepl_add_crc(ack, sizeof(*ack));
    oepl_hal_rf_tx(tx, (uint8_t)sizeof(tx));

    s_block_start_ms = now + ack->pleaseWaitMs + BURST_MARGIN_MS;

    if (!cached && !coming) {
        struct v2DataNeeded dn;
        memset(&dn, 0, sizeof(dn));
        memcpy(dn.mac, rx_hdr->src, 8);
        dn.dataVer = req->ver;
        dn.blockId = req->blockId;
        dn.type = req->type;
        memcpy(dn.requestedParts, req->requestedParts, sizeof(dn.requestedParts));
        dn.pleaseWaitMs = ack->pleaseWaitMs;
        v2_queue_event(V2_DATA_NEEDED, &dn, sizeof(dn), true);
        s_next_block_attempt_ms = now;
    }
}

static void process_xfer_complete(const uint8_t *mpdu, uint8_t len) {
    if (len < sizeof(struct oepl_mac_frame_normal) + 1) {
        return;
    }
    const struct oepl_mac_frame_normal *rx_hdr = (const struct oepl_mac_frame_normal *)mpdu;
    if (s_burst_active && memcmp(rx_hdr->src, s_dst_mac, 8) == 0) {
        s_burst_active = false;
        cache_pin(-1);
    }
    if (s_has_block_mac && memcmp(rx_hdr->src, s_last_block_mac, 8) == 0) {
        s_has_block_mac = false;
        s_req_data.blockId = 0xFF;
        s_req_data.ver = 0;
        s_req_is_retry = false;
    }
    send_simple_pkt(PKT_XFER_COMPLETE_ACK, rx_hdr->src, rx_hdr->pan);
    if (memcmp(s_last_ack_mac, rx_hdr->src, 8) != 0) {
        memcpy(s_last_ack_mac, rx_hdr->src, 8);
        const int slot = find_pending_slot(rx_hdr->src);
        struct v2XferEnd xe;
        memcpy(xe.mac, rx_hdr->src, 8);
        xe.dataVer = (slot >= 0) ? s_pending[slot].availdatainfo.dataVer : 0;
        v2_queue_event(V2_XFER_COMPLETE, &xe, sizeof(xe), false);
        if (slot >= 0) {
            const uint64_t ver = s_pending[slot].availdatainfo.dataVer;
            s_pending[slot].attemptsLeft = 0;
            drop_unused_data(ver);
        }
    }
}

static void process_tag_return_data(const uint8_t *mpdu, uint8_t len, int8_t rssi, uint8_t lqi) {
    if (len < sizeof(struct oepl_mac_frame_bcast) + 1 + OEPL_TAG_RETURN_HDR_SIZE) {
        return;
    }
    const struct oepl_mac_frame_bcast *rx_hdr = (const struct oepl_mac_frame_bcast *)mpdu;
    const uint8_t *trd_bytes = mpdu + sizeof(struct oepl_mac_frame_bcast) + 1;
    uint8_t trd_len = (uint8_t)(len - (sizeof(struct oepl_mac_frame_bcast) + 1));
    if (!oepl_check_crc(trd_bytes, trd_len)) {
        return;
    }
    send_simple_pkt(PKT_TAG_RETURN_DATA_ACK, rx_hdr->src,
                    rx_hdr->srcPan ? rx_hdr->srcPan : OEPL_PROTO_PAN_ID);

    const struct oepl_tag_return_data *trd = (const struct oepl_tag_return_data *)trd_bytes;
    if (s_last_tag_return.valid &&
        memcmp(s_last_tag_return.mac, rx_hdr->src, 8) == 0 &&
        s_last_tag_return.data_ver == trd->dataVer &&
        s_last_tag_return.part_id == trd->partId &&
        s_last_tag_return.data_type == trd->dataType) {
        return;
    }
    s_last_tag_return.valid = true;
    memcpy(s_last_tag_return.mac, rx_hdr->src, 8);
    s_last_tag_return.data_ver = trd->dataVer;
    s_last_tag_return.part_id = trd->partId;
    s_last_tag_return.data_type = trd->dataType;

    if (trd_len > sizeof(struct oepl_tag_return_data)) {
        trd_len = sizeof(struct oepl_tag_return_data);
    }
    uint8_t buf[sizeof(struct v2TagReturnData) + sizeof(struct oepl_tag_return_data)];
    struct v2TagReturnData *ev = (struct v2TagReturnData *)buf;
    memcpy(ev->mac, rx_hdr->src, 8);
    ev->timestampUs = oepl_hal_micros();
    ev->rssi = rssi;
    ev->lqi = lqi;
    memcpy(ev->data, trd_bytes, trd_len);
    v2_queue_event(V2_TAG_RETURN_DATA, buf, sizeof(struct v2TagReturnData) + trd_len, false);
}

// --- v2_link request callback -------------------------------------------------------------------

static void nak_reply(struct v2_reply *reply, uint8_t code) {
    reply->type = V2_NAK;
    reply->len = 1;
    reply->data[0] = code;
}

static void fill_hello_reply(struct v2_reply *reply) {
    struct v2HelloReply hr;
    memset(&hr, 0, sizeof(hr));
    hr.protoMajor = V2_PROTO_MAJOR;
    hr.protoMinor = V2_PROTO_MINOR;
    hr.fwVersion = OEPL_AP_FW_VERSION;
    hr.hwType = OEPL_AP_HW_TYPE;
    memcpy(hr.mac, s_self_mac, 8);
    hr.caps = radio_caps();
    hr.maxPayload = V2_MAX_PAYLOAD;
    hr.cacheKb = cache_kb();
    hr.pendingSlots = OEPL_MAX_PENDING_MACS;
    reply->type = V2_HELLO_REPLY;
    reply->len = sizeof(hr);
    memcpy(reply->data, &hr, sizeof(hr));
}

static void fill_status(struct v2_reply *reply) {
    struct v2Status st;
    memset(&st, 0, sizeof(st));
    st.uptimeMs = oepl_hal_millis();
    st.channel = (s_auto_mode && !s_auto_locked) ? V2_CHANNEL_AUTO : s_cur_channel;
    st.subghzChannel = V2_NO_SUBGHZ_CHANNEL;
    st.txPowerDbm = s_cur_power;
    st.lastResetReason = oepl_hal_reset_reason();
    uint16_t pd = 0, pi = 0;
    count_slots(&pd, &pi);
    st.pending = pd;
    st.pendingIdle = pi;
    st.cacheUsedKb = cache_used_kb();
    st.rxFrames = g_radio_rx_frames;
    st.txFrames = g_radio_tx_frames;
    st.lateRequestsSkipped = s_status_late_skipped;
    st.serialCrcErrors = g_v2_crc_errors;
    st.serialOverflows = g_v2_overflows;
    st.retransmits = g_v2_retransmits;
    st.eventsQueued = v2_events_queued();
    s_status_late_skipped = 0;
    reply->type = V2_STATUS;
    reply->len = sizeof(st);
    memcpy(reply->data, &st, sizeof(st));
}

void v2_app_handle_request(uint8_t type, const uint8_t *payload, size_t len, struct v2_reply *reply) {
    switch (type) {
        case V2_HELLO: {
            if (len < sizeof(struct v2Hello)) {
                nak_reply(reply, V2_NAK_BAD_LENGTH);
            } else if (((const struct v2Hello *)payload)->protoMajor != V2_PROTO_MAJOR) {
                nak_reply(reply, V2_NAK_INVALID_PARAM);
            } else {
                fill_hello_reply(reply);
            }
            break;
        }
        case V2_HEARTBEAT:
        case V2_GET_STATS:
            fill_status(reply);
            break;
        case V2_SET_CONFIG: {
            if (len < V2_SET_CONFIG_MIN_LEN) {
                nak_reply(reply, V2_NAK_BAD_LENGTH);
                break;
            }
            const struct v2SetConfig *sc = (const struct v2SetConfig *)payload;
            const bool want_auto = ((sc->flags & V2_CFG_AUTO_CHANNEL) != 0) || (sc->channel == V2_CHANNEL_AUTO);
            const bool force_rescan = (sc->flags & V2_CFG_FORCE_RESCAN) != 0;
            if (want_auto) {
                if (sc->channel != V2_CHANNEL_AUTO && sc->channel != V2_CFG_UNCHANGED_U8 &&
                    !is_valid_channel(sc->channel)) {
                    nak_reply(reply, V2_NAK_INVALID_PARAM);
                    break;
                }
                const uint8_t hint = (!force_rescan && is_valid_channel(sc->channel)) ? sc->channel : 0;
                if (force_rescan || !s_auto_mode || !s_auto_locked) {
                    start_auto_scan(hint, true);
                }
            } else if (sc->channel != V2_CFG_UNCHANGED_U8) {
                if (!is_valid_channel(sc->channel)) {
                    nak_reply(reply, V2_NAK_INVALID_PARAM);
                    break;
                }
                s_auto_mode = false;
                s_auto_locked = false;
                s_scan_state = AP_SCAN_IDLE;
                if (s_cur_channel != sc->channel) {
                    s_cur_channel = sc->channel;
                    oepl_hal_rf_set_channel(s_cur_channel);
                }
            }
            if (sc->txPowerDbm != V2_CFG_UNCHANGED_POWER) {
                s_cur_power = sc->txPowerDbm;
                oepl_hal_rf_set_tx_power(s_cur_power);
            }
            s_lock_mode = (uint8_t)((sc->flags & V2_CFG_LOCK_MASK) >> V2_CFG_LOCK_SHIFT);
            break;
        }
        case V2_SET_PENDING: {
            if (len < sizeof(struct v2SetPending)) {
                nak_reply(reply, V2_NAK_BAD_LENGTH);
                break;
            }
            const struct v2SetPending *sp = (const struct v2SetPending *)payload;
            if (sp->ttlMin == 0) {
                nak_reply(reply, V2_NAK_INVALID_PARAM);
                break;
            }
            int slot = find_pending_slot(sp->mac);
            if (slot < 0) slot = find_free_pending_slot();
            if (slot < 0) {
                nak_reply(reply, V2_NAK_NO_SLOT);
                break;
            }
            struct oepl_pending_data *pd = &s_pending[slot];
            const uint64_t old_ver = pd->attemptsLeft ? pd->availdatainfo.dataVer : 0;
            memset(pd, 0, sizeof(*pd));
            pd->availdatainfo.dataVer = sp->dataVer;
            pd->availdatainfo.dataSize = sp->dataSize;
            pd->availdatainfo.dataType = sp->dataType;
            pd->availdatainfo.dataTypeArgument = sp->dataTypeArg;
            pd->availdatainfo.nextCheckIn = sp->nextCheckin;
            pd->attemptsLeft = sp->ttlMin;
            memcpy(pd->targetMac, sp->mac, 8);
            if (old_ver != sp->dataVer) {
                drop_unused_data(old_ver);
            }
            break;
        }
        case V2_CANCEL_PENDING: {
            if (len < sizeof(struct v2CancelPending)) {
                nak_reply(reply, V2_NAK_BAD_LENGTH);
            } else {
                delete_pending_for_mac(((const struct v2CancelPending *)payload)->mac);
            }
            break;
        }
        case V2_DATA_CHUNK: {
            if (len <= sizeof(struct v2DataChunk) || len > sizeof(struct v2DataChunk) + V2_CHUNK_MAX) {
                nak_reply(reply, V2_NAK_BAD_LENGTH);
                break;
            }
            const struct v2DataChunk *dc = (const struct v2DataChunk *)payload;
            const int slot = cache_chunk(dc->dataVer, dc->offset, dc->totalSize,
                                         dc->bytes, len - sizeof(struct v2DataChunk));
            if (slot == CACHE_FULL) {
                nak_reply(reply, V2_NAK_NO_CACHE_SPACE);
            } else if (slot == CACHE_BAD_CHUNK) {
                nak_reply(reply, V2_NAK_INVALID_PARAM);
            }
            break;
        }
        case V2_DATA_DROP: {
            if (len < sizeof(struct v2DataDrop)) {
                nak_reply(reply, V2_NAK_BAD_LENGTH);
            } else {
                cache_drop_ver(((const struct v2DataDrop *)payload)->dataVer);
            }
            break;
        }
        case V2_ALLOW_ADD: {
            if (len == 0 || (len % 8) != 0 || len > V2_CHUNK_MAX) {
                nak_reply(reply, V2_NAK_BAD_LENGTH);
            } else {
                for (size_t off = 0; off < len; off += 8) {
                    if (!allow_add(payload + off)) {
                        nak_reply(reply, V2_NAK_NO_SLOT);
                        break;
                    }
                }
            }
            break;
        }
        case V2_ALLOW_REMOVE: {
            if (len == 0 || (len % 8) != 0 || len > V2_CHUNK_MAX) {
                nak_reply(reply, V2_NAK_BAD_LENGTH);
            } else {
                for (size_t off = 0; off < len; off += 8) {
                    allow_remove(payload + off);
                }
            }
            break;
        }
        case V2_ALLOW_CLEAR:
            s_allow_count = 0;
            break;
        case V2_OTA_INFO: {
            struct tlsr_ota_info_resp resp;
            tlsr_ota_handle_info(&s_ota, &resp);
            reply->type = V2_OTA_INFO_REPLY;
            reply->len = sizeof(resp);
            memcpy(reply->data, &resp, sizeof(resp));
            break;
        }
        case V2_OTA_BEGIN: {
            if (len < sizeof(struct tlsr_ota_begin_req)) {
                nak_reply(reply, V2_NAK_BAD_LENGTH);
                break;
            }
            struct tlsr_ota_begin_resp resp;
            tlsr_ota_handle_begin(&s_ota, (const struct tlsr_ota_begin_req *)payload, &resp);
            reply->type = V2_OTA_BEGIN_REPLY;
            reply->len = sizeof(resp);
            memcpy(reply->data, &resp, sizeof(resp));
            break;
        }
        case V2_OTA_DATA: {
            if (len <= sizeof(struct tlsr_ota_data_req)) {
                nak_reply(reply, V2_NAK_BAD_LENGTH);
                break;
            }
            const struct tlsr_ota_data_req *dr = (const struct tlsr_ota_data_req *)payload;
            struct tlsr_ota_data_resp resp;
            tlsr_ota_handle_data(&s_ota, dr->offset, dr->bytes,
                                 len - sizeof(struct tlsr_ota_data_req), &resp);
            reply->type = V2_OTA_DATA_REPLY;
            reply->len = sizeof(resp);
            memcpy(reply->data, &resp, sizeof(resp));
            break;
        }
        case V2_OTA_COMMIT: {
            if (len < sizeof(struct tlsr_ota_commit_req)) {
                nak_reply(reply, V2_NAK_BAD_LENGTH);
                break;
            }
            struct tlsr_ota_commit_resp resp;
            tlsr_ota_handle_commit(&s_ota, (const struct tlsr_ota_commit_req *)payload, &resp);
            reply->type = V2_OTA_COMMIT_REPLY;
            reply->len = sizeof(resp);
            memcpy(reply->data, &resp, sizeof(resp));
            break;
        }
        case V2_OTA_ABORT:
            tlsr_ota_handle_abort(&s_ota);
            break;
        default:
            nak_reply(reply, V2_NAK_UNKNOWN_TYPE);
            break;
    }
}

void v2_hal_uart_write(const uint8_t *data, size_t len) {
    oepl_hal_uart_write(data, len);
}

uint32_t v2_hal_millis(void) {
    return oepl_hal_millis();
}

// --- Public API ---------------------------------------------------------------------------------

void oepl_mac_init(const uint8_t self_mac[8], uint8_t default_channel, int8_t default_power_dbm) {
    memcpy(s_self_mac, self_mac, 8);
    s_cur_channel = is_valid_channel(default_channel) ? default_channel : OEPL_DEFAULT_CHANNEL;
    s_cur_power = default_power_dbm;
    s_lock_mode = 0;
    s_seq = 0;
    s_auto_mode = false;
    s_auto_locked = false;
    s_scan_state = AP_SCAN_IDLE;
    memset(s_scan_list, 0, sizeof(s_scan_list));
    s_scan_idx = 0;
    s_scan_probes_sent = 0;
    s_scan_nonce = 0;
    s_scan_ch_busy = false;
    s_scan_timer_ms = 0;
    memset(s_scan_replies, 0, sizeof(s_scan_replies));
    seed_prng(self_mac);
    memset(s_pending, 0, sizeof(s_pending));
    memset(s_allow_list, 0, sizeof(s_allow_list));
    s_allow_count = 0;
    memset(s_last_ack_mac, 0, sizeof(s_last_ack_mac));
    memset(&s_last_tag_return, 0, sizeof(s_last_tag_return));
    memset(s_last_block_mac, 0, sizeof(s_last_block_mac));
    s_has_block_mac = false;
    s_defer_idx = 0;
    memset(&s_req_data, 0, sizeof(s_req_data));
    s_req_data.blockId = 0xFF;
    s_block_start_ms = 0;
    s_burst_active = false;
    s_req_is_retry = false;
    s_burst_slot = -1;
    s_housekeeping_ms = oepl_hal_millis();
    memset(s_ascii_cmd, 0, sizeof(s_ascii_cmd));
    cache_init();
    v2_stop();

    const tlsr_ota_hal_t ota_hal = {
        .flash_read = oepl_hal_flash_read,
        .flash_write = oepl_hal_flash_write,
        .flash_erase_sector = oepl_hal_flash_erase_sector,
        .wd_clear = oepl_hal_wd_clear,
        .on_state_change = on_ota_state_change,
        .chip_id = 0x5562,
        .image_type = IMAGE_TYPE,
        .max_chunk_size = 224,
    };
    tlsr_ota_init(&s_ota, &ota_hal);

    uart_puts("RES>");
    uart_puts("RDY>");
}

void oepl_mac_on_uart_bytes(const uint8_t *data, size_t len) {
    if (v2_active()) {
        v2_rx_bytes(data, len);
        return;
    }
    for (size_t i = 0; i < len; i++) {
        process_ascii_byte(data[i]);
        if (v2_active()) {
            if ((i + 1) < len) {
                v2_rx_bytes(data + i + 1, len - i - 1);
            }
            break;
        }
    }
}

void oepl_mac_on_rf_rx(const uint8_t *mpdu, uint8_t len, int8_t rssi, uint8_t lqi) {
    if (tlsr_ota_is_active(&s_ota)) {
        return;
    }
    if (len < sizeof(struct oepl_mac_frame_bcast) + 1) {
        return;
    }
    const struct oepl_mac_fcs *fcs = (const struct oepl_mac_fcs *)mpdu;
    if (fcs->frameType != OEPL_FRAME_TYPE_DATA) {
        return;
    }

    uint8_t pkt_type = 0;
    const uint8_t *src = NULL;
    uint16_t src_pan = OEPL_PROTO_PAN_ID;
    size_t hdr_len = 0;
    if (fcs->destAddrType == OEPL_ADDR_MODE_SHORT && fcs->srcAddrType == OEPL_ADDR_MODE_LONG && !fcs->panIdCompressed) {
        if (len < sizeof(struct oepl_mac_frame_bcast) + 1) return;
        const struct oepl_mac_frame_bcast *bh = (const struct oepl_mac_frame_bcast *)mpdu;
        src = bh->src;
        src_pan = bh->srcPan ? bh->srcPan : OEPL_PROTO_PAN_ID;
        hdr_len = sizeof(struct oepl_mac_frame_bcast);
        pkt_type = mpdu[hdr_len];
    } else if (fcs->destAddrType == OEPL_ADDR_MODE_LONG && fcs->srcAddrType == OEPL_ADDR_MODE_LONG && fcs->panIdCompressed) {
        if (len < sizeof(struct oepl_mac_frame_normal) + 1) return;
        const struct oepl_mac_frame_normal *nh = (const struct oepl_mac_frame_normal *)mpdu;
        src = nh->src;
        src_pan = nh->pan ? nh->pan : OEPL_PROTO_PAN_ID;
        hdr_len = sizeof(struct oepl_mac_frame_normal);
        pkt_type = mpdu[hdr_len];
    } else {
        return;
    }

    if (memcmp(src, s_self_mac, 8) == 0) {
        return;
    }

    // Handle AP-to-AP channel scan frames BEFORE tag_accepted() so locked APs always reply.
    if (pkt_type == PKT_AP_CHAN_SCAN_REQ) {
        if (len < hdr_len + 1 + sizeof(struct oepl_ap_chan_scan)) {
            return;
        }
        const struct oepl_ap_chan_scan *req = (const struct oepl_ap_chan_scan *)(mpdu + hdr_len + 1);
        if (!oepl_check_crc(req, sizeof(*req))) {
            return;
        }
        if (!s_auto_mode || s_auto_locked) {
            schedule_scan_reply(src, src_pan, s_cur_channel, OEPL_AP_SCAN_STATE_LOCKED, req->nonce,
                                rand_range(AP_SCAN_REPLY_MIN_MS, AP_SCAN_REPLY_MAX_MS));
        } else if (s_scan_state == AP_SCAN_PROBING && req->channel == s_scan_list[s_scan_idx]) {
            const int cmp = memcmp(s_self_mac, src, 8);
            if (cmp > 0) {
                s_scan_ch_busy = true;
            } else if (cmp < 0) {
                schedule_scan_reply(src, src_pan, s_scan_list[s_scan_idx], OEPL_AP_SCAN_STATE_SCANNING, req->nonce,
                                    rand_range(AP_SCAN_TIE_REPLY_MIN_MS, AP_SCAN_TIE_REPLY_MAX_MS));
            }
        }
        return;
    }

    if (pkt_type == PKT_AP_CHAN_SCAN_RESP) {
        if (len < hdr_len + 1 + sizeof(struct oepl_ap_chan_scan)) {
            return;
        }
        const struct oepl_ap_chan_scan *resp = (const struct oepl_ap_chan_scan *)(mpdu + hdr_len + 1);
        if (!oepl_check_crc(resp, sizeof(*resp))) {
            return;
        }
        if (s_scan_state == AP_SCAN_PROBING &&
            (resp->channel == 0 || resp->channel == s_scan_list[s_scan_idx])) {
            s_scan_ch_busy = true;
        }
        return;
    }

    // While scanning in Auto mode, passively detect legacy/peer AP traffic and ignore all tag requests.
    if (s_auto_mode && !s_auto_locked) {
        if (s_scan_state == AP_SCAN_PROBING && is_passive_ap_downlink(pkt_type)) {
            s_scan_ch_busy = true;
        }
        return;
    }

    if (!tag_accepted(pkt_type, mpdu, len)) {
        return;
    }

    switch (pkt_type) {
        case PKT_PING:
            send_pong(mpdu, len);
            break;
        case PKT_AVAIL_DATA_SHORTREQ:
            process_avail_data_req(mpdu, len, rssi, lqi, true, false);
            break;
        case PKT_AVAIL_DATA_REQ: {
            const size_t pld_len = len - sizeof(struct oepl_mac_frame_bcast) - 1;
            const bool is_old = (pld_len < sizeof(struct oepl_avail_data_req));
            process_avail_data_req(mpdu, len, rssi, lqi, false, is_old);
            break;
        }
        case PKT_BLOCK_REQUEST:
            process_block_request(mpdu, len, false);
            break;
        case PKT_BLOCK_PARTIAL_REQUEST:
            process_block_request(mpdu, len, true);
            break;
        case PKT_XFER_COMPLETE:
            process_xfer_complete(mpdu, len);
            break;
        case PKT_TAG_RETURN_DATA:
            process_tag_return_data(mpdu, len, rssi, lqi);
            break;
        default:
            break;
    }
}

void oepl_mac_poll(void) {
    if (tlsr_ota_reboot_pending(&s_ota)) {
        oepl_hal_delay_ms(20);
        oepl_hal_reboot();
        return;
    }

    const uint32_t now = oepl_hal_millis();
    const uint32_t link_timeout = tlsr_ota_is_active(&s_ota) ? V2_OTA_LINK_LOST_MS : V2_LINK_LOST_MS;

    if (v2_active() && v2_ms_since_last_frame() > link_timeout) {
        if (tlsr_ota_is_active(&s_ota)) {
            tlsr_ota_handle_abort(&s_ota);
        }
        v2_stop();
        s_allow_count = 0;
        s_lock_mode = 0;
        memset(s_scan_replies, 0, sizeof(s_scan_replies));
        oepl_hal_uart_set_baud(V2_HANDSHAKE_BAUD);
        oepl_hal_uart_flush_rx();
    }

    v2_poll();

    if (tlsr_ota_is_active(&s_ota)) {
        return;
    }

    flush_scan_replies(now);
    ap_scan_step(now);

    if (s_auto_mode && !s_auto_locked) {
        return;
    }

    if (s_block_start_ms != 0 && (int32_t)(now - s_block_start_ms) >= 0) {
        const int slot = cache_find(s_req_data.ver, s_req_data.blockId);
        if (cache_complete(slot)) {
            const int32_t late_ms = (int32_t)(now - s_block_start_ms);
            s_block_start_ms = 0;
            start_burst(slot, late_ms);
        } else if ((int32_t)(now - s_block_start_ms) >= BLOCK_DATA_SLACK_MS) {
            s_block_start_ms = 0;
        }
    }

    burst_step();

    if ((now - s_housekeeping_ms) >= HOUSEKEEPING_PERIOD_MS) {
        s_housekeeping_ms += HOUSEKEEPING_PERIOD_MS;
        for (int i = 0; i < OEPL_MAX_PENDING_MACS; i++) {
            if (s_pending[i].attemptsLeft > 0) {
                s_pending[i].attemptsLeft--;
                if (s_pending[i].attemptsLeft == 0) {
                    const uint64_t ver = s_pending[i].availdatainfo.dataVer;
                    clear_active_xfer_for_mac(s_pending[i].targetMac);
                    if (s_pending[i].availdatainfo.dataType != DATATYPE_NOUPDATE) {
                        struct v2XferEnd xe;
                        memcpy(xe.mac, s_pending[i].targetMac, 8);
                        xe.dataVer = ver;
                        v2_queue_event(V2_XFER_TIMEOUT, &xe, sizeof(xe), false);
                    }
                    drop_unused_data(ver);
                } else if (s_pending[i].availdatainfo.dataType == DATATYPE_NOUPDATE &&
                           s_pending[i].availdatainfo.nextCheckIn > 0 &&
                           (s_pending[i].availdatainfo.nextCheckIn & 0x8000u) == 0) {
                    s_pending[i].availdatainfo.nextCheckIn--;
                }
            }
        }
    }
}

uint8_t oepl_mac_get_channel(void) {
    return (s_auto_mode && !s_auto_locked) ? V2_CHANNEL_AUTO : s_cur_channel;
}

bool oepl_mac_is_scanning(void) {
    return s_auto_mode && !s_auto_locked;
}

int8_t oepl_mac_get_tx_power(void) {
    return s_cur_power;
}

uint16_t oepl_mac_pending_count(void) {
    uint16_t pd = 0;
    count_slots(&pd, NULL);
    return pd;
}
