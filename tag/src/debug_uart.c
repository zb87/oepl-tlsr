#include "debug_uart.h"

#if DEBUG_UART_ENABLED

#include <stdarg.h>
#include "libc_mini.h"
#include "platform/chip_8258/clock.h"
#include "platform/chip_8258/gpio.h"
#include "platform/chip_8258/register.h"
#include "platform/chip_8258/timer.h"
#include "platform/chip_8258/uart.h"

void debug_uart_init(void) {
    gpio_set_output_en(GPIO_UART_TX, 1);
    gpio_write(GPIO_UART_TX, 1);
    gpio_setup_up_down_resistor(GPIO_UART_TX, PM_PIN_PULLUP_10K);
    gpio_set_func(GPIO_UART_TX, AS_GPIO);

    reg_clk_en0 |= FLD_CLK0_UART_EN;
    uart_reset();
    // 24 MHz / ((12 + 1) * (15 + 1)) = 115384.6 baud
    uart_init(12, 15, PARITY_NONE, STOP_BIT_ONE);
    uart_dma_enable(0, 0);
    uart_ndma_clear_tx_index();

    gpio_set_input_en(GPIO_UART_TX, 1);
    gpio_set_func(GPIO_UART_TX, AS_UART);
}

static void putc_sync(char c) {
    if (c == '\n') {
        uart_ndma_send_byte('\r');
    }
    uart_ndma_send_byte((unsigned char)c);
}

static void puts_sync(const char *s) {
    while (*s) {
        putc_sync(*s++);
    }
}

void debug_log(const char *tag, const char *fmt, ...) {
    char buf[128];
    va_list ap;
    va_start(ap, fmt);
    int len = mini_vsnprintf(buf, sizeof(buf), fmt, ap);
    va_end(ap);
    if (len < 0) buf[0] = '\0';

    if (tag) {
        putc_sync('[');
        puts_sync(tag);
        puts_sync("] ");
    }
    puts_sync(buf);
    puts_sync("\r\n");

    while (((reg_uart_buf_cnt >> 4) != 0) || !(reg_uart_status1 & FLD_UART_TX_DONE)) {
    }
    WaitUs(100);
}

#elif DEBUG_SWS_ENABLED

#include <stdarg.h>
#include "libc_mini.h"
#include "platform/chip_8258/clock.h"
#include "platform/chip_8258/register.h"
#include "platform/chip_8258/timer.h"
#include "platform/chip_8258/watchdog.h"

typedef struct __attribute__((packed)) {
    volatile uint8_t magic; // 0x55
    volatile uint8_t len;   // 1..253 pending, 0 consumed by programmer
    uint8_t data[253];
} sws_printf_buf_t;

RAM sws_printf_buf_t g_sws_printf_buf;

void debug_uart_init(void) {
    reg_clk_en0 |= FLD_CLK0_SWIRE_EN;
    g_sws_printf_buf.magic = 0x55U;
}

void debug_log(const char *tag, const char *fmt, ...) {
    char msg[220];
    va_list ap;
    va_start(ap, fmt);
    int mlen = mini_vsnprintf(msg, sizeof(msg), fmt, ap);
    va_end(ap);
    if (mlen < 0) msg[0] = '\0';

    uint32_t t0 = (uint32_t)clock_time();
    while (g_sws_printf_buf.len != 0U && !clock_time_exceed(t0, 20000UL)) {
        wd_clear();
    }

    // Disarm mailbox before mutating data[] to prevent torn reads if t0 timed out
    g_sws_printf_buf.len = 0U;
    __asm__ volatile("" ::: "memory");

    uint8_t pos = 0;
    if (tag) {
        g_sws_printf_buf.data[pos++] = '[';
        while (*tag && pos < 240U) {
            g_sws_printf_buf.data[pos++] = (uint8_t)*tag++;
        }
        g_sws_printf_buf.data[pos++] = ']';
        g_sws_printf_buf.data[pos++] = ' ';
    }
    for (int i = 0; msg[i] && pos < 251U; i++) {
        g_sws_printf_buf.data[pos++] = (uint8_t)msg[i];
    }
    g_sws_printf_buf.data[pos++] = '\r';
    g_sws_printf_buf.data[pos++] = '\n';

    g_sws_printf_buf.magic = 0x55U;
    __asm__ volatile("" ::: "memory");
    g_sws_printf_buf.len = pos;

    uint32_t t1 = (uint32_t)clock_time();
    while (g_sws_printf_buf.len != 0U && !clock_time_exceed(t1, 25000UL)) {
        wd_clear();
    }
}

#endif // DEBUG_UART_ENABLED || DEBUG_SWS_ENABLED
