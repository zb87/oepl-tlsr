#include "epd_spi.h"

#include "proj/common/compiler.h"
#include "platform/chip_8258/clock.h"
#include "platform/chip_8258/irq.h"
#include "platform/chip_8258/pm.h"
#include "platform/chip_8258/register.h"
#include "platform/chip_8258/timer.h"
#include "platform/chip_8258/watchdog.h"

void EPD_init_pins(void) {
    gpio_set_func(GPIO_EPD_RESET, AS_GPIO);
    gpio_set_output_en(GPIO_EPD_RESET, 1);
    gpio_set_input_en(GPIO_EPD_RESET, 0);
    gpio_setup_up_down_resistor(GPIO_EPD_RESET, PM_PIN_PULLUP_1M);
    gpio_write(GPIO_EPD_RESET, 1);

    gpio_set_func(GPIO_EPD_DC, AS_GPIO);
    gpio_set_output_en(GPIO_EPD_DC, 1);
    gpio_set_input_en(GPIO_EPD_DC, 0);
    gpio_setup_up_down_resistor(GPIO_EPD_DC, PM_PIN_PULLUP_1M);

    gpio_set_func(GPIO_EPD_BUSY, AS_GPIO);
    gpio_set_output_en(GPIO_EPD_BUSY, 0);
    gpio_set_input_en(GPIO_EPD_BUSY, 1);
    gpio_setup_up_down_resistor(GPIO_EPD_BUSY, EPD_BUSY_PULL_MODE);

    gpio_set_func(GPIO_EPD_CS, AS_GPIO);
    gpio_set_output_en(GPIO_EPD_CS, 1);
    gpio_set_input_en(GPIO_EPD_CS, 0);
    gpio_setup_up_down_resistor(GPIO_EPD_CS, PM_PIN_PULLUP_1M);
    gpio_write(GPIO_EPD_CS, 1);

    gpio_set_func(GPIO_EPD_CLK, AS_GPIO);
    gpio_set_output_en(GPIO_EPD_CLK, 1);
    gpio_set_input_en(GPIO_EPD_CLK, 0);
    gpio_setup_up_down_resistor(GPIO_EPD_CLK, PM_PIN_PULLUP_1M);
#if EPD_SPI_CLK_IDLE_LOW
    gpio_write(GPIO_EPD_CLK, 0);
#endif

    gpio_set_func(GPIO_EPD_MOSI, AS_GPIO);
    gpio_set_output_en(GPIO_EPD_MOSI, 1);
    gpio_set_input_en(GPIO_EPD_MOSI, 0);
    gpio_setup_up_down_resistor(GPIO_EPD_MOSI, PM_PIN_PULLUP_1M);

#ifdef GPIO_EPD_PWR_ENABLE
    gpio_set_func(GPIO_EPD_PWR_ENABLE, AS_GPIO);
    gpio_set_output_en(GPIO_EPD_PWR_ENABLE, 1);
    gpio_set_input_en(GPIO_EPD_PWR_ENABLE, 0);
    EPD_POWER_OFF();
#endif
}

