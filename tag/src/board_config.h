#ifndef _BOARD_CONFIG_H_
#define _BOARD_CONFIG_H_

#include "version_cfg.h"

#ifndef BOARD
#define BOARD                    BOARD_HANSHOW_E31HA
#endif

#define EPD_IS_213               (BOARD == BOARD_HANSHOW_E31HA)
#define EPD_IS_266               (BOARD == BOARD_HANSHOW_E31A)
#define EPD_IS_420               ((BOARD == BOARD_HANSHOW_E31PA) || (BOARD == BOARD_ENDOR_0420))
#define EPD_IS_750               ((BOARD == BOARD_ENDOR_0750) || (BOARD == BOARD_ENDOR_0750_NFC))
#define EXT_FLASH_ENABLED        EPD_IS_750
#define UART_PB1_CONFLICT        ((BOARD == BOARD_ENDOR_0420) || EPD_IS_750)

// Hardware Identification & OEPL hwType (HACS-compatible)
#if (BOARD == BOARD_HANSHOW_E31A)
#define DEV_NAME                 "TLSR-OEPL-XM3Na"
#define DEV_DISPLAY_STR          "2.66\" BWR (296x152)"
#define OEPL_HW_TYPE             0x56
#define EPD_CTRL_SSD1680         1
#define EPD_SUPPORTS_SELECTIVE_G5 1
#elif (BOARD == BOARD_HANSHOW_E31PA)
#define DEV_NAME                 "TLSR-OEPL-XL3Na"
#define DEV_DISPLAY_STR          "4.2\" BWR (400x300)"
#define OEPL_HW_TYPE             0x63
#define EPD_CTRL_UC8176          1
#define EPD_SUPPORTS_SELECTIVE_G5 1
#elif (BOARD == BOARD_ENDOR_0420)
#define DEV_NAME                 "TLSR-OEPL-Endor0420"
#define DEV_DISPLAY_STR          "4.2\" BWR (400x300)"
#define OEPL_HW_TYPE             0x63
#define EPD_CTRL_SSD1683         1
#define EPD_SUPPORTS_SELECTIVE_G5 1
#elif (BOARD == BOARD_ENDOR_0750)
#define DEV_NAME                 "TLSR-OEPL-Endor0750"
#define DEV_DISPLAY_STR          "7.5\" BWR (800x480)"
#define OEPL_HW_TYPE             0x36
#define EPD_CTRL_UC8179          1
#define EPD_DTM2_ACTIVE_HIGH     1
#define EPD_UC8179_LEGACY_1B_CDI 1
#define EPD_SUPPORTS_SELECTIVE_G5 1
#elif (BOARD == BOARD_ENDOR_0750_NFC)
#define DEV_NAME                 "TLSR-OEPL-Endor0750-NFC"
#define DEV_DISPLAY_STR          "7.5\" BWR (800x480)"
#define OEPL_HW_TYPE             0x36
#define EPD_CTRL_UC8179          1
#define EPD_DTM2_ACTIVE_HIGH     1
#define EPD_UC8179_LEGACY_1B_CDI 0
#define EPD_SUPPORTS_SELECTIVE_G5 1
#else
#define DEV_NAME                 "TLSR-OEPL-M3Na"
#define DEV_DISPLAY_STR          "2.13\" BWR (250x122)"
#define OEPL_HW_TYPE             0x45
#define EPD_CTRL_UC8151          1
#define EPD_SUPPORTS_SELECTIVE_G5 1
#endif

#ifndef EPD_SUPPORTS_SELECTIVE_G5
#define EPD_SUPPORTS_SELECTIVE_G5 0
#endif

// System clock (24 MHz crystal)
#define CLOCK_SYS_CLOCK_HZ       24000000
#define SYS_CLK_TYPE             SYS_CLK_24M_Crystal

