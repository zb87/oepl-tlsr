#pragma once

/**
 * @file uart_hal.h
 * @brief Telink TLSR8258 hardware UART DMA + ring-buffer driver on PB1 (TX) / PB7 (RX).
 */

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

void uart_hal_init(uint32_t baudrate);
void uart_hal_set_baudrate(uint32_t baudrate);
void uart_hal_flush_rx(void);
void uart_hal_flush_tx(void);

size_t uart_hal_read(uint8_t *out, size_t max_len);
void uart_hal_write(const uint8_t *data, size_t len);
void uart_hal_poll_tx(void);

// Called from irq_handler()
void uart_hal_rx_irq(void);
void uart_hal_tx_irq(void);

extern uint16_t g_uart_overflows;

#ifdef __cplusplus
}
#endif
