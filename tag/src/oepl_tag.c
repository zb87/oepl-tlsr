#include "oepl_tag.h"

#include <string.h>

#define SCAN_LISTEN_MS         45UL
#define CHECKIN_LISTEN_MS      60UL
#define BLOCK_ACK_WAIT_MS      55UL
#define BLOCK_PART_FIRST_MS    180UL
#define BLOCK_PART_GAP_MS      40UL
#define BLOCK_BURST_CAP_MS     380UL
#define XFER_ACK_WAIT_MS       50UL
#define TAG_RET_ACK_WAIT_MS    50UL

static const uint8_t k_scan_channels[OEPL_NUM_CHANNELS] = {27, 11, 15, 20, 25, 26};

static int8_t clamp_tx_dbm(int8_t dbm) {
    if (dbm < OEPL_TX_POWER_MIN_DBM) return OEPL_TX_POWER_MIN_DBM;
    if (dbm > OEPL_TX_POWER_MAX_DBM) return OEPL_TX_POWER_MAX_DBM;
    return dbm;
}

static void tx_stats_reset(oepl_tag_ctx_t *ctx) {
    ctx->tx_ok_mask = 0ULL;
    ctx->tx_sample_cnt = 0U;
}

static void tx_stats_record(oepl_tag_ctx_t *ctx, bool acked) {
    ctx->tx_ok_mask = (ctx->tx_ok_mask << 1) | (acked ? 1ULL : 0ULL);
    if (ctx->tx_sample_cnt < 64U) {
        ctx->tx_sample_cnt++;
    }
}

int oepl_tag_tx_success_pct(const oepl_tag_ctx_t *ctx) {
    if (!ctx || ctx->tx_sample_cnt == 0U) {
        return -1;
    }
    uint64_t m = ctx->tx_ok_mask;
    uint8_t ok = 0U;
    for (uint8_t i = 0U; i < ctx->tx_sample_cnt; i++) {
        ok = (uint8_t)(ok + (uint8_t)(m & 1ULL));
        m >>= 1;
    }
    uint16_t pct = (uint16_t)(((uint16_t)ok * 100U + (ctx->tx_sample_cnt / 2U)) / ctx->tx_sample_cnt);
    if (pct > 100U) pct = 100U;
    return (int)pct;
}

static uint8_t tx_stats_encode_adr(const oepl_tag_ctx_t *ctx) {
    int pct = oepl_tag_tx_success_pct(ctx);
    if (pct < 0) {
        return 0U;
    }
    return (uint8_t)(OEPL_ADR_TX_SUCCESS_OFFSET + (uint8_t)pct);
}

static uint32_t cca_prng_seed(const uint8_t mac[8]) {
    uint32_t h = 0x811C9DC5UL;
    for (int i = 0; i < 8; i++) {
        h ^= mac[i];
        h *= 16777619UL;
    }
    if (h == 0UL) h = 0x6D2B79F5UL;
    for (int r = 0; r < 4; r++) {
        h ^= h << 13;
        h ^= h >> 17;
        h ^= h << 5;
    }
    return (h != 0UL) ? h : 0x6D2B79F5UL;
}

static uint32_t cca_next_rand(oepl_tag_ctx_t *ctx, const oepl_tag_hal_t *hal) {
    uint32_t x = ctx->prng_state ^ (hal->millis ? hal->millis() : 0UL) ^ ((uint32_t)ctx->seq << 16);
    if (x == 0UL) x = 0xA3C59AC3UL;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    ctx->prng_state = x;
    return x;
}

void oepl_tag_init(oepl_tag_ctx_t *ctx, const uint8_t self_mac[8], uint8_t hw_type,
                   uint16_t sw_version, uint8_t capabilities,
                   uint8_t saved_channel, const uint8_t saved_ap_mac[8], uint64_t current_ver) {
    memset(ctx, 0, sizeof(*ctx));
    memcpy(ctx->self_mac, self_mac, 8);
    ctx->prng_state = cca_prng_seed(self_mac);
    ctx->hw_type = hw_type;
    ctx->sw_version = sw_version;
    ctx->capabilities = capabilities;
    ctx->current_ver = current_ver;
    ctx->last_lqi = 0;
    ctx->last_rssi = 0;
    ctx->baseline_tx_dbm = 3;
    ctx->last_checkin_sec = OEPL_DEFAULT_CHECKIN_SEC;

    bool valid_ch = false;
    for (int i = 0; i < OEPL_NUM_CHANNELS; i++) {
        if (k_scan_channels[i] == saved_channel) {
            valid_ch = true;
            break;
        }
    }
    if (valid_ch && saved_ap_mac) {
        bool non_zero = false;
        for (int i = 0; i < 8; i++) {
            if (saved_ap_mac[i] != 0) non_zero = true;
        }
        if (non_zero) {
            ctx->channel = saved_channel;
            memcpy(ctx->ap_mac, saved_ap_mac, 8);
            ctx->ap_linked = true;
            return;
        }
    }
    ctx->channel = k_scan_channels[0];
    ctx->ap_linked = false;
}

void oepl_tag_set_tx_power(oepl_tag_ctx_t *ctx, int8_t dbm) {
    if (!ctx) return;
    int8_t clamped = clamp_tx_dbm(dbm);
    if (ctx->baseline_tx_dbm != clamped) {
        ctx->baseline_tx_dbm = clamped;
        tx_stats_reset(ctx);
    }
}

void oepl_tag_set_image_type(oepl_tag_ctx_t *ctx, uint16_t image_type) {
    if (!ctx) return;
    ctx->image_type = image_type;
}

static uint32_t resolve_next_checkin_sec(oepl_tag_ctx_t *ctx, uint16_t next_checkin) {
    uint32_t sec = oepl_decode_next_checkin_sec(next_checkin);
    ctx->last_checkin_sec = sec;
    return sec;
}

