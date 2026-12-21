#pragma once

/**
 * @file oepl_radio_v2.h
 * @brief OEPL Radio Protocol v2 (COBS + CRC-16/CCITT-FALSE + ACK/retry + block cache).
 *
 * Wire-compatible with OpenEPaperLink upstream oepl-radio-v2.h.
 * Default baud rate is 1000000 (1 Mbaud, 0.00% clock error on TLSR8258 @ 48 MHz and
 * ESP32 @ 80 MHz across Board 04's 1 kOhm series protection resistors).
 * Define OEPL_V2_BAUD=2000000 at compile time for stock upstream ESP32_AP-Flasher interop.
 */

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#ifndef OEPL_V2_BAUD
#define OEPL_V2_BAUD 1000000
#endif

#define V2_PROTO_MAJOR       2
#define V2_PROTO_MINOR       1

#define V2_HANDSHAKE_BAUD    115200
#define V2_BAUD              OEPL_V2_BAUD
#define V2_SWITCH_DELAY_MS   20
#define V2_ACK_TIMEOUT_MS    30
#define V2_OTA_ACK_TIMEOUT_MS 1000
#define V2_RETRIES           3
#define V2_CHUNK_WINDOW      4
#define V2_HEARTBEAT_MS      1000
#define V2_LINK_LOST_MS      5000
#define V2_OTA_LINK_LOST_MS  15000

#define V2_BLOCK_SIZE        4096
#define V2_CHUNK_MAX         240
#define V2_MAX_PAYLOAD       256
#define V2_MAX_FRAME_RAW     (3 + V2_MAX_PAYLOAD + 2)
#define V2_MAX_FRAME_COBS    (V2_MAX_FRAME_RAW + (V2_MAX_FRAME_RAW / 254) + 1)

#define V2_FLAG_RESPONSE     0x01
#define V2_FLAG_RETRANSMIT   0x02

// Message types (wire-identical to upstream oepl-radio-v2.h)
enum v2Type {
    // Host -> Radio
    V2_HELLO           = 0x01,
    V2_HEARTBEAT       = 0x02,
    V2_SET_CONFIG      = 0x03,
    V2_SET_PENDING     = 0x04,
    V2_CANCEL_PENDING  = 0x05,
    V2_DATA_CHUNK      = 0x06,
    V2_DATA_DROP       = 0x07,
    V2_GET_STATS       = 0x08,
    V2_ALLOW_CLEAR     = 0x09,
    V2_ALLOW_ADD       = 0x0A,
    V2_ALLOW_REMOVE    = 0x0B,
    // Host -> Radio OTA
    V2_OTA_INFO        = 0x20,
    V2_OTA_BEGIN       = 0x21,
    V2_OTA_DATA        = 0x22,
    V2_OTA_COMMIT      = 0x23,
    V2_OTA_ABORT       = 0x24,
    // Radio -> Host events
    V2_CHECKIN         = 0x40,
    V2_DATA_NEEDED     = 0x41,
    V2_BLOCK_SERVED    = 0x42,
    V2_XFER_COMPLETE   = 0x43,
    V2_XFER_TIMEOUT    = 0x44,
    V2_TAG_RETURN_DATA = 0x45,
    V2_LOG             = 0x46,
    // Responses
    V2_ACK             = 0x7E,
    V2_NAK             = 0x7F,
    // Typed replies
    V2_HELLO_REPLY     = 0x81,
    V2_STATUS          = 0x82,
    V2_OTA_INFO_REPLY   = 0x90,
    V2_OTA_BEGIN_REPLY  = 0x91,
    V2_OTA_DATA_REPLY   = 0x92,
    V2_OTA_COMMIT_REPLY = 0x93,
};

enum v2NakCode {
    V2_NAK_UNKNOWN_TYPE   = 1,
    V2_NAK_BAD_LENGTH     = 2,
    V2_NAK_INVALID_PARAM  = 3,
    V2_NAK_NO_SLOT        = 4,
    V2_NAK_NO_CACHE_SPACE = 5,
    V2_NAK_BUSY           = 6,
};

// Capability bits
#define V2_CAP_FRAMING         (1u << 0)
#define V2_CAP_BLOCK_CACHE     (1u << 1)
#define V2_CAP_SUBGHZ          (1u << 2)
#define V2_CAP_TAG_RETURN_DATA (1u << 3)
#define V2_CAP_RESERVED_BAUD   (1u << 4)
#define V2_CAP_LOG             (1u << 5)
#define V2_CAP_ALLOW_LIST      (1u << 6)
#define V2_CAP_OTA             (1u << 7)

#define V2_RADIO_24GHZ         0
#define V2_RADIO_SUBGHZ        1

