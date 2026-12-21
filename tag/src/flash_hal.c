#include "flash_hal.h"

#include "platform/chip_8258/flash.h"
#include "platform/chip_8258/irq.h"
#include "platform/chip_8258/spi_i.h"
#include "platform/chip_8258/timer.h"

_attribute_ram_code_sec_ void flash_unlock(void) {
    unsigned char r = irq_disable();
    mspi_high();
    sleep_us(1);
    mspi_low();
    mspi_write(FLASH_WRITE_ENABLE_CMD);
    mspi_wait();
    mspi_high();
    sleep_us(1);

    mspi_low();
    mspi_write(FLASH_WRITE_STATUS_CMD_LOWBYTE);
    mspi_wait();
    mspi_write(0x00);
    mspi_wait();
    mspi_high();

    sleep_us(100);
    mspi_low();
    mspi_write(FLASH_READ_STATUS_CMD_LOWBYTE);
    mspi_wait();
    for (int i = 0; i < 100000; i++) {
        if (!(mspi_read() & 0x01)) {
            break;
        }
    }
    mspi_high();
    irq_restore(r);
}

void flash_read(uint32_t addr, uint32_t len, uint8_t *buf) {
    flash_read_page(addr, len, buf);
}

void flash_write(uint32_t addr, uint32_t len, const uint8_t *buf) {
    flash_write_page(addr, len, (unsigned char *)buf);
}

void flash_erase(uint32_t addr) {
    flash_erase_sector(addr);
}
