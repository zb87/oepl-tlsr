#include "led.h"
#include "led_pattern.h"

#include "board_config.h"
#include "platform/chip_8258/clock.h"
#include "platform/chip_8258/gpio.h"
#include "platform/chip_8258/irq.h"
#include "platform/chip_8258/pm.h"
#include "platform/chip_8258/timer.h"
#include "platform/chip_8258/watchdog.h"

RAM static uint8_t s_led_state = 0;

void led_set(uint8_t mask) {
    s_led_state = mask & LED_ALL;

    gpio_write(GPIO_LED_RED, (s_led_state & LED_RED) ? 0 : 1);
    gpio_set_func(GPIO_LED_RED, AS_GPIO);
    gpio_set_output_en(GPIO_LED_RED, 1);

    gpio_write(GPIO_LED_GREEN, (s_led_state & LED_GREEN) ? 0 : 1);
    gpio_set_func(GPIO_LED_GREEN, AS_GPIO);
    gpio_set_output_en(GPIO_LED_GREEN, 1);

#ifdef LED_BLUE_SHARED_SWS
    if (s_led_state & LED_BLUE) {
        gpio_write(GPIO_LED_BLUE, 0);
        gpio_set_func(GPIO_LED_BLUE, AS_GPIO);
        gpio_set_output_en(GPIO_LED_BLUE, 1);
        gpio_set_input_en(GPIO_LED_BLUE, 0);
    } else {
        gpio_write(GPIO_LED_BLUE, 1);
        gpio_set_output_en(GPIO_LED_BLUE, 0);
        gpio_set_func(GPIO_LED_BLUE, AS_SWIRE);
        gpio_set_input_en(GPIO_LED_BLUE, 1);
    }
#else
    gpio_write(GPIO_LED_BLUE, (s_led_state & LED_BLUE) ? 0 : 1);
    gpio_set_func(GPIO_LED_BLUE, AS_GPIO);
    gpio_set_output_en(GPIO_LED_BLUE, 1);
    gpio_set_input_en(GPIO_LED_BLUE, 0);
#endif
}

uint8_t led_get_state(void) {
    return s_led_state;
}

void led_init(void) {
    gpio_setup_up_down_resistor(GPIO_LED_RED, PM_PIN_PULLUP_1M);
    gpio_write(GPIO_LED_RED, 1);
    gpio_set_func(GPIO_LED_RED, AS_GPIO);
    gpio_set_output_en(GPIO_LED_RED, 1);
    gpio_set_input_en(GPIO_LED_RED, 0);

    gpio_setup_up_down_resistor(GPIO_LED_GREEN, PM_PIN_PULLUP_1M);
    gpio_write(GPIO_LED_GREEN, 1);
    gpio_set_func(GPIO_LED_GREEN, AS_GPIO);
    gpio_set_output_en(GPIO_LED_GREEN, 1);
    gpio_set_input_en(GPIO_LED_GREEN, 0);

#ifdef LED_BLUE_SHARED_SWS
    gpio_setup_up_down_resistor(GPIO_LED_BLUE, PM_PIN_PULLUP_1M);
    gpio_write(GPIO_LED_BLUE, 1);
    gpio_set_output_en(GPIO_LED_BLUE, 0);
    gpio_set_func(GPIO_LED_BLUE, AS_SWIRE);
    gpio_set_input_en(GPIO_LED_BLUE, 1);
#else
    gpio_setup_up_down_resistor(GPIO_LED_BLUE, PM_PIN_PULLUP_1M);
    gpio_write(GPIO_LED_BLUE, 1);
    gpio_set_func(GPIO_LED_BLUE, AS_GPIO);
    gpio_set_output_en(GPIO_LED_BLUE, 1);
    gpio_set_input_en(GPIO_LED_BLUE, 0);
#endif

    s_led_state = 0;
}

void led_restore_retention(void) {
    if (s_led_state == 0) {
        return;
    }
    led_set(s_led_state);
}

void led_on(led_color_t color) {
    led_set(s_led_state | (uint8_t)color);
}

void led_off(led_color_t color) {
    led_set(s_led_state & ~((uint8_t)color));
}

void led_blink(led_color_t color, uint32_t duration_ms) {
    uint8_t prev = s_led_state;
    led_on(color);
    WaitMs(duration_ms);
    led_set(prev);
}

static void delay_ms_wdt(uint32_t ms) {
    while (ms > 0) {
        wd_clear();
        uint32_t step = (ms > 1000) ? 1000 : ms;
        if (step >= 5) {
            uint32_t wake_tick = (uint32_t)clock_time() + step * CLOCK_16M_SYS_TIMER_CLK_1MS;
            unsigned char r = irq_disable();
            cpu_sleep_wakeup(SUSPEND_MODE, PM_WAKEUP_TIMER, wake_tick);
            irq_restore(r);
        } else {
            WaitMs(step);
        }
        ms -= step;
    }
}

// OEPL LED flash pattern format:
// - If 12 bytes: [mode(1), brightness(1), color1(1), dur1_100ms(1), delay1_100ms(1),
//                 color2(1), dur2_100ms(1), delay2_100ms(1), color3(1), dur3_100ms(1), delay3_100ms(1), repeats(1)]
// - Color encoding: bits 0..2 or standard OEPL RGB nibble (1=R, 2=G, 3=Y, 4=B, 5=M, 6=C, 7=W)
// - Always keeps flashing by repeating the parsed pattern until LED_FLASH_DURATION_MS (15s) elapses.
void led_run_oepl_pattern(const uint8_t *pattern, size_t len) {
    uint8_t prev = s_led_state;
    led_flash_step_t steps[3];
    size_t step_count = led_parse_oepl_steps(pattern, len, steps);

    uint32_t remaining = LED_FLASH_DURATION_MS;
    while (remaining > 0UL) {
        for (size_t s = 0; s < step_count && remaining > 0UL; s++) {
            uint32_t on_ms = (steps[s].on_ms > remaining) ? remaining : steps[s].on_ms;
            if (on_ms > 0UL) {
                led_set(steps[s].color_mask);
                delay_ms_wdt(on_ms);
                remaining -= on_ms;
            }
            if (remaining == 0UL) {
                break;
            }
            uint32_t off_ms = (steps[s].off_ms > remaining) ? remaining : steps[s].off_ms;
            led_set(LED_NONE);
            if (off_ms > 0UL) {
                delay_ms_wdt(off_ms);
                remaining -= off_ms;
            }
        }
    }

    led_set(prev);
    wd_clear();
}