#define V2_CHANNEL_AUTO        0
#define V2_CFG_UNCHANGED_U8    0xFF
#define V2_CFG_UNCHANGED_POWER 0x7F
#define V2_CFG_LOG_FRAMES      0x01
#define V2_CFG_LOCK_MASK       0x06
#define V2_CFG_LOCK_SHIFT      1
#define V2_CFG_AUTO_CHANNEL    0x08
#define V2_CFG_FORCE_RESCAN    0x10
#define V2_LOCK_OFF            0
#define V2_LOCK_LOCKED         1
#define V2_LOCK_LEARNING       2
#define V2_NO_SUBGHZ_CHANNEL   0xFF
#define V2_SUBGHZ_SPEED_250K   0
#define V2_SUBGHZ_SPEED_38K    1

#define V2_PENDING_DATA_FOLLOWS 0x01
#define V2_ALLOW_MAX_MACS       (V2_CHUNK_MAX / 8)

#define V2_CHECKIN_FULL        0
#define V2_CHECKIN_SHORT       1

#ifndef __packed
#define __packed __attribute__((packed))
#endif

struct __packed v2Header {
    uint8_t type;
    uint8_t seq;
    uint8_t flags;
};

struct __packed v2Hello {
    uint8_t protoMajor;
    uint8_t protoMinor;
    uint16_t wantedCaps;
};

struct __packed v2SetConfig {
    uint8_t channel;
    uint8_t subghzChannel;
    int8_t txPowerDbm;
    uint8_t flags;
    uint8_t ledBrightness;
    uint8_t subghzSpeed;
};
#define V2_SET_CONFIG_MIN_LEN 5

struct __packed v2SetPending {
    uint8_t mac[8];
    uint64_t dataVer;
    uint32_t dataSize;
    uint8_t dataType;
    uint8_t dataTypeArg;
    uint16_t nextCheckin;
    uint16_t ttlMin;
    uint8_t flags;
};

struct __packed v2CancelPending {
    uint8_t mac[8];
};

struct __packed v2DataChunk {
    uint64_t dataVer;
    uint32_t offset;
    uint32_t totalSize;
    uint8_t bytes[];
};

struct __packed v2DataDrop {
    uint64_t dataVer;
};

struct __packed v2AllowMac {
    uint8_t mac[8];
};

struct __packed v2HelloReply {
    uint8_t protoMajor;
    uint8_t protoMinor;
    uint16_t fwVersion;
    uint8_t hwType;
    uint8_t mac[8];
    uint16_t caps;
    uint16_t maxPayload;
    uint16_t cacheKb;
    uint16_t pendingSlots;
};

struct __packed v2Status {
    uint32_t uptimeMs;
    uint8_t channel;
    uint8_t subghzChannel;
    int8_t txPowerDbm;
    uint8_t lastResetReason;
    uint16_t pending;
    uint16_t pendingIdle;
    uint16_t cacheUsedKb;
    uint32_t rxFrames;
    uint32_t txFrames;
    uint16_t lateRequestsSkipped;
    uint16_t serialCrcErrors;
    uint16_t serialOverflows;
    uint16_t retransmits;
    uint8_t eventsQueued;
};

struct __packed v2Checkin {
    uint8_t mac[8];
    uint32_t timestampUs;
    int8_t rssi;
    uint8_t lqi;
    uint8_t radio;
    uint8_t channel;
    uint16_t pan;
    uint8_t kind;
    uint64_t answeredVer;
    uint8_t answeredType;
    uint8_t adr[21];
};

struct __packed v2DataNeeded {
    uint8_t mac[8];
    uint64_t dataVer;
    uint8_t blockId;
    uint8_t type;
    uint8_t requestedParts[6];
    uint16_t pleaseWaitMs;
};

struct __packed v2BlockServed {
    uint8_t mac[8];
    uint64_t dataVer;
    uint8_t blockId;
    uint8_t partsRequested;
    uint8_t framesSent;
    int16_t lateMs;
};

struct __packed v2XferEnd {
    uint8_t mac[8];
    uint64_t dataVer;
};

struct __packed v2TagReturnData {
    uint8_t mac[8];
    uint32_t timestampUs;
    int8_t rssi;
    uint8_t lqi;
    uint8_t data[];
};

#ifdef __cplusplus
#define V2_STATIC_ASSERT(cond, msg) static_assert(cond, msg)
#elif defined(__STDC_VERSION__) && __STDC_VERSION__ >= 201112L
#define V2_STATIC_ASSERT(cond, msg) _Static_assert(cond, msg)
#else
#define V2_STATIC_ASSERT_CAT_(a, b) a##b
#define V2_STATIC_ASSERT_CAT(a, b) V2_STATIC_ASSERT_CAT_(a, b)
#define V2_STATIC_ASSERT(cond, msg) typedef char V2_STATIC_ASSERT_CAT(v2_sa_line_, __LINE__)[(cond) ? 1 : -1]
#endif

