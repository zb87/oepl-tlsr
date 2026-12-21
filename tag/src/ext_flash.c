#include "ext_flash.h"

#if EXT_FLASH_ENABLED

#include <stddef.h>
#include "led.h"
#include "platform/chip_8258/clock.h"
#include "platform/chip_8258/gpio.h"
#include "platform/chip_8258/register.h"
#include "platform/chip_8258/spi.h"
#include "platform/chip_8258/timer.h"
#include "platform/chip_8258/watchdog.h"

#define EXT_FLASH_CMD_WREN      0x06U
#define EXT_FLASH_CMD_RDSR1     0x05U
#define EXT_FLASH_CMD_READ      0x03U
#define EXT_FLASH_CMD_PP        0x02U
#define EXT_FLASH_CMD_SE_4K     0x20U
#define EXT_FLASH_CMD_JEDEC_ID  0x9FU
#define EXT_FLASH_CMD_DPD       0xB9U
#define EXT_FLASH_CMD_REL_DPD   0xABU

RAM static bool s_ext_flash_present = false;
RAM static bool s_ext_flash_awake = false;

static void configure_spi_pins(void) {
    reg_clk_en0 |= FLD_CLK0_SPI_EN;

    spi_master_init(SPI_CLK_2M, SPI_MODE0);
    spi_master_gpio_set(EXT_FLASH_SPI_GROUP);
    spi_masterCSpin_select(EXT_FLASH_CS_PIN);
    // spi_master_gpio_set(B6B7D2D7) sets PD2 as CS, which clobbers LED_BLUE on Endor-0750
    led_set(led_get_state());
}

void ext_flash_wake(void) {
    if (s_ext_flash_awake) return;
    configure_spi_pins();
    uint8_t cmd = EXT_FLASH_CMD_REL_DPD;
    spi_write(&cmd, 1, NULL, 0, EXT_FLASH_CS_PIN);
    WaitUs(50);
    s_ext_flash_awake = true;
}

static void ext_flash_wait_wip(void) {
    uint8_t cmd = EXT_FLASH_CMD_RDSR1;
    uint8_t sr = 0;
    for (uint32_t i = 0; i < 100000UL; i++) {
        if ((i & 0xFFUL) == 0UL) wd_clear();
        spi_read(&cmd, 1, &sr, 1, EXT_FLASH_CS_PIN);
        if ((sr & 0x01U) == 0U) break;
        WaitUs(10);
    }
}

static void ext_flash_write_enable(void) {
    uint8_t cmd = EXT_FLASH_CMD_WREN;
    spi_write(&cmd, 1, NULL, 0, EXT_FLASH_CS_PIN);
}

void ext_flash_init(void) {
    s_ext_flash_awake = false;
    ext_flash_wake();

    uint8_t cmd = EXT_FLASH_CMD_JEDEC_ID;
    uint8_t id[3] = {0, 0, 0};
    spi_read(&cmd, 1, id, sizeof(id), EXT_FLASH_CS_PIN);
    s_ext_flash_present = (id[0] != 0x00U && id[0] != 0xFFU);

    if (s_ext_flash_present) {
        uint8_t rdsr = EXT_FLASH_CMD_RDSR1;
        uint8_t sr1 = 0;
        spi_read(&rdsr, 1, &sr1, 1, EXT_FLASH_CS_PIN);
        if (sr1 & 0x7CU) {
            ext_flash_write_enable();
            uint8_t wrsr[2] = {0x01U, 0x00U};
            spi_write(wrsr, sizeof(wrsr), NULL, 0, EXT_FLASH_CS_PIN);
            ext_flash_wait_wip();
        }
    }

    ext_flash_sleep();
}

bool ext_flash_is_present(void) {
    return s_ext_flash_present;
}

