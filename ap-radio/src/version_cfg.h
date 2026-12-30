#pragma once

#define IS_BOOT_LOADER_IMAGE        0
#define RESV_FOR_APP_RAM_CODE_SIZE  0
#define IMAGE_OFFSET                0x0

/*
 * Decimal firmware version: v<AP_VER_MAJOR>.<AP_VER_MINOR>.<AP_VER_PATCH> (e.g. 0.41.1).
 * Single source of truth for OEPL_AP_FW_VERSION (0x0029) and FILE_VERSION (0x00290001).
 * Keep plain integer literals (no casts/suffixes) for assembly compatibility.
 * Bumping any AP_VER_* field on main automatically triggers a GitHub Release.
 */
#define AP_VER_MAJOR                0
#define AP_VER_MINOR                41
#define AP_VER_PATCH                1

#define MANUFACTURER_CODE_TELINK    0x1141
#define IMAGE_TYPE                  0x02F8
#define OEPL_AP_FW_VERSION          ((AP_VER_MAJOR << 8) | AP_VER_MINOR)
#define FILE_VERSION                ((AP_VER_MAJOR << 24) | (AP_VER_MINOR << 16) | AP_VER_PATCH)