V2_STATIC_ASSERT(sizeof(struct v2Header) == 3, "v2Header size");
V2_STATIC_ASSERT(sizeof(struct v2Hello) == 4, "v2Hello size");
V2_STATIC_ASSERT(sizeof(struct v2SetConfig) == 6, "v2SetConfig size");
V2_STATIC_ASSERT(sizeof(struct v2SetPending) == 27, "v2SetPending size");
V2_STATIC_ASSERT(sizeof(struct v2CancelPending) == 8, "v2CancelPending size");
V2_STATIC_ASSERT(sizeof(struct v2DataChunk) == 16, "v2DataChunk size");
V2_STATIC_ASSERT(sizeof(struct v2DataDrop) == 8, "v2DataDrop size");
V2_STATIC_ASSERT(sizeof(struct v2HelloReply) == 21, "v2HelloReply size");
V2_STATIC_ASSERT(sizeof(struct v2Status) == 31, "v2Status size");
V2_STATIC_ASSERT(sizeof(struct v2Checkin) == 49, "v2Checkin size");
V2_STATIC_ASSERT(sizeof(struct v2DataNeeded) == 26, "v2DataNeeded size");
V2_STATIC_ASSERT(sizeof(struct v2BlockServed) == 21, "v2BlockServed size");
V2_STATIC_ASSERT(sizeof(struct v2XferEnd) == 16, "v2XferEnd size");
V2_STATIC_ASSERT(sizeof(struct v2TagReturnData) == 14, "v2TagReturnData size");

// CRC-16/CCITT-FALSE: poly 0x1021, init 0xFFFF, no reflection, no final xor
static inline uint16_t v2Crc16(const uint8_t *data, size_t len) {
    uint16_t crc = 0xFFFF;
    for (size_t i = 0; i < len; i++) {
        crc ^= (uint16_t)data[i] << 8;
        for (uint8_t b = 0; b < 8; b++) {
            crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021) : (uint16_t)(crc << 1);
        }
    }
    return crc;
}

// COBS-encode src[0..len-1] into dst (does not append 0x00 delimiter)
static inline size_t v2CobsEncode(const uint8_t *src, size_t len, uint8_t *dst) {
    size_t out = 1;
    size_t codePos = 0;
    uint8_t code = 1;
    for (size_t i = 0; i < len; i++) {
        if (src[i] == 0) {
            dst[codePos] = code;
            codePos = out++;
            code = 1;
        } else {
            dst[out++] = src[i];
            if (++code == 0xFF) {
                dst[codePos] = code;
                codePos = out++;
                code = 1;
            }
        }
    }
    dst[codePos] = code;
    return out;
}

// COBS-decode src[0..len-1] (without 0x00 delimiter) into dst[0..dstMax-1]; returns decoded length or -1
static inline int v2CobsDecode(const uint8_t *src, size_t len, uint8_t *dst, size_t dstMax) {
    size_t in = 0;
    size_t out = 0;
    while (in < len) {
        const uint8_t code = src[in++];
        if (code == 0) return -1;
        for (uint8_t i = 1; i < code; i++) {
            if (in >= len || out >= dstMax || src[in] == 0) return -1;
            dst[out++] = src[in++];
        }
        if (code != 0xFF && in < len) {
            if (out >= dstMax) return -1;
            dst[out++] = 0;
        }
    }
    return (int)out;
}

// Build complete COBS + 0x00 frame into wire (needs V2_MAX_FRAME_COBS + 1 bytes); returns total length or 0
static inline size_t v2BuildFrame(uint8_t type, uint8_t seq, uint8_t flags, const void *payload, size_t len, uint8_t *wire) {
    uint8_t raw[V2_MAX_FRAME_RAW];
    if (len > V2_MAX_PAYLOAD) return 0;
    raw[0] = type;
    raw[1] = seq;
    raw[2] = flags;
    for (size_t i = 0; i < len; i++) {
        raw[3 + i] = ((const uint8_t *)payload)[i];
    }
    const uint16_t crc = v2Crc16(raw, 3 + len);
    raw[3 + len] = (uint8_t)(crc & 0xFF);
    raw[4 + len] = (uint8_t)(crc >> 8);
    const size_t n = v2CobsEncode(raw, len + 5, wire);
    wire[n] = 0x00;
    return n + 1;
}

static inline int v2CheckFrame(const uint8_t *raw, int rawLen) {
    if (rawLen < 5) return 0;
    const uint16_t crc = v2Crc16(raw, (size_t)rawLen - 2);
    return raw[rawLen - 2] == (uint8_t)(crc & 0xFF) && raw[rawLen - 1] == (uint8_t)(crc >> 8);
}

#ifdef __cplusplus
}
#endif
