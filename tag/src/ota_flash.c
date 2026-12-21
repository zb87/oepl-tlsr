#include "ota_flash.h"

#include <string.h>

#ifndef HOST_TEST
#include "board_config.h"
#include "flash_hal.h"
#include "platform/chip_8258/analog.h"
#include "platform/chip_8258/clock.h"
#include "platform/chip_8258/pm.h"
#include "platform/chip_8258/watchdog.h"
#endif

uint32_t ota_crc32_update(uint32_t crc, const uint8_t *data, size_t len) {
    for (size_t i = 0; i < len; i++) {
        crc ^= data[i];
        for (int b = 0; b < 8; b++) {
            if (crc & 1U) {
                crc = (crc >> 1) ^ 0xEDB88320UL;
            } else {
                crc >>= 1;
            }
        }
    }
    return crc;
}

static uint16_t rd_u16_le(const uint8_t *p) {
    return (uint16_t)p[0] | ((uint16_t)p[1] << 8);
}

static uint32_t rd_u32_le(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

bool ota_validate_image(uint32_t base_addr, uint32_t expected_size, uint16_t expected_mfr_code,
                        uint16_t expected_image_type, ota_flash_read_fn read_fn) {
    if (!read_fn || expected_size < 64U || expected_size > 0x20000UL || (expected_size & 3U) != 0U) {
        return false;
    }

    uint8_t hdr[32];
    read_fn(base_addr, sizeof(hdr), hdr);

    // tl_check_fw.py magic at 0x06..0x07
    if (hdr[0x06] != 0x5DU || hdr[0x07] != 0x02U) {
        return false;
    }
    // Signature 'TLNK' at 0x08..0x0B (byte 0x08 may still be 0xFF until activation)
    if ((hdr[0x08] != 0x4BU && hdr[0x08] != 0xFFU) ||
        hdr[0x09] != 0x4EU || hdr[0x0A] != 0x4CU || hdr[0x0B] != 0x54U) {
        return false;
    }
    if (rd_u16_le(&hdr[0x12]) != expected_mfr_code) {
        return false;
    }
    if (rd_u16_le(&hdr[0x14]) != expected_image_type) {
        return false;
    }
    if (rd_u32_le(&hdr[0x18]) != expected_size) {
        return false;
    }

    // Verify trailing Telink CRC-32 (tl_check_fw.py: binascii.crc32(body) ^ 0xffffffff)
    uint32_t crc = 0xFFFFFFFFUL;
    uint32_t body_len = expected_size - 4U;
    uint8_t buf[256];
    uint32_t off = 0;
    while (off < body_len) {
        uint32_t chunk = (body_len - off > sizeof(buf)) ? (uint32_t)sizeof(buf) : (body_len - off);
        read_fn(base_addr + off, chunk, buf);
        if (off == 0 && chunk > 0x08U) {
            buf[0x08] = 0x4BU; // Always validate with 'K' of 'TLNK'
        }
        crc = ota_crc32_update(crc, buf, chunk);
        off += chunk;
    }

    uint8_t crc_tail[4];
    read_fn(base_addr + body_len, 4U, crc_tail);
    uint32_t stored_crc = rd_u32_le(crc_tail);
    return crc == stored_crc;
}

#ifndef HOST_TEST

RAM static uint32_t s_ota_active_addr = FLASH_BANK0_ADDR;
RAM static uint32_t s_ota_target_addr = FLASH_BANK1_ADDR;
RAM static uint32_t s_ota_erased_upto = 0;

uint8_t ota_get_active_bank(void) {
    uint8_t sig = 0;
    flash_read(FLASH_BANK0_ADDR + 8U, 1U, &sig);
    return (sig == 0x4BU) ? 0U : 1U;
}

bool ota_begin(uint32_t total_size) {
    if (total_size < 64U || total_size > FLASH_BANK_MAX_SIZE) {
        return false;
    }
    uint8_t active = ota_get_active_bank();
    s_ota_active_addr = (active == 0U) ? FLASH_BANK0_ADDR : FLASH_BANK1_ADDR;
    s_ota_target_addr = (active == 0U) ? FLASH_BANK1_ADDR : FLASH_BANK0_ADDR;

    flash_unlock();
    flash_erase(s_ota_target_addr);
    s_ota_erased_upto = s_ota_target_addr + 0x1000UL;
    return true;
}

bool ota_write_block(uint8_t block_id, const uint8_t *data, uint16_t len) {
    if (!data || len == 0U) return false;
    uint32_t offset = (uint32_t)block_id * 4096UL;
    if (offset + len > FLASH_BANK_MAX_SIZE) return false;

    uint32_t dst = s_ota_target_addr + offset;
    uint32_t end = dst + len;
    flash_unlock();
    while (s_ota_erased_upto < end) {
        wd_clear();
        flash_erase(s_ota_erased_upto);
        s_ota_erased_upto += 0x1000UL;
    }

    if (block_id == 0U && len > 0x08U) {
        // Hold boot signature byte 0x08 at 0xFF until full verification passes
        uint8_t first_page[256];
        uint16_t first_len = (len > sizeof(first_page)) ? (uint16_t)sizeof(first_page) : len;
        memcpy(first_page, data, first_len);
        first_page[0x08] = 0xFFU;
        flash_write(dst, first_len, first_page);
        if (len > first_len) {
            flash_write(dst + first_len, len - first_len, data + first_len);
        }
    } else {
        flash_write(dst, len, data);
    }
    return true;
}

bool ota_finalize_and_verify(uint32_t total_size) {
    return ota_validate_image(s_ota_target_addr, total_size,
                              MANUFACTURER_CODE_TELINK, IMAGE_TYPE, flash_read);
}

void ota_abort(void) {
    flash_unlock();
    flash_erase(s_ota_target_addr);
}

void ota_activate_and_reboot(void) {
    uint8_t boot_ok = 0x4BU;
    uint8_t verify = 0xFFU;
    flash_unlock();
    flash_write(s_ota_target_addr + 8U, 1U, &boot_ok);
    flash_read(s_ota_target_addr + 8U, 1U, &verify);
    if (verify != 0x4BU) {
        ota_abort();
        return;
    }

    uint8_t invalidate = 0x00U;
    flash_write(s_ota_active_addr + 8U, 1U, &invalidate);
    analog_write(0x7e, 0);
    analog_write(0x7f, 0);
    start_reboot();
}

#endif // HOST_TEST
