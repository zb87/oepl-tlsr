#include "radio_802154.h"

#include <string.h>

#include "board_ewn8258.h"
#include "oepl_proto.h"
#include "proj/common/compiler.h"
#include "platform/chip_8258/analog.h"
#include "platform/chip_8258/dma.h"
#include "platform/chip_8258/flash.h"
#include "platform/chip_8258/irq.h"
#include "platform/chip_8258/register.h"
#include "platform/chip_8258/rf_drv.h"
#include "platform/chip_8258/timer.h"

#define RF_RX_DMA_BUF_LEN   144
#define RF_RX_RING_SLOTS    8
#define LOGIC_CH_TO_PHYS(c) ((signed char)(((c) - 10) * 5))

struct rx_pkt_slot {
    uint8_t len;
    int8_t rssi;
    uint8_t lqi;
    uint8_t data[OEPL_RADIO_MAX_PKT_LEN];
};

static _attribute_aligned_(4) uint8_t s_rf_rx_dma[RF_RX_DMA_BUF_LEN];
static _attribute_aligned_(4) uint8_t s_rf_tx_dma[5 + OEPL_RADIO_MAX_PKT_LEN];

static volatile struct rx_pkt_slot s_rx_ring[RF_RX_RING_SLOTS];
static volatile uint8_t s_rx_head = 0;
static volatile uint8_t s_rx_tail = 0;

static volatile bool s_tx_busy = false;
static bool s_paused = false;
static uint8_t s_cur_channel = OEPL_DEFAULT_CHANNEL;

uint32_t g_radio_rx_frames = 0;
uint32_t g_radio_tx_frames = 0;

static RF_PowerTypeDef dbm_to_rf_power(int8_t dbm) {
    if (dbm >= 10) return RF_POWER_P10p46dBm;
    if (dbm >= 9)  return RF_POWER_P8p97dBm;
    if (dbm >= 8)  return RF_POWER_P8p13dBm;
    if (dbm >= 7)  return RF_POWER_P7p02dBm;
    if (dbm >= 6)  return RF_POWER_P6p14dBm;
    if (dbm >= 5)  return RF_POWER_P5p13dBm;
    if (dbm >= 4)  return RF_POWER_P3p94dBm;
    if (dbm >= 3)  return RF_POWER_P3p01dBm;
    if (dbm >= 2)  return RF_POWER_P1p99dBm;
    if (dbm >= 1)  return RF_POWER_P0p90dBm;
    if (dbm >= 0)  return RF_POWER_P0p04dBm;
    if (dbm >= -2) return RF_POWER_N1p89dBm;
    if (dbm >= -4) return RF_POWER_N4p26dBm;
    if (dbm >= -6) return RF_POWER_N5p81dBm;
    return RF_POWER_N7p65dBm;
}

static uint8_t rssi_to_lqi(int8_t rssi) {
    int16_t ed = rssi;
    if (ed < -99) ed = -99;
    if (ed > -15) ed = -15;
    return (uint8_t)((255 * (ed + 99)) / 84);
}

void radio_hw_init(uint8_t channel, int8_t tx_power_dbm) {
    s_rx_head = 0;
    s_rx_tail = 0;
    s_tx_busy = false;
    s_cur_channel = channel;

    rf_drv_init(RF_MODE_ZIGBEE_250K);
    {
        unsigned char cap = 0xff;
        flash_read_page(OEPL_FLASH_FREQ_OFFSET_1M, 1, &cap);
        if (cap != 0xff && cap != 0x00) {
            cap &= 0x3f;
            WriteAnalogReg(0x8a, (ReadAnalogReg(0x8a) & 0xc0) | cap);
        }
    }
    rf_set_power_level_index(dbm_to_rf_power(tx_power_dbm));

    // Disable SRX timeout interrupt; configure RX DMA buffer and RX/TX IRQs
    write_reg8(0x0f03, read_reg8(0x0f03) & 0xfb);
    memset(s_rf_rx_dma, 0, sizeof(s_rf_rx_dma));
    rf_rx_cfg(RF_RX_DMA_BUF_LEN, 0);
    rf_rx_buffer_set(s_rf_rx_dma, RF_RX_DMA_BUF_LEN, 0);

    dma_irq_disable(FLD_DMA_CHN_RF_RX | FLD_DMA_CHN_RF_TX);
    rf_irq_disable(FLD_RF_IRQ_ALL);
    rf_irq_enable(FLD_RF_IRQ_RX | FLD_RF_IRQ_TX);
    irq_set_mask(FLD_IRQ_ZB_RT_EN);

    rf_trx_state_set(RF_MODE_RX, LOGIC_CH_TO_PHYS(s_cur_channel));
    sleep_us(130);
}

void radio_hw_set_channel(uint8_t channel) {
    s_cur_channel = channel;
    unsigned int r = irq_disable();
    if (!s_tx_busy && !s_paused) {
        rf_trx_state_set(RF_MODE_RX, LOGIC_CH_TO_PHYS(s_cur_channel));
    }
    irq_restore(r);
}

void radio_hw_set_tx_power(int8_t tx_power_dbm) {
    rf_set_power_level_index(dbm_to_rf_power(tx_power_dbm));
}

void radio_hw_set_paused(bool paused) {
    unsigned int r = irq_disable();
    s_paused = paused;
    if (paused) {
        rf_irq_disable(FLD_RF_IRQ_RX | FLD_RF_IRQ_TX);
        rf_irq_clr_src(FLD_RF_IRQ_RX | FLD_RF_IRQ_TX);
        rf_set_tx_rx_off();
        s_tx_busy = false;
        s_rx_head = 0;
        s_rx_tail = 0;
    } else {
        s_rx_head = 0;
        s_rx_tail = 0;
        s_tx_busy = false;
        rf_irq_clr_src(FLD_RF_IRQ_RX | FLD_RF_IRQ_TX);
        rf_irq_enable(FLD_RF_IRQ_RX | FLD_RF_IRQ_TX);
        rf_trx_state_set(RF_MODE_RX, LOGIC_CH_TO_PHYS(s_cur_channel));
    }
    irq_restore(r);
}

