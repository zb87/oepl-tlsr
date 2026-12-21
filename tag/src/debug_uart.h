#ifndef _DEBUG_UART_H_
#define _DEBUG_UART_H_

#include "board_config.h"

#if DEBUG_UART_ENABLED || DEBUG_SWS_ENABLED
void debug_uart_init(void);
void debug_log(const char *tag, const char *fmt, ...);
#define DEBUG_LOG(tag, fmt, ...) debug_log(tag, fmt, ##__VA_ARGS__)
#else
static inline void debug_uart_init(void) {}
#define DEBUG_LOG(tag, fmt, ...) do {} while (0)
#endif

#endif // _DEBUG_UART_H_