void ext_flash_read(uint32_t addr, uint32_t len, uint8_t *buf) {
    if (!s_ext_flash_present || !buf || len == 0UL) return;
    ext_flash_wake();

    while (len > 0UL) {
        uint32_t chunk = (len > 1024UL) ? 1024UL : len;
        uint8_t cmd[4] = {
            EXT_FLASH_CMD_READ,
            (uint8_t)(addr >> 16),
            (uint8_t)(addr >> 8),
            (uint8_t)addr,
        };
        spi_read(cmd, sizeof(cmd), buf, (int)chunk, EXT_FLASH_CS_PIN);
        addr += chunk;
        buf += chunk;
        len -= chunk;
    }
}

void ext_flash_erase_sector(uint32_t addr) {
    if (!s_ext_flash_present) return;
    ext_flash_wake();
    ext_flash_write_enable();

    uint8_t cmd[4] = {
        EXT_FLASH_CMD_SE_4K,
        (uint8_t)(addr >> 16),
        (uint8_t)(addr >> 8),
        (uint8_t)addr,
    };
    spi_write(cmd, sizeof(cmd), NULL, 0, EXT_FLASH_CS_PIN);
    ext_flash_wait_wip();
}

void ext_flash_write(uint32_t addr, uint32_t len, const uint8_t *buf) {
    if (!s_ext_flash_present || !buf || len == 0UL) return;
    ext_flash_wake();

    while (len > 0UL) {
        uint32_t page_rem = 256UL - (addr & 0xFFUL);
        uint32_t chunk = (len < page_rem) ? len : page_rem;
        ext_flash_write_enable();

        uint8_t cmd[4] = {
            EXT_FLASH_CMD_PP,
            (uint8_t)(addr >> 16),
            (uint8_t)(addr >> 8),
            (uint8_t)addr,
        };
        spi_write(cmd, sizeof(cmd), (unsigned char *)buf, (int)chunk, EXT_FLASH_CS_PIN);
        ext_flash_wait_wip();

        addr += chunk;
        buf += chunk;
        len -= chunk;
    }
}

void ext_flash_sleep(void) {
    if (!s_ext_flash_awake) return;

    ext_flash_wait_wip();
    uint8_t cmd_dpd = EXT_FLASH_CMD_DPD;
    spi_write(&cmd_dpd, 1, NULL, 0, EXT_FLASH_CS_PIN);
    WaitUs(20);

    // Keep CS# HIGH via 1M pull-up and output driver
    gpio_write(EXT_FLASH_CS_PIN, 1);
    gpio_set_func(EXT_FLASH_CS_PIN, AS_GPIO);
    gpio_set_output_en(EXT_FLASH_CS_PIN, 1);
    gpio_set_input_en(EXT_FLASH_CS_PIN, 0);
    gpio_setup_up_down_resistor(EXT_FLASH_CS_PIN, PM_PIN_PULLUP_1M);

    // Float SPI data/clock lines to prevent standby current leakage
    gpio_set_func(GPIO_PB6, AS_GPIO);
    gpio_set_output_en(GPIO_PB6, 0);
    gpio_set_input_en(GPIO_PB6, 0);
    gpio_setup_up_down_resistor(GPIO_PB6, PM_PIN_UP_DOWN_FLOAT);

    gpio_set_func(GPIO_PB7, AS_GPIO);
    gpio_set_output_en(GPIO_PB7, 0);
    gpio_set_input_en(GPIO_PB7, 0);
    gpio_setup_up_down_resistor(GPIO_PB7, PM_PIN_UP_DOWN_FLOAT);

    gpio_set_func(GPIO_PD7, AS_GPIO);
    gpio_set_output_en(GPIO_PD7, 0);
    gpio_set_input_en(GPIO_PD7, 0);
    gpio_setup_up_down_resistor(GPIO_PD7, PM_PIN_UP_DOWN_FLOAT);

    led_set(led_get_state());
    reg_clk_en0 &= ~FLD_CLK0_SPI_EN;
    s_ext_flash_awake = false;
}

#endif // EXT_FLASH_ENABLED
