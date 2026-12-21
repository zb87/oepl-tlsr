#pragma once

/**
 * @file oepl_mac.h
 * @brief Native 802.15.4 OEPL MAC/protocol engine and ASCII->v2 negotiation.
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "oepl_proto.h"
#include "oepl_radio_v2.h"

#ifdef __cplusplus
extern "C" {
#endif

// Platform HAL hooks (implemented in main.c for TLSR8258, or mocked in host tests)
bool oepl_hal_rf_tx_busy(void);
bool oepl_hal_rf_tx(const uint8_t *mpdu, uint8_t len);
void oepl_hal_rf_set_channel(uint8_t channel);
void oepl_hal_rf_set_tx_power(int8_t dbm);
void oepl_hal_uart_set_baud(uint32_t baud);
void oepl_hal_uart_flush_rx(void);
void oepl_hal_uart_write(const uint8_t *data, size_t len);
uint32_t oepl_hal_millis(void);
uint32_t oepl_hal_micros(void);
void oepl_hal_delay_ms(uint32_t ms);
uint8_t oepl_hal_reset_reason(void);
void oepl_hal_flash_read(uint32_t addr, uint8_t *buf, size_t len);
void oepl_hal_flash_write(uint32_t addr, const uint8_t *buf, size_t len);
void oepl_hal_flash_erase_sector(uint32_t addr);
void oepl_hal_wd_clear(void);
void oepl_hal_rf_set_paused(bool paused);
void oepl_hal_reboot(void);

void oepl_mac_init(const uint8_t self_mac[8], uint8_t default_channel, int8_t default_power_dbm);

// Feed incoming UART bytes (handles ASCII RDY?/NFO?/FRM1 before v2, or v2 frames once active)
void oepl_mac_on_uart_bytes(const uint8_t *data, size_t len);

// Feed an incoming 802.15.4 MPDU (excluding 2-byte FCS)
void oepl_mac_on_rf_rx(const uint8_t *mpdu, uint8_t len, int8_t rssi, uint8_t lqi);

// Cooperative tick: advances burst TX, v2 event retries, 60 s housekeeping, and 5 s link-loss fallback
void oepl_mac_poll(void);

// Introspection helpers for tests / status
uint8_t oepl_mac_get_channel(void);
bool oepl_mac_is_scanning(void);
int8_t oepl_mac_get_tx_power(void);
uint16_t oepl_mac_pending_count(void);

#ifdef __cplusplus
}
#endif