void EPD_isolate_pins(void) {
    gpio_set_func(GPIO_EPD_BUSY, AS_GPIO);
    gpio_set_output_en(GPIO_EPD_BUSY, 0);
    gpio_set_input_en(GPIO_EPD_BUSY, 0);
    gpio_setup_up_down_resistor(GPIO_EPD_BUSY, PM_PIN_UP_DOWN_FLOAT);

#ifdef GPIO_EPD_PWR_ENABLE
    gpio_setup_up_down_resistor(GPIO_EPD_PWR_ENABLE, EPD_PWR_OFF_PULL_MODE);
    gpio_setup_up_down_resistor(GPIO_EPD_RESET, PM_PIN_UP_DOWN_FLOAT);
    gpio_setup_up_down_resistor(GPIO_EPD_DC,    PM_PIN_UP_DOWN_FLOAT);
    gpio_setup_up_down_resistor(GPIO_EPD_CS,    PM_PIN_UP_DOWN_FLOAT);
    gpio_setup_up_down_resistor(GPIO_EPD_CLK,   PM_PIN_UP_DOWN_FLOAT);
    gpio_setup_up_down_resistor(GPIO_EPD_MOSI,  PM_PIN_UP_DOWN_FLOAT);

    gpio_set_input_en(GPIO_EPD_RESET, 0);
    gpio_set_input_en(GPIO_EPD_DC, 0);
    gpio_set_input_en(GPIO_EPD_CS, 0);
    gpio_set_input_en(GPIO_EPD_CLK, 0);
    gpio_set_input_en(GPIO_EPD_MOSI, 0);

    gpio_write(GPIO_EPD_RESET, 0);
    gpio_write(GPIO_EPD_DC, 0);
    gpio_write(GPIO_EPD_CS, 0);
    gpio_write(GPIO_EPD_CLK, 0);
    gpio_write(GPIO_EPD_MOSI, 0);
#else
    // Always-powered EPD (Endor-0420/0750): keep RESET# & CS# weakly pulled HIGH
    // so MCU deep sleep never produces a LOW->HIGH edge that wakes the EPD from Deep Sleep.
    gpio_write(GPIO_EPD_RESET, 1);
    gpio_set_output_en(GPIO_EPD_RESET, 0);
    gpio_set_input_en(GPIO_EPD_RESET, 0);
    gpio_setup_up_down_resistor(GPIO_EPD_RESET, PM_PIN_PULLUP_1M);

    gpio_write(GPIO_EPD_CS, 1);
    gpio_set_output_en(GPIO_EPD_CS, 0);
    gpio_set_input_en(GPIO_EPD_CS, 0);
    gpio_setup_up_down_resistor(GPIO_EPD_CS, PM_PIN_PULLUP_1M);

    gpio_set_output_en(GPIO_EPD_DC, 0);
    gpio_set_input_en(GPIO_EPD_DC, 0);
    gpio_setup_up_down_resistor(GPIO_EPD_DC, PM_PIN_UP_DOWN_FLOAT);

    gpio_set_output_en(GPIO_EPD_CLK, 0);
    gpio_set_input_en(GPIO_EPD_CLK, 0);
    gpio_setup_up_down_resistor(GPIO_EPD_CLK, PM_PIN_UP_DOWN_FLOAT);

    gpio_set_output_en(GPIO_EPD_MOSI, 0);
    gpio_set_input_en(GPIO_EPD_MOSI, 0);
    gpio_setup_up_down_resistor(GPIO_EPD_MOSI, PM_PIN_UP_DOWN_FLOAT);
#endif
}

void EPD_restore_retention_pins(void) {
#ifdef GPIO_EPD_PWR_ENABLE
    gpio_write(GPIO_EPD_PWR_ENABLE, 0);
    gpio_set_func(GPIO_EPD_PWR_ENABLE, AS_GPIO);
    gpio_set_output_en(GPIO_EPD_PWR_ENABLE, 1);
    gpio_set_input_en(GPIO_EPD_PWR_ENABLE, 0);
    gpio_setup_up_down_resistor(GPIO_EPD_PWR_ENABLE, EPD_PWR_ON_PULL_MODE);
#endif

    // Latch HIGH before enabling output drivers so retention wakeups never pulse RESET# or CS# LOW
    gpio_write(GPIO_EPD_RESET, 1);
    gpio_set_func(GPIO_EPD_RESET, AS_GPIO);
    gpio_set_output_en(GPIO_EPD_RESET, 1);
    gpio_setup_up_down_resistor(GPIO_EPD_RESET, PM_PIN_PULLUP_1M);

    gpio_write(GPIO_EPD_CS, 1);
    gpio_set_func(GPIO_EPD_CS, AS_GPIO);
    gpio_set_output_en(GPIO_EPD_CS, 1);
    gpio_setup_up_down_resistor(GPIO_EPD_CS, PM_PIN_PULLUP_1M);

    gpio_set_func(GPIO_EPD_BUSY, AS_GPIO);
    gpio_set_output_en(GPIO_EPD_BUSY, 0);
    gpio_set_input_en(GPIO_EPD_BUSY, 1);
    gpio_setup_up_down_resistor(GPIO_EPD_BUSY, EPD_BUSY_PULL_MODE);
}

