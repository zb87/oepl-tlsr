#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "block_cache.h"
#include "board_ewn8258.h"
#include "oepl_mac.h"
#include "oepl_proto.h"
#include "oepl_radio_v2.h"
#include "tlsr_ota.h"
#include "v2_link.h"
#include "version_cfg.h"

// Mock hardware globals for host testing
uint32_t g_radio_rx_frames = 0;
uint32_t g_radio_tx_frames = 0;

static uint32_t s_mock_ms = 1000;
static uint8_t s_uart_tx[4096];
static size_t s_uart_tx_len = 0;
static uint32_t s_uart_baud = V2_HANDSHAKE_BAUD;
static uint8_t s_rf_ch = 27;
static int8_t s_rf_pwr = 10;
static uint8_t s_mock_flash[1024 * 1024];
static bool s_rf_paused = false;
static uint32_t s_reboot_count = 0;

struct rf_tx_pkt {
    uint8_t len;
    uint8_t data[128];
};
static struct rf_tx_pkt s_rf_tx[64];
static size_t s_rf_tx_cnt = 0;

bool oepl_hal_rf_tx_busy(void) { return false; }
bool oepl_hal_rf_tx(const uint8_t *mpdu, uint8_t len) {
    assert(s_rf_tx_cnt < 64);
    s_rf_tx[s_rf_tx_cnt].len = len;
    memcpy(s_rf_tx[s_rf_tx_cnt].data, mpdu, len);
    s_rf_tx_cnt++;
    g_radio_tx_frames++;
    return true;
}
void oepl_hal_rf_set_channel(uint8_t ch) { s_rf_ch = ch; }
void oepl_hal_rf_set_tx_power(int8_t dbm) { s_rf_pwr = dbm; }
void oepl_hal_uart_set_baud(uint32_t baud) { s_uart_baud = baud; }
void oepl_hal_uart_flush_rx(void) {}
void oepl_hal_uart_write(const uint8_t *data, size_t len) {
    assert(s_uart_tx_len + len <= sizeof(s_uart_tx));
    memcpy(s_uart_tx + s_uart_tx_len, data, len);
    s_uart_tx_len += len;
}
uint32_t oepl_hal_millis(void) { return s_mock_ms; }
uint32_t oepl_hal_micros(void) { return s_mock_ms * 1000UL; }
void oepl_hal_delay_ms(uint32_t ms) { s_mock_ms += ms; }
uint8_t oepl_hal_reset_reason(void) { return 0; }
void oepl_hal_flash_read(uint32_t addr, uint8_t *buf, size_t len) {
    assert(addr + len <= sizeof(s_mock_flash));
    memcpy(buf, s_mock_flash + addr, len);
}
void oepl_hal_flash_write(uint32_t addr, const uint8_t *buf, size_t len) {
    assert(addr + len <= sizeof(s_mock_flash));
    for (size_t i = 0; i < len; i++) {
        s_mock_flash[addr + i] &= buf[i]; // NOR flash 1->0 semantics
    }
}
void oepl_hal_flash_erase_sector(uint32_t addr) {
    const uint32_t sec = addr & ~(TLSR_OTA_SECTOR_SIZE - 1UL);
    assert(sec + TLSR_OTA_SECTOR_SIZE <= sizeof(s_mock_flash));
    memset(s_mock_flash + sec, 0xFF, TLSR_OTA_SECTOR_SIZE);
}
void oepl_hal_wd_clear(void) {}
void oepl_hal_rf_set_paused(bool paused) { s_rf_paused = paused; }
void oepl_hal_reboot(void) { s_reboot_count++; }

static void reset_mocks(void) {
    s_mock_ms = 1000;
    s_uart_tx_len = 0;
    s_uart_baud = V2_HANDSHAKE_BAUD;
    s_rf_tx_cnt = 0;
    g_radio_rx_frames = 0;
    g_radio_tx_frames = 0;
    s_rf_paused = false;
    s_reboot_count = 0;
    memset(s_mock_flash, 0xFF, sizeof(s_mock_flash));
}

static size_t send_v2_req(uint8_t type, uint8_t seq, const void *pld, size_t len, uint8_t *raw_reply_out) {
    s_uart_tx_len = 0;
    uint8_t wire[V2_MAX_FRAME_COBS + 1];
    size_t n = v2BuildFrame(type, seq, 0, pld, len, wire);
    assert(n > 0);
    oepl_mac_on_uart_bytes(wire, n);
    assert(s_uart_tx_len > 1);
    assert(s_uart_tx[s_uart_tx_len - 1] == 0x00);
    int dec = v2CobsDecode(s_uart_tx, s_uart_tx_len - 1, raw_reply_out, V2_MAX_FRAME_RAW);
    assert(dec >= 5);
    assert(v2CheckFrame(raw_reply_out, dec));
    return (size_t)dec;
}

static void ack_next_event(uint8_t *ev_type_out, uint8_t *ev_pld_out, size_t *ev_len_out) {
    if (s_uart_tx_len == 0) {
        oepl_mac_poll();
    }
    assert(s_uart_tx_len > 1);
    assert(s_uart_tx[s_uart_tx_len - 1] == 0x00);
    uint8_t raw[V2_MAX_FRAME_RAW];
    int dec = v2CobsDecode(s_uart_tx, s_uart_tx_len - 1, raw, sizeof(raw));
    assert(dec >= 5);
    assert(v2CheckFrame(raw, dec));
    const struct v2Header *h = (const struct v2Header *)raw;
    *ev_type_out = h->type;
    *ev_len_out = (size_t)dec - sizeof(struct v2Header) - 2;
    memcpy(ev_pld_out, raw + sizeof(struct v2Header), *ev_len_out);
    s_uart_tx_len = 0;

    uint8_t ack_wire[V2_MAX_FRAME_COBS + 1];
    size_t an = v2BuildFrame(V2_ACK, h->seq, V2_FLAG_RESPONSE, NULL, 0, ack_wire);
    oepl_mac_on_uart_bytes(ack_wire, an);
}

static void test_cobs_and_crc(void) {
    uint8_t sample[64];
    for (int i = 0; i < 64; i++) sample[i] = (i % 7 == 0) ? 0 : (uint8_t)(i * 3 + 1);
    uint8_t wire[V2_MAX_FRAME_COBS + 1];
    size_t n = v2BuildFrame(V2_HELLO, 0x2A, 0, sample, sizeof(sample), wire);
    assert(n > 0 && wire[n - 1] == 0x00);
    for (size_t i = 0; i < n - 1; i++) assert(wire[i] != 0x00);

    uint8_t raw[V2_MAX_FRAME_RAW];
    int dec = v2CobsDecode(wire, n - 1, raw, sizeof(raw));
    assert(dec == (int)(3 + sizeof(sample) + 2));
    assert(v2CheckFrame(raw, dec));
    raw[5] ^= 0x01;
    assert(!v2CheckFrame(raw, dec));
    printf("PASS: test_cobs_and_crc\n");
}

