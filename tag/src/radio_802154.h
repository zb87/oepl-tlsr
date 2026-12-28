#ifndef _RADIO_802154_H_
#define _RADIO_802154_H_

#include <stdbool.h>
#include <stdint.h>
#include "oepl_proto.h"

void radio_hw_init(uint8_t channel, int8_t tx_power_dbm);
void radio_hw_sleep(void);
void radio_hw_suspend_pause(void);
void radio_hw_suspend_resume_rx(void);
void radio_hw_set_channel(uint8_t channel);
void radio_hw_set_tx_power(int8_t tx_power_dbm);
void radio_hw_get_mac(uint8_t mac_out[8]);

bool radio_hw_tx_busy(void);
bool radio_hw_tx_start(const uint8_t *mpdu, uint8_t mpdu_len);
bool radio_hw_cca_clear(void);
uint8_t radio_hw_rx_dequeue(uint8_t *mpdu_out, uint8_t max_len, int8_t *rssi_out, uint8_t *lqi_out);

void radio_hw_tx_irq(void);
void radio_hw_rx_irq(void);

#endif // _RADIO_802154_H_