uint32_t oepl_decode_next_checkin_sec(uint16_t next_checkin) {
    uint32_t sec;
    if (next_checkin == 0U) {
        sec = OEPL_DEFAULT_CHECKIN_SEC;
    } else if ((next_checkin & 0x8000U) != 0U) {
        sec = (uint32_t)(next_checkin & 0x7FFFU);
    } else {
        sec = (uint32_t)next_checkin * 60UL;
    }
    if (sec < OEPL_RETRY_MIN_INTERVAL_SEC) sec = OEPL_RETRY_MIN_INTERVAL_SEC;
    if (sec > 86400UL) sec = 86400UL;
    return sec;
}

uint32_t oepl_post_refresh_sleep_sec(bool image_updated, uint32_t next_checkin_sec) {
    return image_updated ? 0UL : next_checkin_sec;
}

uint32_t oepl_compute_retry_sec(uint32_t last_checkin_sec) {
    if (last_checkin_sec == 0UL) {
        return OEPL_DEFAULT_CHECKIN_SEC;
    }
    if (last_checkin_sec < OEPL_RETRY_MIN_INTERVAL_SEC) {
        return OEPL_RETRY_MIN_INTERVAL_SEC;
    }
    if (last_checkin_sec > OEPL_RETRY_MAX_INTERVAL_SEC) {
        return OEPL_RETRY_MAX_INTERVAL_SEC;
    }
    return last_checkin_sec;
}

uint32_t oepl_compute_backoff_sec(uint32_t scan_misses) {
    if (scan_misses <= 1UL) {
        return OEPL_SCAN_BACKOFF_BASE_SEC;
    }
    uint32_t tier = (scan_misses - 1UL) / OEPL_SCAN_BACKOFF_STEPS;
    if (tier >= 6UL) {
        return OEPL_SCAN_BACKOFF_MAX_SEC;
    }
    uint32_t sec = OEPL_SCAN_BACKOFF_BASE_SEC << tier;
    return (sec > OEPL_SCAN_BACKOFF_MAX_SEC) ? OEPL_SCAN_BACKOFF_MAX_SEC : sec;
}

static void build_bcast_hdr(struct oepl_mac_frame_bcast *hdr, uint8_t seq, const uint8_t src_mac[8]) {
    memset(hdr, 0, sizeof(*hdr));
    hdr->fcs.frameType = OEPL_FRAME_TYPE_DATA;
    hdr->fcs.destAddrType = OEPL_ADDR_MODE_SHORT;
    hdr->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
    hdr->seq = seq;
    hdr->dstPan = 0xFFFFU;
    hdr->dstAddr = 0xFFFFU;
    hdr->srcPan = OEPL_PROTO_PAN_ID;
    memcpy(hdr->src, src_mac, 8);
}

static void build_normal_hdr(struct oepl_mac_frame_normal *hdr, uint8_t seq,
                             const uint8_t dst_mac[8], const uint8_t src_mac[8]) {
    memset(hdr, 0, sizeof(*hdr));
    hdr->fcs.frameType = OEPL_FRAME_TYPE_DATA;
    hdr->fcs.panIdCompressed = 1;
    hdr->fcs.destAddrType = OEPL_ADDR_MODE_LONG;
    hdr->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
    hdr->seq = seq;
    hdr->pan = OEPL_PROTO_PAN_ID;
    memcpy(hdr->dst, dst_mac, 8);
    memcpy(hdr->src, src_mac, 8);
}

static void send_and_wait_tx(const oepl_tag_hal_t *hal, const uint8_t *mpdu, uint8_t len) {
    if (!hal->rf_tx(mpdu, len)) return;
    uint32_t t0 = hal->millis();
    while (hal->rf_tx_busy() && (hal->millis() - t0) < 20UL) {
        if (hal->watchdog_clear) hal->watchdog_clear();
    }
}

static bool is_unicast_for_me(const uint8_t *mpdu, uint8_t len, const uint8_t self_mac[8],
                              uint8_t *pkt_type_out, const uint8_t **src_mac_out,
                              const uint8_t **pld_out, size_t *pld_len_out) {
    if (len < sizeof(struct oepl_mac_frame_normal) + 1U) return false;
    const struct oepl_mac_frame_normal *hdr = (const struct oepl_mac_frame_normal *)mpdu;
    if (hdr->fcs.frameType != OEPL_FRAME_TYPE_DATA ||
        hdr->fcs.destAddrType != OEPL_ADDR_MODE_LONG ||
        hdr->fcs.srcAddrType != OEPL_ADDR_MODE_LONG ||
        !hdr->fcs.panIdCompressed) {
        return false;
    }
    if (memcmp(hdr->dst, self_mac, 8) != 0) {
        return false;
    }
    *pkt_type_out = mpdu[sizeof(struct oepl_mac_frame_normal)];
    *src_mac_out = hdr->src;
    *pld_out = mpdu + sizeof(struct oepl_mac_frame_normal) + 1U;
    *pld_len_out = len - sizeof(struct oepl_mac_frame_normal) - 1U;
    return true;
}

static inline void hal_rf_sleep(const oepl_tag_hal_t *hal) {
    if (hal->rf_sleep) hal->rf_sleep();
}

static inline void hal_rf_wake(const oepl_tag_hal_t *hal) {
    if (hal->rf_wake) hal->rf_wake();
}

static void sleep_wait_ms(const oepl_tag_hal_t *hal, uint32_t ms) {
    if (ms == 0U) return;
    if (hal->delay_ms) {
        hal->delay_ms(ms);
    } else {
        uint32_t t0 = hal->millis();
        while ((hal->millis() - t0) < ms) {
            if (hal->watchdog_clear) hal->watchdog_clear();
        }
    }
}

