#include <string.h>

#include "board_ewn8258.h"
#include "oepl_mac.h"
#include "platform/chip_8258/driver_8258.h"
#include "platform/chip_8258/gpio_default.h"
#include "proj/common/compiler.h"
#include "radio_802154.h"
#include "uart_hal.h"

// Telink 8258 clock_time() ticks at 16 MHz (16 ticks per microsecond, wraps every ~268.4 s)
static uint32_t s_last_tick = 0;
static uint32_t s_ms_accum = 0;
static uint32_t s_rem_ticks = 0;

static void update_millis(void) {
    const uint32_t now = (uint32_t)clock_time();
    const uint32_t delta = now - s_last_tick;
    s_last_tick = now;
    s_rem_ticks += delta;
    const uint32_t ticks_per_ms = 16000UL;
    if (s_rem_ticks >= ticks_per_ms) {
        const uint32_t add_ms = s_rem_ticks / ticks_per_ms;
        s_ms_accum += add_ms;
        s_rem_ticks -= add_ms * ticks_per_ms;
    }
}

bool oepl_hal_rf_tx_busy(void) {
    return radio_hw_tx_busy();
}

bool oepl_hal_rf_tx(const uint8_t *mpdu, uint8_t len) {
    return radio_hw_tx_start(mpdu, len);
}

void oepl_hal_rf_set_channel(uint8_t channel) {
    radio_hw_set_channel(channel);
}

void oepl_hal_rf_set_tx_power(int8_t dbm) {
    radio_hw_set_tx_power(dbm);
}

void oepl_hal_uart_set_baud(uint32_t baud) {
    uart_hal_set_baudrate(baud);
}

void oepl_hal_uart_flush_rx(void) {
    uart_hal_flush_rx();
}

void oepl_hal_uart_write(const uint8_t *data, size_t len) {
    uart_hal_write(data, len);
}

uint32_t oepl_hal_millis(void) {
    update_millis();
    return s_ms_accum;
}

uint32_t oepl_hal_micros(void) {
    return (uint32_t)(clock_time() >> 4);
}

void oepl_hal_delay_ms(uint32_t ms) {
    uart_hal_flush_tx();
    const uint32_t start = oepl_hal_millis();
    while ((oepl_hal_millis() - start) < ms) {
        wd_clear();
    }
}

uint8_t oepl_hal_reset_reason(void) {
    return (uint8_t)(analog_read(0x7e) & 0xFF);
}

void oepl_hal_flash_read(uint32_t addr, uint8_t *buf, size_t len) {
    flash_read_page(addr, len, buf);
}

void oepl_hal_flash_write(uint32_t addr, const uint8_t *buf, size_t len) {
    flash_write_page(addr, len, (unsigned char *)buf);
}

void oepl_hal_flash_erase_sector(uint32_t addr) {
    flash_erase_sector(addr);
}

void oepl_hal_wd_clear(void) {
    wd_clear();
}

void oepl_hal_rf_set_paused(bool paused) {
    radio_hw_set_paused(paused);
}

void oepl_hal_reboot(void) {
    uart_hal_flush_tx();
    oepl_hal_delay_ms(20);
    irq_disable();
    start_reboot();
}

_attribute_ram_code_ void irq_handler(void) {
    const uint16_t src_rf = rf_irq_src_get();
    if (src_rf & FLD_RF_IRQ_TX) {
        rf_irq_clr_src(FLD_RF_IRQ_TX);
        radio_hw_tx_irq();
    }
    if (src_rf & FLD_RF_IRQ_RX) {
        rf_irq_clr_src(FLD_RF_IRQ_RX);
        radio_hw_rx_irq();
    }

    const uint16_t dma_irq = dma_chn_irq_status_get();
    if (dma_irq & FLD_DMA_CHN_UART_RX) {
        dma_chn_irq_status_clr(FLD_DMA_CHN_UART_RX);
        uart_hal_rx_irq();
    }
    if (dma_irq & FLD_DMA_CHN_UART_TX) {
        dma_chn_irq_status_clr(FLD_DMA_CHN_UART_TX);
        uart_hal_tx_irq();
    }
    if (dma_irq & ~(FLD_DMA_CHN_UART_RX | FLD_DMA_CHN_UART_TX)) {
        dma_chn_irq_status_clr(dma_irq & ~(FLD_DMA_CHN_UART_RX | FLD_DMA_CHN_UART_TX));
    }
}

int main(void) {
    cpu_wakeup_init();
    clock_init(SYS_CLK_48M_Crystal);
    gpio_init(1);

    s_last_tick = (uint32_t)clock_time();

    uart_hal_init(V2_HANDSHAKE_BAUD);
    radio_hw_init(OEPL_DEFAULT_CHANNEL, OEPL_DEFAULT_TX_POWER_DBM);

    uint8_t self_mac[8];
    radio_hw_get_mac(self_mac);
    oepl_mac_init(self_mac, OEPL_DEFAULT_CHANNEL, OEPL_DEFAULT_TX_POWER_DBM);

    wd_set_interval_ms(2000);
    wd_start();
    irq_enable();

    uint8_t uart_buf[128];
    uint8_t rf_buf[OEPL_RADIO_MAX_PKT_LEN];

    while (1) {
        wd_clear();

        const size_t n = uart_hal_read(uart_buf, sizeof(uart_buf));
        if (n > 0) {
            oepl_mac_on_uart_bytes(uart_buf, n);
        }

        int8_t rssi = 0;
        uint8_t lqi = 0;
        const uint8_t rf_len = radio_hw_rx_dequeue(rf_buf, sizeof(rf_buf), &rssi, &lqi);
        if (rf_len > 0) {
            oepl_mac_on_rf_rx(rf_buf, rf_len, rssi, lqi);
        }

        oepl_mac_poll();
        uart_hal_poll_tx();
    }
}
