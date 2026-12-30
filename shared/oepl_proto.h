#pragma once

/**
 * @file oepl_proto.h
 * @brief Native IEEE 802.15.4 OpenEPaperLink (OEPL) over-the-air protocol definitions.
 *
 * Shared between the EWN-8258FAT1BA (TLSR8258) 802.15.4 radio coprocessor firmware
 * and the WT32-ETH01 (ESP32) ESPHome Access Point component.
 */

#include <stdint.h>
#include <stddef.h>
#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

#ifndef __packed
#define __packed __attribute__((packed))
#endif

#define OEPL_PROTO_PAN_ID        0x4447
#define OEPL_PROTO_PAN_ID_SUBGHZ 0x1337
#define OEPL_RADIO_MAX_PKT_LEN   125  // useful payload, excluding 2-byte PHY FCS

#define OEPL_ADDR_MODE_NONE      0
#define OEPL_ADDR_MODE_SHORT     2
#define OEPL_ADDR_MODE_LONG      3

#define OEPL_FRAME_TYPE_BEACON   0
#define OEPL_FRAME_TYPE_DATA     1
#define OEPL_FRAME_TYPE_ACK      2
#define OEPL_FRAME_TYPE_MAC_CMD  3

// IEEE 802.15.4 MAC Frame Control Field (2 bytes)
struct __packed oepl_mac_fcs {
    uint8_t frameType : 3;
    uint8_t secure : 1;
    uint8_t framePending : 1;
    uint8_t ackReqd : 1;
    uint8_t panIdCompressed : 1;
    uint8_t rfu1 : 1;
    uint8_t rfu2 : 2;
    uint8_t destAddrType : 2;
    uint8_t frameVer : 2;
    uint8_t srcAddrType : 2;
};

struct __packed oepl_mac_frame_from_master {
    struct oepl_mac_fcs fcs;
    uint8_t seq;
    uint16_t pan;
    uint8_t dst[8];
    uint16_t from;
};

struct __packed oepl_mac_frame_normal {
    struct oepl_mac_fcs fcs;
    uint8_t seq;
    uint16_t pan;
    uint8_t dst[8];
    uint8_t src[8];
};

struct __packed oepl_mac_frame_bcast {
    struct oepl_mac_fcs fcs;
    uint8_t seq;
    uint16_t dstPan;
    uint16_t dstAddr;
    uint16_t srcPan;
    uint8_t src[8];
};

// OEPL Application Packet Types (first byte after MAC header)
#define PKT_TAG_RETURN_DATA       0xE1
#define PKT_TAG_RETURN_DATA_ACK   0xE2
#define PKT_AVAIL_DATA_SHORTREQ   0xE3
#define PKT_BLOCK_REQUEST         0xE4
#define PKT_AVAIL_DATA_REQ        0xE5
#define PKT_AVAIL_DATA_INFO       0xE6
#define PKT_BLOCK_PARTIAL_REQUEST 0xE7
#define PKT_BLOCK_PART            0xE8
#define PKT_BLOCK_REQUEST_ACK     0xE9
#define PKT_XFER_COMPLETE         0xEA
#define PKT_XFER_COMPLETE_ACK     0xEB
#define PKT_CANCEL_XFER           0xEC
#define PKT_PING                  0xED
#define PKT_PONG                  0xEE
#define PKT_AP_CHAN_SCAN_REQ      0xEF
#define PKT_AP_CHAN_SCAN_RESP     0xF0

#define OEPL_AP_SCAN_STATE_SCANNING 0
#define OEPL_AP_SCAN_STATE_LOCKED   1

struct __packed oepl_ap_chan_scan {
    uint8_t checksum;
    uint8_t channel;
    uint8_t state;
    uint8_t nonce;
};

struct __packed oepl_avail_data_req {
    uint8_t checksum;
    uint8_t lastPacketLQI;
    int8_t lastPacketRSSI;
    int8_t temperature;
    uint16_t batteryMv;
    uint8_t hwType;
    uint8_t wakeupReason;
    uint8_t capabilities;
    uint16_t tagSoftwareVersion;
    uint8_t currentChannel;
    uint8_t customMode;
    uint8_t reserved[8];
};