static bool cca_wait_clear(oepl_tag_ctx_t *ctx, const oepl_tag_hal_t *hal,
                           uint8_t max_backoffs, uint32_t min_ms, uint32_t max_ms) {
    if (!hal->rf_cca_clear) {
        return true;
    }
    for (uint8_t b = 0; b <= max_backoffs; b++) {
        if (hal->watchdog_clear) hal->watchdog_clear();
        if (hal->rf_cca_clear()) {
            return true;
        }
        if (b == max_backoffs) {
            ctx->cca_forced_tx++;
            return false;
        }
        uint32_t span = (max_ms >= min_ms) ? (max_ms - min_ms + 1UL) : 1UL;
        uint32_t wait_ms = min_ms + (cca_next_rand(ctx, hal) % span);
        ctx->cca_backoffs++;
        sleep_wait_ms(hal, wait_ms);
    }
    return false;
}

static bool scan_channels(oepl_tag_ctx_t *ctx, const oepl_tag_hal_t *hal) {
    hal->rf_set_tx_power(10);
    uint8_t mpdu[sizeof(struct oepl_mac_frame_bcast) + 1];
    uint8_t rx[OEPL_RADIO_MAX_PKT_LEN];

    for (int i = 0; i < OEPL_NUM_CHANNELS; i++) {
        uint8_t ch = k_scan_channels[i];
        hal->rf_set_channel(ch);

        cca_wait_clear(ctx, hal, OEPL_CCA_SCAN_MAX_BACKOFFS,
                       OEPL_CCA_SCAN_MIN_MS, OEPL_CCA_SCAN_MAX_MS);

        // Drain stale RX
        while (hal->rf_rx(rx, sizeof(rx), NULL, NULL) > 0) {}

        build_bcast_hdr((struct oepl_mac_frame_bcast *)mpdu, ctx->seq++, ctx->self_mac);
        mpdu[sizeof(struct oepl_mac_frame_bcast)] = PKT_PING;
        send_and_wait_tx(hal, mpdu, (uint8_t)sizeof(mpdu));

        uint32_t t0 = hal->millis();
        while ((hal->millis() - t0) < SCAN_LISTEN_MS) {
            if (hal->watchdog_clear) hal->watchdog_clear();
            int8_t rssi = 0;
            uint8_t lqi = 0;
            uint8_t len = hal->rf_rx(rx, sizeof(rx), &rssi, &lqi);
            if (len == 0) continue;

            uint8_t pkt_type = 0;
            const uint8_t *src = NULL;
            const uint8_t *pld = NULL;
            size_t pld_len = 0;
            if (is_unicast_for_me(rx, len, ctx->self_mac, &pkt_type, &src, &pld, &pld_len) &&
                pkt_type == PKT_PONG) {
                uint8_t pong_ch = (pld_len >= 1U && pld[0] != 0U) ? pld[0] : ch;
                if (ctx->channel != pong_ch) {
                    tx_stats_reset(ctx);
                }
                ctx->channel = pong_ch;
                memcpy(ctx->ap_mac, src, 8);
                ctx->ap_linked = true;
                ctx->last_rssi = rssi;
                ctx->last_lqi = lqi;
                if (hal->save_ap_link) {
                    hal->save_ap_link(ctx->channel, ctx->ap_mac);
                }
                return true;
            }
        }
    }
    return false;
}

static bool send_avail_data_req(oepl_tag_ctx_t *ctx, const oepl_tag_hal_t *hal,
                                uint8_t wakeup_reason, struct oepl_avail_data_info *info_out) {
    uint8_t mpdu[sizeof(struct oepl_mac_frame_bcast) + 1 + sizeof(struct oepl_avail_data_req)];
    uint8_t rx[OEPL_RADIO_MAX_PKT_LEN];

    uint16_t vbat = hal->get_battery_mv ? hal->get_battery_mv() : 3000U;
    int8_t temp = hal->get_temperature_c ? hal->get_temperature_c() : 22;

    for (int attempt = 0; attempt < 2; attempt++) {
        const int8_t base_dbm = clamp_tx_dbm(ctx->baseline_tx_dbm);
        hal->rf_set_channel(ctx->channel);
        hal->rf_set_tx_power((attempt == 0 && ctx->ap_linked) ? base_dbm : OEPL_TX_POWER_MAX_DBM);

        cca_wait_clear(ctx, hal, OEPL_CCA_ASYNC_MAX_BACKOFFS,
                       OEPL_CCA_ASYNC_MIN_MS, OEPL_CCA_ASYNC_MAX_MS);

        while (hal->rf_rx(rx, sizeof(rx), NULL, NULL) > 0) {}

        build_bcast_hdr((struct oepl_mac_frame_bcast *)mpdu, ctx->seq++, ctx->self_mac);
        mpdu[sizeof(struct oepl_mac_frame_bcast)] = PKT_AVAIL_DATA_REQ;

        struct oepl_avail_data_req *adr =
            (struct oepl_avail_data_req *)(mpdu + sizeof(struct oepl_mac_frame_bcast) + 1);
        memset(adr, 0, sizeof(*adr));
        adr->lastPacketLQI = ctx->last_lqi;
        adr->lastPacketRSSI = ctx->last_rssi;
        adr->temperature = temp;
        adr->batteryMv = vbat;
        adr->hwType = ctx->hw_type;
        adr->wakeupReason = wakeup_reason;
        adr->capabilities = ctx->capabilities;
        adr->tagSoftwareVersion = ctx->sw_version;
        adr->currentChannel = ctx->channel;
        adr->reserved[0] = (uint8_t)(OEPL_ADR_TX_POWER_OFFSET + base_dbm);
        adr->reserved[1] = tx_stats_encode_adr(ctx);
        adr->reserved[OEPL_ADR_IMAGE_TYPE_LO_IDX] = (uint8_t)(ctx->image_type & 0xFFU);
        adr->reserved[OEPL_ADR_IMAGE_TYPE_HI_IDX] = (uint8_t)((ctx->image_type >> 8) & 0xFFU);
        oepl_add_crc(adr, sizeof(*adr));

        send_and_wait_tx(hal, mpdu, (uint8_t)sizeof(mpdu));

        uint32_t t0 = hal->millis();
        while ((hal->millis() - t0) < CHECKIN_LISTEN_MS) {
            if (hal->watchdog_clear) hal->watchdog_clear();
            int8_t rssi = 0;
            uint8_t lqi = 0;
            uint8_t len = hal->rf_rx(rx, sizeof(rx), &rssi, &lqi);
            if (len == 0) continue;

            uint8_t pkt_type = 0;
            const uint8_t *src = NULL;
            const uint8_t *pld = NULL;
            size_t pld_len = 0;
            if (!is_unicast_for_me(rx, len, ctx->self_mac, &pkt_type, &src, &pld, &pld_len)) {
                continue;
            }
            if (pkt_type == PKT_AVAIL_DATA_INFO && pld_len >= sizeof(struct oepl_avail_data_info)) {
                struct oepl_avail_data_info info;
                memcpy(&info, pld, sizeof(info));
                if (!oepl_check_crc(&info, sizeof(info))) {
                    continue;
                }
                tx_stats_record(ctx, true);
                bool ap_changed = (!ctx->ap_linked || memcmp(ctx->ap_mac, src, 8) != 0);
                memcpy(ctx->ap_mac, src, 8);
                ctx->ap_linked = true;
                ctx->last_rssi = rssi;
                ctx->last_lqi = lqi;
                if (ap_changed && hal->save_ap_link) {
                    hal->save_ap_link(ctx->channel, ctx->ap_mac);
                }
                *info_out = info;
                return true;
            }
        }
        tx_stats_record(ctx, false);
    }
    return false;
}