static void test_ascii_v2_handshake_and_config(void) {
    reset_mocks();
    const uint8_t self_mac[8] = {0x11, 0x22, 0x33, 0xFE, 0xFF, 0x44, 0x55, 0x66};
    oepl_mac_init(self_mac, 27, 10);
    assert(memcmp(s_uart_tx, "RES>RDY>", 8) == 0);

    s_uart_tx_len = 0;
    oepl_mac_on_uart_bytes((const uint8_t *)"RDY?", 4);
    assert(s_uart_tx_len == 4 && memcmp(s_uart_tx, "ACK>", 4) == 0);

    s_uart_tx_len = 0;
    oepl_mac_on_uart_bytes((const uint8_t *)"NFO?", 4);
    s_uart_tx[s_uart_tx_len] = '\0';
    assert(strstr((char *)s_uart_tx, "ACK>TYP>F8VER>0029") != NULL);
    assert(strstr((char *)s_uart_tx, "CAP>00CB") != NULL);

    s_uart_tx_len = 0;
    oepl_mac_on_uart_bytes((const uint8_t *)"FRM1", 4);
    assert(memcmp(s_uart_tx, "ACK>", 4) == 0);
    assert(s_uart_baud == V2_BAUD);
    assert(v2_active());

    uint8_t raw[V2_MAX_FRAME_RAW];
    struct v2Hello hello = {.protoMajor = V2_PROTO_MAJOR, .protoMinor = V2_PROTO_MINOR, .wantedCaps = 0xFFFF};
    size_t rlen = send_v2_req(V2_HELLO, 1, &hello, sizeof(hello), raw);
    assert(rlen == sizeof(struct v2Header) + sizeof(struct v2HelloReply) + 2);
    const struct v2HelloReply *hr = (const struct v2HelloReply *)(raw + sizeof(struct v2Header));
    assert(hr->hwType == OEPL_AP_HW_TYPE);
    assert(hr->cacheKb == 24);
    assert(hr->pendingSlots == 64);

    // Duplicate seq=2 SET_CONFIG should replay identical reply without re-applying
    struct v2SetConfig sc = {.channel = 15, .subghzChannel = V2_NO_SUBGHZ_CHANNEL, .txPowerDbm = 5, .ledBrightness = 0, .flags = 0, .subghzSpeed = 0};
    rlen = send_v2_req(V2_SET_CONFIG, 2, &sc, sizeof(sc), raw);
    assert(raw[0] == V2_ACK && s_rf_ch == 15 && s_rf_pwr == 5);
    sc.channel = 20;
    rlen = send_v2_req(V2_SET_CONFIG, 2, &sc, sizeof(sc), raw);
    assert(raw[0] == V2_ACK && s_rf_ch == 15); // unchanged due to duplicate seq!
    printf("PASS: test_ascii_v2_handshake_and_config\n");
}

static void test_ota_802154_block_burst_flow(void) {
    reset_mocks();
    const uint8_t self_mac[8] = {0xAA, 0xBB, 0xCC, 0xFE, 0xFF, 0x01, 0x02, 0x03};
    const uint8_t tag_mac[8]  = {0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80};
    oepl_mac_init(self_mac, 27, 10);
    oepl_mac_on_uart_bytes((const uint8_t *)"FRM1", 4);

    uint8_t raw[V2_MAX_FRAME_RAW];
    struct v2Hello hello = {.protoMajor = V2_PROTO_MAJOR, .protoMinor = V2_PROTO_MINOR, .wantedCaps = 0xFFFF};
    send_v2_req(V2_HELLO, 1, &hello, sizeof(hello), raw);

    // 1. Tag sends PKT_PING -> expect PKT_PONG with channel 27
    uint8_t ping[sizeof(struct oepl_mac_frame_bcast) + 1];
    struct oepl_mac_frame_bcast *bh = (struct oepl_mac_frame_bcast *)ping;
    memset(bh, 0, sizeof(*bh));
    bh->fcs.frameType = OEPL_FRAME_TYPE_DATA;
    bh->fcs.destAddrType = OEPL_ADDR_MODE_SHORT;
    bh->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
    bh->dstPan = 0xFFFF;
    bh->dstAddr = 0xFFFF;
    bh->srcPan = OEPL_PROTO_PAN_ID;
    memcpy(bh->src, tag_mac, 8);
    ping[sizeof(*bh)] = PKT_PING;

    s_rf_tx_cnt = 0;
    oepl_mac_on_rf_rx(ping, sizeof(ping), -45, 200);
    assert(s_rf_tx_cnt == 1);
    assert(s_rf_tx[0].data[sizeof(struct oepl_mac_frame_normal)] == PKT_PONG);
    assert(s_rf_tx[0].data[sizeof(struct oepl_mac_frame_normal) + 1] == 27);

    // 2. Host queues pending transfer & preloads 1 block (4096 bytes)
    const uint64_t ver = 0xCAFEBABEDEADBEEFULL;
    struct v2SetPending sp = {
        .dataVer = ver,
        .dataSize = 4096,
        .dataType = DATATYPE_IMG_RAW_1BPP,
        .dataTypeArg = EPD_LUT_DEFAULT,
        .nextCheckin = 0,
        .ttlMin = 10,
        .flags = V2_PENDING_DATA_FOLLOWS,
    };
    memcpy(sp.mac, tag_mac, 8);
    send_v2_req(V2_SET_PENDING, 2, &sp, sizeof(sp), raw);
    assert(raw[0] == V2_ACK);

    uint8_t payload4k[4096];
    for (int i = 0; i < 4096; i++) payload4k[i] = (uint8_t)(i & 0xFF);
    uint8_t seq = 3;
    for (uint32_t off = 0; off < 4096; off += V2_CHUNK_MAX) {
        size_t chunk_len = (4096 - off > V2_CHUNK_MAX) ? V2_CHUNK_MAX : (4096 - off);
        uint8_t msg[sizeof(struct v2DataChunk) + V2_CHUNK_MAX];
        struct v2DataChunk *dc = (struct v2DataChunk *)msg;
        dc->dataVer = ver;
        dc->offset = off;
        dc->totalSize = 4096;
        memcpy(dc->bytes, payload4k + off, chunk_len);
        send_v2_req(V2_DATA_CHUNK, seq++, msg, sizeof(struct v2DataChunk) + chunk_len, raw);
        assert(raw[0] == V2_ACK);
    }
    assert(cache_complete(cache_find(ver, 0)));

    // 3. Tag sends PKT_AVAIL_DATA_REQ -> expect PKT_AVAIL_DATA_INFO + V2_CHECKIN
    uint8_t adr_pkt[sizeof(struct oepl_mac_frame_bcast) + 1 + sizeof(struct oepl_avail_data_req)];
    memcpy(adr_pkt, bh, sizeof(*bh));
    adr_pkt[sizeof(*bh)] = PKT_AVAIL_DATA_REQ;
    struct oepl_avail_data_req *adr = (struct oepl_avail_data_req *)(adr_pkt + sizeof(*bh) + 1);
    memset(adr, 0, sizeof(*adr));
    adr->batteryMv = 2950;
    adr->temperature = 22;
    adr->hwType = 0x34;
    adr->wakeupReason = WAKEUP_REASON_TIMED;
    oepl_add_crc(adr, sizeof(*adr));

    s_uart_tx_len = 0;
    s_rf_tx_cnt = 0;
    oepl_mac_on_rf_rx(adr_pkt, sizeof(adr_pkt), -50, 180);
    assert(s_rf_tx_cnt == 1);
    assert(s_rf_tx[0].data[sizeof(struct oepl_mac_frame_normal)] == PKT_AVAIL_DATA_INFO);
    const struct oepl_avail_data_info *info =
        (const struct oepl_avail_data_info *)(s_rf_tx[0].data + sizeof(struct oepl_mac_frame_normal) + 1);
    assert(info->dataVer == ver && info->dataSize == 4096 && info->dataType == DATATYPE_IMG_RAW_1BPP);

    uint8_t ev_type, ev_pld[128];
    size_t ev_len;
    ack_next_event(&ev_type, ev_pld, &ev_len);
    assert(ev_type == V2_CHECKIN && ev_len == sizeof(struct v2Checkin));
    const struct v2Checkin *ci = (const struct v2Checkin *)ev_pld;
    const struct oepl_avail_data_req *ci_adr = (const struct oepl_avail_data_req *)ci->adr;
    assert(ci_adr->batteryMv == 2950 && ci_adr->hwType == 0x34 && ci->answeredVer == ver);

    // 4a. Initial PKT_BLOCK_REQUEST for 3 parts (trailing partial block) -> cached (3ms) + 3 frames (no doubling)
    uint8_t breq_pkt[sizeof(struct oepl_mac_frame_normal) + 1 + sizeof(struct oepl_block_request)];
    struct oepl_mac_frame_normal *nh = (struct oepl_mac_frame_normal *)breq_pkt;
    memset(nh, 0, sizeof(*nh));
    nh->fcs.frameType = OEPL_FRAME_TYPE_DATA;
    nh->fcs.panIdCompressed = 1;
    nh->fcs.destAddrType = OEPL_ADDR_MODE_LONG;
    nh->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
    nh->pan = OEPL_PROTO_PAN_ID;
    memcpy(nh->dst, self_mac, 8);
    memcpy(nh->src, tag_mac, 8);
    breq_pkt[sizeof(*nh)] = PKT_BLOCK_REQUEST;
    struct oepl_block_request *breq = (struct oepl_block_request *)(breq_pkt + sizeof(*nh) + 1);
    memset(breq, 0, sizeof(*breq));
    breq->ver = ver;
    breq->blockId = 0;
    breq->requestedParts[0] = 0x07; // parts 0, 1, 2
    oepl_add_crc(breq, sizeof(*breq));

    s_rf_tx_cnt = 0;
    oepl_mac_on_rf_rx(breq_pkt, sizeof(breq_pkt), -48, 190);
    assert(s_rf_tx_cnt == 1);
    assert(s_rf_tx[0].data[sizeof(*nh)] == PKT_BLOCK_REQUEST_ACK);
    const struct oepl_block_request_ack *back =
        (const struct oepl_block_request_ack *)(s_rf_tx[0].data + sizeof(*nh) + 1);
    assert(back->pleaseWaitMs == 3);

    s_mock_ms += 5;
    s_uart_tx_len = 0;
    s_rf_tx_cnt = 0;
    for (int i = 0; i < 6; i++) oepl_mac_poll();
    assert(s_rf_tx_cnt == 3); // initial request: 3 parts, no doubling
    assert(s_rf_tx[0].data[sizeof(*nh)] == PKT_BLOCK_PART);
    ack_next_event(&ev_type, ev_pld, &ev_len);
    assert(ev_type == V2_BLOCK_SERVED);

    // 4b. Retry request (same block, 2 missing parts) -> cached (3ms) + burst of 4 frames (2x doubled)
    breq_pkt[sizeof(*nh)] = PKT_BLOCK_PARTIAL_REQUEST;
    breq->requestedParts[0] = 0x03; // parts 0 and 1
    oepl_add_crc(breq, sizeof(*breq));

    s_rf_tx_cnt = 0;
    oepl_mac_on_rf_rx(breq_pkt, sizeof(breq_pkt), -48, 190);
    assert(s_rf_tx_cnt == 1);
    assert(s_rf_tx[0].data[sizeof(*nh)] == PKT_BLOCK_REQUEST_ACK);
    back = (const struct oepl_block_request_ack *)(s_rf_tx[0].data + sizeof(*nh) + 1);
    assert(back->pleaseWaitMs == 3);

    s_mock_ms += 5;
    s_uart_tx_len = 0;
    s_rf_tx_cnt = 0;
    for (int i = 0; i < 6; i++) oepl_mac_poll();
    assert(s_rf_tx_cnt == 4); // 2 requested parts * 2 repeats
    assert(s_rf_tx[0].data[sizeof(*nh)] == PKT_BLOCK_PART);
    ack_next_event(&ev_type, ev_pld, &ev_len);
    assert(ev_type == V2_BLOCK_SERVED);

    // 5. Tag sends PKT_XFER_COMPLETE -> ACK + V2_XFER_COMPLETE + cache dropped
    uint8_t xfc[sizeof(struct oepl_mac_frame_normal) + 1];
    memcpy(xfc, nh, sizeof(*nh));
    xfc[sizeof(*nh)] = PKT_XFER_COMPLETE;
    s_uart_tx_len = 0;
    s_rf_tx_cnt = 0;
    oepl_mac_on_rf_rx(xfc, sizeof(xfc), -48, 190);
    assert(s_rf_tx_cnt == 1 && s_rf_tx[0].data[sizeof(*nh)] == PKT_XFER_COMPLETE_ACK);
    ack_next_event(&ev_type, ev_pld, &ev_len);
    assert(ev_type == V2_XFER_COMPLETE);
    assert(oepl_mac_pending_count() == 0);
    assert(cache_find(ver, 0) == -1);
    printf("PASS: test_ota_802154_block_burst_flow\n");
}

