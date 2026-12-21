#pragma once

/**
 * @file radio_802154.h
 * @brief Telink TLSR8258 IEEE 802.15.4 250 kbps O-QPSK radio hardware driver.
 */

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

void radio_hw_init(uint8_t channel, int8_t tx_power_dbm);
void radio_hw_set_channel(uint8_t channel);
void radio_hw_set_tx_power(int8_t tx_power_dbm);
void radio_hw_set_paused(bool paused);
void radio_hw_get_mac(uint8_t mac_out[8]);

bool radio_hw_tx_busy(void);
bool radio_hw_tx_start(const uint8_t *mpdu, uint8_t mpdu_len);

// Returns >0 MPDU length (excluding 2-byte FCS) if a valid CRC-OK packet was dequeued.
uint8_t radio_hw_rx_dequeue(uint8_t *mpdu_out, uint8_t max_len, int8_t *rssi_out, uint8_t *lqi_out);

// Called from irq_handler()
void radio_hw_tx_irq(void);
void radio_hw_rx_irq(void);

extern uint32_t g_radio_rx_frames;
extern uint32_t g_radio_tx_frames;

#ifdef __cplusplus
}
#endif
