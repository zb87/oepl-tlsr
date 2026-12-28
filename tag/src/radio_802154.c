#include "radio_802154.h"

#include <string.h>
#include "board_config.h"
#include "flash_hal.h"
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

// Pre-TX CCA Mode 3 (Carrier Sense OR Energy Detection).
// 4 x 128 us = 512 us (exact multiple of 802.15.4 8-symbol CCA period) bridges
// the ~340-440 us inter-frame + preamble/SFD blind gap on weak (< -75 dBm) AP bursts.
// -75 dBm ED avoids Wi-Fi noise floor false-busy on ch 11/15/20/25/26, while
// is_rf_receiving_pkt() / s_rx_irq_count catch active 802.15.4 frames down to ~-95 dBm.
// Cold-RX wakeups landing mid-payload on a weak (-79 dBm) frame rely on the next frame boundary.
#define RF_CCA_SUBWINDOWS          4U
#define RF_CCA_SUBWINDOW_US        128U
#define RF_CCA_RSSI_THRESHOLD_DBM  (-75)

struct rx_pkt_slot {
    uint8_t len;
    int8_t  rssi;
    uint8_t lqi;
    uint8_t data[OEPL_RADIO_MAX_PKT_LEN];
};

static _attribute_aligned_(4) uint8_t s_rf_rx_dma[RF_RX_DMA_BUF_LEN];
static _attribute_aligned_(4) uint8_t s_rf_tx_dma[5 + OEPL_RADIO_MAX_PKT_LEN];

static volatile struct rx_pkt_slot s_rx_ring[RF_RX_RING_SLOTS];
static volatile uint8_t s_rx_head = 0;
static volatile uint8_t s_rx_tail = 0;

static volatile bool s_tx_busy = false;
static volatile uint8_t s_cur_channel = OEPL_DEFAULT_CHANNEL;
static int8_t s_cur_tx_power = OEPL_NORMAL_TX_DBM;
static bool s_radio_active = false;
static volatile bool s_radio_in_rx = false;
static volatile bool s_rx_settled = false;
static volatile uint32_t s_rx_enter_tick = 0;
static volatile uint32_t s_rx_irq_count = 0;

RAM static uint8_t s_xtal_cap = 0xFF;
RAM static bool s_xtal_cap_loaded = false;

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

static void preload_xtal_cap(void) {
    if (!s_xtal_cap_loaded) {
        flash_read(FLASH_XTAL_CAP_ADDR, 1, &s_xtal_cap);
        s_xtal_cap_loaded = true;
    }
}

static void apply_xtal_cap_safe(void) {
    // Endor-0420 stock firmware overwrote 0x77000 with 0x00; skip both 0xFF and 0x00
    if (s_xtal_cap != 0xFF && s_xtal_cap != 0x00) {
        uint8_t cap = s_xtal_cap & 0x3F;
        WriteAnalogReg(0x8a, (ReadAnalogReg(0x8a) & 0xC0) | cap);
    }
}

void radio_hw_init(uint8_t channel, int8_t tx_power_dbm) {
    // Preload XTAL trim from flash before disabling IRQs
    preload_xtal_cap();

    unsigned char r = irq_disable();
    s_rx_head = 0;
    s_rx_tail = 0;
    s_tx_busy = false;
    s_cur_channel = channel;
    s_cur_tx_power = tx_power_dbm;
    s_radio_in_rx = false;
    s_rx_settled = false;

    reg_clk_en1 |= (FLD_CLK1_ZB_EN | FLD_CLK1_DMA_EN);

    rf_drv_init(RF_MODE_ZIGBEE_250K);
    apply_xtal_cap_safe();
    rf_set_power_level_index(dbm_to_rf_power(tx_power_dbm));

    // Disable SRX timeout interrupt; configure RX DMA buffer and RX/TX IRQs
    write_reg8(0x0f03, read_reg8(0x0f03) & 0xFB);
    memset(s_rf_rx_dma, 0, sizeof(s_rf_rx_dma));
    rf_rx_cfg(RF_RX_DMA_BUF_LEN, 0);
    rf_rx_buffer_set(s_rf_rx_dma, RF_RX_DMA_BUF_LEN, 0);

    dma_irq_disable(FLD_DMA_CHN_RF_RX | FLD_DMA_CHN_RF_TX);
    rf_irq_disable(FLD_RF_IRQ_ALL);
    rf_irq_clr_src(FLD_RF_IRQ_ALL);
    rf_irq_enable(FLD_RF_IRQ_RX | FLD_RF_IRQ_TX);
    irq_set_mask(FLD_IRQ_ZB_RT_EN);

    rf_trx_state_set(RF_MODE_OFF, LOGIC_CH_TO_PHYS(s_cur_channel));
    s_radio_active = true;
    irq_restore(r);
}