static size_t build_test_fw_image(uint8_t *out, size_t size, uint32_t file_ver, uint16_t image_type) {
    assert(size >= 64 && (size % 16) == 4 && size <= TLSR_OTA_MAX_IMAGE_SIZE);
    for (size_t i = 0; i < size - 4; i++) {
        out[i] = (uint8_t)((i * 37 + 11) & 0xFF);
    }
    out[0x00] = 0x58;
    out[0x01] = 0x80;
    out[0x02] = (uint8_t)(file_ver & 0xFF);
    out[0x03] = (uint8_t)((file_ver >> 8) & 0xFF);
    out[0x04] = (uint8_t)((file_ver >> 16) & 0xFF);
    out[0x05] = (uint8_t)((file_ver >> 24) & 0xFF);
    out[0x06] = TLSR_OTA_TELINK_MAGIC0;
    out[0x07] = TLSR_OTA_TELINK_MAGIC1;
    out[0x08] = 0x4B;
    out[0x09] = 0x4E;
    out[0x0A] = 0x4C;
    out[0x0B] = 0x54;
    out[0x12] = (uint8_t)(TLSR_OTA_MFR_TELINK & 0xFF);
    out[0x13] = (uint8_t)(TLSR_OTA_MFR_TELINK >> 8);
    out[0x14] = (uint8_t)(image_type & 0xFF);
    out[0x15] = (uint8_t)(image_type >> 8);
    out[0x18] = (uint8_t)(size & 0xFF);
    out[0x19] = (uint8_t)((size >> 8) & 0xFF);
    out[0x1A] = (uint8_t)((size >> 16) & 0xFF);
    out[0x1B] = (uint8_t)((size >> 24) & 0xFF);
    const uint32_t crc = tlsr_ota_crc32_update(0xFFFFFFFFUL, out, size - 4);
    out[size - 4] = (uint8_t)(crc & 0xFF);
    out[size - 3] = (uint8_t)((crc >> 8) & 0xFF);
    out[size - 2] = (uint8_t)((crc >> 16) & 0xFF);
    out[size - 1] = (uint8_t)((crc >> 24) & 0xFF);
    return size;
}

static void stream_fw_via_v2(const uint8_t *fw, size_t fw_len, uint8_t *seq_io,
                             uint8_t flags, uint8_t expect_target_bank) {
    struct tlsr_ota_image_meta meta;
    assert(tlsr_ota_validate_buffer(fw, fw_len, IMAGE_TYPE, (flags & TLSR_OTA_FLAG_FORCE_TYPE) != 0, &meta) == TLSR_OTA_OK);

    uint8_t raw[V2_MAX_FRAME_RAW];
    struct tlsr_ota_begin_req breq = {
        .total_size = (uint32_t)fw_len,
        .expected_crc32 = meta.crc32,
        .image_type = meta.image_type,
        .flags = flags,
        .reserved = 0,
    };
    size_t rlen = send_v2_req(V2_OTA_BEGIN, (*seq_io)++, &breq, sizeof(breq), raw);
    assert(raw[0] == V2_OTA_BEGIN_REPLY && rlen == sizeof(struct v2Header) + sizeof(struct tlsr_ota_begin_resp) + 2);
    const struct tlsr_ota_begin_resp *bresp = (const struct tlsr_ota_begin_resp *)(raw + sizeof(struct v2Header));
    assert(bresp->status == TLSR_OTA_OK && bresp->target_bank == expect_target_bank);
    assert(s_rf_paused);

    const uint16_t chunk_sz = bresp->max_chunk_size;
    uint32_t off = 0;
    while (off < fw_len) {
        size_t n = fw_len - off;
        if (n > chunk_sz) n = chunk_sz;
        uint8_t pkt[sizeof(struct tlsr_ota_data_req) + TLSR_OTA_MAX_CHUNK_CAP];
        struct tlsr_ota_data_req *dr = (struct tlsr_ota_data_req *)pkt;
        dr->offset = off;
        memcpy(dr->bytes, fw + off, n);
        rlen = send_v2_req(V2_OTA_DATA, (*seq_io)++, pkt, sizeof(struct tlsr_ota_data_req) + n, raw);
        assert(raw[0] == V2_OTA_DATA_REPLY);
        const struct tlsr_ota_data_resp *dresp = (const struct tlsr_ota_data_resp *)(raw + sizeof(struct v2Header));
        assert(dresp->status == TLSR_OTA_OK);
        off += (uint32_t)n;
        assert(dresp->next_offset == off);
    }

    // Before commit, target bank's byte +8 must still be 0xFF (deferred)
    const uint32_t taddr = expect_target_bank ? TLSR_OTA_BANK1_ADDR : TLSR_OTA_BANK0_ADDR;
    assert(s_mock_flash[taddr + TLSR_OTA_FLAG_OFFSET] == 0xFF);

    struct tlsr_ota_commit_req creq = {.expected_crc32 = meta.crc32};
    rlen = send_v2_req(V2_OTA_COMMIT, (*seq_io)++, &creq, sizeof(creq), raw);
    assert(raw[0] == V2_OTA_COMMIT_REPLY);
    const struct tlsr_ota_commit_resp *cresp = (const struct tlsr_ota_commit_resp *)(raw + sizeof(struct v2Header));
    assert(cresp->status == TLSR_OTA_OK && cresp->new_bank == expect_target_bank);
    assert(s_mock_flash[taddr + TLSR_OTA_FLAG_OFFSET] == 0x4B);
    const uint32_t oaddr = expect_target_bank ? TLSR_OTA_BANK0_ADDR : TLSR_OTA_BANK1_ADDR;
    assert(s_mock_flash[oaddr + TLSR_OTA_FLAG_OFFSET] == 0x00);

    // Poll triggers delayed reboot
    const uint32_t prev_reboots = s_reboot_count;
    oepl_mac_poll();
    assert(s_reboot_count == prev_reboots + 1);
}