// Section placement attributes:
// In boot_8258.link, .data and .bss reside in retained lower 16 KB SRAM (< 0x844000);
// .custom_bss resides above .bss and is not retained across deep sleep.
#ifndef RAM
#define RAM
#endif
#define RETENTION_BSS
#ifndef _attribute_custom_bss_
#define _attribute_custom_bss_   __attribute__((section(".custom_bss")))
#endif

// Shared 16 KB upper-SRAM scratch buffer (used for OneBitDisplay splash rendering)
#define SHARED_SCRATCH_RAM_SIZE  (16 * 1024)

// =========================================================================
// GPIO Pin Mapping
// =========================================================================

// RGB Status LEDs (Active LOW)
#if (BOARD == BOARD_ENDOR_0420)
#define GPIO_LED_RED             GPIO_PD2
#define PD2_INPUT_ENABLE         0
#define PD2_OUTPUT_ENABLE        1
#define PD2_DATA_OUT             1
#define PD2_FUNC                 AS_GPIO
#define PULL_WAKEUP_SRC_PD2      PM_PIN_PULLUP_1M

#define GPIO_LED_GREEN           GPIO_PD3
#define PD3_INPUT_ENABLE         0
#define PD3_OUTPUT_ENABLE        1
#define PD3_DATA_OUT             1
#define PD3_FUNC                 AS_GPIO
#define PULL_WAKEUP_SRC_PD3      PM_PIN_PULLUP_1M

#define GPIO_LED_BLUE            GPIO_PD4
#define PD4_INPUT_ENABLE         0
#define PD4_OUTPUT_ENABLE        1
#define PD4_DATA_OUT             1
#define PD4_FUNC                 AS_GPIO
#define PULL_WAKEUP_SRC_PD4      PM_PIN_PULLUP_1M

#elif EPD_IS_750
#define GPIO_LED_RED             GPIO_PD3
#define PD3_INPUT_ENABLE         0
#define PD3_OUTPUT_ENABLE        1
#define PD3_DATA_OUT             1
#define PD3_FUNC                 AS_GPIO
#define PULL_WAKEUP_SRC_PD3      PM_PIN_PULLUP_1M

#define GPIO_LED_GREEN           GPIO_PA0
#define PA0_INPUT_ENABLE         0
#define PA0_OUTPUT_ENABLE        1
#define PA0_DATA_OUT             1
#define PA0_FUNC                 AS_GPIO
#define PULL_WAKEUP_SRC_PA0      PM_PIN_PULLUP_1M

#define GPIO_LED_BLUE            GPIO_PD2
#define PD2_INPUT_ENABLE         0
#define PD2_OUTPUT_ENABLE        1
#define PD2_DATA_OUT             1
#define PD2_FUNC                 AS_GPIO
#define PULL_WAKEUP_SRC_PD2      PM_PIN_PULLUP_1M

#else
// Hanshow Stellar-M3Na (E31HA), XM3Na (E31A) & XL3Na (E31PA)
// Blue LED shares PA7 with SWS: keep AS_SWIRE default in gpio_default.h
#define GPIO_LED_BLUE            GPIO_PA7
#define LED_BLUE_SHARED_SWS      1

#define GPIO_LED_GREEN           GPIO_PD3
#define PD3_INPUT_ENABLE         0
#define PD3_OUTPUT_ENABLE        1
#define PD3_DATA_OUT             1
#define PD3_FUNC                 AS_GPIO
#define PULL_WAKEUP_SRC_PD3      PM_PIN_PULLUP_1M

#define GPIO_LED_RED             GPIO_PD2
#define PD2_INPUT_ENABLE         0
#define PD2_OUTPUT_ENABLE        1
#define PD2_DATA_OUT             1
#define PD2_FUNC                 AS_GPIO
#define PULL_WAKEUP_SRC_PD2      PM_PIN_PULLUP_1M
#endif