_attribute_ram_code_ void EPD_SPI_Write(uint8_t value) {
    uint8_t bit_clk = GPIO_EPD_CLK & 0xff;
    uint8_t bit_mosi = GPIO_EPD_MOSI & 0xff;

    if ((GPIO_EPD_CLK & 0xff00) == (GPIO_EPD_MOSI & 0xff00)) {
        volatile uint8_t *p_out = &reg_gpio_out(GPIO_EPD_CLK);
        for (uint8_t i = 0; i < 8; i++) {
            if (value & 0x80) {
                *p_out = (uint8_t)((*p_out & ~bit_clk) | bit_mosi);
            } else {
                *p_out = (uint8_t)(*p_out & ~(bit_clk | bit_mosi));
            }
            value <<= 1;
            *p_out |= bit_clk;
#if EPD_SPI_CLK_IDLE_LOW
            *p_out &= ~bit_clk;
#endif
        }
    } else {
        volatile uint8_t *p_clk = &reg_gpio_out(GPIO_EPD_CLK);
        volatile uint8_t *p_mosi = &reg_gpio_out(GPIO_EPD_MOSI);
        for (uint8_t i = 0; i < 8; i++) {
            *p_clk &= ~bit_clk;
            if (value & 0x80) {
                *p_mosi |= bit_mosi;
            } else {
                *p_mosi &= ~bit_mosi;
            }
            value <<= 1;
            *p_clk |= bit_clk;
#if EPD_SPI_CLK_IDLE_LOW
            *p_clk &= ~bit_clk;
#endif
        }
    }
}

uint8_t EPD_SPI_read(void) {
    uint8_t value = 0;

    gpio_set_output_en(GPIO_EPD_MOSI, 0);
    gpio_set_input_en(GPIO_EPD_MOSI, 1);
    gpio_write(GPIO_EPD_CS, 0);
    EPD_ENABLE_WRITE_DATA();

    for (uint8_t i = 0; i < 8; i++) {
        gpio_write(GPIO_EPD_CLK, 0);
        gpio_write(GPIO_EPD_CLK, 1);
        value = (uint8_t)((value << 1) | (gpio_read(GPIO_EPD_MOSI) ? 1 : 0));
    }
#if EPD_SPI_CLK_IDLE_LOW
    gpio_write(GPIO_EPD_CLK, 0);
#endif

    gpio_set_output_en(GPIO_EPD_MOSI, 1);
    gpio_set_input_en(GPIO_EPD_MOSI, 0);
    gpio_write(GPIO_EPD_CS, 1);
    return value;
}

void EPD_WriteCmd(uint8_t cmd) {
#if EPD_SPI_HOLD_CS_LOW
    gpio_write(GPIO_EPD_CS, 1);
    gpio_write(GPIO_EPD_CS, 0);
    gpio_write(GPIO_EPD_CLK, 0);
    EPD_ENABLE_WRITE_CMD();
    EPD_SPI_Write(cmd);
#else
    gpio_write(GPIO_EPD_CS, 0);
    EPD_ENABLE_WRITE_CMD();
    EPD_SPI_Write(cmd);
    gpio_write(GPIO_EPD_CS, 1);
#endif
}

void EPD_WriteData(uint8_t data) {
#if EPD_SPI_HOLD_CS_LOW
    gpio_write(GPIO_EPD_CLK, 0);
    EPD_ENABLE_WRITE_DATA();
    EPD_SPI_Write(data);
#else
    gpio_write(GPIO_EPD_CS, 0);
    EPD_ENABLE_WRITE_DATA();
    EPD_SPI_Write(data);
    gpio_write(GPIO_EPD_CS, 1);
#endif
}

void EPD_WriteCmdBuf(uint8_t cmd, const uint8_t *buf, uint16_t len) {
    EPD_WriteCmd(cmd);
    for (uint16_t i = 0; i < len; i++) {
        EPD_WriteData(buf[i]);
    }
}

void epd_delay_ms(uint32_t ms) {
    if (ms >= 5UL) {
        uint32_t rem = ms;
        while (rem > 0UL) {
            wd_clear();
            uint32_t chunk = (rem > 1000UL) ? 1000UL : rem;
            if (chunk >= 5UL) {
                uint32_t sleep_ticks = (chunk - 1UL) * CLOCK_16M_SYS_TIMER_CLK_1MS;
                unsigned char r = irq_disable();
                cpu_sleep_wakeup(SUSPEND_MODE, PM_WAKEUP_TIMER, (uint32_t)clock_time() + sleep_ticks);
                irq_restore(r);
            } else {
                sleep_us(chunk * 1000UL);
            }
            rem -= chunk;
        }
        return;
    }
    uint32_t start = (uint32_t)clock_time();
    while (!clock_time_exceed(start, ms * 1000UL)) {
        wd_clear();
        sleep_us(500);
    }
}

void EPD_CheckStatus(int max_ms) {
    uint32_t start = (uint32_t)clock_time();
    epd_delay_ms(1);
    while (EPD_IS_BUSY()) {
        wd_clear();
        if (clock_time_exceed(start, (uint32_t)max_ms * 1000UL)) {
            return;
        }
        sleep_us(1000);
    }
}
