#include "uart_hal.h"

#include <stdbool.h>
#include <string.h>

#include "board_ewn8258.h"
#include "proj/common/compiler.h"
#include "platform/chip_8258/dma.h"
#include "platform/chip_8258/irq.h"
#include "platform/chip_8258/register.h"
#include "platform/chip_8258/uart.h"

#define UART_DMA_RX_SIZE  1028  // 4B DMA length header + 1024B payload
#define UART_RX_RING_SIZE 2048
#define UART_TX_BUF_SIZE  2048
#define UART_TX_DMA_MAX   280

static _attribute_aligned_(4) uint8_t s_dma_rx[2][UART_DMA_RX_SIZE];
static volatile uint8_t s_dma_rx_idx = 0;

static _attribute_aligned_(4) uint8_t s_dma_tx[4 + UART_TX_DMA_MAX];
static volatile bool s_dma_tx_busy = false;

static volatile uint8_t s_rx_ring[UART_RX_RING_SIZE];
static volatile uint16_t s_rx_head = 0;
static volatile uint16_t s_rx_tail = 0;

static uint8_t s_tx_ring[UART_TX_BUF_SIZE];
static uint16_t s_tx_head = 0;
static uint16_t s_tx_tail = 0;

uint16_t g_uart_overflows = 0;

static void rx_arm_dma(uint8_t idx) {
    s_dma_rx[idx][0] = 0;
    s_dma_rx[idx][1] = 0;
    s_dma_rx[idx][2] = 0;
    s_dma_rx[idx][3] = 0;
    uart_recbuff_init(s_dma_rx[idx], UART_DMA_RX_SIZE);
}

void uart_hal_init(uint32_t baudrate) {
    s_rx_head = 0;
    s_rx_tail = 0;
    s_tx_head = 0;
    s_tx_tail = 0;
    s_dma_tx_busy = false;
    s_dma_rx_idx = 0;

    rx_arm_dma(0);
    uart_reset();
    uart_gpio_set(BOARD_UART_TX_PIN, BOARD_UART_RX_PIN);
    uart_init_baudrate(baudrate, CLOCK_SYS_CLOCK_HZ, PARITY_NONE, STOP_BIT_ONE);
    uart_dma_enable(1, 1);

    irq_set_mask(FLD_IRQ_DMA_EN);
    dma_chn_irq_enable(FLD_DMA_CHN_UART_RX | FLD_DMA_CHN_UART_TX, 1);
    uart_irq_enable(0, 0);
}

void uart_hal_set_baudrate(uint32_t baudrate) {
    uart_hal_flush_tx();
    unsigned int r = irq_disable();
    s_dma_rx_idx = 0;
    rx_arm_dma(0);
    uart_reset();
    uart_gpio_set(BOARD_UART_TX_PIN, BOARD_UART_RX_PIN);
    uart_init_baudrate(baudrate, CLOCK_SYS_CLOCK_HZ, PARITY_NONE, STOP_BIT_ONE);
    uart_dma_enable(1, 1);
    irq_restore(r);
}

void uart_hal_flush_rx(void) {
    unsigned int r = irq_disable();
    s_rx_head = 0;
    s_rx_tail = 0;
    s_dma_rx_idx = 0;
    rx_arm_dma(0);
    irq_restore(r);
}

void uart_hal_flush_tx(void) {
    while (s_tx_head != s_tx_tail || s_dma_tx_busy || uart_tx_is_busy()) {
        uart_hal_poll_tx();
    }
}

size_t uart_hal_read(uint8_t *out, size_t max_len) {
    size_t count = 0;
    while (count < max_len && s_rx_head != s_rx_tail) {
        out[count++] = s_rx_ring[s_rx_tail];
        s_rx_tail = (uint16_t)((s_rx_tail + 1) % UART_RX_RING_SIZE);
    }
    return count;
}

void uart_hal_write(const uint8_t *data, size_t len) {
    for (size_t i = 0; i < len; i++) {
        const uint16_t next = (uint16_t)((s_tx_head + 1) % UART_TX_BUF_SIZE);
        if (next == s_tx_tail) {
            // Buffer full: kick DMA and wait briefly for space
            uart_hal_poll_tx();
            if (next == s_tx_tail) {
                g_uart_overflows++;
                break;
            }
        }
        s_tx_ring[s_tx_head] = data[i];
        s_tx_head = next;
    }
    uart_hal_poll_tx();
}

void uart_hal_poll_tx(void) {
    if (s_dma_tx_busy || uart_tx_is_busy() || s_tx_head == s_tx_tail) {
        return;
    }

    uint16_t chunk = 0;
    while (s_tx_tail != s_tx_head && chunk < UART_TX_DMA_MAX) {
        s_dma_tx[4 + chunk++] = s_tx_ring[s_tx_tail];
        s_tx_tail = (uint16_t)((s_tx_tail + 1) % UART_TX_BUF_SIZE);
    }
    if (chunk == 0) {
        return;
    }
    s_dma_tx[0] = (uint8_t)(chunk & 0xFF);
    s_dma_tx[1] = (uint8_t)(chunk >> 8);
    s_dma_tx[2] = 0;
    s_dma_tx[3] = 0;
    s_dma_tx_busy = true;
    if (!uart_dma_send(s_dma_tx)) {
        s_dma_tx_busy = false;
    }
}

_attribute_ram_code_ void uart_hal_rx_irq(void) {
    const uint8_t cur = s_dma_rx_idx;
    const uint8_t next = (uint8_t)(cur ^ 1);
    const uint8_t *buf = s_dma_rx[cur];
    const uint32_t dma_len = (uint32_t)buf[0] | ((uint32_t)buf[1] << 8) |
                             ((uint32_t)buf[2] << 16) | ((uint32_t)buf[3] << 24);

    // Re-arm DMA immediately on the alternate ping-pong buffer
    s_dma_rx_idx = next;
    rx_arm_dma(next);

    if (dma_len > 0 && dma_len <= (UART_DMA_RX_SIZE - 4)) {
        for (uint32_t i = 0; i < dma_len; i++) {
            const uint16_t nh = (uint16_t)((s_rx_head + 1) % UART_RX_RING_SIZE);
            if (nh == s_rx_tail) {
                g_uart_overflows++;
                break;
            }
            s_rx_ring[s_rx_head] = buf[4 + i];
            s_rx_head = nh;
        }
    }
}

_attribute_ram_code_ void uart_hal_tx_irq(void) {
    s_dma_tx_busy = false;
}