static bool send_xfer_complete(oepl_tag_ctx_t *ctx, const oepl_tag_hal_t *hal) {
    uint8_t mpdu[sizeof(struct oepl_mac_frame_normal) + 1];
    uint8_t rx[OEPL_RADIO_MAX_PKT_LEN];

    for (int attempt = 0; attempt < 3; attempt++) {
        build_normal_hdr((struct oepl_mac_frame_normal *)mpdu, ctx->seq++, ctx->ap_mac, ctx->self_mac);
        mpdu[sizeof(struct oepl_mac_frame_normal)] = PKT_XFER_COMPLETE;
        cca_wait_clear(ctx, hal, OEPL_CCA_SYNC_MAX_BACKOFFS,
                       OEPL_CCA_SYNC_MIN_MS, OEPL_CCA_SYNC_MAX_MS);
        while (hal->rf_rx(rx, sizeof(rx), NULL, NULL) > 0) {}
        send_and_wait_tx(hal, mpdu, (uint8_t)sizeof(mpdu));

        uint32_t t0 = hal->millis();
        while ((hal->millis() - t0) < XFER_ACK_WAIT_MS) {
            if (hal->watchdog_clear) hal->watchdog_clear();
            uint8_t len = hal->rf_rx(rx, sizeof(rx), NULL, NULL);
            if (len == 0) continue;
            uint8_t pkt_type = 0;
            const uint8_t *src = NULL;
            const uint8_t *pld = NULL;
            size_t pld_len = 0;
            if (is_unicast_for_me(rx, len, ctx->self_mac, &pkt_type, &src, &pld, &pld_len) &&
                pkt_type == PKT_XFER_COMPLETE_ACK) {
                tx_stats_record(ctx, true);
                return true;
            }
        }
        tx_stats_record(ctx, false);
    }
    return false;
}

