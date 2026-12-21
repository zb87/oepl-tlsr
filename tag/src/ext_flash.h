#ifndef _EXT_FLASH_H_
#define _EXT_FLASH_H_

#include <stdint.h>
#include <stdbool.h>
#include "board_config.h"

#if EXT_FLASH_ENABLED
void ext_flash_init(void);
bool ext_flash_is_present(void);
void ext_flash_wake(void);
void ext_flash_sleep(void);
void ext_flash_read(uint32_t addr, uint32_t len, uint8_t *buf);
void ext_flash_erase_sector(uint32_t addr);
void ext_flash_write(uint32_t addr, uint32_t len, const uint8_t *buf);
#else
static inline void ext_flash_init(void) {}
static inline bool ext_flash_is_present(void) { return false; }
static inline void ext_flash_wake(void) {}
static inline void ext_flash_sleep(void) {}
static inline void ext_flash_read(uint32_t addr, uint32_t len, uint8_t *buf) {
    (void)addr; (void)len; (void)buf;
}
static inline void ext_flash_erase_sector(uint32_t addr) { (void)addr; }
static inline void ext_flash_write(uint32_t addr, uint32_t len, const uint8_t *buf) {
    (void)addr; (void)len; (void)buf;
}
#endif

#endif // _EXT_FLASH_H_