// E-Paper Display Pins
#if (BOARD == BOARD_ENDOR_0420)
#define GPIO_EPD_RESET           GPIO_PC5
#define GPIO_EPD_DC              GPIO_PC4
#define GPIO_EPD_BUSY            GPIO_PC6 // Active HIGH during refresh
#define PC6_INPUT_ENABLE         0
#define PC6_OUTPUT_ENABLE        0
#define PC6_DATA_OUT             0
#define PC6_FUNC                 AS_GPIO
#define PULL_WAKEUP_SRC_PC6      PM_PIN_UP_DOWN_FLOAT
#define GPIO_EPD_CS              GPIO_PB4
#define GPIO_EPD_CLK             GPIO_PB1
#define GPIO_EPD_MOSI            GPIO_PA1
#define EPD_BUSY_PULL_MODE       PM_PIN_UP_DOWN_FLOAT

#elif EPD_IS_750
#define GPIO_EPD_RESET           GPIO_PC5
#define GPIO_EPD_DC              GPIO_PC4
#define GPIO_EPD_BUSY            GPIO_PC6 // Active LOW during refresh
#define PC6_INPUT_ENABLE         0
#define PC6_OUTPUT_ENABLE        0
#define PC6_DATA_OUT             0
#define PC6_FUNC                 AS_GPIO
#define PULL_WAKEUP_SRC_PC6      PM_PIN_UP_DOWN_FLOAT
#define GPIO_EPD_CS              GPIO_PB4
#define GPIO_EPD_CLK             GPIO_PB1
#define GPIO_EPD_MOSI            GPIO_PA1
#define EPD_BUSY_PULL_MODE       PM_PIN_UP_DOWN_FLOAT

#else
#define GPIO_EPD_RESET           GPIO_PD4
#define GPIO_EPD_DC              GPIO_PD7
#define GPIO_EPD_BUSY            GPIO_PA1 // Active HIGH on E31A (SSD1680); Active LOW on E31HA/E31PA
#define PA1_INPUT_ENABLE         0
#define PA1_OUTPUT_ENABLE        0
#define PA1_DATA_OUT             0
#define PA1_FUNC                 AS_GPIO
#define GPIO_EPD_CS              GPIO_PB4
#define GPIO_EPD_CLK             GPIO_PB5
#define GPIO_EPD_MOSI            GPIO_PB6
#if (BOARD == BOARD_HANSHOW_E31PA) || (BOARD == BOARD_HANSHOW_E31A)
// Verified on E31A from stock overlay vt[0]/vt[14] (0x3D32C/0x3D35C): PB7 active LOW power gate
#define GPIO_EPD_PWR_ENABLE      GPIO_PB7
#define PB7_INPUT_ENABLE         0
#define PB7_OUTPUT_ENABLE        1
#define PB7_DATA_OUT             1
#define PB7_FUNC                 AS_GPIO
#define PULL_WAKEUP_SRC_PB7      PM_PIN_PULLUP_10K
#define PULL_WAKEUP_SRC_PA1      PM_PIN_UP_DOWN_FLOAT
#define EPD_BUSY_PULL_MODE       PM_PIN_UP_DOWN_FLOAT
#define EPD_PWR_ON_PULL_MODE     PM_PIN_UP_DOWN_FLOAT
#define EPD_PWR_OFF_PULL_MODE    PM_PIN_PULLUP_10K
#define EPD_PWR_OFF_DISABLE_OUTPUT 1
#else
#define GPIO_EPD_PWR_ENABLE      GPIO_PC5
#define PC5_INPUT_ENABLE         0
#define PC5_OUTPUT_ENABLE        1
#define PC5_DATA_OUT             1
#define PC5_FUNC                 AS_GPIO
#define PULL_WAKEUP_SRC_PC5      PM_PIN_PULLUP_1M
#define PULL_WAKEUP_SRC_PA1      PM_PIN_PULLUP_1M
#define EPD_BUSY_PULL_MODE       PM_PIN_PULLUP_1M
#define EPD_PWR_ON_PULL_MODE     PM_PIN_PULLDOWN_100K
#define EPD_PWR_OFF_PULL_MODE    PM_PIN_PULLUP_1M
#define EPD_PWR_OFF_DISABLE_OUTPUT 0
#endif
#endif