void radio_hw_sleep(void) {
    if (!s_radio_active) {
        return;
    }
    unsigned char r = irq_disable();
    RFDMA_RX_DISABLE;
    rf_irq_disable(FLD_RF_IRQ_ALL);
    irq_clr_mask(FLD_IRQ_ZB_RT_EN);
    rf_trx_state_set(RF_MODE_OFF, LOGIC_CH_TO_PHYS(s_cur_channel));
    s_tx_busy = false;
    s_radio_in_rx = false;
    s_rx_settled = false;
    s_radio_active = false;
    irq_restore(r);
}

void radio_hw_suspend_pause(void) {
    if (!s_radio_active) {
        return;
    }
    unsigned char r = irq_disable();
    RFDMA_RX_DISABLE;
    rf_irq_disable(FLD_RF_IRQ_ALL);
    irq_clr_mask(FLD_IRQ_ZB_RT_EN);
    rf_irq_clr_src(FLD_RF_IRQ_ALL);
    rf_trx_state_set(RF_MODE_OFF, LOGIC_CH_TO_PHYS(s_cur_channel));
    s_radio_in_rx = false;
    s_rx_settled = false;
    irq_restore(r);
}

void radio_hw_suspend_resume_rx(void) {
    if (!s_radio_active) {
        return;
    }
    // SUSPEND_MODE powers down RF/crystal domains, so re-init baseband/DMA before RX
    radio_hw_init(s_cur_channel, s_cur_tx_power);
    unsigned char r = irq_disable();
    s_rf_rx_dma[0] = 0;
    s_rf_rx_dma[4] = 0;
    rf_rx_finish_clear_flag();
    RFDMA_RX_ENABLE;
    rf_trx_state_set(RF_MODE_RX, LOGIC_CH_TO_PHYS(s_cur_channel));
    s_radio_in_rx = true;
    s_rx_settled = false;
    s_rx_enter_tick = (uint32_t)clock_time();
    irq_restore(r);
    sleep_us(130);
    s_rx_settled = true;
}

void radio_hw_set_channel(uint8_t channel) {
    unsigned char r = irq_disable();
    if (channel == s_cur_channel) {
        irq_restore(r);
        return;
    }
    s_cur_channel = channel;
    s_rx_settled = false;
    if (s_radio_active && s_radio_in_rx && !s_tx_busy) {
        s_rf_rx_dma[0] = 0;
        s_rf_rx_dma[4] = 0;
        rf_rx_finish_clear_flag();
        rf_trx_state_set(RF_MODE_RX, LOGIC_CH_TO_PHYS(s_cur_channel));
        s_rx_enter_tick = (uint32_t)clock_time();
    }
    irq_restore(r);
}

void radio_hw_set_tx_power(int8_t tx_power_dbm) {
    s_cur_tx_power = tx_power_dbm;
    rf_set_power_level_index(dbm_to_rf_power(tx_power_dbm));
}

static bool buf_all_byte(const uint8_t *buf, size_t len, uint8_t val) {
    for (size_t i = 0; i < len; i++) {
        if (buf[i] != val) return false;
    }
    return true;
}