static void test_dual_bank_uart_ota(void) {
    reset_mocks();
    const uint8_t self_mac[8] = {0xAA, 0xBB, 0xCC, 0xFE, 0xFF, 0x01, 0x02, 0x03};

    // Pre-populate Bank 0 with initial image (version 0x00250001)
    uint8_t fw0[5124];
    build_test_fw_image(fw0, sizeof(fw0), 0x00250001, IMAGE_TYPE);
    memcpy(s_mock_flash + TLSR_OTA_BANK0_ADDR, fw0, sizeof(fw0));
    // Also place stale 0x4B at 0x20008 to verify Bank 1 commit cleans it up
    s_mock_flash[TLSR_OTA_MID_PROBE_ADDR + TLSR_OTA_FLAG_OFFSET] = 0x4B;

    oepl_mac_init(self_mac, 27, 10);
    oepl_mac_on_uart_bytes((const uint8_t *)"FRM1", 4);
    uint8_t raw[V2_MAX_FRAME_RAW];
    uint8_t seq = 1;
    struct v2Hello hello = {.protoMajor = V2_PROTO_MAJOR, .protoMinor = V2_PROTO_MINOR, .wantedCaps = 0xFFFF};
    send_v2_req(V2_HELLO, seq++, &hello, sizeof(hello), raw);
    const struct v2HelloReply *hr = (const struct v2HelloReply *)(raw + sizeof(struct v2Header));
    assert((hr->caps & V2_CAP_OTA) != 0);

    // 1. Query INFO -> Bank 0, version 0x00250001
    send_v2_req(V2_OTA_INFO, seq++, NULL, 0, raw);
    assert(raw[0] == V2_OTA_INFO_REPLY);
    const struct tlsr_ota_info_resp *ir = (const struct tlsr_ota_info_resp *)(raw + sizeof(struct v2Header));
    assert(ir->active_bank == 0 && ir->active_file_version == 0x00250001 && ir->image_type == IMAGE_TYPE);

    // 2. Reject wrong image_type unless FORCE flag is set
    struct tlsr_ota_begin_req bad_req = {.total_size = 5124, .expected_crc32 = 0x12345678, .image_type = 0x8269, .flags = 0};
    send_v2_req(V2_OTA_BEGIN, seq++, &bad_req, sizeof(bad_req), raw);
    assert(((const struct tlsr_ota_begin_resp *)(raw + sizeof(struct v2Header)))->status == TLSR_OTA_ERR_IMAGE_TYPE);

    // 3. Stream Bank 0 -> Bank 1
    uint8_t fw1[6148];
    build_test_fw_image(fw1, sizeof(fw1), 0x00260002, IMAGE_TYPE);
    stream_fw_via_v2(fw1, sizeof(fw1), &seq, 0, 1);
    assert(s_mock_flash[TLSR_OTA_MID_PROBE_ADDR + TLSR_OTA_FLAG_OFFSET] == 0xFF);

    // Simulate reboot into Bank 1
    oepl_mac_init(self_mac, 27, 10);
    oepl_mac_on_uart_bytes((const uint8_t *)"FRM1", 4);
    seq = 1;
    send_v2_req(V2_HELLO, seq++, &hello, sizeof(hello), raw);
    send_v2_req(V2_OTA_INFO, seq++, NULL, 0, raw);
    ir = (const struct tlsr_ota_info_resp *)(raw + sizeof(struct v2Header));
    assert(ir->active_bank == 1 && ir->active_file_version == 0x00260002);

    // 4. Mid-transfer ABORT leaves Bank 1 active and Bank 0 byte+8 at 0xFF
    uint8_t fw2[4096 + 4];
    build_test_fw_image(fw2, sizeof(fw2), 0x00270003, 0x9999);
    struct tlsr_ota_image_meta m2;
    assert(tlsr_ota_validate_buffer(fw2, sizeof(fw2), IMAGE_TYPE, true, &m2) == TLSR_OTA_OK);
    struct tlsr_ota_begin_req breq2 = {.total_size = sizeof(fw2), .expected_crc32 = m2.crc32, .image_type = 0x9999, .flags = TLSR_OTA_FLAG_FORCE_TYPE};
    send_v2_req(V2_OTA_BEGIN, seq++, &breq2, sizeof(breq2), raw);
    assert(((const struct tlsr_ota_begin_resp *)(raw + sizeof(struct v2Header)))->status == TLSR_OTA_OK);
    uint8_t dpkt[sizeof(struct tlsr_ota_data_req) + 64];
    ((struct tlsr_ota_data_req *)dpkt)->offset = 0;
    memcpy(((struct tlsr_ota_data_req *)dpkt)->bytes, fw2, 64);
    send_v2_req(V2_OTA_DATA, seq++, dpkt, sizeof(dpkt), raw);
    send_v2_req(V2_OTA_ABORT, seq++, NULL, 0, raw);
    assert(raw[0] == V2_ACK && !s_rf_paused);
    assert(s_mock_flash[TLSR_OTA_BANK0_ADDR + TLSR_OTA_FLAG_OFFSET] == 0xFF);
    assert(s_mock_flash[TLSR_OTA_BANK1_ADDR + TLSR_OTA_FLAG_OFFSET] == 0x4B);

    // 5. Bad CRC at COMMIT rejected without touching Bank 1
    struct tlsr_ota_begin_req breq_badcrc = {.total_size = sizeof(fw2), .expected_crc32 = m2.crc32 ^ 1U, .image_type = 0x9999, .flags = TLSR_OTA_FLAG_FORCE_TYPE};
    send_v2_req(V2_OTA_BEGIN, seq++, &breq_badcrc, sizeof(breq_badcrc), raw);
    for (uint32_t off = 0; off < sizeof(fw2); off += 224) {
        size_t n = sizeof(fw2) - off;
        if (n > 224) n = 224;
        uint8_t p[sizeof(struct tlsr_ota_data_req) + 224];
        ((struct tlsr_ota_data_req *)p)->offset = off;
        memcpy(((struct tlsr_ota_data_req *)p)->bytes, fw2 + off, n);
        send_v2_req(V2_OTA_DATA, seq++, p, sizeof(struct tlsr_ota_data_req) + n, raw);
    }
    struct tlsr_ota_commit_req creq_bad = {.expected_crc32 = m2.crc32 ^ 1U};
    send_v2_req(V2_OTA_COMMIT, seq++, &creq_bad, sizeof(creq_bad), raw);
    assert(((const struct tlsr_ota_commit_resp *)(raw + sizeof(struct v2Header)))->status == TLSR_OTA_ERR_CRC);
    assert(s_mock_flash[TLSR_OTA_BANK1_ADDR + TLSR_OTA_FLAG_OFFSET] == 0x4B);
    assert(s_mock_flash[TLSR_OTA_BANK0_ADDR + TLSR_OTA_FLAG_OFFSET] == 0xFF);

    // 6. Successful Bank 1 -> Bank 0 ping-pong (with FORCE flag for different image_type)
    stream_fw_via_v2(fw2, sizeof(fw2), &seq, TLSR_OTA_FLAG_FORCE_TYPE, 0);
    oepl_mac_init(self_mac, 27, 10);
    oepl_mac_on_uart_bytes((const uint8_t *)"FRM1", 4);
    seq = 1;
    send_v2_req(V2_HELLO, seq++, &hello, sizeof(hello), raw);
    send_v2_req(V2_OTA_INFO, seq++, NULL, 0, raw);
    ir = (const struct tlsr_ota_info_resp *)(raw + sizeof(struct v2Header));
    assert(ir->active_bank == 0 && ir->active_file_version == 0x00270003);

    printf("PASS: test_dual_bank_uart_ota\n");
}