void radio_hw_get_mac(uint8_t mac_out[8]) {
    uint8_t raw[8];
    flash_read_page(OEPL_FLASH_MAC_ADDR_1M, 6, raw);
    bool all_ff = true;
    for (int i = 0; i < 6; i++) {
        if (raw[i] != 0xFF) {
            all_ff = false;
            break;
        }
    }
    if (all_ff) {
        // Fallback: derive deterministic EUI-64 from flash 16-byte UID
        uint8_t uid[16] = {0};
        unsigned int mid = 0;
        flash_read_mid_uid_with_check(&mid, uid);
        for (int i = 0; i < 8; i++) {
            mac_out[i] = (uint8_t)(uid[i] ^ uid[i + 8] ^ (uint8_t)(mid >> ((i & 3) * 8)));
        }
        mac_out[7] = (uint8_t)((mac_out[7] & 0xFC) | 0x02); // locally administered unicast
        return;
    }
    // Expand 6-byte Telink flash MAC (little-endian) to 8-byte EUI-64
    mac_out[0] = raw[0];
    mac_out[1] = raw[1];
    mac_out[2] = raw[2];
    mac_out[3] = 0xFE;
    mac_out[4] = 0xFF;
    mac_out[5] = raw[3];
    mac_out[6] = raw[4];
    mac_out[7] = raw[5];
}

bool radio_hw_tx_busy(void) {
    return s_tx_busy;
}

bool radio_hw_tx_start(const uint8_t *mpdu, uint8_t mpdu_len) {
    if (mpdu == NULL || mpdu_len == 0 || mpdu_len > OEPL_RADIO_MAX_PKT_LEN) {
        return false;
    }
    if (s_tx_busy) {
        return false;
    }

    // Telink Zigbee DMA header: 4-byte DMA length (mpdu_len + 1 for PHR) + PHR (mpdu_len + 2 for FCS)
    s_rf_tx_dma[0] = (uint8_t)(mpdu_len + 1);
    s_rf_tx_dma[1] = 0;
    s_rf_tx_dma[2] = 0;
    s_rf_tx_dma[3] = 0;
    s_rf_tx_dma[4] = (uint8_t)(mpdu_len + 2);
    memcpy(s_rf_tx_dma + 5, mpdu, mpdu_len);

    unsigned int r = irq_disable();
    s_tx_busy = true;
    rf_trx_state_set(RF_MODE_TX, LOGIC_CH_TO_PHYS(s_cur_channel));
    sleep_us(130);
    rf_tx_finish_clear_flag();
    rf_rx_finish_clear_flag();
    rf_tx_pkt(s_rf_tx_dma);
    irq_restore(r);

    g_radio_tx_frames++;
    return true;
}

uint8_t radio_hw_rx_dequeue(uint8_t *mpdu_out, uint8_t max_len, int8_t *rssi_out, uint8_t *lqi_out) {
    if (s_rx_head == s_rx_tail) {
        return 0;
    }
    const uint8_t idx = s_rx_tail;
    uint8_t len = s_rx_ring[idx].len;
    if (len > max_len) {
        len = max_len;
    }
    memcpy(mpdu_out, (const void *)s_rx_ring[idx].data, len);
    if (rssi_out) {
        *rssi_out = s_rx_ring[idx].rssi;
    }
    if (lqi_out) {
        *lqi_out = s_rx_ring[idx].lqi;
    }
    s_rx_tail = (uint8_t)((idx + 1) % RF_RX_RING_SLOTS);
    return len;
}

_attribute_ram_code_ void radio_hw_tx_irq(void) {
    rf_tx_finish_clear_flag();
    s_tx_busy = false;
    rf_trx_state_set(RF_MODE_RX, LOGIC_CH_TO_PHYS(s_cur_channel));
}

_attribute_ram_code_ void radio_hw_rx_irq(void) {
    if (is_rf_receiving_pkt()) {
        return;
    }
    RFDMA_RX_DISABLE;

    if (RF_ZIGBEE_PACKET_CRC_OK(s_rf_rx_dma) && RF_ZIGBEE_PACKET_LENGTH_OK(s_rf_rx_dma) && !s_tx_busy) {
        const uint8_t phr_len = RF_ZIGBEE_PACKET_PAYLOAD_LENGTH_GET(s_rf_rx_dma);
        if (phr_len > 2 && (phr_len - 2) <= OEPL_RADIO_MAX_PKT_LEN) {
            const uint8_t mpdu_len = (uint8_t)(phr_len - 2);
            const uint8_t next_head = (uint8_t)((s_rx_head + 1) % RF_RX_RING_SLOTS);
            if (next_head != s_rx_tail) {
                const int8_t rssi = (int8_t)((int)RF_ZIGBEE_PACKET_RSSI_GET(s_rf_rx_dma) - 110);
                volatile struct rx_pkt_slot *slot = &s_rx_ring[s_rx_head];
                slot->len = mpdu_len;
                slot->rssi = rssi;
                slot->lqi = rssi_to_lqi(rssi);
                memcpy((void *)slot->data, s_rf_rx_dma + 5, mpdu_len);
                s_rx_head = next_head;
                g_radio_rx_frames++;
            }
        }
    }

    s_rf_rx_dma[0] = 0;
    s_rf_rx_dma[4] = 0;
    RFDMA_RX_ENABLE;
}
