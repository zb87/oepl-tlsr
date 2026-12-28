#include "debug_proto.h"

#include <stdarg.h>
#include <string.h>

#ifdef HOST_TEST
#include <stdio.h>
#define DP_VSNPRINTF vsnprintf
#else
#include "board_config.h"
#include "libc_mini.h"
#define DP_VSNPRINTF mini_vsnprintf
#endif

static const oepl_tag_ctx_t *s_dp_ctx = NULL;
static const oepl_tag_hal_t *s_dp_hal = NULL;

void debug_proto_set_context(const oepl_tag_ctx_t *ctx, const oepl_tag_hal_t *hal) {
    s_dp_ctx = ctx;
    s_dp_hal = hal;
}

static uint16_t dp_get_vbat(void) {
    return (s_dp_hal && s_dp_hal->get_battery_mv) ? s_dp_hal->get_battery_mv() : 0U;
}

static int dp_get_temp(void) {
    return (s_dp_hal && s_dp_hal->get_temperature_c) ? (int)s_dp_hal->get_temperature_c() : 0;
}

static uint8_t dp_get_hw(void) {
    return s_dp_ctx ? s_dp_ctx->hw_type : 0U;
}

static uint16_t dp_get_fw(void) {
    return s_dp_ctx ? s_dp_ctx->sw_version : 0U;
}

static unsigned long dp_get_cca_backoffs(void) {
    return s_dp_ctx ? (unsigned long)s_dp_ctx->cca_backoffs : 0UL;
}

static unsigned dp_get_cca_forced(void) {
    return s_dp_ctx ? (unsigned)s_dp_ctx->cca_forced_tx : 0U;
}

#if !DEBUG_PROTO

#ifdef HOST_TEST
#define DP_PROD_BSS
#else
#define DP_PROD_BSS _attribute_custom_bss_
#endif

// Zero retention RAM ring buffer in production builds; only a single non-retained reply slot.
DP_PROD_BSS static struct {
    bool pending;
    uint64_t ver;
    uint16_t len;
    char text[80];
} s_prod_reply;

void debug_proto_init(void) {
    memset(&s_prod_reply, 0, sizeof(s_prod_reply));
}

static void prod_format_reply(uint64_t ver, const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    int n = DP_VSNPRINTF(s_prod_reply.text, sizeof(s_prod_reply.text), fmt, ap);
    va_end(ap);
    if (n < 0) n = 0;
    if (n >= (int)sizeof(s_prod_reply.text)) n = (int)sizeof(s_prod_reply.text) - 1;
    s_prod_reply.ver = ver;
    s_prod_reply.len = (uint16_t)n;
    s_prod_reply.pending = true;
}

void debug_proto_handle_cmd(uint8_t opcode, uint64_t ver, const uint8_t *data, uint16_t len) {
    (void)data;
    (void)len;
    if (opcode == DEBUG_OP_PING) {
        prod_format_reply(ver, "pong proto=0 hw=0x%02X fw=0x%04X vbat=%u temp=%d cca=%lu/%u",
                          (unsigned)dp_get_hw(), (unsigned)dp_get_fw(),
                          (unsigned)dp_get_vbat(), dp_get_temp(),
                          dp_get_cca_backoffs(), dp_get_cca_forced());
    } else {
        prod_format_reply(ver, "ERR:DEBUG_PROTO=0 op=0x%02X", (unsigned)opcode);
    }
}

bool debug_proto_handle_stream_begin(uint8_t opcode, uint64_t ver, uint32_t total_size) {
    (void)total_size;
    prod_format_reply(ver, "ERR:DEBUG_PROTO=0 op=0x%02X", (unsigned)opcode);
    return false;
}

bool debug_proto_handle_stream_block(uint8_t opcode, uint64_t ver, uint8_t block_id,
                                     const uint8_t *data, uint16_t len) {
    (void)opcode; (void)ver; (void)block_id; (void)data; (void)len;
    return false;
}

void debug_proto_handle_stream_commit(uint8_t opcode, uint64_t ver, uint32_t total_size) {
    (void)opcode; (void)ver; (void)total_size;
}

void debug_proto_flush(void *tag_ctx, const void *tag_hal) {
    if (!s_prod_reply.pending || !tag_ctx || !tag_hal) return;
    oepl_tag_send_return_data((oepl_tag_ctx_t *)tag_ctx, (const oepl_tag_hal_t *)tag_hal,
                              s_prod_reply.ver, TAG_RET_DEBUG_RESP,
                              (const uint8_t *)s_prod_reply.text, s_prod_reply.len);
    s_prod_reply.pending = false;
}

void debug_proto_set_fast_poll(uint16_t interval_sec, uint16_t duration_sec) {
    (void)interval_sec;
    (void)duration_sec;
}

