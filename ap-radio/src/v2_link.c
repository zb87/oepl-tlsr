#include "v2_link.h"

#include <string.h>

#define V2_EVENT_MAX 120
#define V2_EVQ_LEN   16

struct v2_event {
    uint8_t type;
    uint8_t len;
    uint8_t data[V2_EVENT_MAX];
};

static bool s_active = false;

static uint8_t s_rx_cobs[V2_MAX_FRAME_COBS];
static size_t s_rx_len = 0;
static bool s_rx_discard = false;
static uint32_t s_last_frame_ms = 0;

static int s_last_rx_seq = -1;
static uint8_t s_last_reply_wire[80];
static size_t s_last_reply_len = 0;

static struct v2_event s_queue[V2_EVQ_LEN];
static uint8_t s_queued = 0;
static bool s_ev_outstanding = false;
static bool s_link_down = false;
static uint8_t s_tx_seq = 0;
static uint8_t s_ev_retries = 0;
static uint32_t s_ev_sent_ms = 0;

uint16_t g_v2_crc_errors = 0;
uint16_t g_v2_overflows = 0;
uint16_t g_v2_retransmits = 0;

uint8_t v2_events_queued(void) {
    return s_queued;
}

static void send_frame(uint8_t type, uint8_t seq, uint8_t flags, const void *payload, size_t len,
                       uint8_t *keep, size_t *keep_len) {
    uint8_t wire[V2_MAX_FRAME_COBS + 1];
    const size_t n = v2BuildFrame(type, seq, flags, payload, len, wire);
    if (n == 0) {
        return;
    }
    v2_hal_uart_write(wire, n);
    if (keep && n <= sizeof(s_last_reply_wire)) {
        memcpy(keep, wire, n);
        *keep_len = n;
    } else if (keep) {
        *keep_len = 0;
    }
}

void v2_start(void) {
    s_active = true;
    s_rx_len = 0;
    s_rx_discard = false;
    s_last_rx_seq = -1;
    s_last_reply_len = 0;
    s_queued = 0;
    s_ev_outstanding = false;
    s_link_down = false;
    s_ev_retries = 0;
    s_tx_seq = 0;
    s_last_frame_ms = v2_hal_millis();
}

void v2_stop(void) {
    s_active = false;
    s_queued = 0;
    s_ev_outstanding = false;
}

bool v2_active(void) {
    return s_active;
}

uint32_t v2_ms_since_last_frame(void) {
    return v2_hal_millis() - s_last_frame_ms;
}

static void send_head(bool retransmit) {
    send_frame(s_queue[0].type, s_tx_seq, retransmit ? V2_FLAG_RETRANSMIT : 0,
               s_queue[0].data, s_queue[0].len, NULL, NULL);
    s_ev_outstanding = true;
    s_ev_sent_ms = v2_hal_millis();
}

static void pop_head(void) {
    if (s_queued == 0) {
        return;
    }
    s_queued--;
    if (s_queued > 0) {
        memmove(&s_queue[0], &s_queue[1], s_queued * sizeof(struct v2_event));
    }
    s_ev_outstanding = false;
    s_ev_retries = 0;
    s_tx_seq++;
}

static void handle_frame(const uint8_t *raw, size_t raw_len) {
    const struct v2Header *h = (const struct v2Header *)raw;
    const uint8_t *payload = raw + sizeof(struct v2Header);
    const size_t len = raw_len - sizeof(struct v2Header) - 2;

    s_last_frame_ms = v2_hal_millis();
    if (s_link_down) {
        s_link_down = false;
        s_ev_retries = 0;
        s_ev_outstanding = false;
    }

    if (h->flags & V2_FLAG_RESPONSE) {
        if (s_ev_outstanding && h->seq == s_tx_seq && (h->type == V2_ACK || h->type == V2_NAK)) {
            pop_head();
        }
        return;
    }

    if (h->type != V2_HELLO && (int)h->seq == s_last_rx_seq) {
        if (s_last_reply_len > 0) {
            v2_hal_uart_write(s_last_reply_wire, s_last_reply_len);
        }
        return;
    }

    struct v2_reply reply = {.type = V2_ACK, .len = 0};
    v2_app_handle_request(h->type, payload, len, &reply);
    s_last_rx_seq = (int)h->seq;
    send_frame(reply.type, h->seq, V2_FLAG_RESPONSE, reply.data, reply.len,
               s_last_reply_wire, &s_last_reply_len);
}

void v2_rx_bytes(const uint8_t *data, size_t len) {
    for (size_t i = 0; i < len; i++) {
        const uint8_t c = data[i];
        if (c != 0x00) {
            if (s_rx_len < sizeof(s_rx_cobs)) {
                s_rx_cobs[s_rx_len++] = c;
            } else if (!s_rx_discard) {
                s_rx_discard = true;
                g_v2_overflows++;
            }
            continue;
        }
        if (!s_rx_discard && s_rx_len > 0) {
            uint8_t raw[V2_MAX_FRAME_RAW];
            const int n = v2CobsDecode(s_rx_cobs, s_rx_len, raw, sizeof(raw));
            if (n >= 5 && v2CheckFrame(raw, n)) {
                handle_frame(raw, (size_t)n);
            } else {
                g_v2_crc_errors++;
            }
        }
        s_rx_len = 0;
        s_rx_discard = false;
    }
}

void v2_queue_event(uint8_t type, const void *payload, size_t len, bool urgent) {
    if (!s_active || len > V2_EVENT_MAX) {
        return;
    }
    if (s_queued == V2_EVQ_LEN) {
        uint8_t victim = 0xFF;
        for (uint8_t i = s_ev_outstanding ? 1 : 0; i < s_queued; i++) {
            if (s_queue[i].type == V2_CHECKIN || s_queue[i].type == V2_BLOCK_SERVED) {
                victim = i;
                break;
            }
        }
        if (victim == 0xFF) {
            return;
        }
        s_queued--;
        if (victim < s_queued) {
            memmove(&s_queue[victim], &s_queue[victim + 1], (s_queued - victim) * sizeof(struct v2_event));
        }
    }
    uint8_t pos = s_queued;
    if (urgent) {
        pos = s_ev_outstanding ? 1 : 0;
        if (pos > s_queued) {
            pos = s_queued;
        }
        if (s_queued > pos) {
            memmove(&s_queue[pos + 1], &s_queue[pos], (s_queued - pos) * sizeof(struct v2_event));
        }
    }
    s_queue[pos].type = type;
    s_queue[pos].len = (uint8_t)len;
    memcpy(s_queue[pos].data, payload, len);
    s_queued++;
}

void v2_poll(void) {
    if (!s_active || s_queued == 0 || s_link_down) {
        return;
    }
    if (!s_ev_outstanding) {
        send_head(false);
        return;
    }
    if ((v2_hal_millis() - s_ev_sent_ms) < V2_ACK_TIMEOUT_MS) {
        return;
    }
    if (s_ev_retries < V2_RETRIES) {
        s_ev_retries++;
        g_v2_retransmits++;
        send_head(true);
    } else {
        s_link_down = true;
    }
}
