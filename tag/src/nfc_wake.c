#include "nfc_wake.h"

#include <string.h>
#include "board_config.h"
#include "platform/chip_8258/gpio.h"
#include "platform/chip_8258/i2c.h"
#include "platform/chip_8258/irq.h"
#include "platform/chip_8258/pm.h"
#include "platform/chip_8258/register.h"
#include "platform/chip_8258/timer.h"

#define FM11_REG_USER_CFG0      0xFFE0
#define FM11_REG_USER_CFG1      0xFFE1
#define FM11_REG_USER_CFG2      0xFFE2
#define FM11_REG_RESET_SILENCE  0xFFE6
#define FM11_REG_FIFO_CLEAR     0xFFF1
#define FM11_REG_MAIN_IRQ       0xFFF7
#define FM11_REG_MAIN_IRQ_MASK  0xFFFA
#define FM11_REG_FIFO_IRQ_MASK  0xFFFB
#define FM11_REG_AUX_IRQ_MASK   0xFFFC
#define FM11_EEPROM_USER_CFG    0x0390
#define FM11_EEPROM_USER_DEF    0x0394

RAM static bool s_nfc_present = false;
RAM static bool s_nfc_probed = false;
RAM static uint8_t s_i2c_addr = 0xAE;

static inline void nfc_cs_low(void) {
#ifdef GPIO_NFC_CS
    gpio_write(GPIO_NFC_CS, 0);
    WaitUs(50);
#endif
}

static inline void nfc_cs_high(void) {
#ifdef GPIO_NFC_CS
    gpio_write(GPIO_NFC_CS, 1);
    WaitUs(10);
#endif
}

static void nfc_cs_config_active(void) {
#ifdef GPIO_NFC_CS
    gpio_write(GPIO_NFC_CS, 1);
    gpio_set_func(GPIO_NFC_CS, AS_GPIO);
    gpio_set_output_en(GPIO_NFC_CS, 1);
    gpio_set_input_en(GPIO_NFC_CS, 0);
    gpio_setup_up_down_resistor(GPIO_NFC_CS, PM_PIN_PULLUP_1M);
#endif
}

static void nfc_cs_config_idle(void) {
#ifdef GPIO_NFC_CS
    gpio_write(GPIO_NFC_CS, 1);
    gpio_set_func(GPIO_NFC_CS, AS_GPIO);
    gpio_set_output_en(GPIO_NFC_CS, 0);
    gpio_set_input_en(GPIO_NFC_CS, 0);
    gpio_setup_up_down_resistor(GPIO_NFC_CS, PM_PIN_PULLUP_1M);
#endif
}

static void nfc_i2c_init(void) {
    reg_clk_en0 |= FLD_CLK0_I2C_EN;
    i2c_gpio_set(NFC_I2C_GROUP);
    i2c_master_init((unsigned char)(CLOCK_SYS_CLOCK_HZ / (4 * NFC_I2C_CLOCK)));
    i2c_set_id(s_i2c_addr);
}

static void nfc_i2c_deinit(void) {
    gpio_set_func(GPIO_NFC_SDA, AS_GPIO);
    gpio_set_output_en(GPIO_NFC_SDA, 0);
    gpio_set_input_en(GPIO_NFC_SDA, 0);
    gpio_setup_up_down_resistor(GPIO_NFC_SDA, PM_PIN_UP_DOWN_FLOAT);

    gpio_set_func(GPIO_NFC_SCL, AS_GPIO);
    gpio_set_output_en(GPIO_NFC_SCL, 0);
    gpio_set_input_en(GPIO_NFC_SCL, 0);
    gpio_setup_up_down_resistor(GPIO_NFC_SCL, PM_PIN_UP_DOWN_FLOAT);

    reg_clk_en0 &= ~FLD_CLK0_I2C_EN;
}

static bool nfc_i2c_probe(uint8_t addr) {
    unsigned char r = irq_disable();
    i2c_set_id(addr);
    reg_i2c_ctrl = FLD_I2C_CMD_START | FLD_I2C_CMD_ID | FLD_I2C_CMD_STOP;
    uint32_t t = 10000;
    while ((reg_i2c_status & FLD_I2C_CMD_BUSY) && --t) {
    }
    bool ack = (t > 0) && !(reg_i2c_status & FLD_I2C_NAK);
    irq_restore(r);
    return ack;
}