uint32_t debug_proto_apply_sleep_override(uint32_t planned_sec, uint32_t elapsed_sec) {
    (void)elapsed_sec;
    return planned_sec;
}

bool debug_proto_queue_bin(uint8_t data_type, uint64_t ver, const uint8_t *data, size_t len) {
    (void)data_type; (void)ver; (void)data; (void)len;
    return false;
}

bool debug_proto_queue_log(const char *fmt, ...) {
    (void)fmt;
    return false;
}

bool debug_proto_send_resp(uint64_t ver, const uint8_t *data, size_t len) {
    (void)ver; (void)data; (void)len;
    return false;
}

bool debug_proto_send_resp_fmt(uint64_t ver, const char *fmt, ...) {
    (void)ver; (void)fmt;
    return false;
}

#else // DEBUG_PROTO == 1

#ifdef HOST_TEST
#define DP_RAM
#else
#define DP_RAM RAM
#endif

typedef struct __attribute__((packed)) {
    uint16_t len;
    uint8_t  data_type;
    uint8_t  reserved;
    uint64_t ver;
} dp_msg_hdr_t;

#define DP_HDR_SIZE ((uint16_t)sizeof(dp_msg_hdr_t))
#define DP_MAX_MSG_PAYLOAD 256U

// Retention-SRAM FIFO queue surviving DEEPSLEEP_MODE_RET_SRAM_LOW16K
DP_RAM static uint8_t  s_q_buf[DEBUG_PROTO_QUEUE_SIZE];
DP_RAM static uint16_t s_q_head = 0U;
DP_RAM static uint16_t s_q_used = 0U;
DP_RAM static uint16_t s_q_msgs = 0U;
DP_RAM static uint16_t s_dropped_msgs = 0U;
DP_RAM static uint32_t s_msg_seq = 1UL;
DP_RAM static uint16_t s_fast_poll_interval_s = 0U;
DP_RAM static uint32_t s_fast_poll_rem_s = 0UL;

static void q_read_at(uint16_t off, uint8_t *dst, uint16_t len) {
    uint16_t pos = (uint16_t)((s_q_head + off) % DEBUG_PROTO_QUEUE_SIZE);
    for (uint16_t i = 0; i < len; i++) {
        dst[i] = s_q_buf[pos];
        pos++;
        if (pos >= DEBUG_PROTO_QUEUE_SIZE) pos = 0U;
    }
}

static void q_write_tail(const uint8_t *src, uint16_t len) {
    uint16_t pos = (uint16_t)((s_q_head + s_q_used) % DEBUG_PROTO_QUEUE_SIZE);
    for (uint16_t i = 0; i < len; i++) {
        s_q_buf[pos] = src[i];
        pos++;
        if (pos >= DEBUG_PROTO_QUEUE_SIZE) pos = 0U;
    }
    s_q_used = (uint16_t)(s_q_used + len);
}

static bool q_pop_head_msg(dp_msg_hdr_t *hdr_out, uint8_t *payload_out, uint16_t max_payload) {
    if (s_q_used < DP_HDR_SIZE || s_q_msgs == 0U) {
        s_q_head = 0U;
        s_q_used = 0U;
        s_q_msgs = 0U;
        return false;
    }
    uint8_t hbytes[DP_HDR_SIZE];
    q_read_at(0U, hbytes, DP_HDR_SIZE);
    memcpy(hdr_out, hbytes, DP_HDR_SIZE);
    uint16_t total = (uint16_t)(DP_HDR_SIZE + hdr_out->len);
    if (total > s_q_used) {
        // Guard against corrupt length
        s_q_head = 0U;
        s_q_used = 0U;
        s_q_msgs = 0U;
        return false;
    }
    if (payload_out && hdr_out->len > 0U) {
        uint16_t copy_len = (hdr_out->len > max_payload) ? max_payload : hdr_out->len;
        q_read_at(DP_HDR_SIZE, payload_out, copy_len);
    }
    s_q_head = (uint16_t)((s_q_head + total) % DEBUG_PROTO_QUEUE_SIZE);
    s_q_used = (uint16_t)(s_q_used - total);
    s_q_msgs--;
    return true;
}

