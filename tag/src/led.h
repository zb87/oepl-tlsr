#ifndef _LED_H_
#define _LED_H_

#include <stdint.h>
#include <stddef.h>

typedef enum {
    LED_NONE  = 0x00,
    LED_RED   = 0x01,
    LED_GREEN = 0x02,
    LED_BLUE  = 0x04,
    LED_ALL   = 0x07,
} led_color_t;

void led_init(void);
void led_restore_retention(void);
void led_set(uint8_t mask);
uint8_t led_get_state(void);
void led_on(led_color_t color);
void led_off(led_color_t color);
void led_blink(led_color_t color, uint32_t duration_ms);

// Execute OEPL CMD_DO_LEDFLASH pattern payload (up to 12 bytes) or default flash if len == 0
void led_run_oepl_pattern(const uint8_t *pattern, size_t len);

#endif // _LED_H_
