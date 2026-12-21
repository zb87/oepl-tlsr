#include "settings.h"

#include <string.h>
#include "board_config.h"
#include "flash_hal.h"

#define SECTOR0_ADDR        FLASH_SETTINGS_ADDR
#define SECTOR1_ADDR        (FLASH_SETTINGS_ADDR + 0x1000UL)
#define SECTOR_SIZE         4096U
#define ENTRY_SIZE          sizeof(oepl_settings_t)
#define ENTRIES_PER_SECTOR  (SECTOR_SIZE / ENTRY_SIZE)

RAM oepl_settings_t g_settings;
RAM static uint32_t s_active_sector = 0;
RAM static uint16_t s_next_idx = 0;
RAM static uint16_t s_seq = 0;

static uint16_t calc_crc16(const uint8_t *data, uint16_t len) {
    uint16_t crc = 0xFFFF;
    for (uint16_t i = 0; i < len; i++) {
        crc ^= data[i];
        for (uint8_t j = 0; j < 8; j++) {
            if (crc & 1) crc = (crc >> 1) ^ 0xA001;
            else crc >>= 1;
        }
    }
    return crc;
}

static bool is_blank(const uint8_t *buf, uint16_t len) {
    for (uint16_t i = 0; i < len; i++) {
        if (buf[i] != 0xFF) return false;
    }
    return true;
}

static void set_defaults(void) {
    memset(&g_settings, 0, sizeof(g_settings));
    g_settings.magic = SETTINGS_MAGIC;
    g_settings.sequence = 0;
    g_settings.ap_channel = 0;
    g_settings.current_ver = 0;
    g_settings.refresh_count = 0;
    g_settings.crc = calc_crc16((const uint8_t *)&g_settings, sizeof(g_settings) - sizeof(uint16_t));
}

bool settings_load(void) {
    oepl_settings_t temp;
    oepl_settings_t best;
    uint32_t best_sector = 0;
    int16_t best_idx = -1;
    uint16_t best_seq = 0;
    bool found = false;

    const uint32_t sectors[2] = { SECTOR0_ADDR, SECTOR1_ADDR };
    for (int s = 0; s < 2; s++) {
        uint32_t sec = sectors[s];
        for (uint16_t i = 0; i < ENTRIES_PER_SECTOR; i++) {
            flash_read(sec + (uint32_t)i * ENTRY_SIZE, ENTRY_SIZE, (uint8_t *)&temp);
            if (temp.magic == SETTINGS_MAGIC) {
                uint16_t expected = calc_crc16((const uint8_t *)&temp, sizeof(temp) - sizeof(uint16_t));
                if (temp.crc == expected) {
                    if (!found || (int16_t)(temp.sequence - best_seq) > 0) {
                        found = true;
                        best = temp;
                        best_sector = sec;
                        best_idx = (int16_t)i;
                        best_seq = temp.sequence;
                    }
                }
            }
        }
    }

    if (!found) {
        set_defaults();
        flash_unlock();
        flash_erase(SECTOR0_ADDR);
        flash_erase(SECTOR1_ADDR);
        g_settings.sequence = 1;
        g_settings.crc = calc_crc16((const uint8_t *)&g_settings, sizeof(g_settings) - sizeof(uint16_t));
        flash_write(SECTOR0_ADDR, sizeof(g_settings), (const uint8_t *)&g_settings);
        s_active_sector = SECTOR0_ADDR;
        s_next_idx = 1;
        s_seq = 1;
        return false;
    }

    memcpy(&g_settings, &best, sizeof(g_settings));
    s_active_sector = best_sector;
    s_seq = best.sequence;
    s_next_idx = ENTRIES_PER_SECTOR;
    for (uint16_t i = (uint16_t)(best_idx + 1); i < ENTRIES_PER_SECTOR; i++) {
        flash_read(s_active_sector + (uint32_t)i * ENTRY_SIZE, ENTRY_SIZE, (uint8_t *)&temp);
        if (is_blank((const uint8_t *)&temp, ENTRY_SIZE)) {
            s_next_idx = i;
            break;
        }
    }
    return true;
}

void settings_save(void) {
    if (s_active_sector == 0) {
        if (!settings_load()) {
            return;
        }
    }

    if (s_next_idx >= ENTRIES_PER_SECTOR) {
        s_active_sector = (s_active_sector == SECTOR0_ADDR) ? SECTOR1_ADDR : SECTOR0_ADDR;
        flash_unlock();
        flash_erase(s_active_sector);
        s_next_idx = 0;
    }

    g_settings.magic = SETTINGS_MAGIC;
    g_settings.sequence = ++s_seq;
    g_settings.crc = calc_crc16((const uint8_t *)&g_settings, sizeof(g_settings) - sizeof(uint16_t));
    flash_unlock();
    flash_write(s_active_sector + (uint32_t)s_next_idx * ENTRY_SIZE, sizeof(g_settings),
                (const uint8_t *)&g_settings);
    s_next_idx++;
}

void settings_reset(void) {
    set_defaults();
    settings_save();
}