bool oepl_tag_send_return_data(oepl_tag_ctx_t *ctx, const oepl_tag_hal_t *hal,
                               uint64_t data_ver, uint8_t data_type,
                               const uint8_t *data, size_t len) {
    if (!ctx || !hal) return false;
    if (len > (size_t)OEPL_TAG_RETURN_DATA_SIZE * 128U) {
        len = (size_t)OEPL_TAG_RETURN_DATA_SIZE * 128U;
    }

    size_t num_chunks = (len == 0U) ? 1U : ((len + OEPL_TAG_RETURN_DATA_SIZE - 1U) / OEPL_TAG_RETURN_DATA_SIZE);
    if (num_chunks > 128U) num_chunks = 128U;

    uint8_t mpdu[sizeof(struct oepl_mac_frame_bcast) + 1 + sizeof(struct oepl_tag_return_data)];
    uint8_t rx[OEPL_RADIO_MAX_PKT_LEN];
    const int8_t base_dbm = clamp_tx_dbm(ctx->baseline_tx_dbm);

    for (size_t c = 0; c < num_chunks; c++) {
        size_t off = c * OEPL_TAG_RETURN_DATA_SIZE;
        size_t chunk_len = (len > off) ? (len - off) : 0U;
        if (chunk_len > OEPL_TAG_RETURN_DATA_SIZE) chunk_len = OEPL_TAG_RETURN_DATA_SIZE;
        bool is_last = (c + 1U == num_chunks);
        uint8_t part_id = (uint8_t)((c & TAG_RET_PART_MASK) | (is_last ? TAG_RET_PART_FINAL : 0U));

        bool acked = false;
        for (int attempt = 0; attempt < 3; attempt++) {
            hal->rf_set_channel(ctx->channel);
            hal->rf_set_tx_power((attempt == 0) ? base_dbm : OEPL_TX_POWER_MAX_DBM);
            cca_wait_clear(ctx, hal, OEPL_CCA_ASYNC_MAX_BACKOFFS,
                           OEPL_CCA_ASYNC_MIN_MS, OEPL_CCA_ASYNC_MAX_MS);
            while (hal->rf_rx(rx, sizeof(rx), NULL, NULL) > 0) {}

            build_bcast_hdr((struct oepl_mac_frame_bcast *)mpdu, ctx->seq++, ctx->self_mac);
            mpdu[sizeof(struct oepl_mac_frame_bcast)] = PKT_TAG_RETURN_DATA;
            struct oepl_tag_return_data *trd =
                (struct oepl_tag_return_data *)(mpdu + sizeof(struct oepl_mac_frame_bcast) + 1);
            trd->partId = part_id;
            trd->dataVer = data_ver;
            trd->dataType = data_type;
            if (chunk_len > 0U && data) {
                memcpy(trd->data, data + off, chunk_len);
            }
            size_t trd_len = OEPL_TAG_RETURN_HDR_SIZE + chunk_len;
            oepl_add_crc(trd, trd_len);

            send_and_wait_tx(hal, mpdu, (uint8_t)(sizeof(struct oepl_mac_frame_bcast) + 1U + trd_len));

            uint32_t t0 = hal->millis();
            while ((hal->millis() - t0) < TAG_RET_ACK_WAIT_MS) {
                if (hal->watchdog_clear) hal->watchdog_clear();
                uint8_t rlen = hal->rf_rx(rx, sizeof(rx), NULL, NULL);
                if (rlen == 0) continue;
                uint8_t pkt_type = 0;
                const uint8_t *src = NULL;
                const uint8_t *pld = NULL;
                size_t pld_len = 0;
                if (is_unicast_for_me(rx, rlen, ctx->self_mac, &pkt_type, &src, &pld, &pld_len) &&
                    pkt_type == PKT_TAG_RETURN_DATA_ACK) {
                    acked = true;
                    break;
                }
            }
            tx_stats_record(ctx, acked);
            if (acked) break;
        }
        if (!acked) {
            return false;
        }
    }
    return true;
}

static bool download_one_block(oepl_tag_ctx_t *ctx, const oepl_tag_hal_t *hal,
                               const struct oepl_avail_data_info *info, uint8_t block_id,
                               uint16_t expected_payload_len, uint8_t *block_buf_4158) {
    uint32_t total_block_bytes = (uint32_t)sizeof(struct oepl_block_data) + expected_payload_len;
    uint8_t num_parts = (uint8_t)((total_block_bytes + OEPL_BLOCK_PART_DATA_SIZE - 1U) / OEPL_BLOCK_PART_DATA_SIZE);
    if (num_parts == 0U) num_parts = 1U;
    if (num_parts > OEPL_BLOCK_MAX_PARTS) return false;

    uint8_t req_bitmap[OEPL_BLOCK_REQ_PARTS_BYTES];
    memset(req_bitmap, 0, sizeof(req_bitmap));
    for (uint8_t p = 0; p < num_parts; p++) {
        req_bitmap[p / 8U] |= (uint8_t)(1U << (p % 8U));
    }

    memset(block_buf_4158, 0, OEPL_BLOCK_MAX_PARTS * OEPL_BLOCK_PART_DATA_SIZE);

    uint8_t mpdu[sizeof(struct oepl_mac_frame_normal) + 1 + sizeof(struct oepl_block_request)];
    uint8_t rx[OEPL_RADIO_MAX_PKT_LEN];

    for (int attempt = 0; attempt < 5; attempt++) {
        build_normal_hdr((struct oepl_mac_frame_normal *)mpdu, ctx->seq++, ctx->ap_mac, ctx->self_mac);
        mpdu[sizeof(struct oepl_mac_frame_normal)] = PKT_BLOCK_REQUEST;
        struct oepl_block_request *req =
            (struct oepl_block_request *)(mpdu + sizeof(struct oepl_mac_frame_normal) + 1);
        req->ver = info->dataVer;
        req->blockId = block_id;
        req->type = info->dataType;
        memcpy(req->requestedParts, req_bitmap, sizeof(req_bitmap));
        oepl_add_crc(req, sizeof(*req));

        cca_wait_clear(ctx, hal, OEPL_CCA_SYNC_MAX_BACKOFFS,
                       OEPL_CCA_SYNC_MIN_MS, OEPL_CCA_SYNC_MAX_MS);
        while (hal->rf_rx(rx, sizeof(rx), NULL, NULL) > 0) {}
        send_and_wait_tx(hal, mpdu, (uint8_t)sizeof(mpdu));

        // Wait for PKT_BLOCK_REQUEST_ACK
        bool got_ack = false;
        uint16_t wait_ms = 20U;
        uint32_t t0 = hal->millis();
        while ((hal->millis() - t0) < BLOCK_ACK_WAIT_MS) {
            if (hal->watchdog_clear) hal->watchdog_clear();
            uint8_t len = hal->rf_rx(rx, sizeof(rx), NULL, NULL);
            if (len == 0) continue;
            uint8_t pkt_type = 0;
            const uint8_t *src = NULL;
            const uint8_t *pld = NULL;
            size_t pld_len = 0;
            if (!is_unicast_for_me(rx, len, ctx->self_mac, &pkt_type, &src, &pld, &pld_len)) {
                continue;
            }
            if (pkt_type == PKT_CANCEL_XFER) {
                tx_stats_record(ctx, true);
                return false;
            }
            if (pkt_type == PKT_BLOCK_REQUEST_ACK && pld_len >= sizeof(struct oepl_block_request_ack)) {
                struct oepl_block_request_ack ack;
                memcpy(&ack, pld, sizeof(ack));
                if (oepl_check_crc(&ack, sizeof(ack))) {
                    wait_ms = ack.pleaseWaitMs;
                    got_ack = true;
                    break;
                }
            }
        }
        tx_stats_record(ctx, got_ack);
        if (!got_ack) {
            continue;
        }

        if (wait_ms > 40U) {
            sleep_wait_ms(hal, (uint32_t)(wait_ms - 25U));
        }

        // Receive PKT_BLOCK_PART burst
        bool got_any_part = false;
        uint32_t burst_start = hal->millis();
        uint32_t last_part_ms = burst_start;

        while (1) {
            if (hal->watchdog_clear) hal->watchdog_clear();
            uint32_t now = hal->millis();
            if ((now - burst_start) >= BLOCK_BURST_CAP_MS) break;
            if (!got_any_part && (now - burst_start) >= BLOCK_PART_FIRST_MS) break;
            if (got_any_part && (now - last_part_ms) >= BLOCK_PART_GAP_MS) break;

            uint8_t len = hal->rf_rx(rx, sizeof(rx), NULL, NULL);
            if (len == 0) continue;

            uint8_t pkt_type = 0;
            const uint8_t *src = NULL;
            const uint8_t *pld = NULL;
            size_t pld_len = 0;
            if (!is_unicast_for_me(rx, len, ctx->self_mac, &pkt_type, &src, &pld, &pld_len)) {
                continue;
            }
            if (pkt_type == PKT_CANCEL_XFER) {
                return false;
            }
            if (pkt_type == PKT_BLOCK_PART &&
                pld_len >= sizeof(struct oepl_block_part) + OEPL_BLOCK_PART_DATA_SIZE) {
                const struct oepl_block_part *bp = (const struct oepl_block_part *)pld;
                if (bp->blockId != block_id || bp->blockPart >= num_parts) {
                    continue;
                }
                if (!oepl_check_crc(bp, sizeof(struct oepl_block_part) + OEPL_BLOCK_PART_DATA_SIZE)) {
                    continue;
                }
                memcpy(block_buf_4158 + ((size_t)bp->blockPart * OEPL_BLOCK_PART_DATA_SIZE),
                       bp->data, OEPL_BLOCK_PART_DATA_SIZE);
                req_bitmap[bp->blockPart / 8U] &= (uint8_t)(~(1U << (bp->blockPart % 8U)));
                got_any_part = true;
                last_part_ms = hal->millis();

                bool all_done = true;
                for (int b = 0; b < OEPL_BLOCK_REQ_PARTS_BYTES; b++) {
                    if (req_bitmap[b] != 0U) {
                        all_done = false;
                        break;
                    }
                }
                if (all_done) {
                    // Verify block_data header & checksum
                    const struct oepl_block_data *bd = (const struct oepl_block_data *)block_buf_4158;
                    if (bd->size != expected_payload_len) {
                        return false;
                    }
                    uint16_t sum = 0;
                    for (uint16_t i = 0; i < bd->size; i++) {
                        sum = (uint16_t)(sum + bd->data[i]);
                    }
                    return (sum == bd->checksum);
                }
            }
        }
    }
    return false;
}

