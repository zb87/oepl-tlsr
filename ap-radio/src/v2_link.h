#pragma once

/**
 * @file v2_link.h
 * @brief Radio side of OEPL Radio Protocol v2 (COBS framing, dup detection, event queue).
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "oepl_radio_v2.h"

#ifdef __cplusplus
extern "C" {
#endif

struct v2_reply {
    uint8_t type;
    uint8_t len;
    uint8_t data[48];
};

// Platform / application callbacks provided by caller
void v2_app_handle_request(uint8_t type, const uint8_t *payload, size_t len, struct v2_reply *reply);
void v2_hal_uart_write(const uint8_t *data, size_t len);
uint32_t v2_hal_millis(void);

void v2_start(void);
void v2_stop(void);
bool v2_active(void);

void v2_rx_bytes(const uint8_t *data, size_t len);
void v2_poll(void);
uint32_t v2_ms_since_last_frame(void);
void v2_queue_event(uint8_t type, const void *payload, size_t len, bool urgent);

extern uint16_t g_v2_crc_errors;
extern uint16_t g_v2_overflows;
extern uint16_t g_v2_retransmits;
uint8_t v2_events_queued(void);

#ifdef __cplusplus
}
#endif