// External 2 MB SPI NOR Flash (Endor-0750 GD25Q16EQ)
#if EXT_FLASH_ENABLED
#define EXT_FLASH_SPI_GROUP      SPI_GPIO_GROUP_B6B7D2D7
#define EXT_FLASH_CS_PIN         GPIO_PB5
#define EXT_FLASH_SIZE_BYTES     (2 * 1024 * 1024)
#define PB5_INPUT_ENABLE         0
#define PB5_OUTPUT_ENABLE        1
#define PB5_DATA_OUT             1
#define PB5_FUNC                 AS_GPIO
#define PULL_WAKEUP_SRC_PB5      PM_PIN_PULLUP_1M
#endif

// NFC Transceiver (FM11NC08 I2C, runtime auto-detected on all 4 boards)
#define GPIO_NFC_SDA             GPIO_PC0
#define GPIO_NFC_SCL             GPIO_PC1
#define NFC_I2C_GROUP            I2C_GPIO_GROUP_C0C1
#if (BOARD == BOARD_ENDOR_0420)
#define GPIO_NFC_IRQ             GPIO_PA0
#define NFC_I2C_CLOCK            200000
#elif EPD_IS_750
#define GPIO_NFC_IRQ             GPIO_PD4
#define NFC_I2C_CLOCK            200000
#else
#define GPIO_NFC_IRQ             GPIO_PC4
#define GPIO_NFC_CS              GPIO_PC6
#define NFC_I2C_CLOCK            400000
#endif

// Battery Voltage Measurement (SAR ADC via PB0)
#define GPIO_VBAT                GPIO_PB0

// Optional Debug UART TX on PB1 (disabled when PB1 is EPD_CLK)
#define GPIO_UART_TX             GPIO_PB1
#ifndef DEBUG
#define DEBUG                    0
#endif
#if DEBUG && !UART_PB1_CONFLICT
#define DEBUG_UART_ENABLED       1
#define DEBUG_SWS_ENABLED        0
#define PB1_INPUT_ENABLE         1
#define PB1_OUTPUT_ENABLE        1
#define PB1_DATA_OUT             1
#define PB1_FUNC                 AS_UART
#define PULL_WAKEUP_SRC_PB1      PM_PIN_PULLUP_10K
#else
#define DEBUG_UART_ENABLED       0
#define DEBUG_SWS_ENABLED        (DEBUG && UART_PB1_CONFLICT)
#define PB1_INPUT_ENABLE         0
#define PB1_OUTPUT_ENABLE        0
#define PB1_DATA_OUT             0
#define PB1_FUNC                 AS_GPIO
#define PULL_WAKEUP_SRC_PB1      0
#endif