static bool download_to_storage(oepl_tag_ctx_t *ctx, const oepl_tag_hal_t *hal,
                                const struct oepl_avail_data_info *info,
                                oepl_stage_target_t target, uint8_t *block_buf_4158) {
    uint32_t remaining = info->dataSize;
    uint32_t num_blocks = (remaining + OEPL_BLOCK_DATA_SIZE - 1UL) / OEPL_BLOCK_DATA_SIZE;
    if (num_blocks == 0UL || num_blocks > 255UL) return false;

    hal_rf_sleep(hal);
    bool stage_ok = false;
    if (target == OEPL_STAGE_IMAGE) {
        stage_ok = hal->image_stage_begin &&
                   hal->image_stage_begin(info->dataVer, info->dataSize, info->dataType, info->dataTypeArgument);
    } else {
        stage_ok = hal->ota_begin && hal->ota_begin(info->dataSize);
    }
    if (!stage_ok) {
        return false;
    }
    hal_rf_wake(hal);

    for (uint32_t b = 0; b < num_blocks; b++) {
        uint16_t blk_len = (remaining > OEPL_BLOCK_DATA_SIZE)
                               ? (uint16_t)OEPL_BLOCK_DATA_SIZE
                               : (uint16_t)remaining;
        if (!download_one_block(ctx, hal, info, (uint8_t)b, blk_len, block_buf_4158)) {
            hal_rf_sleep(hal);
            if (target == OEPL_STAGE_OTA && hal->ota_abort) hal->ota_abort();
            return false;
        }
        hal_rf_sleep(hal);
        const struct oepl_block_data *bd = (const struct oepl_block_data *)block_buf_4158;
        bool wr_ok = (target == OEPL_STAGE_IMAGE)
                         ? hal->image_stage_write_block((uint8_t)b, bd->data, blk_len)
                         : hal->ota_write_block((uint8_t)b, bd->data, blk_len);
        if (!wr_ok) {
            if (target == OEPL_STAGE_OTA && hal->ota_abort) hal->ota_abort();
            return false;
        }
        hal_rf_wake(hal);
        remaining -= blk_len;
    }
    return true;
}

