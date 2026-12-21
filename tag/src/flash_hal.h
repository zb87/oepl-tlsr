#ifndef _FLASH_HAL_H_
#define _FLASH_HAL_H_

#include <stdint.h>

void flash_unlock(void);
void flash_read(uint32_t addr, uint32_t len, uint8_t *buf);
void flash_write(uint32_t addr, uint32_t len, const uint8_t *buf);
void flash_erase(uint32_t addr);

#endif // _FLASH_HAL_H_
