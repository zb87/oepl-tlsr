#pragma once

/**
 * @file board_ewn8258.h
 * @brief Hardware definitions for Earda EWN-8258FAT1BA (TLSR8258F1KAT32) on Board 04_RF_TLSR_LoRa.
 */

#include <stdint.h>

#include "version_cfg.h"

#define CLOCK_SYS_CLOCK_HZ          48000000UL
#define CLOCK_SYS_CLOCK_1US         48UL

// Board 04_RF_TLSR_LoRa UART wiring:
//   U1.9  (PB1) -> R10 (1 kOhm) -> BUS_A6 (ESP32 GPIO36 RX)
//   U1.10 (PB7) <- R9  (1 kOhm) <- BUS_A5 (ESP32 GPIO17 TX)
#define BOARD_UART_TX_PIN           UART_TX_PB1
#define BOARD_UART_RX_PIN           UART_RX_PB7

// OEPL Radio identity & defaults (Ch 27 = 2485 MHz, +10 dBm)
// OEPL_AP_FW_VERSION is derived from AP_VER_MAJOR/AP_VER_MINOR in version_cfg.h
#define OEPL_AP_HW_TYPE             0xF8    // TLSR_ZIGBEE_AP
#define OEPL_DEFAULT_CHANNEL        27
#define OEPL_DEFAULT_TX_POWER_DBM   10

// Capacities tuned to fit comfortably inside TLSR8258's 64 KB SRAM
#define OEPL_MAX_PENDING_MACS       64
#define OEPL_MAX_ALLOW_LIST         128
#define OEPL_CACHE_NUM_BLOCKS       6       // 6 x 4158 B = 24,948 B static SRAM
#define OEPL_FLASH_SIZE_BYTES       (1024UL * 1024UL)
#define OEPL_FLASH_MAC_ADDR_1M      0x0FF000UL
#define OEPL_FLASH_FREQ_OFFSET_1M   0x0FE000UL