static bool q_push_msg(uint8_t data_type, uint64_t ver, const uint8_t *data, size_t len) {
    if (len > DP_MAX_MSG_PAYLOAD) {
        len = DP_MAX_MSG_PAYLOAD;
    }
    if ((uint32_t)DP_HDR_SIZE + (uint32_t)len > DEBUG_PROTO_QUEUE_SIZE) {
        return false;
    }
    uint16_t need = (uint16_t)(DP_HDR_SIZE + len);
    while ((uint16_t)(DEBUG_PROTO_QUEUE_SIZE - s_q_used) < need) {
        dp_msg_hdr_t drop_hdr;
        if (!q_pop_head_msg(&drop_hdr, NULL, 0U)) {
            break;
        }
        s_dropped_msgs++;
    }
    if ((uint16_t)(DEBUG_PROTO_QUEUE_SIZE - s_q_used) < need) {
        return false;
    }
    dp_msg_hdr_t hdr;
    hdr.len = (uint16_t)len;
    hdr.data_type = data_type;
    hdr.reserved = 0U;
    hdr.ver = ver;
    uint8_t hbytes[DP_HDR_SIZE];
    memcpy(hbytes, &hdr, DP_HDR_SIZE);
    q_write_tail(hbytes, DP_HDR_SIZE);
    if (len > 0U && data) {
        q_write_tail(data, (uint16_t)len);
    }
    s_q_msgs++;
    return true;
}

void debug_proto_init(void) {
    s_q_head = 0U;
    s_q_used = 0U;
    s_q_msgs = 0U;
    s_dropped_msgs = 0U;
    s_msg_seq = 1UL;
    s_fast_poll_interval_s = 0U;
    s_fast_poll_rem_s = 0UL;
}

void debug_proto_set_fast_poll(uint16_t interval_sec, uint16_t duration_sec) {
    if (interval_sec == 0U || duration_sec == 0U) {
        s_fast_poll_interval_s = 0U;
        s_fast_poll_rem_s = 0UL;
        return;
    }
    if (interval_sec > 60U) interval_sec = 60U;
    if (duration_sec > 3600U) duration_sec = 3600U;
    s_fast_poll_interval_s = interval_sec;
    s_fast_poll_rem_s = (uint32_t)duration_sec;
}

uint32_t debug_proto_apply_sleep_override(uint32_t planned_sec, uint32_t elapsed_sec) {
    if (s_fast_poll_interval_s == 0U || s_fast_poll_rem_s == 0UL) {
        s_fast_poll_interval_s = 0U;
        s_fast_poll_rem_s = 0UL;
        return planned_sec;
    }
    if (elapsed_sec >= s_fast_poll_rem_s) {
        s_fast_poll_interval_s = 0U;
        s_fast_poll_rem_s = 0UL;
        return planned_sec;
    }
    s_fast_poll_rem_s -= elapsed_sec;
    if (s_fast_poll_rem_s == 0UL) {
        s_fast_poll_interval_s = 0U;
        return planned_sec;
    }
    uint32_t ov = (uint32_t)s_fast_poll_interval_s;
    return (ov < planned_sec) ? ov : planned_sec;
}

bool debug_proto_queue_bin(uint8_t data_type, uint64_t ver, const uint8_t *data, size_t len) {
    if (ver == 0ULL) {
        ver = ((uint64_t)0xD1000000ULL << 32) | (s_msg_seq++);
    }
    return q_push_msg(data_type, ver, data, len);
}

bool debug_proto_queue_log(const char *fmt, ...) {
    if (!fmt) return false;
    char buf[DP_MAX_MSG_PAYLOAD];
    va_list ap;
    va_start(ap, fmt);
    int n = DP_VSNPRINTF(buf, sizeof(buf), fmt, ap);
    va_end(ap);
    if (n <= 0) return false;
    if (n >= (int)sizeof(buf)) n = (int)sizeof(buf) - 1;
    uint64_t ver = ((uint64_t)0xD0000000ULL << 32) | (s_msg_seq++);
    return q_push_msg(TAG_RET_DEBUG_LOG, ver, (const uint8_t *)buf, (size_t)n);
}

bool debug_proto_send_resp(uint64_t ver, const uint8_t *data, size_t len) {
    return q_push_msg(TAG_RET_DEBUG_RESP, ver, data, len);
}

bool debug_proto_send_resp_fmt(uint64_t ver, const char *fmt, ...) {
    if (!fmt) return false;
    char buf[DP_MAX_MSG_PAYLOAD];
    va_list ap;
    va_start(ap, fmt);
    int n = DP_VSNPRINTF(buf, sizeof(buf), fmt, ap);
    va_end(ap);
    if (n < 0) n = 0;
    if (n >= (int)sizeof(buf)) n = (int)sizeof(buf) - 1;
    return q_push_msg(TAG_RET_DEBUG_RESP, ver, (const uint8_t *)buf, (size_t)n);
}

static int dp_snprintf(char *buf, size_t size, const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    int n = DP_VSNPRINTF(buf, size, fmt, ap);
    va_end(ap);
    return n;
}