void radio_hw_get_mac(uint8_t mac_out[8]) {
    uint8_t raw[6] = {0};
    flash_read(FLASH_MAC_ADDR, 6, raw);

    if (!buf_all_byte(raw, 6, 0xFF) && !buf_all_byte(raw, 6, 0x00)) {
        mac_out[0] = raw[0];
        mac_out[1] = raw[1];
        mac_out[2] = raw[2];
        mac_out[3] = 0xFE;
        mac_out[4] = 0xFF;
        mac_out[5] = raw[3];
        mac_out[6] = raw[4];
        mac_out[7] = raw[5];
        return;
    }

#if (BOARD == BOARD_ENDOR_0420) || EPD_IS_750
    // Fallback 1: BLOZI provisioned ESL ID at 0x7F000 (5-byte BCD)
    // Skip on Hanshow boards where stock firmware writes 0x4F at 0x7F000
    uint8_t esl_id[5] = {0};
    flash_read(FLASH_BLOZI_ID_ADDR, 5, esl_id);
    if (!buf_all_byte(esl_id, 5, 0xFF) && !buf_all_byte(esl_id, 5, 0x00)) {
        mac_out[0] = esl_id[0];
        mac_out[1] = esl_id[1];
        mac_out[2] = esl_id[2];
        mac_out[3] = 0xFE;
        mac_out[4] = 0xFF;
        mac_out[5] = esl_id[3];
        mac_out[6] = esl_id[4];
        mac_out[7] = 0x02; // locally administered unicast
        return;
    }
#endif

    // Fallback 2: Deterministic EUI-64 from SPI flash UID
    uint8_t uid[16] = {0};
    unsigned int mid = 0;
    flash_read_mid_uid_with_check(&mid, uid);
    for (int i = 0; i < 8; i++) {
        mac_out[i] = (uint8_t)(uid[i] ^ uid[i + 8] ^ (uint8_t)(mid >> ((i & 3) * 8)));
    }
    mac_out[7] = (uint8_t)((mac_out[7] & 0xFC) | 0x02);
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

    s_rf_tx_dma[0] = (uint8_t)(mpdu_len + 1);
    s_rf_tx_dma[1] = 0;
    s_rf_tx_dma[2] = 0;
    s_rf_tx_dma[3] = 0;
    s_rf_tx_dma[4] = (uint8_t)(mpdu_len + 2);
    memcpy(s_rf_tx_dma + 5, mpdu, mpdu_len);

    unsigned char r = irq_disable();
    s_tx_busy = true;
    s_radio_in_rx = false;
    s_rx_settled = false;
    s_rf_rx_dma[0] = 0;
    s_rf_rx_dma[4] = 0;
    RFDMA_RX_ENABLE;
    rf_trx_state_set(RF_MODE_TX, LOGIC_CH_TO_PHYS(s_cur_channel));
    sleep_us(130);
    rf_tx_finish_clear_flag();
    rf_rx_finish_clear_flag();
    rf_tx_pkt(s_rf_tx_dma);
    irq_restore(r);

    return true;
}

bool radio_hw_cca_clear(void) {
    unsigned char r = irq_disable();
    if (!s_radio_active || s_tx_busy) {
        irq_restore(r);
        return false;
    }
    if (!s_radio_in_rx) {
        s_rf_rx_dma[0] = 0;
        s_rf_rx_dma[4] = 0;
        rf_rx_finish_clear_flag();
        RFDMA_RX_ENABLE;
        rf_trx_state_set(RF_MODE_RX, LOGIC_CH_TO_PHYS(s_cur_channel));
        s_radio_in_rx = true;
        s_rx_settled = false;
        s_rx_enter_tick = (uint32_t)clock_time();
        irq_restore(r);
        sleep_us(130);
        s_rx_settled = true;
    } else if (!s_rx_settled) {
        // Already in RF_MODE_RX on s_cur_channel: do not reset DMA/baseband or abort in-flight RX.
        uint32_t enter_tick = s_rx_enter_tick;
        irq_restore(r);
        uint32_t guard_t0 = (uint32_t)clock_time();
        while (!clock_time_exceed(enter_tick, 130U) && !clock_time_exceed(guard_t0, 130U)) {
        }
        s_rx_settled = true;
    } else {
        irq_restore(r);
    }

    uint32_t rx_irq_before = s_rx_irq_count;
    for (uint8_t w = 0; w < RF_CCA_SUBWINDOWS; w++) {
        uint32_t t0 = (uint32_t)clock_time();
        int32_t rssi_sum = 0;
        int32_t samples = 0;
        while (!clock_time_exceed(t0, RF_CCA_SUBWINDOW_US)) {
            if (is_rf_receiving_pkt() || s_rx_irq_count != rx_irq_before) {
                return false;
            }
            rssi_sum += (int32_t)rf_rssi_get_154();
            samples++;
        }
        if (samples > 0 && rssi_sum > ((int32_t)RF_CCA_RSSI_THRESHOLD_DBM * samples)) {
            return false;
        }
    }

    if (is_rf_receiving_pkt() || s_rx_irq_count != rx_irq_before) {
        return false;
    }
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
    if (rssi_out) *rssi_out = s_rx_ring[idx].rssi;
    if (lqi_out)  *lqi_out  = s_rx_ring[idx].lqi;
    s_rx_tail = (uint8_t)((idx + 1) % RF_RX_RING_SLOTS);
    return len;
}

_attribute_ram_code_ void radio_hw_tx_irq(void) {
    rf_tx_finish_clear_flag();
    s_tx_busy = false;
    s_radio_in_rx = true;
    s_rx_settled = false;
    rf_trx_state_set(RF_MODE_RX, LOGIC_CH_TO_PHYS(s_cur_channel));
    s_rx_enter_tick = (uint32_t)clock_time();
}

_attribute_ram_code_ void radio_hw_rx_irq(void) {
    s_rx_irq_count++;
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
            }
        }
    }

    s_rf_rx_dma[0] = 0;
    s_rf_rx_dma[4] = 0;
    RFDMA_RX_ENABLE;
}
