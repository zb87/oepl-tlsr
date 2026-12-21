#ifndef _VERSION_CFG_H_
#define _VERSION_CFG_H_

#define BOOT_LOADER_MODE           0
#define APP_IMAGE_ADDR             0x0
#define IS_BOOT_LOADER_IMAGE       0
#define RESV_FOR_APP_RAM_CODE_SIZE 0
#define IMAGE_OFFSET               APP_IMAGE_ADDR

#define APP_RELEASE                0x01
#define APP_BUILD                  0x16
#define STACK_RELEASE              0x10
#define STACK_BUILD                0x01
#define HW_VERSION                 0x01

#define OEPL_TAG_SW_VERSION        ((APP_RELEASE << 8) | APP_BUILD)

#ifndef BOARD_HANSHOW_E31A
#define BOARD_HANSHOW_E31A         0x26
#endif
#ifndef BOARD_HANSHOW_E31HA
#define BOARD_HANSHOW_E31HA        0x31
#endif
#ifndef BOARD_HANSHOW_E31PA
#define BOARD_HANSHOW_E31PA        0x42
#endif
#ifndef BOARD_ENDOR_0420
#define BOARD_ENDOR_0420           0x43
#endif
#ifndef BOARD_ENDOR_0750
#define BOARD_ENDOR_0750           0x44
#endif
#ifndef BOARD_ENDOR_0750_NFC
#define BOARD_ENDOR_0750_NFC       0x45
#endif

#if (defined(BOARD) && (BOARD == BOARD_HANSHOW_E31A))
#define BOARD_IMAGE_ID             BOARD_HANSHOW_E31A
#elif (defined(BOARD) && (BOARD == BOARD_HANSHOW_E31PA))
#define BOARD_IMAGE_ID             BOARD_HANSHOW_E31PA
#elif (defined(BOARD) && (BOARD == BOARD_ENDOR_0420))
#define BOARD_IMAGE_ID             BOARD_ENDOR_0420
#elif (defined(BOARD) && (BOARD == BOARD_ENDOR_0750))
#define BOARD_IMAGE_ID             BOARD_ENDOR_0750
#elif (defined(BOARD) && (BOARD == BOARD_ENDOR_0750_NFC))
#define BOARD_IMAGE_ID             BOARD_ENDOR_0750_NFC
#else
#define BOARD_IMAGE_ID             BOARD_HANSHOW_E31HA
#endif

#define MANUFACTURER_CODE_TELINK   0x1141
#define CHIP_TYPE_8258             0x02
#define IMAGE_TYPE                 ((CHIP_TYPE_8258 << 8) | BOARD_IMAGE_ID)
#define FILE_VERSION               ((APP_RELEASE << 24) | (APP_BUILD << 16) | (STACK_RELEASE << 8) | STACK_BUILD)

#endif /* _VERSION_CFG_H_ */