void debug_proto_handle_cmd(uint8_t opcode, uint64_t ver, const uint8_t *data, uint16_t len) {
    switch (opcode) {
        case DEBUG_OP_PING: {
            char buf[160];
            int n = dp_snprintf(buf, sizeof(buf),
                                "pong proto=1 hw=0x%02X fw=0x%04X vbat=%u temp=%d q=%u cca=%lu/%u",
                                (unsigned)dp_get_hw(), (unsigned)dp_get_fw(),
                                (unsigned)dp_get_vbat(), dp_get_temp(),
                                (unsigned)s_q_msgs,
                                dp_get_cca_backoffs(), dp_get_cca_forced());
            if (n < 0) n = 0;
            if (len > 0U && data && n + 2 < (int)sizeof(buf)) {
                buf[n++] = ' ';
                size_t rem = sizeof(buf) - 1U - (size_t)n;
                size_t copy = (len > rem) ? rem : len;
                memcpy(buf + n, data, copy);
                n += (int)copy;
            }
            debug_proto_send_resp(ver, (const uint8_t *)buf, (size_t)n);
            break;
        }
        case DEBUG_OP_SET_POLL: {
            uint16_t interval_s = 0U;
            uint16_t duration_s = 0U;
            if (len >= 4U && data) {
                interval_s = (uint16_t)data[0] | ((uint16_t)data[1] << 8);
                duration_s = (uint16_t)data[2] | ((uint16_t)data[3] << 8);
            }
            debug_proto_set_fast_poll(interval_s, duration_s);
            debug_proto_send_resp_fmt(ver, "poll interval=%us duration=%lus",
                                      (unsigned)s_fast_poll_interval_s,
                                      (unsigned long)s_fast_poll_rem_s);
            break;
        }
        case DEBUG_OP_FLUSH_LOGS:
            debug_proto_send_resp_fmt(ver, "flushed q=%u drop=%u",
                                      (unsigned)s_q_msgs, (unsigned)s_dropped_msgs);
            break;
        default:
            if (opcode <= DEBUG_OP_CUSTOM_MAX) {
                debug_handler_on_cmd(opcode, ver, data, len);
            } else {
                debug_proto_send_resp_fmt(ver, "ERR:unknown_op=0x%02X", (unsigned)opcode);
            }
            break;
    }
}

bool debug_proto_handle_stream_begin(uint8_t opcode, uint64_t ver, uint32_t total_size) {
    if (opcode <= DEBUG_OP_CUSTOM_MAX) {
        return debug_handler_on_stream_begin(opcode, ver, total_size);
    }
    debug_proto_send_resp_fmt(ver, "ERR:stream_op=0x%02X", (unsigned)opcode);
    return false;
}

bool debug_proto_handle_stream_block(uint8_t opcode, uint64_t ver, uint8_t block_id,
                                     const uint8_t *data, uint16_t len) {
    if (opcode <= DEBUG_OP_CUSTOM_MAX) {
        return debug_handler_on_stream_block(opcode, ver, block_id, data, len);
    }
    return false;
}

void debug_proto_handle_stream_commit(uint8_t opcode, uint64_t ver, uint32_t total_size) {
    if (opcode <= DEBUG_OP_CUSTOM_MAX) {
        debug_handler_on_stream_commit(opcode, ver, total_size);
    }
}

void debug_proto_flush(void *tag_ctx, const void *tag_hal) {
    if (!tag_ctx || !tag_hal || s_q_msgs == 0U) return;
    oepl_tag_ctx_t *ctx = (oepl_tag_ctx_t *)tag_ctx;
    const oepl_tag_hal_t *hal = (const oepl_tag_hal_t *)tag_hal;

    uint8_t payload[DP_MAX_MSG_PAYLOAD];
    uint16_t max_send = 16U;
    while (s_q_msgs > 0U && max_send-- > 0U) {
        // Peek head first so we don't drop it on transient RF NAK/timeout
        if (s_q_used < DP_HDR_SIZE) {
            s_q_head = 0U;
            s_q_used = 0U;
            s_q_msgs = 0U;
            break;
        }
        uint8_t hbytes[DP_HDR_SIZE];
        dp_msg_hdr_t hdr;
        q_read_at(0U, hbytes, DP_HDR_SIZE);
        memcpy(&hdr, hbytes, DP_HDR_SIZE);
        uint16_t total = (uint16_t)(DP_HDR_SIZE + hdr.len);
        if (total > s_q_used || hdr.len > DP_MAX_MSG_PAYLOAD) {
            s_q_head = 0U;
            s_q_used = 0U;
            s_q_msgs = 0U;
            break;
        }
        if (hdr.len > 0U) {
            q_read_at(DP_HDR_SIZE, payload, hdr.len);
        }
        if (!oepl_tag_send_return_data(ctx, hal, hdr.ver, hdr.data_type, payload, hdr.len)) {
            break;
        }
        s_q_head = (uint16_t)((s_q_head + total) % DEBUG_PROTO_QUEUE_SIZE);
        s_q_used = (uint16_t)(s_q_used - total);
        s_q_msgs--;
    }
}

#endif // DEBUG_PROTO