// =========================================================================
// Display Geometry
// =========================================================================
#if EPD_IS_750
#define EPD_WIDTH                800
#define EPD_HEIGHT               480
#define EPD_G5_WIDTH             800
#define EPD_G5_HEIGHT            480
#define EPD_INFO_BAND_HEIGHT     120
#define EPD_INFO_BAND_COUNT      4
#define EPD_LINE_BYTES           100
#define EPD_PLANE_SIZE           (EPD_WIDTH * EPD_HEIGHT / 8) // 48,000 bytes
#define EPD_REFRESH_TIMEOUT_S    45
#elif EPD_IS_420
#define EPD_WIDTH                400
#define EPD_HEIGHT               300
#define EPD_G5_WIDTH             400
#define EPD_G5_HEIGHT            300
#define EPD_BUFFER_HEIGHT        304
#define EPD_LINE_BYTES           50
#define EPD_PLANE_SIZE           (EPD_WIDTH * EPD_HEIGHT / 8) // 15,000 bytes
#define EPD_OBD_BUFFER_SIZE      (EPD_WIDTH * (EPD_BUFFER_HEIGHT / 8)) // 15,200 bytes
#define EPD_REFRESH_TIMEOUT_S    35
#elif EPD_IS_266
#define EPD_WIDTH                296
#define EPD_HEIGHT               152
#define EPD_G5_WIDTH             152
#define EPD_G5_HEIGHT            296
#define EPD_BUFFER_HEIGHT        152
#define EPD_LINE_BYTES           19
#define EPD_PLANE_SIZE           (EPD_WIDTH * EPD_LINE_BYTES) // 5,624 bytes
#define EPD_OBD_BUFFER_SIZE      (EPD_WIDTH * (EPD_BUFFER_HEIGHT / 8)) // 5,624 bytes
#define EPD_REFRESH_TIMEOUT_S    35
#else
#define EPD_WIDTH                250
#define EPD_HEIGHT               122
#define EPD_G5_WIDTH             128
#define EPD_G5_HEIGHT            250
#define EPD_BUFFER_HEIGHT        128
#define EPD_LINE_BYTES           16
#define EPD_PLANE_SIZE           (EPD_WIDTH * EPD_LINE_BYTES) // 4,000 bytes
#define EPD_OBD_BUFFER_SIZE      (EPD_WIDTH * (EPD_BUFFER_HEIGHT / 8)) // 4,000 bytes
#define EPD_REFRESH_TIMEOUT_S    35
#endif

// =========================================================================
// Unified 512 KB Internal Flash Partition Map (All 4 Boards)
// =========================================================================
#define FLASH_BANK0_ADDR         0x00000UL
#define FLASH_BANK_MAX_SIZE      0x20000UL // 128 KB per firmware bank
#define FLASH_IMG_STAGING_ADDR   0x20000UL // 128 KB (0x20000 - 0x3FFFF)
#define FLASH_IMG_HDR_SIZE       0x100UL   // 256-byte header (bytes 8..11 kept 0x00000000)
#define FLASH_IMG_DATA_ADDR      (FLASH_IMG_STAGING_ADDR + FLASH_IMG_HDR_SIZE)
#define FLASH_IMG_DATA_MAX       (0x20000UL - FLASH_IMG_HDR_SIZE)
#define FLASH_BANK1_ADDR         0x40000UL // 128 KB OTA target bank (0x40000 - 0x5FFFF)
#define FLASH_SETTINGS_ADDR      0x74000UL // 8 KB wear-leveled settings (0x74000 - 0x75FFF)
#define FLASH_MAC_ADDR           0x76000UL // Factory MAC (read-only)
#define FLASH_XTAL_CAP_ADDR      0x77000UL // Factory 24 MHz crystal trim (read-only)
#define FLASH_BLOZI_ID_ADDR      0x7F000UL // BLOZI provisioned ESL ID (read-only)

// Append-Only Rotating Image Cache Partitions
#if EPD_IS_750
#define EPD_STAGE_PART_SIZE       0x20000UL // Internal fallback: 1 x 128 KB
#define EPD_STAGE_NUM_PARTS       1U
#define EXT_FLASH_STAGE_PART_SIZE 0x20000UL // External GD25Q16EQ: 16 x 128 KB (2048 KB)
#define EXT_FLASH_STAGE_NUM_PARTS 16U
#else
#define EPD_STAGE_PART_SIZE       0x8000UL  // Internal: 4 x 32 KB (1 active + up to 3 locked)
#define EPD_STAGE_NUM_PARTS       4U
#endif

// =========================================================================
// OEPL Radio Defaults
// =========================================================================
#define OEPL_DEFAULT_CHANNEL     27
#define OEPL_NORMAL_TX_DBM       3
#define OEPL_SCAN_TX_DBM         10
#define OEPL_DEFAULT_CHECKIN_S   40
#define OEPL_MAX_BACKOFF_S       1800UL    // 30 minutes max offline backoff

#endif // _BOARD_CONFIG_H_