static bool nfc_write_bytes(uint16_t reg_addr, const uint8_t *data, uint16_t len) {
    unsigned char r = irq_disable();
    i2c_set_id(s_i2c_addr);
    i2c_write_series(reg_addr, 2, (unsigned char *)data, len);
    bool ok = !(reg_i2c_status & FLD_I2C_NAK);
    irq_restore(r);
    return ok;
}

static void nfc_read_bytes(uint16_t reg_addr, uint8_t *data, uint16_t len) {
    unsigned char r = irq_disable();
    i2c_set_id(s_i2c_addr);
    i2c_read_series(reg_addr, 2, data, len);
    irq_restore(r);
}

static void nfc_write_reg(uint16_t reg_addr, uint8_t val) {
    nfc_cs_low();
    nfc_write_bytes(reg_addr, &val, 1);
    nfc_cs_high();
}

static void nfc_write_eeprom(uint16_t addr, const uint8_t *buf, uint8_t len) {
    while (len > 0) {
        uint8_t page_off = (uint8_t)(addr % 16);
        uint8_t chunk = (uint8_t)(16 - page_off);
        if (chunk > len) chunk = len;
        nfc_cs_low();
        bool ok = nfc_write_bytes(addr, buf, chunk);
        nfc_cs_high();
        if (!ok) return;
        WaitMs(10);
        addr += chunk;
        buf += chunk;
        len = (uint8_t)(len - chunk);
    }
}

static void nfc_clear_irq_internal(void) {
    uint8_t irqs[3] = {0};
    nfc_cs_low();
    nfc_read_bytes(FM11_REG_MAIN_IRQ, irqs, 3);
    uint8_t clr = 0xFF;
    nfc_write_bytes(FM11_REG_FIFO_CLEAR, &clr, 1);
    nfc_cs_high();
}

static void nfc_disable_low_leakage(void) {
    cpu_set_gpio_wakeup(GPIO_NFC_IRQ, Level_Low, 0);

    gpio_set_func(GPIO_NFC_IRQ, AS_GPIO);
    gpio_set_output_en(GPIO_NFC_IRQ, 0);
    gpio_set_input_en(GPIO_NFC_IRQ, 0);
    gpio_setup_up_down_resistor(GPIO_NFC_IRQ, PM_PIN_UP_DOWN_FLOAT);

    gpio_set_func(GPIO_NFC_SDA, AS_GPIO);
    gpio_set_output_en(GPIO_NFC_SDA, 0);
    gpio_set_input_en(GPIO_NFC_SDA, 0);
    gpio_setup_up_down_resistor(GPIO_NFC_SDA, PM_PIN_UP_DOWN_FLOAT);

    gpio_set_func(GPIO_NFC_SCL, AS_GPIO);
    gpio_set_output_en(GPIO_NFC_SCL, 0);
    gpio_set_input_en(GPIO_NFC_SCL, 0);
    gpio_setup_up_down_resistor(GPIO_NFC_SCL, PM_PIN_UP_DOWN_FLOAT);

#ifdef GPIO_NFC_CS
    gpio_set_func(GPIO_NFC_CS, AS_GPIO);
    gpio_set_output_en(GPIO_NFC_CS, 0);
    gpio_set_input_en(GPIO_NFC_CS, 0);
    gpio_setup_up_down_resistor(GPIO_NFC_CS, PM_PIN_UP_DOWN_FLOAT);
#endif
    reg_clk_en0 &= ~FLD_CLK0_I2C_EN;
}

