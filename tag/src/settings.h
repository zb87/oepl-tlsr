#ifndef _SETTINGS_H_
#define _SETTINGS_H_

#include <stdint.h>
#include <stdbool.h>

#define SETTINGS_MAGIC 0x4F45 // 'OE'

typedef struct __attribute__((packed)) {
    uint16_t magic;
    uint16_t sequence;
    uint8_t  ap_channel;       // 0 if unassociated, else 11..27
    uint8_t  fast_refresh_streak; // consecutive fast/partial B&W refreshes since last full OTP clear
    uint8_t  tx_power_enc;     // 0 = default (+3 dBm), else (OEPL_ADR_TX_POWER_OFFSET + dbm)
    uint8_t  reserved;
    uint8_t  ap_mac[8];
    uint64_t current_ver;      // currently displayed OEPL dataVer
    uint32_t refresh_count;
    uint16_t crc;              // CRC-16/MODBUS over preceding bytes
} oepl_settings_t;             // 26 bytes

extern oepl_settings_t g_settings;

bool settings_load(void);
void settings_save(void);
void settings_reset(void);

#endif // _SETTINGS_H_
