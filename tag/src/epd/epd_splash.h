#ifndef _EPD_SPLASH_H_
#define _EPD_SPLASH_H_

#include <stdbool.h>
#include <stdint.h>

typedef struct {
    uint8_t  mac[8];
    uint8_t  channel;
    bool     ap_linked;
    bool     nfc_present;
    uint8_t  active_bank;
    uint16_t battery_mv;
    uint8_t  temp_c;
    uint32_t refresh_count;
} epd_splash_info_t;

extern uint8_t shared_scratch_ram[];

void epd_splash_prepare(const epd_splash_info_t *info);

// Returns canonical BW byte (0=Black, 1=White) in native panel byte order
uint8_t epd_splash_get_pixel_byte(uint32_t byte_idx);

#endif // _EPD_SPLASH_H_