struct __packed oepl_old_avail_data_req {
    uint8_t checksum;
    uint8_t lastPacketLQI;
    int8_t lastPacketRSSI;
    int8_t temperature;
    uint16_t batteryMv;
    uint8_t hwType;
    uint8_t wakeupReason;
    uint8_t capabilities;
};

struct __packed oepl_avail_data_info {
    uint8_t checksum;
    uint64_t dataVer;
    uint32_t dataSize;
    uint8_t dataType;
    uint8_t dataTypeArgument;
    uint16_t nextCheckIn;
};

struct __packed oepl_pending_data {
    struct oepl_avail_data_info availdatainfo;
    uint16_t attemptsLeft;
    uint8_t targetMac[8];
};

struct __packed oepl_block_part {
    uint8_t checksum;
    uint8_t blockId;
    uint8_t blockPart;
    uint8_t data[];
};

struct __packed oepl_block_data {
    uint16_t size;
    uint16_t checksum;
    uint8_t data[];
};

#define OEPL_TAG_RETURN_DATA_SIZE 90
#define OEPL_TAG_RETURN_HDR_SIZE  11U

struct __packed oepl_tag_return_data {
    uint8_t checksum;
    uint8_t partId;
    uint64_t dataVer;
    uint8_t dataType;
    uint8_t data[OEPL_TAG_RETURN_DATA_SIZE];
};

// Tag return data types & partId flags for debug protocol uplinks
#define TAG_RET_DEBUG_LOG         0xD0
#define TAG_RET_DEBUG_BIN         0xD1
#define TAG_RET_DEBUG_RESP        0xD2
#define TAG_RET_PART_FINAL        0x80
#define TAG_RET_PART_MASK         0x7F

#define OEPL_BLOCK_PART_DATA_SIZE 99
#define OEPL_BLOCK_MAX_PARTS      42
#define OEPL_BLOCK_DATA_SIZE      4096UL
#define OEPL_BLOCK_XFER_BUF_SIZE  (OEPL_BLOCK_DATA_SIZE + sizeof(struct oepl_block_data))
#define OEPL_BLOCK_REQ_PARTS_BYTES 6

struct __packed oepl_block_request {
    uint8_t checksum;
    uint64_t ver;
    uint8_t blockId;
    uint8_t type;
    uint8_t requestedParts[OEPL_BLOCK_REQ_PARTS_BYTES];
};

struct __packed oepl_block_request_ack {
    uint8_t checksum;
    uint16_t pleaseWaitMs;
};

// OEPL Data Types
#define DATATYPE_NOUPDATE            0x00
#define DATATYPE_IMG_BMP             0x02
#define DATATYPE_FW_UPDATE           0x03
#define DATATYPE_IMG_DIFF            0x10
#define DATATYPE_IMG_RAW_1BPP        0x20
#define DATATYPE_IMG_RAW_2BPP        0x21
#define DATATYPE_IMG_ZLIB            0x30
#define DATATYPE_IMG_G5              0x31
#define DATATYPE_IMG_SELECTIVE_G5    0x32
#define DATATYPE_UK_SEGMENTED        0x51
#define DATATYPE_EU_SEGMENTED        0x52
#define DATATYPE_NFC_RAW_CONTENT     0xA0
#define DATATYPE_NFC_URL_DIRECT      0xA1
#define DATATYPE_TAG_CONFIG_DATA     0xA8
#define DATATYPE_COMMAND_DATA        0xAF
#define DATATYPE_CUSTOM_LUT_OTA      0xB0
#define DATATYPE_DEBUG_DATA          0xD0

// Debug protocol opcodes (for DATATYPE_DEBUG_DATA, dataTypeArgument)
// 0x00..0xEF are reserved for custom tag handlers; 0xF0..0xF2 are built-in.
#define DEBUG_OP_CUSTOM_MAX          0xEF
#define DEBUG_OP_PING                0xF0
#define DEBUG_OP_SET_POLL            0xF1
#define DEBUG_OP_FLUSH_LOGS          0xF2
#define OEPL_DEBUG_MAX_PAYLOAD_SIZE  65536UL