static void send_checkin_pkt(const uint8_t tag_mac[8]) {
    uint8_t adr_pkt[sizeof(struct oepl_mac_frame_bcast) + 1 + sizeof(struct oepl_avail_data_req)];
    struct oepl_mac_frame_bcast *bh = (struct oepl_mac_frame_bcast *)adr_pkt;
    memset(bh, 0, sizeof(*bh));
    bh->fcs.frameType = OEPL_FRAME_TYPE_DATA;
    bh->fcs.destAddrType = OEPL_ADDR_MODE_SHORT;
    bh->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
    bh->dstPan = 0xFFFF;
    bh->dstAddr = 0xFFFF;
    bh->srcPan = OEPL_PROTO_PAN_ID;
    memcpy(bh->src, tag_mac, 8);
    adr_pkt[sizeof(*bh)] = PKT_AVAIL_DATA_REQ;
    struct oepl_avail_data_req *adr = (struct oepl_avail_data_req *)(adr_pkt + sizeof(*bh) + 1);
    memset(adr, 0, sizeof(*adr));
    adr->batteryMv = 3000;
    adr->hwType = 0x63;
    oepl_add_crc(adr, sizeof(*adr));
    oepl_mac_on_rf_rx(adr_pkt, sizeof(adr_pkt), -65, 110);
}

static void test_concurrent_xfer_deferral(void) {
    reset_mocks();
    const uint8_t self_mac[8] = {0xAA, 0xBB, 0xCC, 0xFE, 0xFF, 0x01, 0x02, 0x03};
    const uint8_t mac_a[8]    = {0x01, 0x02, 0x03, 0xFE, 0xFF, 0x38, 0xC1, 0xA4};
    const uint8_t mac_b[8]    = {0x02, 0x02, 0x03, 0xFE, 0xFF, 0x38, 0xC1, 0xA4};
    const uint8_t mac_c[8]    = {0x03, 0x02, 0x03, 0xFE, 0xFF, 0x38, 0xC1, 0xA4};
    oepl_mac_init(self_mac, 27, 10);
    oepl_mac_on_uart_bytes((const uint8_t *)"FRM1", 4);

    uint8_t raw[V2_MAX_FRAME_RAW];
    struct v2Hello hello = {.protoMajor = V2_PROTO_MAJOR, .protoMinor = V2_PROTO_MINOR, .wantedCaps = 0xFFFF};
    send_v2_req(V2_HELLO, 1, &hello, sizeof(hello), raw);

    const uint64_t ver_a = 0xAAAA000000000001ULL;
    const uint64_t ver_b = 0xBBBB000000000002ULL;
    const uint64_t ver_c = 0xCCCC000000000003ULL;
    struct v2SetPending sp = {
        .dataSize = 46084,
        .dataType = DATATYPE_FW_UPDATE,
        .dataTypeArg = 0,
        .nextCheckin = 0,
        .ttlMin = 10,
        .flags = 0,
    };
    memcpy(sp.mac, mac_a, 8); sp.dataVer = ver_a; send_v2_req(V2_SET_PENDING, 2, &sp, sizeof(sp), raw); assert(raw[0] == V2_ACK);
    memcpy(sp.mac, mac_b, 8); sp.dataVer = ver_b; send_v2_req(V2_SET_PENDING, 3, &sp, sizeof(sp), raw); assert(raw[0] == V2_ACK);
    memcpy(sp.mac, mac_c, 8); sp.dataVer = ver_c; send_v2_req(V2_SET_PENDING, 4, &sp, sizeof(sp), raw); assert(raw[0] == V2_ACK);

    uint8_t ev_type, ev_pld[128];
    size_t ev_len;

    // 1. Tag A checks in -> claims active transfer lock and gets DATATYPE_FW_UPDATE
    s_uart_tx_len = 0;
    s_rf_tx_cnt = 0;
    send_checkin_pkt(mac_a);
    assert(s_rf_tx_cnt == 1);
    const struct oepl_avail_data_info *info =
        (const struct oepl_avail_data_info *)(s_rf_tx[0].data + sizeof(struct oepl_mac_frame_normal) + 1);
    assert(info->dataType == DATATYPE_FW_UPDATE && info->dataVer == ver_a);
    ack_next_event(&ev_type, ev_pld, &ev_len);
    assert(ev_type == V2_CHECKIN);
    const struct v2Checkin *ci = (const struct v2Checkin *)ev_pld;
    assert(ci->answeredType == DATATYPE_FW_UPDATE && ci->answeredVer == ver_a);

    // 2. Tag B checks in 200ms later (while Tag A is erasing flash) -> deferred cleanly with 8s nextCheckIn
    s_mock_ms += 200;
    s_uart_tx_len = 0;
    s_rf_tx_cnt = 0;
    send_checkin_pkt(mac_b);
    assert(s_rf_tx_cnt == 1);
    info = (const struct oepl_avail_data_info *)(s_rf_tx[0].data + sizeof(struct oepl_mac_frame_normal) + 1);
    assert(info->dataType == DATATYPE_NOUPDATE);
    assert(info->nextCheckIn == (uint16_t)(0x8000u | 8u));
    ack_next_event(&ev_type, ev_pld, &ev_len);
    assert(ev_type == V2_CHECKIN);
    ci = (const struct v2Checkin *)ev_pld;
    // answeredVer stays ver_b so host knows slot is still intact & intentionally deferred
    assert(ci->answeredType == DATATYPE_NOUPDATE && ci->answeredVer == ver_b);

    // 3. Tag C checks in 100ms later -> deferred with staggered 11s nextCheckIn
    s_mock_ms += 100;
    s_uart_tx_len = 0;
    s_rf_tx_cnt = 0;
    send_checkin_pkt(mac_c);
    assert(s_rf_tx_cnt == 1);
    info = (const struct oepl_avail_data_info *)(s_rf_tx[0].data + sizeof(struct oepl_mac_frame_normal) + 1);
    assert(info->dataType == DATATYPE_NOUPDATE);
    assert(info->nextCheckIn == (uint16_t)(0x8000u | 11u));
    ack_next_event(&ev_type, ev_pld, &ev_len);
    assert(ev_type == V2_CHECKIN);
    ci = (const struct v2Checkin *)ev_pld;
    assert(ci->answeredType == DATATYPE_NOUPDATE && ci->answeredVer == ver_c);

    // 4. Tag A completes transfer -> lock released immediately
    uint8_t xfc[sizeof(struct oepl_mac_frame_normal) + 1];
    struct oepl_mac_frame_normal *nh = (struct oepl_mac_frame_normal *)xfc;
    memset(nh, 0, sizeof(*nh));
    nh->fcs.frameType = OEPL_FRAME_TYPE_DATA;
    nh->fcs.panIdCompressed = 1;
    nh->fcs.destAddrType = OEPL_ADDR_MODE_LONG;
    nh->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
    nh->pan = OEPL_PROTO_PAN_ID;
    memcpy(nh->dst, self_mac, 8);
    memcpy(nh->src, mac_a, 8);
    xfc[sizeof(*nh)] = PKT_XFER_COMPLETE;
    s_uart_tx_len = 0;
    s_rf_tx_cnt = 0;
    oepl_mac_on_rf_rx(xfc, sizeof(xfc), -65, 110);
    ack_next_event(&ev_type, ev_pld, &ev_len);
    assert(ev_type == V2_XFER_COMPLETE);

    // 5. Tag B checks in -> immediately claims lock and gets DATATYPE_FW_UPDATE
    s_mock_ms += 50;
    s_uart_tx_len = 0;
    s_rf_tx_cnt = 0;
    send_checkin_pkt(mac_b);
    assert(s_rf_tx_cnt == 1);
    info = (const struct oepl_avail_data_info *)(s_rf_tx[0].data + sizeof(struct oepl_mac_frame_normal) + 1);
    assert(info->dataType == DATATYPE_FW_UPDATE && info->dataVer == ver_b);
    ack_next_event(&ev_type, ev_pld, &ev_len);
    assert(ev_type == V2_CHECKIN);

    // 6. If Tag B disappears without requesting blocks, lock expires after >1500ms -> Tag C gets its OTA
    s_mock_ms += 1600;
    s_uart_tx_len = 0;
    s_rf_tx_cnt = 0;
    send_checkin_pkt(mac_c);
    assert(s_rf_tx_cnt == 1);
    info = (const struct oepl_avail_data_info *)(s_rf_tx[0].data + sizeof(struct oepl_mac_frame_normal) + 1);
    assert(info->dataType == DATATYPE_FW_UPDATE && info->dataVer == ver_c);
    ack_next_event(&ev_type, ev_pld, &ev_len);
    assert(ev_type == V2_CHECKIN);

    printf("PASS: test_concurrent_xfer_deferral\n");
}

