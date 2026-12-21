#ifndef _EPD_DRIVERS_H_
#define _EPD_DRIVERS_H_

#include <stdint.h>
#include "board_config.h"
#include "epd_pixel_map.h"

#if defined(EPD_CTRL_SSD1683)
#include "epd_ssd1683.h"
#elif defined(EPD_CTRL_UC8179)
#include "epd_uc8179.h"
#elif defined(EPD_CTRL_SSD1680)
#include "epd_ssd1680.h"
#elif defined(EPD_CTRL_UC8176)
#include "epd_uc8176.h"
#elif defined(EPD_CTRL_UC8151)
#include "epd_uc8151.h"
#else
#error "No EPD controller macro (EPD_CTRL_*) defined for current BOARD"
#endif

void epd_hw_init_panel(epd_refresh_mode_t mode, uint8_t *temp_out);
void epd_hw_start_dtm1(void);
void epd_hw_start_dtm2(void);
void epd_hw_start_bw_old(void);
void epd_hw_start_bw_new(void);
void epd_hw_trigger_refresh(epd_refresh_mode_t mode, uint8_t *temp_out);
void epd_hw_set_sleep(void);

#endif // _EPD_DRIVERS_H_