// OEPL Tag Commands (for DATATYPE_COMMAND_DATA, dataTypeArgument)
#define CMD_DO_REBOOT                0x00
#define CMD_DO_SCAN                  0x01
#define CMD_DO_RESET_SETTINGS        0x02
#define CMD_DO_DEEPSLEEP             0x03
#define CMD_DO_LEDFLASH              0x04
#define CMD_ERASE_EEPROM_IMAGES      0x05
#define CMD_DO_SET_TX_POWER          0x06

// Encoding offset for tag baseline TX power in oepl_avail_data_req.reserved[0]:
// 0 = unreported (legacy firmware), (OEPL_ADR_TX_POWER_OFFSET + dbm) for dbm in [-8..10]
#define OEPL_ADR_TX_POWER_OFFSET     100
#define OEPL_TX_POWER_MIN_DBM        (-8)
#define OEPL_TX_POWER_MAX_DBM        10

// Encoding offset for tag TX success rate (0..100%) in oepl_avail_data_req.reserved[1]:
// 0 = unreported (legacy firmware or no completed TX samples yet),
// (OEPL_ADR_TX_SUCCESS_OFFSET + pct) for pct in [0..100]
#define OEPL_ADR_TX_SUCCESS_OFFSET   1

// Optional Telink IMAGE_TYPE (uint16_t little-endian) in oepl_avail_data_req.reserved[2..3]:
// 0x0000 = legacy/unreported; 0x02xx (excluding 0x02F8 AP) = exact TLSR8258 board target.
#define OEPL_ADR_IMAGE_TYPE_LO_IDX   2
#define OEPL_ADR_IMAGE_TYPE_HI_IDX   3

// Wakeup Reasons
#define WAKEUP_REASON_TIMED          0x00
#define WAKEUP_REASON_BOOT           0x01
#define WAKEUP_REASON_GPIO           0x02
#define WAKEUP_REASON_NFC            0x03
#define WAKEUP_REASON_BUTTON1        0x04
#define WAKEUP_REASON_BUTTON2        0x05
#define WAKEUP_REASON_RF             0x0F
#define WAKEUP_REASON_FAILED_OTA_FW  0xE0
#define WAKEUP_REASON_FIRSTBOOT      0xFC
#define WAKEUP_REASON_NETWORK_SCAN   0xFD
#define WAKEUP_REASON_WDT_RESET      0xFE

// EPD Refresh LUT Modes
#define EPD_LUT_DEFAULT              0
#define EPD_LUT_NO_REPEATS           1
#define EPD_LUT_FAST_NO_REDS         2
#define EPD_LUT_FAST                 3
#define EPD_LUT_FAST_BWR             4

// Tag Capabilities (oepl_avail_data_req.capabilities)
#define CAP_HAS_NFC                  (1U << 0)
#define CAP_NFC_WAKE                 (1U << 1)
#define CAP_IS_BLE_ENABLED           (1U << 2)
#define CAP_SUPPORTS_COMPRESSION     (1U << 3)
#define CAP_SUPPORTS_CUSTOM_LUTS     (1U << 4)
#define CAP_ALT_LUT_SIZE             (1U << 5)
#define CAP_SUPPORTS_SELECTIVE       (1U << 5) // Bit 5 (0x20): full-frame 2-bit selective G5 (0x32)
#define CAP_HAS_EXT_POWER            (1U << 6)
#define CAP_WAKE_BUTTON              (1U << 7)

// Hardware Types
#define OEPL_HW_TLSR_ZIGBEE_AP       0xF8
#define OEPL_HW_TLSR_GFSK_AP         0xF9

static inline uint8_t oepl_calc_checksum(const void *p, size_t len) {
    const uint8_t *b = (const uint8_t *)p;
    uint8_t total = 0;
    for (size_t i = 1; i < len; i++) {
        total = (uint8_t)(total + b[i]);
    }
    return total;
}

static inline void oepl_add_crc(void *p, size_t len) {
    uint8_t *b = (uint8_t *)p;
    b[0] = oepl_calc_checksum(p, len);
}

static inline bool oepl_check_crc(const void *p, size_t len) {
    const uint8_t *b = (const uint8_t *)p;
    return b[0] == oepl_calc_checksum(p, len);
}

#ifdef __cplusplus
}
#endif