static void inject_scan_req(const uint8_t peer_mac[8], uint8_t ch, uint8_t state, uint8_t nonce) {
    uint8_t pkt[sizeof(struct oepl_mac_frame_bcast) + 1 + sizeof(struct oepl_ap_chan_scan)];
    struct oepl_mac_frame_bcast *bh = (struct oepl_mac_frame_bcast *)pkt;
    memset(bh, 0, sizeof(*bh));
    bh->fcs.frameType = OEPL_FRAME_TYPE_DATA;
    bh->fcs.destAddrType = OEPL_ADDR_MODE_SHORT;
    bh->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
    bh->dstPan = 0xFFFF;
    bh->dstAddr = 0xFFFF;
    bh->srcPan = OEPL_PROTO_PAN_ID;
    memcpy(bh->src, peer_mac, 8);
    pkt[sizeof(*bh)] = PKT_AP_CHAN_SCAN_REQ;
    struct oepl_ap_chan_scan *sc = (struct oepl_ap_chan_scan *)(pkt + sizeof(*bh) + 1);
    sc->channel = ch;
    sc->state = state;
    sc->nonce = nonce;
    oepl_add_crc(sc, sizeof(*sc));
    oepl_mac_on_rf_rx(pkt, sizeof(pkt), -60, 140);
}

static void inject_scan_resp(const uint8_t peer_mac[8], const uint8_t dst_mac[8],
                             uint8_t ch, uint8_t state, uint8_t nonce) {
    uint8_t pkt[sizeof(struct oepl_mac_frame_normal) + 1 + sizeof(struct oepl_ap_chan_scan)];
    struct oepl_mac_frame_normal *nh = (struct oepl_mac_frame_normal *)pkt;
    memset(nh, 0, sizeof(*nh));
    nh->fcs.frameType = OEPL_FRAME_TYPE_DATA;
    nh->fcs.panIdCompressed = 1;
    nh->fcs.destAddrType = OEPL_ADDR_MODE_LONG;
    nh->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
    nh->pan = OEPL_PROTO_PAN_ID;
    memcpy(nh->dst, dst_mac, 8);
    memcpy(nh->src, peer_mac, 8);
    pkt[sizeof(*nh)] = PKT_AP_CHAN_SCAN_RESP;
    struct oepl_ap_chan_scan *sc = (struct oepl_ap_chan_scan *)(pkt + sizeof(*nh) + 1);
    sc->channel = ch;
    sc->state = state;
    sc->nonce = nonce;
    oepl_add_crc(sc, sizeof(*sc));
    oepl_mac_on_rf_rx(pkt, sizeof(pkt), -55, 160);
}

static void inject_ping(const uint8_t tag_mac[8]) {
    uint8_t pkt[sizeof(struct oepl_mac_frame_bcast) + 1];
    struct oepl_mac_frame_bcast *bh = (struct oepl_mac_frame_bcast *)pkt;
    memset(bh, 0, sizeof(*bh));
    bh->fcs.frameType = OEPL_FRAME_TYPE_DATA;
    bh->fcs.destAddrType = OEPL_ADDR_MODE_SHORT;
    bh->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
    bh->dstPan = 0xFFFF;
    bh->dstAddr = 0xFFFF;
    bh->srcPan = OEPL_PROTO_PAN_ID;
    memcpy(bh->src, tag_mac, 8);
    pkt[sizeof(*bh)] = PKT_PING;
    oepl_mac_on_rf_rx(pkt, sizeof(pkt), -60, 120);
}

static void inject_passive_avail_info(const uint8_t peer_mac[8], const uint8_t tag_mac[8]) {
    uint8_t pkt[sizeof(struct oepl_mac_frame_normal) + 1 + sizeof(struct oepl_avail_data_info)];
    struct oepl_mac_frame_normal *nh = (struct oepl_mac_frame_normal *)pkt;
    memset(nh, 0, sizeof(*nh));
    nh->fcs.frameType = OEPL_FRAME_TYPE_DATA;
    nh->fcs.panIdCompressed = 1;
    nh->fcs.destAddrType = OEPL_ADDR_MODE_LONG;
    nh->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
    nh->pan = OEPL_PROTO_PAN_ID;
    memcpy(nh->dst, tag_mac, 8);
    memcpy(nh->src, peer_mac, 8);
    pkt[sizeof(*nh)] = PKT_AVAIL_DATA_INFO;
    struct oepl_avail_data_info *info = (struct oepl_avail_data_info *)(pkt + sizeof(*nh) + 1);
    memset(info, 0, sizeof(*info));
    oepl_add_crc(info, sizeof(*info));
    oepl_mac_on_rf_rx(pkt, sizeof(pkt), -62, 130);
}

static void step_time(uint32_t ms, uint32_t step) {
    for (uint32_t t = 0; t < ms; t += step) {
        s_mock_ms += step;
        oepl_mac_poll();
    }
}

