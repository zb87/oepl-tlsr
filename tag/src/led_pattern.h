#ifndef _LED_PATTERN_H_
#define _LED_PATTERN_H_

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define LED_FLASH_DURATION_MS 15000UL

#ifndef LED_NONE
#define LED_MASK_NONE  0x00u
#define LED_MASK_RED   0x01u
#define LED_MASK_GREEN 0x02u
#define LED_MASK_BLUE  0x04u
#define LED_MASK_ALL   0x07u
#endif

typedef struct {
    uint8_t  color_mask;
    uint16_t on_ms;
    uint16_t off_ms;
} led_flash_step_t;

// Parse an OEPL CMD_DO_LEDFLASH payload into 1..3 repeatable flash steps.
size_t led_parse_oepl_steps(const uint8_t *pattern, size_t len, led_flash_step_t out_steps[3]);

#ifdef __cplusplus
}
#endif

#endif // _LED_PATTERN_H_