bool nfc_wake_init(bool is_cold_boot) {
    if (!is_cold_boot && s_nfc_probed && !s_nfc_present) {
        return false;
    }

    nfc_i2c_init();
    nfc_cs_config_active();

    gpio_set_func(GPIO_NFC_IRQ, AS_GPIO);
    gpio_set_output_en(GPIO_NFC_IRQ, 0);
    gpio_set_input_en(GPIO_NFC_IRQ, 1);
    gpio_setup_up_down_resistor(GPIO_NFC_IRQ, PM_PIN_PULLUP_1M);

    if (is_cold_boot || !s_nfc_probed) {
        WaitMs(5);
        s_nfc_present = false;
        nfc_cs_low();
        if (nfc_i2c_probe(0xAE)) {
            s_i2c_addr = 0xAE;
            s_nfc_present = true;
        } else if (nfc_i2c_probe(0xA0)) {
            s_i2c_addr = 0xA0;
            s_nfc_present = true;
        }
        nfc_cs_high();
        s_nfc_probed = true;

        if (!s_nfc_present) {
            nfc_disable_low_leakage();
            return false;
        }

        // Ensure open-drain active-low IRQ and ISO14443-4 channel mode
        static const uint8_t target_cfg[4] = {0x91, 0x82, 0x98, 0x74};
        uint8_t cur_cfg[4] = {0};
        nfc_cs_low();
        nfc_read_bytes(FM11_EEPROM_USER_CFG, cur_cfg, 4);
        nfc_cs_high();
        if (memcmp(cur_cfg, target_cfg, 4) != 0) {
            nfc_write_eeprom(FM11_EEPROM_USER_CFG, target_cfg, 4);
            nfc_write_eeprom(FM11_EEPROM_USER_DEF, target_cfg, 4);
            nfc_write_reg(FM11_REG_RESET_SILENCE, 0x55);
            WaitMs(15);
        }

        nfc_write_reg(FM11_REG_RESET_SILENCE, 0xCC);
        nfc_write_reg(FM11_REG_USER_CFG0, target_cfg[0]);
        nfc_write_reg(FM11_REG_USER_CFG1, target_cfg[1]);
        nfc_write_reg(FM11_REG_USER_CFG2, target_cfg[2]);

        // Unmask RxDone (bit 4 -> 0xEF) so phone tap pulls NFC_IRQ LOW
        nfc_write_reg(FM11_REG_MAIN_IRQ_MASK, 0xEF);
        nfc_write_reg(FM11_REG_FIFO_IRQ_MASK, 0xFF);
        nfc_write_reg(FM11_REG_AUX_IRQ_MASK, 0xFF);
        nfc_clear_irq_internal();
    }

    nfc_cs_config_idle();
    nfc_i2c_deinit();
    cpu_set_gpio_wakeup(GPIO_NFC_IRQ, Level_Low, s_nfc_present ? 1 : 0);
    return s_nfc_present;
}

bool nfc_wake_is_present(void) {
    return s_nfc_present;
}

bool nfc_wake_check_and_clear(void) {
    if (!s_nfc_present) return false;

    // gpio_init(0) clears IRQ IE on retention wake; re-enable IE before reading pin
    gpio_set_func(GPIO_NFC_IRQ, AS_GPIO);
    gpio_set_output_en(GPIO_NFC_IRQ, 0);
    gpio_set_input_en(GPIO_NFC_IRQ, 1);
    gpio_setup_up_down_resistor(GPIO_NFC_IRQ, PM_PIN_PULLUP_1M);
    WaitUs(5);

    if (gpio_read(GPIO_NFC_IRQ) != 0) return false;

    nfc_cs_config_active();
    nfc_i2c_init();
    nfc_clear_irq_internal();
    nfc_cs_config_idle();
    nfc_i2c_deinit();
    return true;
}

void nfc_wake_arm_sleep(void) {
    if (!s_nfc_present) return;
    nfc_i2c_deinit();
    nfc_cs_config_idle();
    gpio_set_func(GPIO_NFC_IRQ, AS_GPIO);
    gpio_set_output_en(GPIO_NFC_IRQ, 0);
    gpio_set_input_en(GPIO_NFC_IRQ, 1);
    gpio_setup_up_down_resistor(GPIO_NFC_IRQ, PM_PIN_PULLUP_1M);
    cpu_set_gpio_wakeup(GPIO_NFC_IRQ, Level_Low, 1);
}