static void test_auto_channel_scan(void) {
    reset_mocks();
    const uint8_t self_mac[8] = {0x10, 0x20, 0x30, 0xFE, 0xFF, 0x01, 0x02, 0x03};
    const uint8_t peer_lo[8]  = {0x01, 0x20, 0x30, 0xFE, 0xFF, 0x01, 0x02, 0x03};
    const uint8_t peer_hi[8]  = {0x99, 0x20, 0x30, 0xFE, 0xFF, 0x01, 0x02, 0x03};
    const uint8_t tag_mac[8]  = {0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF, 0x00, 0x01};
    uint8_t raw[V2_MAX_FRAME_RAW];
    struct v2Hello hello = {.protoMajor = V2_PROTO_MAJOR, .protoMinor = V2_PROTO_MINOR, .wantedCaps = 0xFFFF};

    // 1. Free channel: Auto with no hint probes Ch 27 (3 probes) and locks Ch 27
    oepl_mac_init(self_mac, 27, 10);
    oepl_mac_on_uart_bytes((const uint8_t *)"FRM1", 4);
    uint8_t seq = 1;
    send_v2_req(V2_HELLO, seq++, &hello, sizeof(hello), raw);
    struct v2SetConfig sc = {
        .channel = V2_CHANNEL_AUTO, .subghzChannel = V2_NO_SUBGHZ_CHANNEL,
        .txPowerDbm = 10, .flags = (uint8_t)(V2_CFG_AUTO_CHANNEL | (V2_LOCK_LOCKED << V2_CFG_LOCK_SHIFT)),
        .ledBrightness = 0, .subghzSpeed = V2_SUBGHZ_SPEED_250K,
    };
    send_v2_req(V2_SET_CONFIG, seq++, &sc, sizeof(sc), raw);
    assert(raw[0] == V2_ACK);
    assert(oepl_mac_is_scanning());
    assert(oepl_mac_get_channel() == V2_CHANNEL_AUTO);

    // While scanning, tag PING must be ignored
    s_rf_tx_cnt = 0;
    inject_ping(tag_mac);
    assert(s_rf_tx_cnt == 0);

    // Advance through jitter (<=350ms) + 3 probes * 250ms
    step_time(1200, 10);
    assert(!oepl_mac_is_scanning());
    assert(oepl_mac_get_channel() == 27);
    int scan_reqs = 0;
    for (size_t i = 0; i < s_rf_tx_cnt; i++) {
        if (s_rf_tx[i].data[sizeof(struct oepl_mac_frame_bcast)] == PKT_AP_CHAN_SCAN_REQ) scan_reqs++;
    }
    assert(scan_reqs == 3);
    send_v2_req(V2_GET_STATS, seq++, NULL, 0, raw);
    assert(((const struct v2Status *)(raw + sizeof(struct v2Header)))->channel == 27);

    // Routine V2_SET_CONFIG (toggle Permit Join / TX power) while locked in Auto must NOT rescan
    sc.channel = 27;
    sc.txPowerDbm = 6;
    sc.flags = (uint8_t)(V2_CFG_AUTO_CHANNEL | (V2_LOCK_OFF << V2_CFG_LOCK_SHIFT));
    send_v2_req(V2_SET_CONFIG, seq++, &sc, sizeof(sc), raw);
    assert(!oepl_mac_is_scanning());
    assert(oepl_mac_get_channel() == 27);

    // Tag PING now works once locked
    s_rf_tx_cnt = 0;
    inject_ping(tag_mac);
    assert(s_rf_tx_cnt == 1);
    assert(s_rf_tx[0].data[sizeof(struct oepl_mac_frame_normal)] == PKT_PONG);

    // 2. Locked AP replies to scan probe even when Permit Join is OFF (locked), within 10..150 ms
    sc.flags = (uint8_t)(V2_CFG_AUTO_CHANNEL | (V2_LOCK_LOCKED << V2_CFG_LOCK_SHIFT));
    send_v2_req(V2_SET_CONFIG, seq++, &sc, sizeof(sc), raw);
    s_rf_tx_cnt = 0;
    const uint32_t t_req = s_mock_ms;
    inject_scan_req(peer_hi, 27, OEPL_AP_SCAN_STATE_SCANNING, 7);
    int replied_at = -1;
    for (int dt = 1; dt <= 160; dt++) {
        s_mock_ms = t_req + (uint32_t)dt;
        oepl_mac_poll();
        if (s_rf_tx_cnt > 0 && replied_at < 0) {
            replied_at = dt;
            assert(s_rf_tx[0].data[sizeof(struct oepl_mac_frame_normal)] == PKT_AP_CHAN_SCAN_RESP);
            const struct oepl_ap_chan_scan *resp =
                (const struct oepl_ap_chan_scan *)(s_rf_tx[0].data + sizeof(struct oepl_mac_frame_normal) + 1);
            assert(oepl_check_crc(resp, sizeof(*resp)));
            assert(resp->channel == 27 && resp->state == OEPL_AP_SCAN_STATE_LOCKED && resp->nonce == 7);
        }
    }
    assert(replied_at >= 10 && replied_at <= 150);

    // 3. Busy Ch 27 (reply received) -> moves to Ch 26 and locks Ch 26
    sc.flags = (uint8_t)(V2_CFG_AUTO_CHANNEL | V2_CFG_FORCE_RESCAN);
    sc.channel = 20; // hint must be ignored due to FORCE_RESCAN
    send_v2_req(V2_SET_CONFIG, seq++, &sc, sizeof(sc), raw);
    assert(oepl_mac_is_scanning());
    step_time(400, 10);
    assert(s_rf_ch == 27);
    inject_scan_resp(peer_hi, self_mac, 27, OEPL_AP_SCAN_STATE_LOCKED, 1);
    oepl_mac_poll();
    assert(s_rf_ch == 26);
    step_time(900, 10);
    assert(!oepl_mac_is_scanning());
    assert(oepl_mac_get_channel() == 26);

    // 4. Remembered hint (Ch 20) probed first and locked if free
    oepl_mac_init(self_mac, 27, 10);
    oepl_mac_on_uart_bytes((const uint8_t *)"FRM1", 4);
    seq = 1;
    send_v2_req(V2_HELLO, seq++, &hello, sizeof(hello), raw);
    sc.channel = 20;
    sc.flags = V2_CFG_AUTO_CHANNEL;
    send_v2_req(V2_SET_CONFIG, seq++, &sc, sizeof(sc), raw);
    step_time(400, 10);
    assert(s_rf_ch == 20);
    step_time(900, 10);
    assert(!oepl_mac_is_scanning());
    assert(oepl_mac_get_channel() == 20);

    // 5. Simultaneous boot tie-breaker & passive legacy AP detection
    sc.channel = 0;
    sc.flags = (uint8_t)(V2_CFG_AUTO_CHANNEL | V2_CFG_FORCE_RESCAN);
    send_v2_req(V2_SET_CONFIG, seq++, &sc, sizeof(sc), raw);
    step_time(400, 10);
    assert(s_rf_ch == 27);
    // Higher MAC yields to lower MAC (peer_lo < self_mac) -> moves to 26
    inject_scan_req(peer_lo, 27, OEPL_AP_SCAN_STATE_SCANNING, 3);
    oepl_mac_poll();
    assert(s_rf_ch == 26);
    // Passive legacy AP downlink on 26 -> moves to 25
    inject_passive_avail_info(peer_hi, tag_mac);
    oepl_mac_poll();
    assert(s_rf_ch == 25);
    // Lower MAC (self_mac < peer_hi) stays on 25 and sends state=SCANNING reply
    s_rf_tx_cnt = 0;
    inject_scan_req(peer_hi, 25, OEPL_AP_SCAN_STATE_SCANNING, 9);
    step_time(60, 5);
    assert(s_rf_ch == 25);
    bool saw_tie_reply = false;
    for (size_t i = 0; i < s_rf_tx_cnt; i++) {
        if (s_rf_tx[i].data[sizeof(struct oepl_mac_frame_normal)] == PKT_AP_CHAN_SCAN_RESP) {
            const struct oepl_ap_chan_scan *resp =
                (const struct oepl_ap_chan_scan *)(s_rf_tx[i].data + sizeof(struct oepl_mac_frame_normal) + 1);
            if (resp->state == OEPL_AP_SCAN_STATE_SCANNING && resp->nonce == 9) saw_tie_reply = true;
        }
    }
    assert(saw_tie_reply);

    // 6. All 6 channels busy -> stays scanning, waits 10s, retries and locks when free
    const uint8_t order[6] = {27, 26, 25, 20, 15, 11};
    sc.channel = 0;
    sc.flags = (uint8_t)(V2_CFG_AUTO_CHANNEL | V2_CFG_FORCE_RESCAN);
    send_v2_req(V2_SET_CONFIG, seq++, &sc, sizeof(sc), raw);
    step_time(400, 10);
    for (int i = 0; i < 6; i++) {
        assert(s_rf_ch == order[i]);
        inject_scan_resp(peer_hi, self_mac, order[i], OEPL_AP_SCAN_STATE_LOCKED, (uint8_t)i);
        oepl_mac_poll();
    }
    assert(oepl_mac_is_scanning());
    assert(oepl_mac_get_channel() == V2_CHANNEL_AUTO);
    step_time(9500, 100);
    assert(oepl_mac_is_scanning());
    step_time(1500, 10);
    assert(!oepl_mac_is_scanning());
    assert(oepl_mac_get_channel() == 27);

    printf("PASS: test_auto_channel_scan\n");
}

