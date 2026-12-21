#ifndef _EPD_SPI_H_
#define _EPD_SPI_H_

#include <stdint.h>
#include "board_config.h"
#include "epd_drivers.h"
#include "platform/chip_8258/gpio.h"

#ifdef GPIO_EPD_PWR_ENABLE
#define EPD_POWER_ON() do { \
    gpio_set_output_en(GPIO_EPD_PWR_ENABLE, 1); \
    gpio_setup_up_down_resistor(GPIO_EPD_PWR_ENABLE, EPD_PWR_ON_PULL_MODE); \
    gpio_write(GPIO_EPD_PWR_ENABLE, 0); \
} while (0)

#if EPD_PWR_OFF_DISABLE_OUTPUT
#define EPD_POWER_OFF() do { \
    gpio_write(GPIO_EPD_PWR_ENABLE, 1); \
    gpio_set_output_en(GPIO_EPD_PWR_ENABLE, 0); \
    gpio_setup_up_down_resistor(GPIO_EPD_PWR_ENABLE, EPD_PWR_OFF_PULL_MODE); \
} while (0)
#else
#define EPD_POWER_OFF() do { \
    gpio_setup_up_down_resistor(GPIO_EPD_PWR_ENABLE, EPD_PWR_OFF_PULL_MODE); \
    gpio_write(GPIO_EPD_PWR_ENABLE, 1); \
} while (0)
#endif
#else
#define EPD_POWER_ON()  do {} while (0)
#define EPD_POWER_OFF() do {} while (0)
#endif

#define EPD_ENABLE_WRITE_CMD()    gpio_write(GPIO_EPD_DC, 0)
#define EPD_ENABLE_WRITE_DATA()   gpio_write(GPIO_EPD_DC, 1)

#if EPD_BUSY_ACTIVE_HIGH
#define EPD_IS_BUSY()             (gpio_read(GPIO_EPD_BUSY) != 0)
#define EPD_BUSY_WAKEUP_LEVEL     Level_Low
#else
#define EPD_IS_BUSY()             (!gpio_read(GPIO_EPD_BUSY))
#define EPD_BUSY_WAKEUP_LEVEL     Level_High
#endif

void EPD_init_pins(void);
void EPD_isolate_pins(void);
void EPD_restore_retention_pins(void);
void EPD_SPI_Write(uint8_t value);
uint8_t EPD_SPI_read(void);
void EPD_WriteCmd(uint8_t cmd);
void EPD_WriteData(uint8_t data);
void EPD_WriteCmdBuf(uint8_t cmd, const uint8_t *buf, uint16_t len);
void EPD_CheckStatus(int max_ms);
void epd_delay_ms(uint32_t ms);

#endif // _EPD_SPI_H_