oepl_cycle_result_t oepl_tag_run_cycle(oepl_tag_ctx_t *ctx, const oepl_tag_hal_t *hal,
                                       uint8_t wakeup_reason, uint8_t *block_buf_4158) {
    oepl_cycle_result_t res;
    memset(&res, 0, sizeof(res));
    res.next_checkin_sec = OEPL_DEFAULT_CHECKIN_SEC;

    if (ctx->ap_linked && wakeup_reason == WAKEUP_REASON_TIMED && ctx->pending_offline_sec > 0UL) {
        if (ctx->offline_sec <= (0xFFFFFFFFUL - ctx->pending_offline_sec)) {
            ctx->offline_sec += ctx->pending_offline_sec;
        } else {
            ctx->offline_sec = 0xFFFFFFFFUL;
        }
        ctx->pending_offline_sec = 0UL;
    }

    bool in_scan_mode = (!ctx->ap_linked || ctx->force_scan);
    if (ctx->ap_linked && !ctx->force_scan && ctx->offline_sec > OEPL_OFFLINE_SCAN_THRESHOLD_S) {
        ctx->ap_linked = false;
        ctx->scan_misses = 0UL;
        in_scan_mode = true;
    }

    if (!ctx->ap_linked || ctx->force_scan) {
        ctx->force_scan = false;
        if (!scan_channels(ctx, hal)) {
            ctx->missed_checkins++;
            ctx->scan_misses++;
            ctx->pending_offline_sec = 0UL;
            res.next_checkin_sec = oepl_compute_backoff_sec(ctx->scan_misses);
            return res;
        }
        if (wakeup_reason == WAKEUP_REASON_TIMED) {
            wakeup_reason = WAKEUP_REASON_NETWORK_SCAN;
        }
    }

    struct oepl_avail_data_info info;
    memset(&info, 0, sizeof(info));
    if (!send_avail_data_req(ctx, hal, wakeup_reason, &info)) {
        ctx->missed_checkins++;
        if (in_scan_mode) {
            // Scan found a PONG but check-in still failed: stay in AP scanning mode with backoff
            ctx->ap_linked = false;
            ctx->scan_misses++;
            ctx->pending_offline_sec = 0UL;
            res.next_checkin_sec = oepl_compute_backoff_sec(ctx->scan_misses);
        } else {
            uint32_t retry_s = oepl_compute_retry_sec(ctx->last_checkin_sec);
            ctx->pending_offline_sec = retry_s;
            res.next_checkin_sec = retry_s;
        }
        return res;
    }

    ctx->missed_checkins = 0UL;
    ctx->scan_misses = 0UL;
    ctx->offline_sec = 0UL;
    ctx->pending_offline_sec = 0UL;
    res.checked_in = true;

    if (info.dataType == DATATYPE_NOUPDATE) {
        if (hal->on_flush_return_data) {
            hal->on_flush_return_data(ctx, hal);
        }
        res.next_checkin_sec = resolve_next_checkin_sec(ctx, info.nextCheckIn);
        return res;
    }

    if (info.dataType == DATATYPE_IMG_RAW_1BPP ||
        info.dataType == DATATYPE_IMG_RAW_2BPP ||
        info.dataType == DATATYPE_IMG_G5 ||
        info.dataType == DATATYPE_IMG_SELECTIVE_G5) {
        if (info.dataType != DATATYPE_IMG_SELECTIVE_G5 && info.dataVer != 0ULL && hal->image_cache_hit) {
            hal_rf_sleep(hal);
            bool hit = hal->image_cache_hit(info.dataVer, info.dataSize, info.dataType, info.dataTypeArgument);
            hal_rf_wake(hal);
            if (hit) {
                send_xfer_complete(ctx, hal);
                if (hal->on_flush_return_data) hal->on_flush_return_data(ctx, hal);
                hal_rf_sleep(hal);
                ctx->current_ver = info.dataVer;
                res.image_updated = true;
                res.next_checkin_sec = resolve_next_checkin_sec(ctx, info.nextCheckIn);
                return res;
            }
        }
        if (download_to_storage(ctx, hal, &info, OEPL_STAGE_IMAGE, block_buf_4158)) {
            send_xfer_complete(ctx, hal);
            if (hal->on_flush_return_data) hal->on_flush_return_data(ctx, hal);
            hal_rf_sleep(hal);
            ctx->current_ver = info.dataVer;
            if (hal->image_stage_commit) {
                hal->image_stage_commit();
            }
            res.image_updated = true;
        } else {
            if (hal->on_flush_return_data) {
                hal_rf_wake(hal);
                hal->on_flush_return_data(ctx, hal);
            }
        }
        hal_rf_sleep(hal);
        res.next_checkin_sec = resolve_next_checkin_sec(ctx, info.nextCheckIn);
        return res;
    }

    if (info.dataType == DATATYPE_FW_UPDATE) {
        if (download_to_storage(ctx, hal, &info, OEPL_STAGE_OTA, block_buf_4158)) {
            hal_rf_sleep(hal);
            bool valid = hal->ota_verify ? hal->ota_verify(info.dataSize) : false;
            hal_rf_wake(hal);
            send_xfer_complete(ctx, hal);
            hal_rf_sleep(hal);
            if (valid && hal->ota_activate_and_reboot) {
                hal->ota_activate_and_reboot();
            } else if (!valid && hal->ota_abort) {
                hal->ota_abort();
            }
        }
        res.next_checkin_sec = resolve_next_checkin_sec(ctx, info.nextCheckIn);
        return res;
    }

    if (info.dataType == DATATYPE_DEBUG_DATA) {
        bool ok = true;
        if (info.dataSize == 0UL) {
            send_xfer_complete(ctx, hal);
            hal_rf_sleep(hal);
            if (hal->on_debug_cmd) {
                hal->on_debug_cmd(info.dataTypeArgument, info.dataVer, NULL, 0U);
            }
            hal_rf_wake(hal);
        } else if (info.dataSize <= OEPL_BLOCK_DATA_SIZE) {
            ok = download_one_block(ctx, hal, &info, 0U, (uint16_t)info.dataSize, block_buf_4158);
            if (ok) {
                const struct oepl_block_data *bd = (const struct oepl_block_data *)block_buf_4158;
                uint16_t pld_len = bd->size;
                send_xfer_complete(ctx, hal);
                hal_rf_sleep(hal);
                if (hal->on_debug_cmd) {
                    hal->on_debug_cmd(info.dataTypeArgument, info.dataVer, bd->data, pld_len);
                }
                hal_rf_wake(hal);
            }
        } else if (info.dataSize <= OEPL_DEBUG_MAX_PAYLOAD_SIZE &&
                   hal->on_debug_stream_begin && hal->on_debug_stream_block) {
            uint32_t remaining = info.dataSize;
            uint32_t num_blocks = (remaining + OEPL_BLOCK_DATA_SIZE - 1UL) / OEPL_BLOCK_DATA_SIZE;
            hal_rf_sleep(hal);
            ok = hal->on_debug_stream_begin(info.dataTypeArgument, info.dataVer, info.dataSize);
            hal_rf_wake(hal);
            for (uint32_t b = 0; ok && b < num_blocks; b++) {
                uint16_t blk_len = (remaining > OEPL_BLOCK_DATA_SIZE)
                                       ? (uint16_t)OEPL_BLOCK_DATA_SIZE
                                       : (uint16_t)remaining;
                ok = download_one_block(ctx, hal, &info, (uint8_t)b, blk_len, block_buf_4158);
                if (!ok) break;
                const struct oepl_block_data *bd = (const struct oepl_block_data *)block_buf_4158;
                hal_rf_sleep(hal);
                ok = hal->on_debug_stream_block(info.dataTypeArgument, info.dataVer, (uint8_t)b, bd->data, blk_len);
                hal_rf_wake(hal);
                remaining -= blk_len;
            }
            if (ok) {
                send_xfer_complete(ctx, hal);
                hal_rf_sleep(hal);
                if (hal->on_debug_stream_commit) {
                    hal->on_debug_stream_commit(info.dataTypeArgument, info.dataVer, info.dataSize);
                }
                hal_rf_wake(hal);
            }
        } else {
            send_xfer_complete(ctx, hal);
            hal_rf_sleep(hal);
            if (hal->on_debug_cmd) {
                hal->on_debug_cmd(info.dataTypeArgument, info.dataVer, NULL, 0U);
            }
            hal_rf_wake(hal);
        }

        if (hal->on_flush_return_data) {
            hal->on_flush_return_data(ctx, hal);
        }
        hal_rf_sleep(hal);
        res.debug_handled = ok;

        // Honor explicit fast nextCheckIn (1..4 s) for DATATYPE_DEBUG_DATA without clamping to 5 s
        if ((info.nextCheckIn & 0x8000U) != 0U) {
            uint32_t raw_sec = (uint32_t)(info.nextCheckIn & 0x7FFFU);
            if (raw_sec >= 1UL && raw_sec < OEPL_RETRY_MIN_INTERVAL_SEC) {
                ctx->last_checkin_sec = raw_sec;
                res.next_checkin_sec = raw_sec;
                return res;
            }
        }
        res.next_checkin_sec = resolve_next_checkin_sec(ctx, info.nextCheckIn);
        return res;
    }

    if (info.dataType == DATATYPE_COMMAND_DATA) {
        uint8_t cmd_buf[64];
        size_t cmd_len = 0;
        if (info.dataSize > 0UL && info.dataSize <= OEPL_BLOCK_DATA_SIZE) {
            if (download_one_block(ctx, hal, &info, 0U, (uint16_t)info.dataSize, block_buf_4158)) {
                const struct oepl_block_data *bd = (const struct oepl_block_data *)block_buf_4158;
                cmd_len = (bd->size > sizeof(cmd_buf)) ? sizeof(cmd_buf) : bd->size;
                memcpy(cmd_buf, bd->data, cmd_len);
            }
        }
        send_xfer_complete(ctx, hal);
        if (hal->on_flush_return_data) hal->on_flush_return_data(ctx, hal);
        hal_rf_sleep(hal);

        switch (info.dataTypeArgument) {
            case CMD_DO_REBOOT:
                if (hal->on_cmd_reboot) hal->on_cmd_reboot();
                break;
            case CMD_DO_SCAN:
                ctx->force_scan = true;
                ctx->ap_linked = false;
                ctx->offline_sec = 0UL;
                ctx->pending_offline_sec = 0UL;
                ctx->scan_misses = 0UL;
                res.next_checkin_sec = 2UL;
                return res;
            case CMD_DO_RESET_SETTINGS:
                ctx->current_ver = 0ULL;
                ctx->ap_linked = false;
                ctx->force_scan = true;
                ctx->last_checkin_sec = OEPL_DEFAULT_CHECKIN_SEC;
                ctx->offline_sec = 0UL;
                ctx->pending_offline_sec = 0UL;
                ctx->scan_misses = 0UL;
                ctx->baseline_tx_dbm = 3;
                tx_stats_reset(ctx);
                if (hal->on_cmd_reset_settings) hal->on_cmd_reset_settings();
                break;
            case CMD_DO_DEEPSLEEP:
                ctx->deepsleep_requested = true;
                res.deepsleep_requested = true;
                if (hal->on_cmd_deepsleep) hal->on_cmd_deepsleep();
                return res;
            case CMD_DO_LEDFLASH:
                if (hal->on_cmd_led_flash) hal->on_cmd_led_flash(cmd_buf, cmd_len);
                break;
            case CMD_DO_SET_TX_POWER:
                if (cmd_len >= 1U) {
                    int8_t dbm = clamp_tx_dbm((int8_t)cmd_buf[0]);
                    oepl_tag_set_tx_power(ctx, dbm);
                    if (hal->on_cmd_set_tx_power) hal->on_cmd_set_tx_power(dbm);
                }
                break;
            default:
                break;
        }
        res.next_checkin_sec = resolve_next_checkin_sec(ctx, info.nextCheckIn);
        return res;
    }

    res.next_checkin_sec = resolve_next_checkin_sec(ctx, info.nextCheckIn);
    return res;
}
