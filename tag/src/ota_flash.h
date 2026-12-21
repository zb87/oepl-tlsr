#ifndef _OTA_FLASH_H_
#define _OTA_FLASH_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef void (*ota_flash_read_fn)(uint32_t addr, uint32_t len, uint8_t *buf);

// Raw IEEE 802.3 CRC-32 accumulator (starting from 0xFFFFFFFF; tl_check_fw.py stores raw state without final XOR)
uint32_t ota_crc32_update(uint32_t crc, const uint8_t *data, size_t len);

// Pure validation helper (host-testable): validates Telink header, magic, manufacturer, IMAGE_TYPE, size, and CRC32
// Assumes byte 0x08 in flash may still be held at 0xFF and substitutes 0x4B during verification.
bool ota_validate_image(uint32_t base_addr, uint32_t expected_size, uint16_t expected_mfr_code,
                        uint16_t expected_image_type, ota_flash_read_fn read_fn);

#ifndef HOST_TEST
uint8_t ota_get_active_bank(void);
bool ota_begin(uint32_t total_size);
bool ota_write_block(uint8_t block_id, const uint8_t *data, uint16_t len);
bool ota_finalize_and_verify(uint32_t total_size);
void ota_abort(void);
void ota_activate_and_reboot(void);
#endif

#endif // _OTA_FLASH_H_
