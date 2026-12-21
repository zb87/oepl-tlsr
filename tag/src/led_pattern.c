#include "led_pattern.h"

size_t led_parse_oepl_steps(const uint8_t *pattern, size_t len, led_flash_step_t out_steps[3]) {
    if (!pattern || len == 0) {
        out_steps[0].color_mask = LED_MASK_BLUE;
        out_steps[0].on_ms = 150u;
        out_steps[0].off_ms = 150u;
        return 1u;
    }

    if (len < 12u) {
        uint8_t mask = (uint8_t)(pattern[0] & LED_MASK_ALL);
        if (mask == 0u) {
            mask = LED_MASK_GREEN;
        }
        out_steps[0].color_mask = mask;
        out_steps[0].on_ms = 150u;
        out_steps[0].off_ms = 150u;
        return 1u;
    }

    size_t count = 0u;
    uint32_t total_ms = 0u;
    for (uint8_t step = 0u; step < 3u; step++) {
        uint8_t color = (uint8_t)(pattern[2u + step * 3u] & LED_MASK_ALL);
        uint32_t on_ms = (uint32_t)pattern[3u + step * 3u] * 100UL;
        uint32_t off_ms = (uint32_t)pattern[4u + step * 3u] * 100UL;
        if (on_ms > 2000UL) on_ms = 2000UL;
        if (off_ms > 2000UL) off_ms = 2000UL;
        if (color == 0u && on_ms == 0UL && off_ms == 0UL) {
            continue;
        }
        out_steps[count].color_mask = color;
        out_steps[count].on_ms = (uint16_t)on_ms;
        out_steps[count].off_ms = (uint16_t)off_ms;
        total_ms += on_ms + off_ms;
        count++;
    }

    if (count == 0u || total_ms == 0UL) {
        out_steps[0].color_mask = LED_MASK_BLUE;
        out_steps[0].on_ms = 150u;
        out_steps[0].off_ms = 150u;
        return 1u;
    }
    return count;
}