static void inject_tag_return_data(const uint8_t tag_mac[8], uint64_t ver, uint8_t part_id,
                                   uint8_t data_type, const uint8_t *payload, size_t payload_len) {
    assert(payload_len <= OEPL_TAG_RETURN_DATA_SIZE);
    uint8_t pkt[sizeof(struct oepl_mac_frame_bcast) + 1 + sizeof(struct oepl_tag_return_data)];
    struct oepl_mac_frame_bcast *bh = (struct oepl_mac_frame_bcast *)pkt;
    memset(bh, 0, sizeof(*bh));
    bh->fcs.frameType = OEPL_FRAME_TYPE_DATA;
    bh->fcs.destAddrType = OEPL_ADDR_MODE_SHORT;
    bh->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
    bh->dstPan = 0xFFFF;
    bh->dstAddr = 0xFFFF;
    bh->srcPan = OEPL_PROTO_PAN_ID;
    memcpy(bh->src, tag_mac, 8);
    pkt[sizeof(*bh)] = PKT_TAG_RETURN_DATA;
    struct oepl_tag_return_data *trd = (struct oepl_tag_return_data *)(pkt + sizeof(*bh) + 1);
    trd->partId = part_id;
    trd->dataVer = ver;
    trd->dataType = data_type;
    if (payload_len > 0) {
        memcpy(trd->data, payload, payload_len);
    }
    const size_t trd_len = OEPL_TAG_RETURN_HDR_SIZE + payload_len;
    oepl_add_crc(trd, trd_len);
    oepl_mac_on_rf_rx(pkt, (uint8_t)(sizeof(*bh) + 1 + trd_len), -58, 170);
}

static void test_tag_return_data_multipart_and_dedup(void) {
    reset_mocks();
    const uint8_t self_mac[8] = {0x10, 0x20, 0x30, 0xFE, 0xFF, 0xAA, 0xBB, 0x01};
    const uint8_t tag_a[8]    = {0xAA, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x01};
    const uint8_t tag_b[8]    = {0xAA, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x02};
    uint8_t raw[V2_MAX_FRAME_RAW];
    struct v2Hello hello = {.protoMajor = V2_PROTO_MAJOR, .protoMinor = V2_PROTO_MINOR, .wantedCaps = 0xFFFF};

    oepl_mac_init(self_mac, 27, 10);
    oepl_mac_on_uart_bytes((const uint8_t *)"FRM1", 4);
    send_v2_req(V2_HELLO, 1, &hello, sizeof(hello), raw);

    uint8_t ev_type = 0, ev_pld[V2_MAX_PAYLOAD];
    size_t ev_len = 0;
    const uint64_t ver = 0xDB60000100000042ULL;
    const uint8_t p0[4] = {'p', 'a', 'r', '0'};
    const uint8_t p1[5] = {'p', 'a', 'r', 't', '1'};
    const uint8_t p2[3] = {'e', 'n', 'd'};

    // 1. 3-part uplink with identical dataVer and distinct partId -> all 3 forwarded & ACKed
    s_rf_tx_cnt = 0;
    s_uart_tx_len = 0;
    inject_tag_return_data(tag_a, ver, 0x00, TAG_RET_DEBUG_RESP, p0, sizeof(p0));
    assert(s_rf_tx_cnt == 1 && s_rf_tx[0].data[sizeof(struct oepl_mac_frame_normal)] == PKT_TAG_RETURN_DATA_ACK);
    ack_next_event(&ev_type, ev_pld, &ev_len);
    assert(ev_type == V2_TAG_RETURN_DATA);
    assert(ev_len == sizeof(struct v2TagReturnData) + OEPL_TAG_RETURN_HDR_SIZE + sizeof(p0));
    const struct oepl_tag_return_data *r0 =
        (const struct oepl_tag_return_data *)(ev_pld + sizeof(struct v2TagReturnData));
    assert(r0->partId == 0x00 && r0->dataVer == ver && memcmp(r0->data, p0, sizeof(p0)) == 0);

    s_rf_tx_cnt = 0;
    s_uart_tx_len = 0;
    inject_tag_return_data(tag_a, ver, 0x01, TAG_RET_DEBUG_RESP, p1, sizeof(p1));
    assert(s_rf_tx_cnt == 1 && s_rf_tx[0].data[sizeof(struct oepl_mac_frame_normal)] == PKT_TAG_RETURN_DATA_ACK);
    ack_next_event(&ev_type, ev_pld, &ev_len);
    assert(ev_type == V2_TAG_RETURN_DATA);
    assert(ev_len == sizeof(struct v2TagReturnData) + OEPL_TAG_RETURN_HDR_SIZE + sizeof(p1));

    // 2. Duplicate retry of part 0x01 from same tag -> ACKed over RF, NOT forwarded again over UART
    s_rf_tx_cnt = 0;
    s_uart_tx_len = 0;
    inject_tag_return_data(tag_a, ver, 0x01, TAG_RET_DEBUG_RESP, p1, sizeof(p1));
    assert(s_rf_tx_cnt == 1 && s_rf_tx[0].data[sizeof(struct oepl_mac_frame_normal)] == PKT_TAG_RETURN_DATA_ACK);
    oepl_mac_poll();
    assert(s_uart_tx_len == 0);

    // 3. Final chunk 0x82 from tag_a -> forwarded cleanly
    s_rf_tx_cnt = 0;
    s_uart_tx_len = 0;
    inject_tag_return_data(tag_a, ver, (uint8_t)(0x02 | TAG_RET_PART_FINAL), TAG_RET_DEBUG_RESP, p2, sizeof(p2));
    assert(s_rf_tx_cnt == 1 && s_rf_tx[0].data[sizeof(struct oepl_mac_frame_normal)] == PKT_TAG_RETURN_DATA_ACK);
    ack_next_event(&ev_type, ev_pld, &ev_len);
    assert(ev_type == V2_TAG_RETURN_DATA);
    assert(ev_len == sizeof(struct v2TagReturnData) + OEPL_TAG_RETURN_HDR_SIZE + sizeof(p2));

    // 4. Distinct tag_b with identical (dataVer, partId, dataType) -> NOT suppressed
    s_rf_tx_cnt = 0;
    s_uart_tx_len = 0;
    inject_tag_return_data(tag_b, ver, (uint8_t)(0x02 | TAG_RET_PART_FINAL), TAG_RET_DEBUG_RESP, p2, sizeof(p2));
    assert(s_rf_tx_cnt == 1 && s_rf_tx[0].data[sizeof(struct oepl_mac_frame_normal)] == PKT_TAG_RETURN_DATA_ACK);
    ack_next_event(&ev_type, ev_pld, &ev_len);
    assert(ev_type == V2_TAG_RETURN_DATA);
    assert(memcmp(((const struct v2TagReturnData *)ev_pld)->mac, tag_b, 8) == 0);

    // 5. Zero-byte payload (trd_len == OEPL_TAG_RETURN_HDR_SIZE == 11) -> forwarded cleanly
    s_rf_tx_cnt = 0;
    s_uart_tx_len = 0;
    inject_tag_return_data(tag_b, ver + 1, TAG_RET_PART_FINAL, TAG_RET_DEBUG_BIN, NULL, 0);
    assert(s_rf_tx_cnt == 1 && s_rf_tx[0].data[sizeof(struct oepl_mac_frame_normal)] == PKT_TAG_RETURN_DATA_ACK);
    ack_next_event(&ev_type, ev_pld, &ev_len);
    assert(ev_type == V2_TAG_RETURN_DATA);
    assert(ev_len == sizeof(struct v2TagReturnData) + OEPL_TAG_RETURN_HDR_SIZE);

    printf("PASS: test_tag_return_data_multipart_and_dedup\n");
}

int main(void) {
    test_cobs_and_crc();
    test_ascii_v2_handshake_and_config();
    test_ota_802154_block_burst_flow();
    test_dual_bank_uart_ota();
    test_concurrent_xfer_deferral();
    test_auto_channel_scan();
    test_tag_return_data_multipart_and_dedup();
    printf("ALL TLSR PROTOCOL UNIT TESTS PASSED!\n");
    return 0;
}
