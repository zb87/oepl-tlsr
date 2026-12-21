#include "battery.h"

#include "board_config.h"
#include "platform/chip_8258/adc.h"
#include "platform/chip_8258/gpio.h"
#include "platform/chip_8258/pm.h"
#include "platform/chip_8258/register.h"

RAM static uint16_t s_cached_mv = 0;
RAM static uint32_t s_last_sample_32k = 0;

uint16_t battery_measure_mv(void) {
    uint8_t prev_en1 = reg_clk_en1;
    uint8_t prev_en2 = reg_clk_en2;
    reg_clk_en1 |= FLD_CLK1_DMA_EN;
    reg_clk_en2 |= FLD_CLK2_DFIFO_EN;
    adc_init();
    adc_vbat_init(GPIO_VBAT);
    adc_power_on_sar_adc(1);
    uint16_t mv = (uint16_t)adc_sample_and_get_result();
    adc_power_on_sar_adc(0);
    adc_enable_clk_24m_to_sar_adc(0);
    adc_set_ain_pre_scaler(ADC_PRESCALER_1);
    gpio_set_output_en(GPIO_VBAT, 0);
    gpio_write(GPIO_VBAT, 0);
    if (!(prev_en1 & FLD_CLK1_DMA_EN)) {
        reg_clk_en1 &= ~FLD_CLK1_DMA_EN;
    }
    if (!(prev_en2 & FLD_CLK2_DFIFO_EN)) {
        reg_clk_en2 &= ~FLD_CLK2_DFIFO_EN;
    }

    if (mv < 1800) mv = 1800;
    if (mv > 3600) mv = 3600;

    s_cached_mv = mv;
    s_last_sample_32k = pm_get_32k_tick();
    return mv;
}

void battery_init(void) {
    if (s_cached_mv == 0) {
        battery_measure_mv();
    }
}

uint16_t battery_get_mv(void) {
    uint32_t now = pm_get_32k_tick();
    // Re-sample at most once every hour (3600s * 32000 ticks/s)
    if (s_cached_mv == 0 || (uint32_t)(now - s_last_sample_32k) >= (3600UL * 32000UL)) {
        return battery_measure_mv();
    }
    return s_cached_mv;
}
