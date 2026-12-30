#include <cassert>
#include <cstdio>
#include <cstring>
#include <deque>
#include <string>
#include <vector>

#include <cJSON.h>

#include "firmware_updater.h"
#include "image_pipeline.h"
#include "oepl_proto.h"
#include "oepl_radio_v2.h"
#include "psram_buf.h"
#include "tag_db.h"
#include "tlsr_ota.h"
#include "v2_transport.h"

extern "C" {
#include "block_cache.h"
#include "oepl_g5.h"
#include "oepl_mac.h"
#include "version_cfg.h"
}

// --- TLSR8258 HAL mocks for full ESP32 <-> TLSR8258 in-memory loopback ---

extern "C" {
uint32_t g_radio_rx_frames = 0;
uint32_t g_radio_tx_frames = 0;
}

static uint32_t g_sim_ms = 1000;
static std::deque<std::pair<uint8_t, uint32_t>> g_esp_to_tlsr;
static std::deque<std::pair<uint8_t, uint32_t>> g_tlsr_to_esp;
static std::vector<std::vector<uint8_t>> g_rf_air_tx;
static uint32_t g_tlsr_baud = V2_HANDSHAKE_BAUD;
static uint32_t g_esp_baud = V2_HANDSHAKE_BAUD;
static uint8_t g_rf_channel = 27;
static int8_t g_rf_power = 10;
static uint8_t g_tlsr_flash[1024 * 1024];
static bool g_tlsr_reboot_requested = false;

extern "C" {
bool oepl_hal_rf_tx_busy(void) { return false; }
bool oepl_hal_rf_tx(const uint8_t *mpdu, uint8_t len) {
    g_rf_air_tx.emplace_back(mpdu, mpdu + len);
    g_radio_tx_frames++;
    return true;
}
void oepl_hal_rf_set_channel(uint8_t channel) { g_rf_channel = channel; }
void oepl_hal_rf_set_tx_power(int8_t dbm) { g_rf_power = dbm; }
void oepl_hal_uart_set_baud(uint32_t baud) { g_tlsr_baud = baud; }
void oepl_hal_uart_flush_rx(void) { g_esp_to_tlsr.clear(); }
void oepl_hal_uart_write(const uint8_t *data, size_t len) {
    for (size_t i = 0; i < len; i++) g_tlsr_to_esp.push_back({data[i], g_tlsr_baud});
}
uint32_t oepl_hal_millis(void) { return g_sim_ms; }
uint32_t oepl_hal_micros(void) { return g_sim_ms * 1000u; }
void oepl_hal_delay_ms(uint32_t ms) { g_sim_ms += ms; }
uint8_t oepl_hal_reset_reason(void) { return 0; }
void oepl_hal_flash_read(uint32_t addr, uint8_t *buf, size_t len) {
    assert(addr + len <= sizeof(g_tlsr_flash));
    std::memcpy(buf, g_tlsr_flash + addr, len);
}
void oepl_hal_flash_write(uint32_t addr, const uint8_t *buf, size_t len) {
    assert(addr + len <= sizeof(g_tlsr_flash));
    for (size_t i = 0; i < len; i++) g_tlsr_flash[addr + i] &= buf[i];
}
void oepl_hal_flash_erase_sector(uint32_t addr) {
    uint32_t sec = addr & ~(TLSR_OTA_SECTOR_SIZE - 1UL);
    assert(sec + TLSR_OTA_SECTOR_SIZE <= sizeof(g_tlsr_flash));
    std::memset(g_tlsr_flash + sec, 0xFF, TLSR_OTA_SECTOR_SIZE);
}
void oepl_hal_wd_clear(void) {}
void oepl_hal_rf_set_paused(bool) {}
void oepl_hal_reboot(void) { g_tlsr_reboot_requested = true; }
}

static void pump_loopback(oepl_ap::V2Transport &esp, int steps = 5, uint32_t dt_ms = 1) {
    for (int s = 0; s < steps; s++) {
        g_sim_ms += dt_ms;
        std::vector<uint8_t> tmp;
        while (!g_esp_to_tlsr.empty() && g_esp_to_tlsr.front().second == g_tlsr_baud) {
            tmp.push_back(g_esp_to_tlsr.front().first);
            g_esp_to_tlsr.pop_front();
        }
        if (!tmp.empty()) {
            oepl_mac_on_uart_bytes(tmp.data(), tmp.size());
        }
        oepl_mac_poll();
        esp.poll();
    }
}

static void test_tag_db_and_json() {
    assert(std::system("mkdir -p /tmp/oepl_test_db && rm -f /tmp/oepl_test_db/*") == 0);
    oepl_ap::TagDB db("/tmp/oepl_test_db");
    oepl_ap::ApConfig cfg = db.get_config();
    cfg.channel = 27;
    cfg.tx_power_dbm = 10;
    cfg.default_tag_tx_power_dbm = 6;
    std::snprintf(cfg.alias, sizeof(cfg.alias), "Lab-AP");
    db.set_config(cfg);
    assert(db.save_config());

    uint8_t mac[8] = {0x80, 0x70, 0x60, 0x50, 0x40, 0x30, 0x20, 0x10};
    assert(oepl_ap::mac_to_str(mac) == "1020304050607080");
    uint8_t mac2[8]{};
    assert(oepl_ap::hex_to_mac("1020304050607080", mac2));
    assert(std::memcmp(mac, mac2, 8) == 0);

    struct oepl_avail_data_req adr{};
    adr.lastPacketRSSI = -86;
    adr.lastPacketLQI = 39;
    adr.batteryMv = 3010;
    adr.temperature = 23;
    adr.hwType = 0x36; // M3 7.5" 800x480
    adr.wakeupReason = WAKEUP_REASON_TIMED;
    adr.reserved[0] = OEPL_ADR_TX_POWER_OFFSET + 3;
    assert(db.upsert_from_checkin(mac, adr, -72, 81, 1700000000, false, nullptr));
    assert(db.save_db());

    oepl_ap::TagDB db2("/tmp/oepl_test_db");
    assert(db2.load());
    assert(db2.get_config().channel == 27);
    assert(db2.get_config().default_tag_tx_power_dbm == 6);
    assert(std::string(db2.get_config().alias) == "Lab-AP");
    assert(db2.tag_count() == 1);

    std::string get_db = db2.build_get_db_json(nullptr, 0);
    cJSON *root = cJSON_Parse(get_db.c_str());
    assert(root != nullptr);
    cJSON *tags = cJSON_GetObjectItem(root, "tags");
    assert(cJSON_GetArraySize(tags) == 1);
    cJSON *t0 = cJSON_GetArrayItem(tags, 0);
    assert(std::string(cJSON_GetObjectItem(t0, "mac")->valuestring) == "1020304050607080");
    assert(cJSON_GetObjectItem(t0, "RSSI")->valueint == -72);
    assert(cJSON_GetObjectItem(t0, "LQI")->valueint == 81);
    assert(cJSON_GetObjectItem(t0, "tagRSSI")->valueint == -86);
    assert(cJSON_GetObjectItem(t0, "tagLQI")->valueint == 39);
    assert(cJSON_GetObjectItem(t0, "tagTxPower")->valueint == oepl_ap::TAG_TX_POWER_AP_DEFAULT);
    assert(cJSON_GetObjectItem(t0, "effectiveTagTxPower")->valueint == 6);
    assert(cJSON_GetObjectItem(t0, "reportedTagTxPower")->valueint == 3);
    assert(cJSON_GetObjectItem(t0, "batteryMv")->valueint == 3010);
    assert(cJSON_GetObjectItem(t0, "hwType")->valueint == 0x36);
    assert(cJSON_GetObjectItem(t0, "nextcheckin")->valueint == 1700000040);
    cJSON_Delete(root);

    std::string apcfg_json = db2.build_ap_config_json(1);
    cJSON *aproot = cJSON_Parse(apcfg_json.c_str());
    assert(cJSON_GetObjectItem(aproot, "tagtxpower")->valueint == 6);
    cJSON_Delete(aproot);

    // Per-tag pull interval persistence & effective nextcheckin calculation
    uint32_t custom_pull = 15;
    assert(db2.update_tag_settings(mac, nullptr, nullptr, nullptr, nullptr, nullptr, &custom_pull));
    assert(!db2.upsert_from_checkin(mac, adr, -52, 180, 1700000100, false, nullptr));
    std::string custom_db = db2.build_get_db_json(mac, 0);
    cJSON *croot = cJSON_Parse(custom_db.c_str());
    cJSON *ct0 = cJSON_GetArrayItem(cJSON_GetObjectItem(croot, "tags"), 0);
    assert(cJSON_GetObjectItem(ct0, "pullIntervalSec")->valueint == 15);
    assert(cJSON_GetObjectItem(ct0, "effectivePullSec")->valueint == 15);
    assert(cJSON_GetObjectItem(ct0, "nextcheckin")->valueint == 1700000115);
    cJSON_Delete(croot);

    // Verify queued image stats & event history (queued -> success -> failed)
    uint8_t fake_md5[16] = {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16};
    assert(db2.queue_pending_file(mac, 0x0807060504030201ULL, fake_md5, 34565, DATATYPE_IMG_G5, 1, 10, "/tmp/oepl_test_db/f.raw", "{}"));
    std::string queued_json = db2.build_get_db_json(mac, 0);
    cJSON *qroot = cJSON_Parse(queued_json.c_str());
    cJSON *qt0 = cJSON_GetArrayItem(cJSON_GetObjectItem(qroot, "tags"), 0);
    assert(cJSON_GetObjectItem(qt0, "pendingBytes")->valueint == 34565);
    assert(std::string(cJSON_GetObjectItem(qt0, "pendingVer")->valuestring) == "0807060504030201");
    cJSON_Delete(qroot);

    assert(db2.mark_xfer_complete(mac, 0x0807060504030201ULL, 1700000045));
    assert(db2.queue_pending_command(mac, CMD_DO_REBOOT, nullptr, 0));
    assert(db2.mark_xfer_timeout(mac, 0));
    std::string ev_json = db2.build_events_json(10);
    cJSON *eroot = cJSON_Parse(ev_json.c_str());
    cJSON *earr = cJSON_GetObjectItem(eroot, "events");
    assert(cJSON_GetArraySize(earr) == 4);
    assert(std::string(cJSON_GetObjectItem(cJSON_GetArrayItem(earr, 0), "kind")->valuestring) == "command_failed");
    assert(std::string(cJSON_GetObjectItem(cJSON_GetArrayItem(earr, 2), "kind")->valuestring) == "image_success");
    assert(cJSON_GetObjectItem(cJSON_GetArrayItem(earr, 2), "bytes")->valueint == 34565);
    cJSON_Delete(eroot);

    assert(db2.queue_pending_file(mac, 0x1122334455667788ULL, fake_md5, 44052, DATATYPE_FW_UPDATE, 0, 15, "/tmp/oepl_test_db/fw.bin", "{}"));
    assert(db2.mark_xfer_complete(mac, 0x1122334455667788ULL, 1700000200));
    std::string fw_ev_json = db2.build_events_json(2);
    cJSON *froot = cJSON_Parse(fw_ev_json.c_str());
    cJSON *farr = cJSON_GetObjectItem(froot, "events");
    assert(std::string(cJSON_GetObjectItem(cJSON_GetArrayItem(farr, 0), "kind")->valuestring) == "fw_success");
    assert(std::string(cJSON_GetObjectItem(cJSON_GetArrayItem(farr, 1), "kind")->valuestring) == "fw_queued");
    assert(cJSON_GetObjectItem(cJSON_GetArrayItem(farr, 0), "bytes")->valueint == 44052);
    cJSON_Delete(froot);

    // Auto-sync TX power when idle (reported 3 != desired 6)
    assert(db2.sync_tag_tx_power(mac, false));
    oepl_ap::TagRecord trec;
    assert(db2.get_tag(mac, &trec));
    assert(trec.has_pending && trec.pending_datatype == DATATYPE_COMMAND_DATA && trec.pending_lut == CMD_DO_SET_TX_POWER);
    assert(trec.pending_inline_data.size() == 1 && static_cast<int8_t>(trec.pending_inline_data[0]) == 6);
    assert(db2.mark_xfer_complete(mac, trec.pending_ver, 1700000210));
    assert(db2.get_tag(mac, &trec) && trec.reported_tx_power_dbm == 6);
    // Immediate post-xfer sync must NOT re-queue a duplicate CMD_DO_SET_TX_POWER before next check-in
    assert(!db2.sync_tag_tx_power(mac, false));

    // Changing TX power mid-flight while another CMD_DO_SET_TX_POWER is pending must still queue the newer value after completion
    int8_t inflight_tx = 8;
    assert(db2.sync_tag_tx_power(mac, true));
    assert(db2.get_tag(mac, &trec) && trec.has_pending && trec.pending_lut == CMD_DO_SET_TX_POWER);
    assert(db2.update_tag_settings(mac, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr, &inflight_tx));
    assert(!db2.sync_tag_tx_power(mac, true));
    assert(db2.get_tag(mac, &trec) && trec.pending_tx_power_sync);
    assert(db2.mark_xfer_complete(mac, trec.pending_ver, 1700000212));
    assert(db2.get_tag(mac, &trec) && trec.reported_tx_power_dbm == 6);
    assert(db2.sync_tag_tx_power(mac, false));
    assert(db2.get_tag(mac, &trec) && trec.has_pending && static_cast<int8_t>(trec.pending_inline_data[0]) == 8);
    assert(db2.mark_xfer_complete(mac, trec.pending_ver, 1700000215));
    assert(db2.get_tag(mac, &trec) && trec.reported_tx_power_dbm == 8);
    assert(!db2.sync_tag_tx_power(mac, false));
    int8_t restore_default_tx = oepl_ap::TAG_TX_POWER_AP_DEFAULT;
    assert(db2.update_tag_settings(mac, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr, &restore_default_tx));
    assert(db2.sync_tag_tx_power(mac, true));
    assert(db2.get_tag(mac, &trec) && trec.has_pending);
    assert(db2.mark_xfer_complete(mac, trec.pending_ver, 1700000218));
    assert(db2.get_tag(mac, &trec) && trec.reported_tx_power_dbm == 6);

    // Per-tag TX power override deferred when an image is pending, then queued once image completes
    assert(db2.queue_pending_file(mac, 0x1111222233334444ULL, fake_md5, 100, DATATYPE_IMG_G5, 1, 10,
                                  "/tmp/oepl_test_db/defer.raw", "{}"));
    int8_t custom_tx = 8;
    assert(db2.update_tag_settings(mac, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr, &custom_tx));
    assert(!db2.sync_tag_tx_power(mac, true)); // Deferred because image is pending
    assert(db2.get_tag(mac, &trec) && trec.pending_tx_power_sync && trec.pending_datatype == DATATYPE_IMG_G5);
    assert(db2.mark_xfer_complete(mac, 0x1111222233334444ULL, 1700000220));
    assert(db2.sync_tag_tx_power(mac, false)); // Queues deferred CMD_DO_SET_TX_POWER (+8 dBm)
    assert(db2.get_tag(mac, &trec) && trec.has_pending && trec.pending_lut == CMD_DO_SET_TX_POWER);
    assert(trec.pending_inline_data.size() == 1 && static_cast<int8_t>(trec.pending_inline_data[0]) == 8);
    assert(db2.clear_pending(mac));

    // Legacy tag (unreported TX power) should NOT trigger unsolicited auto-sync
    uint8_t legacy_mac[8] = {0x99, 0x70, 0x60, 0x50, 0x40, 0x30, 0x20, 0x10};
    struct oepl_avail_data_req legacy_adr{};
    assert(db2.upsert_from_checkin(legacy_mac, legacy_adr, -70, 90, 1700000230, false, nullptr));
    assert(!db2.sync_tag_tx_power(legacy_mac, false));

    printf("PASS: test_tag_db_and_json\n");
}

static void write_synthetic_rawj(const std::string &path, uint16_t w, uint16_t h) {
    FILE *f = std::fopen(path.c_str(), "wb");
    assert(f != nullptr);
    uint8_t hdr[8] = {'R', 'A', 'W', 'J',
                      static_cast<uint8_t>(w & 0xFF), static_cast<uint8_t>(w >> 8),
                      static_cast<uint8_t>(h & 0xFF), static_cast<uint8_t>(h >> 8)};
    std::fwrite(hdr, 1, 8, f);
    // Write 16x16 MCU blocks in raster order: left half black, right half red, bottom-right grey
    for (uint16_t y0 = 0; y0 < h; y0 += 16) {
        uint16_t bh = (y0 + 16 <= h) ? 16 : (h - y0);
        for (uint16_t x0 = 0; x0 < w; x0 += 16) {
            uint16_t bw = (x0 + 16 <= w) ? 16 : (w - x0);
            std::vector<uint8_t> blk(bw * bh * 3u);
            for (uint16_t dy = 0; dy < bh; dy++) {
                for (uint16_t dx = 0; dx < bw; dx++) {
                    uint16_t x = x0 + dx, y = y0 + dy;
                    uint8_t r = 255, g = 255, b = 255;
                    if (x < w / 2 && y < h / 2) { r = 0; g = 0; b = 0; }
                    else if (x >= w / 2 && y < h / 2) { r = 255; g = 0; b = 0; }
                    else if (y >= h / 2 && x < w / 2) { r = 128; g = 128; b = 128; }
                    size_t off = (static_cast<size_t>(dy) * bw + dx) * 3u;
                    blk[off] = r; blk[off + 1] = g; blk[off + 2] = b;
                }
            }
            std::fwrite(blk.data(), 1, blk.size(), f);
        }
    }
    std::fclose(f);
}

static void test_streaming_image_pipeline() {
    assert(std::system("mkdir -p /tmp/oepl_test_img && rm -f /tmp/oepl_test_img/*") == 0);

    // 1. RAM-mode 296x128 (M2 2.9" BWR, rotatebuffer=1)
    {
        write_synthetic_rawj("/tmp/oepl_test_img/in29.rawj", 296, 128);
        const auto &tinfo = oepl_ap::lookup_tag_type(0x23);
        auto res = oepl_ap::convert_jpeg_file_to_raw(
            "/tmp/oepl_test_img/in29.rawj", "/tmp/oepl_test_img/out29.raw",
            "/tmp/oepl_test_img", tinfo, 0, 2, false);
        assert(res.ok);
        assert(res.has_color);
        assert(res.datatype == DATATYPE_IMG_RAW_2BPP);
        assert(res.output_size == (296u * 128u / 8u) * 2u);
    }

    // 1b. RAM-mode 296x152 (HS BWR 2.66" hwType 0x56, rotatebuffer=1 -> 152x296 G5 & raw)
    {
        write_synthetic_rawj("/tmp/oepl_test_img/in266.rawj", 296, 152);
        const auto &tinfo = oepl_ap::lookup_tag_type(0x56);
        assert(tinfo.width == 296 && tinfo.height == 152 && tinfo.rotate_buffer == 1);
        auto raw_res = oepl_ap::convert_jpeg_file_to_raw(
            "/tmp/oepl_test_img/in266.rawj", "/tmp/oepl_test_img/out266.raw",
            "/tmp/oepl_test_img", tinfo, 0, 2, false);
        assert(raw_res.ok);
        assert(raw_res.has_color);
        assert(raw_res.datatype == DATATYPE_IMG_RAW_2BPP);
        assert(raw_res.output_size == (152u * 296u / 8u) * 2u);

        auto g5_res = oepl_ap::convert_jpeg_file_to_raw(
            "/tmp/oepl_test_img/in266.rawj", "/tmp/oepl_test_img/out266.g5",
            "/tmp/oepl_test_img", tinfo, 0, 2, false, true);
        assert(g5_res.ok);
        assert(g5_res.has_color);
        assert(g5_res.datatype == DATATYPE_IMG_G5);
        assert(g5_res.output_size < raw_res.output_size);

        FILE *fg5 = std::fopen("/tmp/oepl_test_img/out266.g5", "rb");
        assert(fg5 != nullptr);
        oepl_g5_header_t hdr{};
        assert(std::fread(&hdr, 1, sizeof(hdr), fg5) == sizeof(hdr));
        assert(oepl_g5_header_valid(&hdr, g5_res.output_size, 152, 296));
        std::fclose(fg5);
    }

    // 2. Streaming SPIFFS-mode 800x480 (M3 7.5" BWR, rot=0, Floyd/Burkes dither=1)
    {
        write_synthetic_rawj("/tmp/oepl_test_img/in75.rawj", 800, 480);
        const auto &tinfo = oepl_ap::lookup_tag_type(0x36);
        auto res = oepl_ap::convert_jpeg_file_to_raw(
            "/tmp/oepl_test_img/in75.rawj", "/tmp/oepl_test_img/out75.raw",
            "/tmp/oepl_test_img", tinfo, 0, 1, false);
        assert(res.ok);
        assert(res.has_color);
        assert(res.datatype == DATATYPE_IMG_RAW_2BPP);
        assert(res.output_size == (800u * 480u / 8u) * 2u);

        // Verify top-left pixel is black (bit 7 of byte 0 in plane 0 = 1, plane 1 = 0)
        FILE *f = std::fopen("/tmp/oepl_test_img/out75.raw", "rb");
        assert(f != nullptr);
        uint8_t first_p0 = 0;
        assert(std::fread(&first_p0, 1, 1, f) == 1);
        assert((first_p0 & 0x80u) != 0);
        std::fseek(f, 48000L + 50L, SEEK_SET); // top-right half of row 0 in plane 1 (red)
        uint8_t red_byte = 0;
        assert(std::fread(&red_byte, 1, 1, f) == 1);
        assert(red_byte == 0xFF);
        std::fclose(f);
    }

    // 3. Streaming rotated 800x480 (HS 7.5" BWY, rotatebuffer=2)
    {
        write_synthetic_rawj("/tmp/oepl_test_img/in75r.rawj", 800, 480);
        const auto &tinfo = oepl_ap::lookup_tag_type(0x66);
        auto res = oepl_ap::convert_jpeg_file_to_raw(
            "/tmp/oepl_test_img/in75r.rawj", "/tmp/oepl_test_img/out75r.raw",
            "/tmp/oepl_test_img", tinfo, 0, 2, false);
        assert(res.ok);
        assert(res.output_size == (800u * 480u / 8u) * 2u);
    }

    // 4. G5 compressed 800x480 BWR -> verify size reduction & exact byte-for-byte decode vs raw
    {
        const auto &tinfo = oepl_ap::lookup_tag_type(0x36);
        auto res = oepl_ap::convert_jpeg_file_to_raw(
            "/tmp/oepl_test_img/in75.rawj", "/tmp/oepl_test_img/out75.g5",
            "/tmp/oepl_test_img", tinfo, 0, 1, false, true);
        assert(res.ok);
        assert(res.has_color);
        assert(res.datatype == DATATYPE_IMG_G5);
        assert(res.output_size < (800u * 480u / 8u) * 2u);

        FILE *fg5 = std::fopen("/tmp/oepl_test_img/out75.g5", "rb");
        FILE *fraw = std::fopen("/tmp/oepl_test_img/out75.raw", "rb");
        assert(fg5 && fraw);

        oepl_g5_header_t hdr{};
        assert(std::fread(&hdr, 1, sizeof(hdr), fg5) == sizeof(hdr));
        assert(oepl_g5_header_valid(&hdr, res.output_size, 800, 480));
        assert((hdr.flags & OEPL_G5_FLAG_2BPP) != 0);

        auto file_read_cb = [](void *ctx, uint32_t off, uint8_t *buf, uint16_t len) -> int {
            FILE *f = static_cast<FILE *>(ctx);
            if (std::fseek(f, static_cast<long>(off), SEEK_SET) != 0) return -1;
            return static_cast<int>(std::fread(buf, 1, len, f));
        };

        oepl_g5_dec_t dec0{}, dec1{};
        assert(oepl_g5_dec_init(&dec0, 800, 480, sizeof(hdr), hdr.p0_comp_size, file_read_cb, fg5));
        assert(oepl_g5_dec_init(&dec1, 800, 480, sizeof(hdr) + hdr.p0_comp_size, hdr.p1_comp_size, file_read_cb, fg5));

        std::vector<uint8_t> raw_all(48000u * 2u);
        assert(std::fread(raw_all.data(), 1, raw_all.size(), fraw) == raw_all.size());

        for (uint16_t y = 0; y < 480; y++) {
            const uint8_t *r0 = nullptr;
            const uint8_t *r1 = nullptr;
            assert(oepl_g5_dec_next_row(&dec0, &r0));
            assert(oepl_g5_dec_next_row(&dec1, &r1));
            assert(std::memcmp(r0, raw_all.data() + static_cast<size_t>(y) * 100u, 100u) == 0);
            assert(std::memcmp(r1, raw_all.data() + 48000u + static_cast<size_t>(y) * 100u, 100u) == 0);
        }

        std::fclose(fg5);
        std::fclose(fraw);
        printf("PASS: test_streaming_image_pipeline (G5 96000B -> %uB)\n", res.output_size);
    }

    // 5. Force-B&W quantization (for LUT 2/3 fast B&W refresh) drops red pixels and outputs 1bpp / 1-plane G5
    {
        // RAM mode (4.2" BWR 400x300)
        write_synthetic_rawj("/tmp/oepl_test_img/in42.rawj", 400, 300);
        const auto &tinfo42 = oepl_ap::lookup_tag_type(0x63);
        auto raw_bw = oepl_ap::convert_jpeg_file_to_raw(
            "/tmp/oepl_test_img/in42.rawj", "/tmp/oepl_test_img/out42_bw.raw",
            "/tmp/oepl_test_img", tinfo42, 0, 2, false, false, true);
        assert(raw_bw.ok);
        assert(!raw_bw.has_color);
        assert(raw_bw.datatype == DATATYPE_IMG_RAW_1BPP);
        assert(raw_bw.output_size == 400u * 300u / 8u);

        auto g5_bw = oepl_ap::convert_jpeg_file_to_raw(
            "/tmp/oepl_test_img/in42.rawj", "/tmp/oepl_test_img/out42_bw.g5",
            "/tmp/oepl_test_img", tinfo42, 0, 0, false, true, true);
        assert(g5_bw.ok);
        assert(!g5_bw.has_color);
        assert(g5_bw.datatype == DATATYPE_IMG_G5);
        FILE *fg5_42 = std::fopen("/tmp/oepl_test_img/out42_bw.g5", "rb");
        assert(fg5_42 != nullptr);
        oepl_g5_header_t h42{};
        assert(std::fread(&h42, 1, sizeof(h42), fg5_42) == sizeof(h42));
        assert(oepl_g5_header_valid(&h42, g5_bw.output_size, 400, 300));
        assert((h42.flags & OEPL_G5_FLAG_2BPP) == 0);
        assert(h42.p1_comp_size == 0);
        std::fclose(fg5_42);

        // Streaming file mode (7.5" BWR 800x480)
        const auto &tinfo75 = oepl_ap::lookup_tag_type(0x36);
        auto raw75_bw = oepl_ap::convert_jpeg_file_to_raw(
            "/tmp/oepl_test_img/in75.rawj", "/tmp/oepl_test_img/out75_bw.raw",
            "/tmp/oepl_test_img", tinfo75, 0, 1, false, false, true);
        assert(raw75_bw.ok);
        assert(!raw75_bw.has_color);
        assert(raw75_bw.datatype == DATATYPE_IMG_RAW_1BPP);
        assert(raw75_bw.output_size == 800u * 480u / 8u);

        auto g5_75_bw = oepl_ap::convert_jpeg_file_to_raw(
            "/tmp/oepl_test_img/in75.rawj", "/tmp/oepl_test_img/out75_bw.g5",
            "/tmp/oepl_test_img", tinfo75, 0, 0, false, true, true);
        assert(g5_75_bw.ok);
        assert(!g5_75_bw.has_color);
        assert(g5_75_bw.datatype == DATATYPE_IMG_G5);
        FILE *fg5_75 = std::fopen("/tmp/oepl_test_img/out75_bw.g5", "rb");
        assert(fg5_75 != nullptr);
        oepl_g5_header_t h75{};
        assert(std::fread(&h75, 1, sizeof(h75), fg5_75) == sizeof(h75));
        assert(oepl_g5_header_valid(&h75, g5_75_bw.output_size, 800, 480));
        assert((h75.flags & OEPL_G5_FLAG_2BPP) == 0);
        assert(h75.p1_comp_size == 0);
        std::fclose(fg5_75);
    }
    printf("PASS: test_streaming_image_pipeline\n");
}

static void test_esp_tlsr_v2_loopback() {
    assert(std::system("mkdir -p /tmp/oepl_test_loop && rm -f /tmp/oepl_test_loop/*") == 0);
    g_sim_ms = 1000;
    g_esp_to_tlsr.clear();
    g_tlsr_to_esp.clear();
    g_rf_air_tx.clear();
    g_tlsr_baud = V2_HANDSHAKE_BAUD;
    g_esp_baud = V2_HANDSHAKE_BAUD;

    const uint8_t self_mac[8] = {0x01, 0x02, 0x03, 0xFE, 0xFF, 0x04, 0x05, 0x06};
    oepl_mac_init(self_mac, 27, 10);

    oepl_ap::TagDB db("/tmp/oepl_test_loop");
    {
        auto c = db.get_config();
        c.channel = 27;
        db.set_config(c);
    }
    bool xfer_logged = false;
    oepl_ap::V2HostHal hal;
    hal.uart_write = [](const uint8_t *d, size_t n) {
        for (size_t i = 0; i < n; i++) g_esp_to_tlsr.push_back({d[i], g_esp_baud});
    };
    hal.uart_read = [](uint8_t *out, size_t max_len) -> size_t {
        size_t n = 0;
        while (n < max_len && !g_tlsr_to_esp.empty() && g_tlsr_to_esp.front().second == g_esp_baud) {
            out[n++] = g_tlsr_to_esp.front().first;
            g_tlsr_to_esp.pop_front();
        }
        return n;
    };
    hal.uart_set_baud = [](uint32_t b) { g_esp_baud = b; };
    hal.uart_flush_rx = []() { g_tlsr_to_esp.clear(); };
    hal.set_radio_power = [](bool) {};
    hal.millis = []() -> uint32_t { return g_sim_ms; };
    hal.epoch_sec = []() -> uint32_t { return 1700000000u + (g_sim_ms / 1000u); };
    hal.on_log_msg = [&](const std::string &m) {
        if (m.find("reports xfer complete") != std::string::npos) xfer_logged = true;
    };

    oepl_ap::V2Transport esp(db, hal);
    esp.start();
    pump_loopback(esp, 40, 2);
    assert(esp.is_online());
    assert(esp.info().cache_kb == 24);
    assert(g_rf_channel == 27 && g_rf_power == 10);

    esp.set_permit_join(true);
    pump_loopback(esp, 20, 2);

    // Tag checks in over 802.15.4
    const uint8_t tag_mac[8] = {0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF, 0x11, 0x22};
    uint8_t adr_pkt[sizeof(struct oepl_mac_frame_bcast) + 1 + sizeof(struct oepl_avail_data_req)]{};
    auto *bh = reinterpret_cast<struct oepl_mac_frame_bcast *>(adr_pkt);
    bh->fcs.frameType = OEPL_FRAME_TYPE_DATA;
    bh->fcs.destAddrType = OEPL_ADDR_MODE_SHORT;
    bh->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
    bh->dstPan = OEPL_PROTO_PAN_ID;
    bh->dstAddr = 0xFFFF;
    bh->srcPan = OEPL_PROTO_PAN_ID;
    std::memcpy(bh->src, tag_mac, 8);
    adr_pkt[sizeof(*bh)] = PKT_AVAIL_DATA_REQ;
    auto *adr = reinterpret_cast<struct oepl_avail_data_req *>(adr_pkt + sizeof(*bh) + 1);
    adr->batteryMv = 2980;
    adr->hwType = 0x34;
    oepl_add_crc(adr, sizeof(*adr));
    oepl_mac_on_rf_rx(adr_pkt, sizeof(adr_pkt), -44, 210);
    pump_loopback(esp, 20, 2);
    assert(db.tag_count() == 1);

    // Queue a 30 KB (> 24 KB cache!) file so on-demand V2_DATA_NEEDED streaming is exercised
    const std::string raw_path = db.pending_filepath_for(tag_mac);
    std::vector<uint8_t> img30k(30000);
    for (size_t i = 0; i < img30k.size(); i++) img30k[i] = static_cast<uint8_t>((i * 13 + 7) & 0xFF);
    FILE *fp = std::fopen(raw_path.c_str(), "wb");
    std::fwrite(img30k.data(), 1, img30k.size(), fp);
    std::fclose(fp);
    uint8_t md5[16]{};
    uint64_t ver = 0;
    uint32_t sz = 0;
    assert(oepl_ap::compute_file_md5(raw_path, md5, &ver, &sz));
    assert(db.queue_pending_file(tag_mac, ver, md5, sz, DATATYPE_IMG_RAW_2BPP, EPD_LUT_DEFAULT, 10, raw_path, "{}"));
    pump_loopback(esp, 30, 2);

    // Tag asks for block 5 (offset 20480, partial 2 parts) -> radio emits V2_DATA_NEEDED -> ESP sends chunks -> burst
    uint8_t breq_pkt[sizeof(struct oepl_mac_frame_normal) + 1 + sizeof(struct oepl_block_request)]{};
    auto *nh = reinterpret_cast<struct oepl_mac_frame_normal *>(breq_pkt);
    nh->fcs.frameType = OEPL_FRAME_TYPE_DATA;
    nh->fcs.panIdCompressed = 1;
    nh->fcs.destAddrType = OEPL_ADDR_MODE_LONG;
    nh->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
    nh->pan = OEPL_PROTO_PAN_ID;
    std::memcpy(nh->dst, self_mac, 8);
    std::memcpy(nh->src, tag_mac, 8);
    breq_pkt[sizeof(*nh)] = PKT_BLOCK_PARTIAL_REQUEST;
    auto *breq = reinterpret_cast<struct oepl_block_request *>(breq_pkt + sizeof(*nh) + 1);
    breq->ver = ver;
    breq->blockId = 5;
    breq->requestedParts[0] = 0x05; // parts 0 and 2
    oepl_add_crc(breq, sizeof(*breq));

    g_rf_air_tx.clear();
    oepl_mac_on_rf_rx(breq_pkt, sizeof(breq_pkt), -46, 200);
    // Pump 160 ms of loopback so V2_DATA_NEEDED -> V2_DATA_CHUNK -> block burst completes
    pump_loopback(esp, 160, 2);
    // Expect 1 BLOCK_REQUEST_ACK + 4 BLOCK_PART frames
    assert(g_rf_air_tx.size() == 5);
    assert(g_rf_air_tx[0][sizeof(*nh)] == PKT_BLOCK_REQUEST_ACK);
    assert(g_rf_air_tx[1][sizeof(*nh)] == PKT_BLOCK_PART);
    const auto *bp = reinterpret_cast<const struct oepl_block_part *>(g_rf_air_tx[1].data() + sizeof(*nh) + 1);
    assert(bp->blockId == 5 && bp->blockPart == 0);
    const auto *bd = reinterpret_cast<const struct oepl_block_data *>(bp->data);
    assert(bd->size == 4096);
    assert(std::memcmp(bd->data, img30k.data() + 5u * 4096u, OEPL_BLOCK_PART_DATA_SIZE - sizeof(*bd)) == 0);

    // Tag reports XFER_COMPLETE -> ESP marks transfer complete
    uint8_t xfc[sizeof(struct oepl_mac_frame_normal) + 1]{};
    std::memcpy(xfc, nh, sizeof(*nh));
    xfc[sizeof(*nh)] = PKT_XFER_COMPLETE;
    oepl_mac_on_rf_rx(xfc, sizeof(xfc), -46, 200);
    pump_loopback(esp, 20, 2);

    oepl_ap::TagRecord after;
    assert(db.get_tag(tag_mac, &after));
    assert(!after.has_pending && after.pending_count == 0 && after.update_count == 1);
    assert(xfer_logged);
    printf("PASS: test_esp_tlsr_v2_loopback\n");
}

static void test_tlsr_ota_loopback() {
    assert(std::system("mkdir -p /tmp/oepl_test_ota && rm -f /tmp/oepl_test_ota/*") == 0);
    g_sim_ms = 1000;
    g_esp_to_tlsr.clear();
    g_tlsr_to_esp.clear();
    g_tlsr_baud = V2_HANDSHAKE_BAUD;
    g_esp_baud = V2_HANDSHAKE_BAUD;
    g_tlsr_reboot_requested = false;
    std::memset(g_tlsr_flash, 0xFF, sizeof(g_tlsr_flash));

    // Validate the real built oepl_tlsr_ap.bin against tlsr_ota_validate_buffer()
    FILE *freal = std::fopen("../../ap-radio/bin/oepl_tlsr_ap.bin", "rb");
    assert(freal != nullptr);
    std::fseek(freal, 0, SEEK_END);
    long rsz = std::ftell(freal);
    assert(rsz > 64 && rsz < static_cast<long>(TLSR_OTA_MAX_IMAGE_SIZE));
    std::fseek(freal, 0, SEEK_SET);
    std::vector<uint8_t> real_fw(static_cast<size_t>(rsz));
    assert(std::fread(real_fw.data(), 1, real_fw.size(), freal) == real_fw.size());
    std::fclose(freal);

    struct tlsr_ota_image_meta real_meta{};
    assert(tlsr_ota_validate_buffer(real_fw.data(), real_fw.size(), IMAGE_TYPE, false, &real_meta) == TLSR_OTA_OK);
    assert(real_meta.file_version == FILE_VERSION);

    // Pre-populate Bank 0 with real_fw
    std::memcpy(g_tlsr_flash + TLSR_OTA_BANK0_ADDR, real_fw.data(), real_fw.size());

    // Create a modified Bank 1 image with bumped FILE_VERSION and valid CRC-32
    std::vector<uint8_t> fw1 = real_fw;
    const uint32_t new_ver = FILE_VERSION + 1u;
    fw1[0x02] = static_cast<uint8_t>(new_ver & 0xFF);
    fw1[0x03] = static_cast<uint8_t>((new_ver >> 8) & 0xFF);
    fw1[0x04] = static_cast<uint8_t>((new_ver >> 16) & 0xFF);
    fw1[0x05] = static_cast<uint8_t>((new_ver >> 24) & 0xFF);
    const uint32_t crc1 = tlsr_ota_crc32_update(0xFFFFFFFFUL, fw1.data(), fw1.size() - 4u);
    fw1[fw1.size() - 4u] = static_cast<uint8_t>(crc1 & 0xFF);
    fw1[fw1.size() - 3u] = static_cast<uint8_t>((crc1 >> 8) & 0xFF);
    fw1[fw1.size() - 2u] = static_cast<uint8_t>((crc1 >> 16) & 0xFF);
    fw1[fw1.size() - 1u] = static_cast<uint8_t>((crc1 >> 24) & 0xFF);

    const std::string fw1_path = "/tmp/oepl_test_ota/fw1.bin";
    FILE *fout = std::fopen(fw1_path.c_str(), "wb");
    assert(fout != nullptr);
    assert(std::fwrite(fw1.data(), 1, fw1.size(), fout) == fw1.size());
    std::fclose(fout);

    const uint8_t self_mac[8] = {0x01, 0x02, 0x03, 0xFE, 0xFF, 0x04, 0x05, 0x06};
    oepl_mac_init(self_mac, 27, 10);

    oepl_ap::TagDB db("/tmp/oepl_test_ota");
    {
        auto c = db.get_config();
        c.channel = 27;
        db.set_config(c);
    }
    oepl_ap::V2HostHal hal;
    hal.uart_write = [](const uint8_t *d, size_t n) {
        for (size_t i = 0; i < n; i++) g_esp_to_tlsr.push_back({d[i], g_esp_baud});
    };
    hal.uart_read = [](uint8_t *out, size_t max_len) -> size_t {
        size_t n = 0;
        while (n < max_len && !g_tlsr_to_esp.empty() && g_tlsr_to_esp.front().second == g_esp_baud) {
            out[n++] = g_tlsr_to_esp.front().first;
            g_tlsr_to_esp.pop_front();
        }
        return n;
    };
    hal.uart_set_baud = [](uint32_t b) { g_esp_baud = b; };
    hal.uart_flush_rx = []() { g_tlsr_to_esp.clear(); };
    hal.set_radio_power = [](bool) {};
    hal.millis = []() -> uint32_t { return g_sim_ms; };
    hal.epoch_sec = []() -> uint32_t { return 1700000000u + (g_sim_ms / 1000u); };

    oepl_ap::V2Transport esp(db, hal);
    esp.start();
    pump_loopback(esp, 40, 2);
    assert(esp.is_online());
    assert(esp.info().ota_supported);
    assert(esp.info().active_bank == 0);
    assert(esp.info().file_version == FILE_VERSION);

    std::string err;
    assert(esp.start_tlsr_ota(fw1_path, static_cast<uint32_t>(fw1.size()), crc1, IMAGE_TYPE, new_ver, false, &err));

    // Stream chunks and wait for TLSR reboot request
    for (int step = 0; step < 600 && !g_tlsr_reboot_requested; step++) {
        pump_loopback(esp, 1, 2);
    }
    assert(g_tlsr_reboot_requested);
    assert(g_tlsr_flash[TLSR_OTA_BANK1_ADDR + TLSR_OTA_FLAG_OFFSET] == 0x4B);
    assert(g_tlsr_flash[TLSR_OTA_BANK0_ADDR + TLSR_OTA_FLAG_OFFSET] == 0x00);

    // Simulate TLSR reboot: reset baud to 115200 and re-init oepl_mac against updated flash
    g_tlsr_reboot_requested = false;
    g_tlsr_baud = V2_HANDSHAKE_BAUD;
    oepl_mac_init(self_mac, 27, 10);

    for (int step = 0; step < 100 && esp.ota_status().state != oepl_ap::TlsrOtaState::DONE; step++) {
        pump_loopback(esp, 1, 2);
    }
    const auto st = esp.ota_status();
    assert(st.state == oepl_ap::TlsrOtaState::DONE);
    assert(esp.is_online());
    assert(esp.info().active_bank == 1);
    assert(esp.info().file_version == new_ver);
    printf("PASS: test_tlsr_ota_loopback (Bank 0 -> Bank 1, %zu bytes)\n", fw1.size());
}

static void test_deferred_persistence_and_orphan_cleanup() {
    assert(std::system("mkdir -p /tmp/oepl_test_persist && rm -f /tmp/oepl_test_persist/*") == 0);
    oepl_ap::TagDB db("/tmp/oepl_test_persist");
    uint8_t mac[8] = {0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08};
    struct oepl_avail_data_req adr{};
    adr.hwType = 0x36;
    adr.capabilities = CAP_SUPPORTS_COMPRESSION;
    adr.batteryMv = 3000;
    adr.temperature = 22;
    assert(db.upsert_from_checkin(mac, adr, -75, 70, 1700000300, false, nullptr));
    assert(db.has_pending_persistence());
    assert(db.flush_deferred_persistence(true));
    assert(!db.has_pending_persistence());

    // Volatile telemetry check-in (RSSI, LQI, battery, temp, timestamp) must NOT dirty tagDB.json
    adr.batteryMv = 2970;
    adr.temperature = 24;
    assert(!db.upsert_from_checkin(mac, adr, -68, 95, 1700000340, false, nullptr));
    assert(!db.has_pending_persistence());
    assert(!db.has_urgent_persistence());

    const std::string f1 = db.allocate_pending_filepath(mac);
    const std::string f2 = db.allocate_pending_filepath(mac);
    assert(f1 != f2);
    FILE *fp1 = std::fopen(f1.c_str(), "wb");
    assert(fp1 != nullptr);
    const char payload[8] = {'O', 'E', 'P', 'L', 'T', 'E', 'S', 'T'};
    assert(std::fwrite(payload, 1, sizeof(payload), fp1) == sizeof(payload));
    std::fclose(fp1);

    uint8_t md5[16]{};
    assert(db.queue_pending_file(mac, 0xAABBCCDDEEFF0011ULL, md5, sizeof(payload), DATATYPE_IMG_G5, 1, 10, f1, "{}"));
    // Events remain in RAM (no urgent events.json flush); tagDB is dirty for new hash
    assert(!db.has_urgent_persistence());
    assert(db.has_pending_persistence());
    assert(std::fopen("/tmp/oepl_test_persist/events.json", "rb") == nullptr);

    // Block read must succeed without holding mu_
    std::vector<uint8_t> blk;
    assert(db.read_pending_block(mac, 0xAABBCCDDEEFF0011ULL, 0, &blk));
    assert(blk.size() == sizeof(payload) && std::memcmp(blk.data(), payload, sizeof(payload)) == 0);

    // Completing xfer schedules f1 for deferred deletion instead of deleting synchronously
    assert(db.mark_xfer_complete(mac, 0xAABBCCDDEEFF0011ULL, 1700000350));
    assert(db.has_urgent_persistence());
    FILE *still_there = std::fopen(f1.c_str(), "rb");
    assert(still_there != nullptr);
    std::fclose(still_there);

    // Flushing without DB executes deferred delete without writing events.json or tagDB.json
    assert(db.flush_deferred_persistence(false));
    assert(!db.has_urgent_persistence());
    assert(db.has_pending_persistence());
    assert(std::fopen(f1.c_str(), "rb") == nullptr);
    assert(std::fopen("/tmp/oepl_test_persist/events.json", "rb") == nullptr);

    // Full flush writes tagDB.json; explicit save_events() (used on graceful reboot) writes events.json
    assert(db.flush_deferred_persistence(true));
    assert(!db.has_pending_persistence());
    FILE *dbf = std::fopen("/tmp/oepl_test_persist/tagDB.json", "rb");
    assert(dbf != nullptr);
    std::fclose(dbf);
    assert(db.save_events());
    FILE *evf = std::fopen("/tmp/oepl_test_persist/events.json", "rb");
    assert(evf != nullptr);
    std::fclose(evf);

    // Create orphan temp/pending files alongside persistent JSONs and verify cleanup_orphan_files()
    const char *orphans[] = {
        "/tmp/oepl_test_persist/p_0807060504030201.raw",
        "/tmp/oepl_test_persist/f_00000099.raw",
        "/tmp/oepl_test_persist/tmp.jpg",
        "/tmp/oepl_test_persist/tmp_tag_ota.bin",
        "/tmp/oepl_test_persist/tlsr_ota.bin",
    };
    for (const char *p : orphans) {
        FILE *f = std::fopen(p, "wb");
        assert(f != nullptr);
        std::fclose(f);
    }
    db.cleanup_orphan_files();
    for (const char *p : orphans) {
        assert(std::fopen(p, "rb") == nullptr);
    }
    FILE *dbf2 = std::fopen("/tmp/oepl_test_persist/tagDB.json", "rb");
    FILE *evf2 = std::fopen("/tmp/oepl_test_persist/events.json", "rb");
    assert(dbf2 != nullptr && evf2 != nullptr);
    std::fclose(dbf2);
    std::fclose(evf2);
    printf("PASS: test_deferred_persistence_and_orphan_cleanup\n");
}

static void test_psram_pipeline_and_ota() {
    assert(std::system("mkdir -p /tmp/oepl_test_psram && rm -f /tmp/oepl_test_psram/*") == 0);
    oepl_ap::set_host_psram_sim_for_test(true, 8u * 1024u * 1024u);
    assert(oepl_ap::psram_is_available());

    // 1. Convert 800x480 rotated image completely in simulated PSRAM (empty out_path & empty scratch_dir)
    write_synthetic_rawj("/tmp/oepl_test_psram/in75r.rawj", 800, 480);
    FILE *fj = std::fopen("/tmp/oepl_test_psram/in75r.rawj", "rb");
    assert(fj != nullptr);
    std::fseek(fj, 0, SEEK_END);
    long jsz = std::ftell(fj);
    std::fseek(fj, 0, SEEK_SET);
    std::vector<uint8_t> jpg_bytes(static_cast<size_t>(jsz));
    assert(std::fread(jpg_bytes.data(), 1, jpg_bytes.size(), fj) == jpg_bytes.size());
    std::fclose(fj);
    std::remove("/tmp/oepl_test_psram/in75r.rawj");

    const auto &tinfo75r = oepl_ap::lookup_tag_type(0x66); // 800x480 rotate_buffer=2
    auto ps_res = oepl_ap::convert_jpeg_buffer_to_raw(
        jpg_bytes.data(), jpg_bytes.size(), "", "", tinfo75r, 0, 0, false, true, false);
    assert(ps_res.ok);
    assert(ps_res.used_psram);
    assert(ps_res.ram_output != nullptr && ps_res.ram_output->in_psram());
    assert(ps_res.datatype == DATATYPE_IMG_G5);
    assert(ps_res.output_size == ps_res.ram_output->size());
    assert(ps_res.output_size < (800u * 480u / 8u) * 2u);

    // Also verify G5->RAW fallback in PSRAM mode when checkerboard dither makes G5 >= raw
    auto ps_raw_fallback = oepl_ap::convert_jpeg_buffer_to_raw(
        jpg_bytes.data(), jpg_bytes.size(), "", "", tinfo75r, 0, 2, false, true, false);
    assert(ps_raw_fallback.ok);
    assert(ps_raw_fallback.used_psram);
    assert(ps_raw_fallback.ram_output != nullptr && ps_raw_fallback.ram_output->in_psram());
    assert(ps_raw_fallback.datatype == DATATYPE_IMG_RAW_2BPP);
    assert(ps_raw_fallback.output_size == (800u * 480u / 8u) * 2u);
    assert(ps_raw_fallback.ram_output->size() == ps_raw_fallback.output_size);

    // 2. Queue PSRAM pending buffer into TagDB and read blocks back without any files
    oepl_ap::TagDB db("/tmp/oepl_test_psram");
    const uint8_t mac[8] = {0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88};
    assert(db.queue_pending_buffer(mac, ps_res.data_ver, ps_res.md5,
                                   ps_res.datatype, 1, 10, ps_res.ram_output, "{}"));
    assert(db.psram_pending_bytes() == ps_res.output_size);
    std::vector<uint8_t> blk0;
    assert(db.read_pending_block(mac, ps_res.data_ver, 0, &blk0));
    assert(blk0.size() == std::min<size_t>(OEPL_BLOCK_DATA_SIZE, ps_res.output_size));
    assert(std::memcmp(blk0.data(), ps_res.ram_output->data(), blk0.size()) == 0);
    assert(db.mark_xfer_complete(mac, ps_res.data_ver, 1700000400));
    assert(db.psram_pending_bytes() == 0);

    // 3. PSRAM-backed TLSR OTA loopback (zero temp files)
    g_sim_ms = 1000;
    g_esp_to_tlsr.clear();
    g_tlsr_to_esp.clear();
    g_tlsr_baud = V2_HANDSHAKE_BAUD;
    g_esp_baud = V2_HANDSHAKE_BAUD;
    g_tlsr_reboot_requested = false;
    std::memset(g_tlsr_flash, 0xFF, sizeof(g_tlsr_flash));

    FILE *freal = std::fopen("../../ap-radio/bin/oepl_tlsr_ap.bin", "rb");
    assert(freal != nullptr);
    std::fseek(freal, 0, SEEK_END);
    long rsz = std::ftell(freal);
    std::fseek(freal, 0, SEEK_SET);
    std::vector<uint8_t> real_fw(static_cast<size_t>(rsz));
    assert(std::fread(real_fw.data(), 1, real_fw.size(), freal) == real_fw.size());
    std::fclose(freal);
    std::memcpy(g_tlsr_flash + TLSR_OTA_BANK0_ADDR, real_fw.data(), real_fw.size());

    std::vector<uint8_t> fw1 = real_fw;
    const uint32_t new_ver = FILE_VERSION + 2u;
    fw1[0x02] = static_cast<uint8_t>(new_ver & 0xFF);
    fw1[0x03] = static_cast<uint8_t>((new_ver >> 8) & 0xFF);
    fw1[0x04] = static_cast<uint8_t>((new_ver >> 16) & 0xFF);
    fw1[0x05] = static_cast<uint8_t>((new_ver >> 24) & 0xFF);
    const uint32_t crc1 = tlsr_ota_crc32_update(0xFFFFFFFFUL, fw1.data(), fw1.size() - 4u);
    fw1[fw1.size() - 4u] = static_cast<uint8_t>(crc1 & 0xFF);
    fw1[fw1.size() - 3u] = static_cast<uint8_t>((crc1 >> 8) & 0xFF);
    fw1[fw1.size() - 2u] = static_cast<uint8_t>((crc1 >> 16) & 0xFF);
    fw1[fw1.size() - 1u] = static_cast<uint8_t>((crc1 >> 24) & 0xFF);

    auto ota_buf = std::make_shared<oepl_ap::PsramBuffer>();
    assert(ota_buf->assign(fw1.data(), fw1.size()));
    assert(ota_buf->in_psram());

    const uint8_t self_mac[8] = {0x01, 0x02, 0x03, 0xFE, 0xFF, 0x04, 0x05, 0x06};
    oepl_mac_init(self_mac, 27, 10);
    oepl_ap::V2HostHal hal;
    hal.uart_write = [](const uint8_t *d, size_t n) {
        for (size_t i = 0; i < n; i++) g_esp_to_tlsr.push_back({d[i], g_esp_baud});
    };
    hal.uart_read = [](uint8_t *out, size_t max_len) -> size_t {
        size_t n = 0;
        while (n < max_len && !g_tlsr_to_esp.empty() && g_tlsr_to_esp.front().second == g_esp_baud) {
            out[n++] = g_tlsr_to_esp.front().first;
            g_tlsr_to_esp.pop_front();
        }
        return n;
    };
    hal.uart_set_baud = [](uint32_t b) { g_esp_baud = b; };
    hal.uart_flush_rx = []() { g_tlsr_to_esp.clear(); };
    hal.set_radio_power = [](bool) {};
    hal.millis = []() -> uint32_t { return g_sim_ms; };
    hal.epoch_sec = []() -> uint32_t { return 1700000000u + (g_sim_ms / 1000u); };

    oepl_ap::V2Transport esp(db, hal);
    esp.start();
    pump_loopback(esp, 40, 2);
    assert(esp.is_online());
    std::string err;
    assert(esp.start_tlsr_ota_buffer(ota_buf, crc1, IMAGE_TYPE, new_ver, false, &err));
    ota_buf.reset();
    for (int step = 0; step < 600 && !g_tlsr_reboot_requested; step++) {
        pump_loopback(esp, 1, 2);
    }
    assert(g_tlsr_reboot_requested);
    g_tlsr_reboot_requested = false;
    g_tlsr_baud = V2_HANDSHAKE_BAUD;
    oepl_mac_init(self_mac, 27, 10);
    for (int step = 0; step < 100 && esp.ota_status().state != oepl_ap::TlsrOtaState::DONE; step++) {
        pump_loopback(esp, 1, 2);
    }
    assert(esp.ota_status().state == oepl_ap::TlsrOtaState::DONE);
    assert(esp.info().active_bank == 1);
    assert(esp.info().file_version == new_ver);

    oepl_ap::set_host_psram_sim_for_test(false);
    printf("PASS: test_psram_pipeline_and_ota\n");
}

static void test_large_xfer_prefetch_and_window() {
    assert(std::system("mkdir -p /tmp/oepl_test_prefetch && rm -f /tmp/oepl_test_prefetch/*") == 0);
    g_sim_ms = 1000;
    g_esp_to_tlsr.clear();
    g_tlsr_to_esp.clear();
    g_rf_air_tx.clear();
    g_tlsr_baud = V2_HANDSHAKE_BAUD;
    g_esp_baud = V2_HANDSHAKE_BAUD;

    const uint8_t self_mac[8] = {0x01, 0x02, 0x03, 0xFE, 0xFF, 0x04, 0x05, 0x06};
    oepl_mac_init(self_mac, 27, 10);

    oepl_ap::TagDB db("/tmp/oepl_test_prefetch");
    {
        auto c = db.get_config();
        c.channel = 27;
        db.set_config(c);
    }
    int data_needed_logs = 0;
    int block_served_logs = 0;
    oepl_ap::V2HostHal hal;
    hal.uart_write = [](const uint8_t *d, size_t n) {
        for (size_t i = 0; i < n; i++) g_esp_to_tlsr.push_back({d[i], g_esp_baud});
    };
    hal.uart_read = [](uint8_t *out, size_t max_len) -> size_t {
        size_t n = 0;
        while (n < max_len && !g_tlsr_to_esp.empty() && g_tlsr_to_esp.front().second == g_esp_baud) {
            out[n++] = g_tlsr_to_esp.front().first;
            g_tlsr_to_esp.pop_front();
        }
        return n;
    };
    hal.uart_set_baud = [](uint32_t b) { g_esp_baud = b; };
    hal.uart_flush_rx = []() { g_tlsr_to_esp.clear(); };
    hal.set_radio_power = [](bool) {};
    hal.millis = []() -> uint32_t { return g_sim_ms; };
    hal.epoch_sec = []() -> uint32_t { return 1700000000u + (g_sim_ms / 1000u); };
    hal.on_log_msg = [&](const std::string &m) {
        if (m.find("block request block") != std::string::npos) data_needed_logs++;
        if (m.find("block served block") != std::string::npos) block_served_logs++;
    };

    oepl_ap::V2Transport esp(db, hal);
    esp.start();
    pump_loopback(esp, 40, 2);
    assert(esp.is_online());

    esp.set_permit_join(true);
    pump_loopback(esp, 20, 2);

    // Register tag via checkin
    const uint8_t tag_mac[8] = {0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF, 0x22, 0x33};
    uint8_t adr_pkt[sizeof(struct oepl_mac_frame_bcast) + 1 + sizeof(struct oepl_avail_data_req)]{};
    auto *bh = reinterpret_cast<struct oepl_mac_frame_bcast *>(adr_pkt);
    bh->fcs.frameType = OEPL_FRAME_TYPE_DATA;
    bh->fcs.destAddrType = OEPL_ADDR_MODE_SHORT;
    bh->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
    bh->dstPan = OEPL_PROTO_PAN_ID;
    bh->dstAddr = 0xFFFF;
    bh->srcPan = OEPL_PROTO_PAN_ID;
    std::memcpy(bh->src, tag_mac, 8);
    adr_pkt[sizeof(*bh)] = PKT_AVAIL_DATA_REQ;
    auto *adr = reinterpret_cast<struct oepl_avail_data_req *>(adr_pkt + sizeof(*bh) + 1);
    adr->batteryMv = 3100;
    adr->hwType = 0x63;
    oepl_add_crc(adr, sizeof(*adr));
    oepl_mac_on_rf_rx(adr_pkt, sizeof(adr_pkt), -60, 160);
    pump_loopback(esp, 20, 2);

    // Queue a 30,000-byte (8 blocks) image (> 24 KB cache): blocks 0 & 1 should preload immediately
    const std::string raw_path = db.pending_filepath_for(tag_mac);
    std::vector<uint8_t> img30k(30000);
    for (size_t i = 0; i < img30k.size(); i++) img30k[i] = static_cast<uint8_t>((i * 29 + 5) & 0xFF);
    FILE *fp = std::fopen(raw_path.c_str(), "wb");
    assert(fp != nullptr);
    assert(std::fwrite(img30k.data(), 1, img30k.size(), fp) == img30k.size());
    std::fclose(fp);
    uint8_t md5[16]{};
    uint64_t ver = 0;
    uint32_t sz = 0;
    assert(oepl_ap::compute_file_md5(raw_path, md5, &ver, &sz));
    assert(db.queue_pending_file(tag_mac, ver, md5, sz, DATATYPE_IMG_RAW_2BPP, EPD_LUT_DEFAULT, 10, raw_path, "{}"));
    pump_loopback(esp, 40, 2);
    assert(cache_complete(cache_find(ver, 0)));
    assert(cache_complete(cache_find(ver, 1)));
    assert(cache_find(ver, 2) == -1);

    // Sequentially request blocks 0..7; EVERY block must be a cache hit (pleaseWaitMs == 3, 0 V2_DATA_NEEDED)
    uint8_t breq_pkt[sizeof(struct oepl_mac_frame_normal) + 1 + sizeof(struct oepl_block_request)]{};
    auto *nh = reinterpret_cast<struct oepl_mac_frame_normal *>(breq_pkt);
    nh->fcs.frameType = OEPL_FRAME_TYPE_DATA;
    nh->fcs.panIdCompressed = 1;
    nh->fcs.destAddrType = OEPL_ADDR_MODE_LONG;
    nh->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
    nh->pan = OEPL_PROTO_PAN_ID;
    std::memcpy(nh->dst, self_mac, 8);
    std::memcpy(nh->src, tag_mac, 8);
    breq_pkt[sizeof(*nh)] = PKT_BLOCK_REQUEST;
    auto *breq = reinterpret_cast<struct oepl_block_request *>(breq_pkt + sizeof(*nh) + 1);

    for (uint8_t b = 0; b < 8; b++) {
        const size_t blk_len = (b < 7) ? 4096u : (30000u - 7u * 4096u);
        const uint8_t num_parts = static_cast<uint8_t>((4u + blk_len + OEPL_BLOCK_PART_DATA_SIZE - 1u) / OEPL_BLOCK_PART_DATA_SIZE);
        std::memset(breq, 0, sizeof(*breq));
        breq->ver = ver;
        breq->blockId = b;
        breq->type = DATATYPE_IMG_RAW_2BPP;
        for (uint8_t p = 0; p < num_parts; p++) {
            breq->requestedParts[p / 8u] |= static_cast<uint8_t>(1u << (p % 8u));
        }
        oepl_add_crc(breq, sizeof(*breq));

        g_rf_air_tx.clear();
        oepl_mac_on_rf_rx(breq_pkt, sizeof(breq_pkt), -60, 160);
        assert(g_rf_air_tx.size() == 1);
        assert(g_rf_air_tx[0][sizeof(*nh)] == PKT_BLOCK_REQUEST_ACK);
        const auto *ack = reinterpret_cast<const struct oepl_block_request_ack *>(g_rf_air_tx[0].data() + sizeof(*nh) + 1);
        assert(ack->pleaseWaitMs == 3); // 100% cache hit!

        // Pump enough steps for burst (up to 42 frames) + V2_BLOCK_SERVED + prefetch of next block
        pump_loopback(esp, 60, 2);
        // Initial request sends exact num_parts (42 for full blocks, 14 for block 7 — no doubling)
        assert(g_rf_air_tx.size() == static_cast<size_t>(1u + num_parts));
    }

    assert(data_needed_logs == 0);
    assert(block_served_logs == 8);
    // Verify V2_BLOCK_SERVED wired through to TagDB DL accounting (7*42 + 14 = 308 requested)
    oepl_ap::TagRecord trec;
    assert(db.get_tag(tag_mac, &trec));
    assert(trec.dl_parts_requested == 308);
    assert(trec.dl_parts_delivered == 294); // blocks 0..6 confirmed by next block; block 7 awaits XFER_COMPLETE
    assert(db.mark_xfer_complete(tag_mac, ver, 1700001000));
    assert(db.get_tag(tag_mac, &trec));
    assert(trec.dl_parts_delivered == 308);
    assert(trec.dl_xfer_ok == 1);
    printf("PASS: test_large_xfer_prefetch_and_window (8/8 blocks 100%% cache hit, 0 V2_DATA_NEEDED)\n");
}

static void test_rf_delivery_stats() {
    assert(std::system("mkdir -p /tmp/oepl_test_rfstats && rm -f /tmp/oepl_test_rfstats/*") == 0);
    oepl_ap::TagDB db("/tmp/oepl_test_rfstats");

    uint8_t mac[8] = {0x64, 0xEE, 0x53, 0xFE, 0xFF, 0x38, 0xC1, 0xA4};
    struct oepl_avail_data_req adr{};
    adr.lastPacketRSSI = -88;
    adr.lastPacketLQI = 33;
    adr.batteryMv = 2980;
    adr.hwType = 0x36;

    // 1. Legacy/initial check-in (reserved[1] == 0) -> tagTxSuccessPct == -1, dlSuccessPct == -1
    assert(db.upsert_from_checkin(mac, adr, -86, 39, 1700000000, false, nullptr));
    auto check_json = [&](int exp_tx, int exp_dl, int exp_deliv, int exp_req, int exp_ok, int exp_fail) {
        std::string js = db.build_get_db_json(mac, 0);
        cJSON *root = cJSON_Parse(js.c_str());
        assert(root != nullptr);
        cJSON *t0 = cJSON_GetArrayItem(cJSON_GetObjectItem(root, "tags"), 0);
        assert(cJSON_GetObjectItem(t0, "tagTxSuccessPct")->valueint == exp_tx);
        assert(cJSON_GetObjectItem(t0, "dlSuccessPct")->valueint == exp_dl);
        assert(cJSON_GetObjectItem(t0, "dlPartsDelivered")->valueint == exp_deliv);
        assert(cJSON_GetObjectItem(t0, "dlPartsRequested")->valueint == exp_req);
        assert(cJSON_GetObjectItem(t0, "dlXferOk")->valueint == exp_ok);
        assert(cJSON_GetObjectItem(t0, "dlXferFail")->valueint == exp_fail);
        cJSON_Delete(root);
    };
    check_json(-1, -1, 0, 0, 0, 0);

    // 2. Check-in reporting 92% TX success -> encoded as 93
    adr.reserved[1] = OEPL_ADR_TX_SUCCESS_OFFSET + 92;
    assert(!db.upsert_from_checkin(mac, adr, -86, 39, 1700000040, false, nullptr));
    check_json(92, -1, 0, 0, 0, 0);

    // Short check-in preserves tagTxSuccessPct
    struct oepl_avail_data_req empty_adr{};
    assert(!db.upsert_from_checkin(mac, empty_adr, -86, 39, 1700000080, true, nullptr));
    check_json(92, -1, 0, 0, 0, 0);

    // Full check-in with reserved[1] == 0 (e.g. after tag TX power reset) resets to -1
    adr.reserved[1] = 0;
    assert(!db.upsert_from_checkin(mac, adr, -86, 39, 1700000120, false, nullptr));
    check_json(-1, -1, 0, 0, 0, 0);
    adr.reserved[1] = OEPL_ADR_TX_SUCCESS_OFFSET + 98;
    assert(!db.upsert_from_checkin(mac, adr, -86, 39, 1700000160, false, nullptr));
    check_json(98, -1, 0, 0, 0, 0);

    // 3. Block download with retries: block 0 (42 -> 5 -> 1), block 1 (20), xfer complete
    //    Delivered = (42-5)+(5-1)+1 + 20 = 62, Requested = 42+5+1+20 = 68 -> 91%
    uint8_t fake_md5[16]{};
    const uint64_t ver1 = 0x1122334455667788ULL;
    assert(db.queue_pending_file(mac, ver1, fake_md5, 6000, DATATYPE_IMG_G5, 1, 10, "/tmp/oepl_test_rfstats/a.raw", "{}"));
    db.record_block_served(mac, ver1, 0, 42, 42);
    db.record_block_served(mac, ver1, 0, 5, 10);
    db.record_block_served(mac, ver1, 0, 1, 2);
    db.record_block_served(mac, ver1, 1, 20, 20);
    assert(db.mark_xfer_complete(mac, ver1, 1700000170));
    check_json(98, 91, 62, 68, 1, 0);

    // 4. Transfer timeout mid-block: block 0 (42 -> 10 -> timeout)
    //    Additional delivered = 32, requested = 52 -> total 94/120 = 78%, 1 ok, 1 fail
    const uint64_t ver2 = 0xAABBCCDDEEFF0011ULL;
    assert(db.queue_pending_file(mac, ver2, fake_md5, 4096, DATATYPE_IMG_G5, 1, 10, "/tmp/oepl_test_rfstats/b.raw", "{}"));
    db.record_block_served(mac, ver2, 0, 42, 42);
    db.record_block_served(mac, ver2, 0, 10, 20);
    assert(db.mark_xfer_timeout(mac, ver2));
    check_json(98, 78, 94, 120, 1, 1);

    // 5. RAM-only: saving DB and reloading simulates AP reboot -> all RF stats reset cleanly
    assert(db.save_db());
    oepl_ap::TagDB db_reloaded("/tmp/oepl_test_rfstats");
    assert(db_reloaded.load());
    oepl_ap::TagRecord trec;
    assert(db_reloaded.get_tag(mac, &trec));
    assert(trec.tag_tx_success_pct == -1);
    assert(trec.dl_parts_delivered == 0);
    assert(trec.dl_parts_requested == 0);
    assert(trec.dl_xfer_ok == 0);
    assert(trec.dl_xfer_fail == 0);

    printf("PASS: test_rf_delivery_stats\n");
}

static void test_deferred_checkin_preserves_cache() {
    assert(std::system("mkdir -p /tmp/oepl_test_defer && rm -f /tmp/oepl_test_defer/*") == 0);
    g_esp_to_tlsr.clear();
    g_tlsr_to_esp.clear();
    g_rf_air_tx.clear();
    g_sim_ms = 2000;
    g_tlsr_baud = V2_HANDSHAKE_BAUD;
    g_esp_baud = V2_HANDSHAKE_BAUD;

    const uint8_t self_mac[8] = {0xAA, 0xBB, 0xCC, 0xFE, 0xFF, 0x01, 0x02, 0x03};
    const uint8_t mac_a[8]    = {0x11, 0x22, 0x33, 0xFE, 0xFF, 0x38, 0xC1, 0xA4};
    const uint8_t mac_b[8]    = {0x22, 0x22, 0x33, 0xFE, 0xFF, 0x38, 0xC1, 0xA4};
    oepl_mac_init(self_mac, 27, 10);

    oepl_ap::TagDB db("/tmp/oepl_test_defer");
    {
        auto c = db.get_config();
        c.channel = 27;
        db.set_config(c);
    }
    oepl_ap::V2HostHal hal;
    hal.uart_write = [](const uint8_t *d, size_t n) {
        for (size_t i = 0; i < n; i++) g_esp_to_tlsr.push_back({d[i], g_esp_baud});
    };
    hal.uart_read = [](uint8_t *out, size_t max_len) -> size_t {
        size_t n = 0;
        while (n < max_len && !g_tlsr_to_esp.empty() && g_tlsr_to_esp.front().second == g_esp_baud) {
            out[n++] = g_tlsr_to_esp.front().first;
            g_tlsr_to_esp.pop_front();
        }
        return n;
    };
    hal.uart_set_baud = [](uint32_t b) { g_esp_baud = b; };
    hal.uart_flush_rx = []() { g_tlsr_to_esp.clear(); };
    hal.millis = []() -> uint32_t { return g_sim_ms; };
    hal.epoch_sec = []() -> uint32_t { return 1700000000u + (g_sim_ms / 1000u); };

    oepl_ap::V2Transport esp(db, hal);
    esp.start();
    pump_loopback(esp, 40, 10);
    assert(esp.is_online());

    esp.allow_add(mac_a);
    esp.allow_add(mac_b);
    pump_loopback(esp, 20, 2);

    // Queue 8 KB pending data for both Tag A and Tag B
    auto buf_a = std::make_shared<oepl_ap::PsramBuffer>();
    auto buf_b = std::make_shared<oepl_ap::PsramBuffer>();
    std::vector<uint8_t> raw_a(8192, 0xAA), raw_b(8192, 0xBB);
    assert(buf_a->assign(raw_a.data(), raw_a.size(), true));
    assert(buf_b->assign(raw_b.data(), raw_b.size(), true));
    uint8_t md5[16]{};
    const uint64_t ver_a = 0xAA00000000000001ULL;
    const uint64_t ver_b = 0xBB00000000000002ULL;
    assert(db.queue_pending_buffer(mac_a, ver_a, md5, DATATYPE_FW_UPDATE, 0, 10, buf_a, "{}"));
    assert(db.queue_pending_buffer(mac_b, ver_b, md5, DATATYPE_FW_UPDATE, 0, 10, buf_b, "{}"));
    pump_loopback(esp, 80, 2);

    auto send_adr = [](const uint8_t mac[8]) {
        uint8_t pkt[sizeof(struct oepl_mac_frame_bcast) + 1 + sizeof(struct oepl_avail_data_req)]{};
        auto *bh = reinterpret_cast<struct oepl_mac_frame_bcast *>(pkt);
        bh->fcs.frameType = OEPL_FRAME_TYPE_DATA;
        bh->fcs.destAddrType = OEPL_ADDR_MODE_SHORT;
        bh->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
        bh->dstPan = 0xFFFF;
        bh->dstAddr = 0xFFFF;
        bh->srcPan = OEPL_PROTO_PAN_ID;
        std::memcpy(bh->src, mac, 8);
        pkt[sizeof(*bh)] = PKT_AVAIL_DATA_REQ;
        auto *adr = reinterpret_cast<struct oepl_avail_data_req *>(pkt + sizeof(*bh) + 1);
        adr->hwType = 0x63;
        oepl_add_crc(adr, sizeof(*adr));
        oepl_mac_on_rf_rx(pkt, sizeof(pkt), -65, 110);
    };

    // Tag A checks in -> claims active lock
    g_rf_air_tx.clear();
    send_adr(mac_a);
    assert(g_rf_air_tx.size() == 1);
    const auto *info_a = reinterpret_cast<const struct oepl_avail_data_info *>(
        g_rf_air_tx[0].data() + sizeof(struct oepl_mac_frame_normal) + 1);
    assert(info_a->dataType == DATATYPE_FW_UPDATE && info_a->dataVer == ver_a);
    pump_loopback(esp, 20, 2);

    // Tag B checks in 100ms later -> deferred with 8s nextCheckIn, and ESP32 must NOT re-send V2_SET_PENDING / chunks!
    g_sim_ms += 100;
    g_rf_air_tx.clear();
    const size_t tx_before = g_esp_to_tlsr.size();
    send_adr(mac_b);
    assert(g_rf_air_tx.size() == 1);
    const auto *info_b = reinterpret_cast<const struct oepl_avail_data_info *>(
        g_rf_air_tx[0].data() + sizeof(struct oepl_mac_frame_normal) + 1);
    assert(info_b->dataType == DATATYPE_NOUPDATE);
    assert(info_b->nextCheckIn == static_cast<uint16_t>(0x8000u | 8u));
    // Pump only enough to ACK V2_CHECKIN and verify ESP32 did not flood UART with Tag B chunks
    size_t esp_bytes_sent = 0;
    for (int s = 0; s < 10; s++) {
        g_sim_ms += 2;
        std::vector<uint8_t> tmp;
        while (!g_esp_to_tlsr.empty() && g_esp_to_tlsr.front().second == g_tlsr_baud) {
            tmp.push_back(g_esp_to_tlsr.front().first);
            g_esp_to_tlsr.pop_front();
        }
        esp_bytes_sent += tmp.size();
        if (!tmp.empty()) oepl_mac_on_uart_bytes(tmp.data(), tmp.size());
        oepl_mac_poll();
        esp.poll();
    }
    (void)tx_before;
    // Only tiny V2_ACK (~7 bytes) should be sent by ESP32, NOT a 27B V2_SET_PENDING + 8KB data chunks!
    assert(esp_bytes_sent < 32);

    printf("PASS: test_deferred_checkin_preserves_cache\n");
}

static void test_permit_join_and_allow_list() {
    assert(std::system("mkdir -p /tmp/oepl_test_pj && rm -f /tmp/oepl_test_pj/*") == 0);
    g_esp_to_tlsr.clear();
    g_tlsr_to_esp.clear();
    g_rf_air_tx.clear();
    g_sim_ms = 5000;
    g_tlsr_baud = V2_HANDSHAKE_BAUD;
    g_esp_baud = V2_HANDSHAKE_BAUD;

    // Seed legacy apcfg.json with "lock": 0 and one known tag in tagDB.json
    {
        FILE *fp = std::fopen("/tmp/oepl_test_pj/apcfg.json", "wb");
        assert(fp != nullptr);
        const char *legacy = "{\"alias\":\"PJ-AP\",\"channel\":27,\"txpower\":10,\"lock\":0}";
        assert(std::fwrite(legacy, 1, std::strlen(legacy), fp) == std::strlen(legacy));
        std::fclose(fp);
    }

    const uint8_t self_mac[8]      = {0x01, 0x02, 0x03, 0xFE, 0xFF, 0x09, 0x08, 0x07};
    const uint8_t known_mac[8]     = {0xAA, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x01};
    const uint8_t unknown_mac_1[8] = {0xAA, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x02};
    const uint8_t unknown_mac_2[8] = {0xAA, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x03};

    {
        oepl_ap::TagDB seed("/tmp/oepl_test_pj");
        struct oepl_avail_data_req adr{};
        adr.hwType = 0x63;
        adr.batteryMv = 3050;
        assert(seed.upsert_from_checkin(known_mac, adr, -55, 180, 1700000000, false, nullptr));
        assert(seed.save_db());
    }

    oepl_ap::TagDB db("/tmp/oepl_test_pj");
    assert(db.load());
    assert(db.get_config().lock == 1);  // Legacy "lock": 0 must be ignored; always boots locked
    assert(db.tag_count() == 1);

    oepl_mac_init(self_mac, 27, 10);

    std::vector<std::pair<bool, uint32_t>> pj_events;
    oepl_ap::V2HostHal hal;
    hal.uart_write = [](const uint8_t *d, size_t n) {
        for (size_t i = 0; i < n; i++) g_esp_to_tlsr.push_back({d[i], g_esp_baud});
    };
    hal.uart_read = [](uint8_t *out, size_t max_len) -> size_t {
        size_t n = 0;
        while (n < max_len && !g_tlsr_to_esp.empty() && g_tlsr_to_esp.front().second == g_esp_baud) {
            out[n++] = g_tlsr_to_esp.front().first;
            g_tlsr_to_esp.pop_front();
        }
        return n;
    };
    hal.uart_set_baud = [](uint32_t b) { g_esp_baud = b; };
    hal.uart_flush_rx = []() { g_tlsr_to_esp.clear(); };
    hal.set_radio_power = [](bool) {};
    hal.millis = []() -> uint32_t { return g_sim_ms; };
    hal.epoch_sec = []() -> uint32_t { return 1700000000u + (g_sim_ms / 1000u); };
    hal.on_permit_join_changed = [&](bool active, uint32_t rem_s) {
        pj_events.emplace_back(active, rem_s);
    };

    oepl_ap::V2Transport esp(db, hal);
    esp.start();
    pump_loopback(esp, 40, 2);
    assert(esp.is_online());
    assert(!esp.is_permit_join_active());
    assert(esp.permit_join_remaining_sec() == 0);

    auto send_ping = [](const uint8_t mac[8]) {
        uint8_t pkt[sizeof(struct oepl_mac_frame_bcast) + 1]{};
        auto *bh = reinterpret_cast<struct oepl_mac_frame_bcast *>(pkt);
        bh->fcs.frameType = OEPL_FRAME_TYPE_DATA;
        bh->fcs.destAddrType = OEPL_ADDR_MODE_SHORT;
        bh->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
        bh->dstPan = 0xFFFF;
        bh->dstAddr = 0xFFFF;
        bh->srcPan = OEPL_PROTO_PAN_ID;
        std::memcpy(bh->src, mac, 8);
        pkt[sizeof(*bh)] = PKT_PING;
        oepl_mac_on_rf_rx(pkt, sizeof(pkt), -60, 150);
    };
    auto send_adr = [](const uint8_t mac[8]) {
        uint8_t pkt[sizeof(struct oepl_mac_frame_bcast) + 1 + sizeof(struct oepl_avail_data_req)]{};
        auto *bh = reinterpret_cast<struct oepl_mac_frame_bcast *>(pkt);
        bh->fcs.frameType = OEPL_FRAME_TYPE_DATA;
        bh->fcs.destAddrType = OEPL_ADDR_MODE_SHORT;
        bh->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
        bh->dstPan = 0xFFFF;
        bh->dstAddr = 0xFFFF;
        bh->srcPan = OEPL_PROTO_PAN_ID;
        std::memcpy(bh->src, mac, 8);
        pkt[sizeof(*bh)] = PKT_AVAIL_DATA_REQ;
        auto *adr = reinterpret_cast<struct oepl_avail_data_req *>(pkt + sizeof(*bh) + 1);
        adr->hwType = 0x63;
        adr->batteryMv = 3000;
        oepl_add_crc(adr, sizeof(*adr));
        oepl_mac_on_rf_rx(pkt, sizeof(pkt), -60, 150);
    };

    // 1. Locked at boot: unknown tag PING & check-in ignored; known tag accepted
    g_rf_air_tx.clear();
    send_ping(unknown_mac_1);
    send_adr(unknown_mac_1);
    pump_loopback(esp, 20, 2);
    assert(g_rf_air_tx.empty());
    assert(db.tag_count() == 1);

    send_adr(known_mac);
    pump_loopback(esp, 20, 2);
    assert(g_rf_air_tx.size() == 1);
    assert(g_rf_air_tx[0][sizeof(struct oepl_mac_frame_normal)] == PKT_AVAIL_DATA_INFO);

    // 2. Verify Permit Join default (300s / 5m) and max (14400s / 4h)
    static_assert(oepl_ap::V2Transport::kDefaultPermitJoinSec == 300u, "default permit join should be 5m");
    static_assert(oepl_ap::V2Transport::kMaxPermitJoinSec == 14400u, "max permit join should be 4h");
    const uint32_t pj_start_ms = g_sim_ms;
    esp.set_permit_join(true, 14400);
    assert(esp.is_permit_join_active());
    assert(esp.permit_join_remaining_sec() == 14400);
    esp.set_permit_join(true, 99999);
    assert(esp.permit_join_remaining_sec() == 14400);
    esp.set_permit_join(true, 600);
    assert(esp.is_permit_join_active());
    assert(esp.permit_join_remaining_sec() == 600);
    assert(!pj_events.empty() && pj_events.back().first && pj_events.back().second == 600);
    pump_loopback(esp, 20, 2);

    g_rf_air_tx.clear();
    send_ping(unknown_mac_1);
    assert(g_rf_air_tx.size() == 1);
    assert(g_rf_air_tx[0][sizeof(struct oepl_mac_frame_normal)] == PKT_PONG);

    g_rf_air_tx.clear();
    send_adr(unknown_mac_1);
    assert(g_rf_air_tx.size() == 1);
    assert(g_rf_air_tx[0][sizeof(struct oepl_mac_frame_normal)] == PKT_AVAIL_DATA_INFO);
    pump_loopback(esp, 25, 2);
    assert(db.tag_count() == 2);

    // 3. Advance to ~598s -> Permit Join still active; then cross 600s -> expires and re-locks radio
    while ((g_sim_ms - pj_start_ms) < 598000u) {
        g_sim_ms += 900u;
        pump_loopback(esp, 4, 1);
    }
    assert(esp.is_permit_join_active());
    assert(esp.permit_join_remaining_sec() >= 1 && esp.permit_join_remaining_sec() <= 3);

    while ((g_sim_ms - pj_start_ms) < 600200u) {
        g_sim_ms += 200u;
        pump_loopback(esp, 4, 1);
    }
    pump_loopback(esp, 25, 2);
    assert(!esp.is_permit_join_active());
    assert(esp.permit_join_remaining_sec() == 0);
    assert(!pj_events.back().first && pj_events.back().second == 0);

    // Newly joined unknown_mac_1 was added via V2_ALLOW_ADD and stays accepted
    g_rf_air_tx.clear();
    send_adr(unknown_mac_1);
    assert(g_rf_air_tx.size() == 1);
    assert(g_rf_air_tx[0][sizeof(struct oepl_mac_frame_normal)] == PKT_AVAIL_DATA_INFO);

    // Brand-new unknown_mac_2 is rejected after timeout
    g_rf_air_tx.clear();
    send_ping(unknown_mac_2);
    send_adr(unknown_mac_2);
    pump_loopback(esp, 15, 2);
    assert(g_rf_air_tx.empty());

    // 4. Live V2_ALLOW_REMOVE immediately blocks a deleted tag without radio reset
    assert(db.delete_tag(unknown_mac_1));
    esp.allow_remove(unknown_mac_1);
    pump_loopback(esp, 20, 2);
    g_rf_air_tx.clear();
    send_adr(unknown_mac_1);
    assert(g_rf_air_tx.empty());

    // 5. Manual early disable locks immediately
    esp.set_permit_join(true, 600);
    pump_loopback(esp, 15, 2);
    assert(esp.is_permit_join_active());
    esp.set_permit_join(false);
    pump_loopback(esp, 20, 2);
    assert(!esp.is_permit_join_active());
    g_rf_air_tx.clear();
    send_adr(unknown_mac_2);
    assert(g_rf_air_tx.empty());

    // 6. AP config JSON reflects permit_join & always-locked persisted config
    std::string cfg_json = db.build_ap_config_json(1, false, 0);
    cJSON *croot = cJSON_Parse(cfg_json.c_str());
    assert(croot != nullptr);
    assert(cJSON_GetObjectItem(croot, "lock")->valueint == 1);
    assert(cJSON_IsFalse(cJSON_GetObjectItem(croot, "permit_join")));
    assert(cJSON_GetObjectItem(croot, "permit_join_remaining_s")->valueint == 0);
    cJSON_Delete(croot);

    printf("PASS: test_permit_join_and_allow_list\n");
}

static void test_auto_channel_selection() {
    assert(std::system("mkdir -p /tmp/oepl_test_autoch && rm -f /tmp/oepl_test_autoch/*") == 0);
    g_sim_ms = 2000;
    g_esp_to_tlsr.clear();
    g_tlsr_to_esp.clear();
    g_rf_air_tx.clear();
    g_tlsr_baud = V2_HANDSHAKE_BAUD;
    g_esp_baud = V2_HANDSHAKE_BAUD;

    const uint8_t self_mac[8] = {0x01, 0x02, 0x03, 0xFE, 0xFF, 0xAA, 0xBB, 0xCC};
    oepl_mac_init(self_mac, 27, 10);

    oepl_ap::TagDB db("/tmp/oepl_test_autoch");
    assert(db.get_config().channel == 0);  // Auto is default

    std::vector<std::pair<uint8_t, bool>> ch_events;
    oepl_ap::V2HostHal hal;
    hal.uart_write = [](const uint8_t *d, size_t n) {
        for (size_t i = 0; i < n; i++) g_esp_to_tlsr.push_back({d[i], g_esp_baud});
    };
    hal.uart_read = [](uint8_t *out, size_t max_len) -> size_t {
        size_t n = 0;
        while (n < max_len && !g_tlsr_to_esp.empty() && g_tlsr_to_esp.front().second == g_esp_baud) {
            out[n++] = g_tlsr_to_esp.front().first;
            g_tlsr_to_esp.pop_front();
        }
        return n;
    };
    hal.uart_set_baud = [](uint32_t b) { g_esp_baud = b; };
    hal.uart_flush_rx = []() { g_tlsr_to_esp.clear(); };
    hal.set_radio_power = [](bool) {};
    hal.millis = []() -> uint32_t { return g_sim_ms; };
    hal.epoch_sec = []() -> uint32_t { return 1700000000u + (g_sim_ms / 1000u); };
    hal.on_channel_changed = [&](uint8_t ch, bool scanning) {
        ch_events.push_back({ch, scanning});
    };

    oepl_ap::V2Transport esp(db, hal);
    esp.start();
    pump_loopback(esp, 40, 2);
    assert(esp.is_online());
    assert(esp.info().channel_scanning);
    assert(esp.info().active_channel == 0);

    // Pump long enough for jitter (<=350ms) + 3*250ms probes + heartbeat (500ms)
    pump_loopback(esp, 1000, 2);
    assert(!esp.info().channel_scanning);
    assert(esp.info().active_channel == 27);
    assert(db.get_config().last_auto_channel == 27);
    assert(!ch_events.empty() && ch_events.back().first == 27 && !ch_events.back().second);

    // Persist and reload config -> last_auto_channel preserved
    assert(db.save_config());
    oepl_ap::TagDB db2("/tmp/oepl_test_autoch");
    assert(db2.load());
    assert(db2.get_config().channel == 0);
    assert(db2.get_config().last_auto_channel == 27);

    // Trigger manual rescan -> clears hint and enters scanning
    esp.trigger_channel_rescan();
    pump_loopback(esp, 20, 2);
    assert(esp.info().channel_scanning);
    assert(esp.info().active_channel == 0);
    assert(db.get_config().last_auto_channel == 0);

    pump_loopback(esp, 1000, 2);
    assert(!esp.info().channel_scanning);
    assert(esp.info().active_channel == 27);

    printf("PASS: test_auto_channel_selection\n");
}

static void test_debug_protocol_and_tag_return() {
    assert(std::system("mkdir -p /tmp/oepl_test_dbg && rm -f /tmp/oepl_test_dbg/*") == 0);
    g_esp_to_tlsr.clear();
    g_tlsr_to_esp.clear();
    g_rf_air_tx.clear();
    g_sim_ms = 3000;
    g_tlsr_baud = V2_HANDSHAKE_BAUD;
    g_esp_baud = V2_HANDSHAKE_BAUD;

    const uint8_t self_mac[8] = {0x01, 0x02, 0x03, 0xFE, 0xFF, 0xDD, 0xBB, 0x01};
    const uint8_t tag_mac[8]  = {0xDE, 0xAD, 0xBE, 0xEF, 0x00, 0x11, 0x22, 0x33};
    oepl_mac_init(self_mac, 27, 10);

    oepl_ap::TagDB db("/tmp/oepl_test_dbg");
    {
        auto c = db.get_config();
        c.channel = 27;
        db.set_config(c);
    }
    struct oepl_avail_data_req adr{};
    adr.hwType = 0x63;
    adr.batteryMv = 3050;
    assert(db.upsert_from_checkin(tag_mac, adr, -62, 120, 1700000000, false, nullptr));

    uint8_t fake_md5[16] = {9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 0xA, 0xB, 0xC, 0xD, 0xE, 0xF};
    assert(db.queue_pending_file(tag_mac, 0x0102030405060708ULL, fake_md5, 100,
                                 DATATYPE_IMG_G5, 1, 10, "/tmp/oepl_test_dbg/img.raw", "{}"));
    assert(db.mark_xfer_complete(tag_mac, 0x0102030405060708ULL, 1700000010));
    oepl_ap::TagRecord before;
    assert(db.get_tag(tag_mac, &before));
    assert(before.update_count == 1 && before.update_last == 1700000010);

    std::vector<std::string> ws_returns;
    oepl_ap::V2HostHal hal;
    hal.uart_write = [](const uint8_t *d, size_t n) {
        for (size_t i = 0; i < n; i++) g_esp_to_tlsr.push_back({d[i], g_esp_baud});
    };
    hal.uart_read = [](uint8_t *out, size_t max_len) -> size_t {
        size_t n = 0;
        while (n < max_len && !g_tlsr_to_esp.empty() && g_tlsr_to_esp.front().second == g_esp_baud) {
            out[n++] = g_tlsr_to_esp.front().first;
            g_tlsr_to_esp.pop_front();
        }
        return n;
    };
    hal.uart_set_baud = [](uint32_t b) { g_esp_baud = b; };
    hal.uart_flush_rx = []() { g_tlsr_to_esp.clear(); };
    hal.set_radio_power = [](bool) {};
    hal.millis = []() -> uint32_t { return g_sim_ms; };
    hal.epoch_sec = []() -> uint32_t { return 1700000000u + (g_sim_ms / 1000u); };
    hal.on_tag_return_json = [&](const std::string &j) { ws_returns.push_back(j); };

    oepl_ap::V2Transport esp(db, hal);
    esp.start();
    pump_loopback(esp, 40, 2);
    assert(esp.is_online());
    esp.allow_add(tag_mac);
    pump_loopback(esp, 20, 2);

    auto send_adr_tag = [&]() {
        uint8_t pkt[sizeof(struct oepl_mac_frame_bcast) + 1 + sizeof(struct oepl_avail_data_req)]{};
        auto *bh = reinterpret_cast<struct oepl_mac_frame_bcast *>(pkt);
        bh->fcs.frameType = OEPL_FRAME_TYPE_DATA;
        bh->fcs.destAddrType = OEPL_ADDR_MODE_SHORT;
        bh->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
        bh->dstPan = 0xFFFF;
        bh->dstAddr = 0xFFFF;
        bh->srcPan = OEPL_PROTO_PAN_ID;
        std::memcpy(bh->src, tag_mac, 8);
        pkt[sizeof(*bh)] = PKT_AVAIL_DATA_REQ;
        auto *a = reinterpret_cast<struct oepl_avail_data_req *>(pkt + sizeof(*bh) + 1);
        a->hwType = 0x63;
        oepl_add_crc(a, sizeof(*a));
        oepl_mac_on_rf_rx(pkt, sizeof(pkt), -60, 130);
    };
    auto send_xfc_tag = [&]() {
        uint8_t xfc[sizeof(struct oepl_mac_frame_normal) + 1]{};
        auto *nh = reinterpret_cast<struct oepl_mac_frame_normal *>(xfc);
        nh->fcs.frameType = OEPL_FRAME_TYPE_DATA;
        nh->fcs.panIdCompressed = 1;
        nh->fcs.destAddrType = OEPL_ADDR_MODE_LONG;
        nh->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
        nh->pan = OEPL_PROTO_PAN_ID;
        std::memcpy(nh->dst, self_mac, 8);
        std::memcpy(nh->src, tag_mac, 8);
        xfc[sizeof(*nh)] = PKT_XFER_COMPLETE;
        oepl_mac_on_rf_rx(xfc, sizeof(xfc), -60, 130);
    };
    auto send_trd = [&](uint64_t ver, uint8_t part_id, uint8_t dtype, const uint8_t *data, size_t dlen) {
        uint8_t pkt[sizeof(struct oepl_mac_frame_bcast) + 1 + sizeof(struct oepl_tag_return_data)]{};
        auto *bh = reinterpret_cast<struct oepl_mac_frame_bcast *>(pkt);
        bh->fcs.frameType = OEPL_FRAME_TYPE_DATA;
        bh->fcs.destAddrType = OEPL_ADDR_MODE_SHORT;
        bh->fcs.srcAddrType = OEPL_ADDR_MODE_LONG;
        bh->dstPan = 0xFFFF;
        bh->dstAddr = 0xFFFF;
        bh->srcPan = OEPL_PROTO_PAN_ID;
        std::memcpy(bh->src, tag_mac, 8);
        pkt[sizeof(*bh)] = PKT_TAG_RETURN_DATA;
        auto *trd = reinterpret_cast<struct oepl_tag_return_data *>(pkt + sizeof(*bh) + 1);
        trd->partId = part_id;
        trd->dataVer = ver;
        trd->dataType = dtype;
        if (dlen > 0) std::memcpy(trd->data, data, dlen);
        const size_t trd_len = OEPL_TAG_RETURN_HDR_SIZE + dlen;
        oepl_add_crc(trd, trd_len);
        oepl_mac_on_rf_rx(pkt, static_cast<uint8_t>(sizeof(*bh) + 1 + trd_len), -57, 145);
    };

    // 1. 0-byte debug command (PING) with 2s nextCheckIn override
    uint64_t ver0 = 0;
    assert(db.queue_pending_debug(tag_mac, DEBUG_OP_PING, 0, 5, 0x8002, nullptr, 0, nullptr, "", &ver0));
    assert(ver0 != 0);
    pump_loopback(esp, 20, 2);
    g_rf_air_tx.clear();
    send_adr_tag();
    assert(g_rf_air_tx.size() == 1);
    const auto *info0 = reinterpret_cast<const struct oepl_avail_data_info *>(
        g_rf_air_tx[0].data() + sizeof(struct oepl_mac_frame_normal) + 1);
    assert(info0->dataType == DATATYPE_DEBUG_DATA && info0->dataTypeArgument == DEBUG_OP_PING);
    assert(info0->dataSize == 0 && info0->nextCheckIn == 0x8002 && info0->dataVer == ver0);
    send_xfc_tag();
    pump_loopback(esp, 20, 2);

    // 2. 500-byte inline debug command
    std::vector<uint8_t> inline500(500, 0x5A);
    uint64_t ver1 = 0;
    assert(db.queue_pending_debug(tag_mac, 0x01, 0, 5, 0, inline500.data(), inline500.size(), nullptr, "", &ver1));
    pump_loopback(esp, 40, 2);
    g_rf_air_tx.clear();
    send_adr_tag();
    assert(g_rf_air_tx.size() == 1);
    const auto *info1 = reinterpret_cast<const struct oepl_avail_data_info *>(
        g_rf_air_tx[0].data() + sizeof(struct oepl_mac_frame_normal) + 1);
    assert(info1->dataType == DATATYPE_DEBUG_DATA && info1->dataSize == 500 && info1->dataVer == ver1);
    send_xfc_tag();
    pump_loopback(esp, 20, 2);

    // 3. 9000-byte PSRAM-backed debug command
    auto big_buf = std::make_shared<oepl_ap::PsramBuffer>();
    std::vector<uint8_t> big9000(9000, 0xA5);
    assert(big_buf->assign(big9000.data(), big9000.size(), true));
    uint64_t ver2 = 0;
    assert(db.queue_pending_debug(tag_mac, 0x10, 0, 5, 0x8002, nullptr, big9000.size(), big_buf, "", &ver2));
    pump_loopback(esp, 80, 2);
    g_rf_air_tx.clear();
    send_adr_tag();
    assert(g_rf_air_tx.size() == 1);
    const auto *info2 = reinterpret_cast<const struct oepl_avail_data_info *>(
        g_rf_air_tx[0].data() + sizeof(struct oepl_mac_frame_normal) + 1);
    assert(info2->dataType == DATATYPE_DEBUG_DATA && info2->dataSize == 9000 && info2->nextCheckIn == 0x8002);
    send_xfc_tag();
    pump_loopback(esp, 20, 2);

    // Verify image metadata (md5, update_count, update_last, image_datatype) stayed untouched
    oepl_ap::TagRecord after;
    assert(db.get_tag(tag_mac, &after));
    assert(std::memcmp(after.md5, fake_md5, 16) == 0);
    assert(after.update_count == 1 && after.update_last == 1700000010);
    assert(after.image_datatype == DATATYPE_IMG_G5);

    // 4. Multi-chunk PKT_TAG_RETURN_DATA (0x00, 0x01, 0x82) -> ap-radio -> V2Transport -> TagDB
    const char *c0 = "chunk0-";
    const char *c1 = "chunk1-";
    const char *c2 = "end";
    send_trd(ver1, 0x00, TAG_RET_DEBUG_RESP, reinterpret_cast<const uint8_t *>(c0), std::strlen(c0));
    pump_loopback(esp, 10, 2);
    send_trd(ver1, 0x01, TAG_RET_DEBUG_RESP, reinterpret_cast<const uint8_t *>(c1), std::strlen(c1));
    pump_loopback(esp, 10, 2);
    send_trd(ver1, static_cast<uint8_t>(0x02 | TAG_RET_PART_FINAL), TAG_RET_DEBUG_RESP,
             reinterpret_cast<const uint8_t *>(c2), std::strlen(c2));
    pump_loopback(esp, 10, 2);

    assert(ws_returns.size() == 3);
    std::string logs_json = db.build_debug_logs_json(tag_mac, 0, 64);
    cJSON *lroot = cJSON_Parse(logs_json.c_str());
    assert(lroot != nullptr && cJSON_IsTrue(cJSON_GetObjectItem(lroot, "ok")));
    assert(cJSON_GetObjectItem(lroot, "latest_id")->valueint == 3);
    cJSON *larr = cJSON_GetObjectItem(lroot, "logs");
    assert(cJSON_GetArraySize(larr) == 3);
    cJSON *m2 = cJSON_GetArrayItem(larr, 2);
    assert(cJSON_GetObjectItem(m2, "part")->valueint == 2);
    assert(cJSON_IsTrue(cJSON_GetObjectItem(m2, "final")));
    assert(std::string(cJSON_GetObjectItem(m2, "text")->valuestring) == "end");
    assert(std::string(cJSON_GetObjectItem(m2, "hex")->valuestring) == "656E64");
    assert(cJSON_GetObjectItem(m2, "rssi")->valueint == -57);
    assert(cJSON_GetObjectItem(m2, "lqi")->valueint == 145);
    cJSON_Delete(lroot);

    // since_id filtering
    std::string filtered = db.build_debug_logs_json(tag_mac, 2, 64);
    cJSON *froot = cJSON_Parse(filtered.c_str());
    assert(cJSON_GetArraySize(cJSON_GetObjectItem(froot, "logs")) == 1);
    cJSON_Delete(froot);

    // Events recorded debug_queued / debug_success
    std::string evs = db.build_events_json(10);
    assert(evs.find("debug_success") != std::string::npos);
    assert(evs.find("debug_queued") != std::string::npos);

    // 5. Ring buffer eviction (>128 entries) & clear_debug_logs(mac)
    for (int i = 0; i < 140; i++) {
        db.record_tag_return(tag_mac, -60, 120, 0x100 + i, TAG_RET_DEBUG_LOG,
                             TAG_RET_PART_FINAL, reinterpret_cast<const uint8_t *>("log"), 3,
                             1700000100 + i, 5000 + i, nullptr);
    }
    std::string evicted = db.build_debug_logs_json(tag_mac, 0, 128);
    cJSON *eroot = cJSON_Parse(evicted.c_str());
    assert(cJSON_GetArraySize(cJSON_GetObjectItem(eroot, "logs")) == 128);
    assert(cJSON_GetObjectItem(eroot, "latest_id")->valueint == 143);
    cJSON_Delete(eroot);

    db.clear_debug_logs(tag_mac);
    std::string cleared = db.build_debug_logs_json(tag_mac, 0, 64);
    cJSON *croot = cJSON_Parse(cleared.c_str());
    assert(cJSON_GetArraySize(cJSON_GetObjectItem(croot, "logs")) == 0);
    cJSON_Delete(croot);

    printf("PASS: test_debug_protocol_and_tag_return\n");
}

static void test_selective_g5_capability_and_label() {
    oepl_ap::TagDB db;
    const uint8_t mac[8] = {0x19, 0x7B, 0x46, 0xFE, 0xFF, 0x38, 0xC1, 0xA4};
    struct oepl_avail_data_req adr{};
    adr.hwType = 0x36;
    adr.capabilities = static_cast<uint8_t>(CAP_SUPPORTS_COMPRESSION | CAP_SUPPORTS_SELECTIVE);
    adr.tagSoftwareVersion = 0x0117;
    oepl_ap::TagRecord rec;
    db.upsert_from_checkin(mac, adr, -60, 100, 1700000000, false, &rec);
    assert(db.get_tag(mac, &rec));
    assert((rec.capabilities & CAP_SUPPORTS_SELECTIVE) != 0);

    // Queue a valid 2-plane Selective G5 header (mock bytes) and verify event label
    uint8_t md5[16]{};
    db.queue_pending_buffer(mac, 0x1234ULL, md5, DATATYPE_IMG_SELECTIVE_G5, EPD_LUT_FAST_BWR, 10,
                            std::make_shared<oepl_ap::PsramBuffer>(), "{\"raw\":1}");
    std::string evs = db.build_events_json(5);
    assert(evs.find("Selective G5") != std::string::npos);

    // Header validation requires OEPL_G5_FLAG_2BPP for selective G5
    oepl_g5_header_t hdr{};
    hdr.magic[0] = OEPL_G5_MAGIC_0;
    hdr.magic[1] = OEPL_G5_MAGIC_1;
    hdr.width = 800;
    hdr.height = 480;
    hdr.p0_comp_size = 10;
    hdr.p1_comp_size = 0;
    hdr.flags = 0;
    assert(oepl_g5_header_valid(&hdr, sizeof(hdr) + 10, 0, 0));
    assert((hdr.flags & OEPL_G5_FLAG_2BPP) == 0);
    hdr.flags = static_cast<uint8_t>(OEPL_G5_FLAG_2BPP | OEPL_G5_FLAG_SELECTIVE_BWR);
    hdr.p1_comp_size = 12;
    assert(oepl_g5_header_valid(&hdr, sizeof(hdr) + 22, 0, 0));
    assert((hdr.flags & OEPL_G5_FLAG_2BPP) != 0);

    printf("PASS: test_selective_g5_capability_and_label\n");
}

static std::vector<uint8_t> make_fake_telink_fw(uint16_t image_type, uint32_t file_version, size_t size = 1028) {
    assert(size >= 64 && (size % 16) == 4);
    std::vector<uint8_t> fw(size, 0xA5);
    fw[0x02] = static_cast<uint8_t>(file_version & 0xFFu);
    fw[0x03] = static_cast<uint8_t>((file_version >> 8) & 0xFFu);
    fw[0x04] = static_cast<uint8_t>((file_version >> 16) & 0xFFu);
    fw[0x05] = static_cast<uint8_t>((file_version >> 24) & 0xFFu);
    fw[0x06] = TLSR_OTA_TELINK_MAGIC0;
    fw[0x07] = TLSR_OTA_TELINK_MAGIC1;
    fw[0x08] = TLSR_OTA_FLAG_VALID;
    fw[0x09] = 0x4EU;
    fw[0x0A] = 0x4CU;
    fw[0x0B] = 0x54U;
    fw[0x12] = static_cast<uint8_t>(TLSR_OTA_MFR_TELINK & 0xFFu);
    fw[0x13] = static_cast<uint8_t>((TLSR_OTA_MFR_TELINK >> 8) & 0xFFu);
    fw[0x14] = static_cast<uint8_t>(image_type & 0xFFu);
    fw[0x15] = static_cast<uint8_t>((image_type >> 8) & 0xFFu);
    fw[0x18] = static_cast<uint8_t>(size & 0xFFu);
    fw[0x19] = static_cast<uint8_t>((size >> 8) & 0xFFu);
    fw[0x1A] = static_cast<uint8_t>((size >> 16) & 0xFFu);
    fw[0x1B] = static_cast<uint8_t>((size >> 24) & 0xFFu);
    const uint32_t crc = tlsr_ota_crc32_update(0xFFFFFFFFUL, fw.data(), size - 4u);
    fw[size - 4u] = static_cast<uint8_t>(crc & 0xFFu);
    fw[size - 3u] = static_cast<uint8_t>((crc >> 8) & 0xFFu);
    fw[size - 2u] = static_cast<uint8_t>((crc >> 16) & 0xFFu);
    fw[size - 1u] = static_cast<uint8_t>((crc >> 24) & 0xFFu);
    return fw;
}

static std::string sha256_hex_of(const std::vector<uint8_t> &buf) {
    oepl_ap::Sha256Ctx ctx;
    ctx.init();
    ctx.update(buf.data(), buf.size());
    return ctx.final_hex();
}

static uint32_t read_tail_crc(const std::vector<uint8_t> &buf) {
    const size_t n = buf.size();
    return static_cast<uint32_t>(buf[n - 4u]) |
           (static_cast<uint32_t>(buf[n - 3u]) << 8) |
           (static_cast<uint32_t>(buf[n - 2u]) << 16) |
           (static_cast<uint32_t>(buf[n - 1u]) << 24);
}

static void test_fw_updater_helpers_and_security() {
    // FIPS 180-4 SHA-256 test vector
    {
        oepl_ap::Sha256Ctx ctx;
        ctx.init();
        const char *msg = "abc";
        ctx.update(reinterpret_cast<const uint8_t *>(msg), 3);
        assert(ctx.final_hex() == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    // URL allowlist & redirect resolution
    const std::string murl = "https://github.com/zb87/oepl-tlsr/releases/latest/download/manifest.json";
    assert(oepl_ap::is_firmware_url_allowed(murl, murl));
    assert(oepl_ap::is_firmware_url_allowed("https://objects.githubusercontent.com/abc", murl));
    assert(oepl_ap::is_firmware_url_allowed("https://release-assets.githubusercontent.com/abc?sig=1", murl));
    assert(oepl_ap::is_firmware_url_allowed("https://github-releases.githubusercontent.com/abc", murl));
    assert(!oepl_ap::is_firmware_url_allowed("https://evil.example.com/fw.bin", murl));
    assert(!oepl_ap::is_firmware_url_allowed("https://github.com@evil.example.com/fw.bin", murl));
    assert(!oepl_ap::is_firmware_url_allowed("http://github.com/zb87/oepl-tlsr/fw.bin", murl, true, "https"));
    assert(oepl_ap::is_firmware_url_allowed("https://my-mirror.local:8443/fw.bin",
                                            "https://my-mirror.local:8443/manifest.json"));
    assert(!oepl_ap::is_firmware_url_allowed("https://my-mirror.local:8444/fw.bin",
                                             "https://my-mirror.local:8443/manifest.json"));

    std::string resolved;
    assert(oepl_ap::resolve_redirect_url("https://github.com/a/b", "/c/d?x=1", &resolved));
    assert(resolved == "https://github.com/c/d?x=1");
    assert(!oepl_ap::resolve_redirect_url("https://github.com/a/b", "//evil.com/x", &resolved));
    std::string huge_loc = "https://github.com/" + std::string(2100, 'a');
    assert(!oepl_ap::resolve_redirect_url("https://github.com/a/b", huge_loc, &resolved));

    // Streaming Telink CRC-32 validator with tiny 1 B and 3 B chunks
    const auto fw = make_fake_telink_fw(0x0243U, 0x01211001UL, 1028);
    const uint32_t crc = read_tail_crc(fw);
    const std::string sha = sha256_hex_of(fw);
    for (size_t step : {size_t(1), size_t(3), size_t(7), size_t(256)}) {
        oepl_ap::TelinkStreamValidator val;
        val.reset(static_cast<uint32_t>(fw.size()), 0x0243U, 0x01211001UL, crc, sha);
        for (size_t off = 0; off < fw.size(); off += step) {
            const size_t n = std::min(step, fw.size() - off);
            assert(val.feed(fw.data() + off, n));
        }
        struct tlsr_ota_image_meta meta{};
        std::string err;
        assert(val.finalize(&meta, &err));
        assert(meta.image_type == 0x0243U);
        assert(meta.crc32 == crc);
    }

    // Unsigned 32-bit CRC >= 0x80000000 must NOT be clamped by cJSON valueint
    const std::string high_crc_json =
        "{"
        "\"schema_version\":1,\"repo\":\"zb87/oepl-tlsr\",\"channel\":\"stable\","
        "\"release_tag\":\"fw-tag1.33-ap0.41.1\",\"commit\":\"abcdef0\",\"built_at\":\"2026-12-30T10:00:00Z\","
        "\"ap_radio\":{\"target\":\"ap-radio\",\"version\":\"0.41.1\",\"fw_version\":41,\"file_version\":2686977,"
        "\"hw_type\":248,\"image_type\":760,\"filename\":\"oepl_tlsr_ap.bin\","
        "\"url\":\"https://github.com/zb87/oepl-tlsr/releases/download/fw-tag1.33-ap0.41.1/oepl_tlsr_ap.bin\","
        "\"size\":1028,\"crc32\":3735928559,\"sha256\":\"" + sha + "\"},"
        "\"tags\":[{\"target\":\"endor0420\",\"hardware\":\"BLOZI Endor 4.2\",\"version\":\"1.33\","
        "\"sw_version\":289,\"file_version\":18944001,\"hw_type\":99,\"image_type\":579,"
        "\"filename\":\"tlsr-oepl-endor0420.bin\","
        "\"url\":\"https://github.com/zb87/oepl-tlsr/releases/download/fw-tag1.33-ap0.41.1/tlsr-oepl-endor0420.bin\","
        "\"size\":1028,\"crc32\":3735928559,\"sha256\":\"" + sha + "\"}]"
        "}";
    oepl_ap::FirmwareManifest mf;
    std::string perr;
    assert(oepl_ap::parse_manifest_json(high_crc_json, murl, &mf, &perr));
    assert(mf.ap_radio.crc32 == 0xDEADBEEFu);
    assert(mf.tags[0].crc32 == 0xDEADBEEFu);
    assert(oepl_ap::format_ap_file_version(0x00290001u) == "0.41.1");

    printf("PASS: test_fw_updater_helpers_and_security\n");
}

static void test_tag_db_image_type_and_fw_updater() {
    for (bool sim_psram : {false, true}) {
        oepl_ap::set_host_psram_sim_for_test(sim_psram, 8u * 1024u * 1024u);
        const std::string dir = sim_psram ? "/tmp/oepl_fwupd_psram" : "/tmp/oepl_fwupd_spiffs";
        const int mk_rc = std::system(("rm -rf " + dir + " && mkdir -p " + dir).c_str());
        assert(mk_rc == 0);

        oepl_ap::TagDB db(dir);
        oepl_ap::V2HostHal hal{};
        hal.millis = []() -> uint32_t { return 1000; };
        hal.epoch_sec = []() -> uint32_t { return 1767085000; };
        oepl_ap::V2Transport transport(db, hal);

        // 1. TagDB reserved[2..3] parsing + persistence + no spurious dirty flag
        const uint8_t mac_e1[8] = {0x10, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01};
        const uint8_t mac_e2[8] = {0x10, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x02};
        const uint8_t mac_leg_uniq[8] = {0x10, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03};
        const uint8_t mac_leg_amb[8] = {0x10, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04};
        const uint8_t mac_ver0[8] = {0x10, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x05};

        struct oepl_avail_data_req adr{};
        adr.hwType = 0x63;
        adr.tagSoftwareVersion = 0x0120; // v1.32
        adr.reserved[2] = 0x43;
        adr.reserved[3] = 0x02; // endor0420 = 0x0243
        db.upsert_from_checkin(mac_e1, adr, -55, 200, 1767085000, false, nullptr);
        db.upsert_from_checkin(mac_e2, adr, -56, 200, 1767085000, false, nullptr);
        assert(db.save_db());
        assert(!db.has_pending_persistence());
        // Repeat identical check-in must NOT re-dirty db
        db.upsert_from_checkin(mac_e1, adr, -54, 200, 1767085040, false, nullptr);
        assert(!db.has_pending_persistence());

        // Reject invalid image_type values (0x0200, 0x02F8, 0x9999)
        oepl_ap::TagRecord rcheck;
        adr.reserved[2] = 0xF8; adr.reserved[3] = 0x02;
        db.upsert_from_checkin(mac_e1, adr, -54, 200, 1767085080, false, &rcheck);
        assert(rcheck.image_type == 0x0243U);
        adr.reserved[2] = 0x00; adr.reserved[3] = 0x02;
        db.upsert_from_checkin(mac_e1, adr, -54, 200, 1767085090, false, &rcheck);
        assert(rcheck.image_type == 0x0243U);

        // Verify persistence round-trip
        oepl_ap::TagDB db2(dir);
        assert(db2.load());
        assert(db2.get_tag(mac_e1, &rcheck));
        assert(rcheck.image_type == 0x0243U);

        // Add legacy unique (m3na, hwType=0x45), legacy ambiguous (hwType=0x63), and sw_version==0 tags
        struct oepl_avail_data_req adr_m3{};
        adr_m3.hwType = 0x45;
        adr_m3.tagSoftwareVersion = 0x0120;
        db.upsert_from_checkin(mac_leg_uniq, adr_m3, -55, 200, 1767085000, false, nullptr);

        struct oepl_avail_data_req adr_amb{};
        adr_amb.hwType = 0x63;
        adr_amb.tagSoftwareVersion = 0x0120;
        db.upsert_from_checkin(mac_leg_amb, adr_amb, -55, 200, 1767085000, false, nullptr);

        struct oepl_avail_data_req adr_v0{};
        adr_v0.hwType = 0x45;
        adr_v0.tagSoftwareVersion = 0;
        db.upsert_from_checkin(mac_ver0, adr_v0, -55, 200, 1767085000, false, nullptr);

        // Build valid fake binaries for ap-radio, endor0420, xl3na, m3na
        const auto fw_ap = make_fake_telink_fw(0x02F8U, 0x002A0000UL, 1028);
        const auto fw_e42 = make_fake_telink_fw(0x0243U, 0x01211001UL, 1028);
        const auto fw_xl3 = make_fake_telink_fw(0x0242U, 0x01211001UL, 1028);
        const auto fw_m3 = make_fake_telink_fw(0x0231U, 0x01211001UL, 1028);

        const std::string manifest_json =
            "{"
            "\"schema_version\":1,\"repo\":\"zb87/oepl-tlsr\",\"channel\":\"stable\","
            "\"release_tag\":\"fw-tag1.33-ap0.42.0\",\"commit\":\"1234567\",\"built_at\":\"2026-12-30T10:00:00Z\","
            "\"ap_radio\":{\"target\":\"ap-radio\",\"version\":\"0.42.0\",\"fw_version\":42,\"file_version\":2752512,"
            "\"hw_type\":248,\"image_type\":760,\"filename\":\"oepl_tlsr_ap.bin\","
            "\"url\":\"https://github.com/zb87/oepl-tlsr/releases/download/fw-tag1.33-ap0.42.0/oepl_tlsr_ap.bin\","
            "\"size\":" + std::to_string(fw_ap.size()) + ",\"crc32\":" + std::to_string(read_tail_crc(fw_ap)) +
            ",\"sha256\":\"" + sha256_hex_of(fw_ap) + "\"},"
            "\"tags\":["
            "{\"target\":\"endor0420\",\"hardware\":\"BLOZI Endor 4.2\",\"version\":\"1.33\",\"sw_version\":289,"
            "\"file_version\":18944001,\"hw_type\":99,\"image_type\":579,\"filename\":\"tlsr-oepl-endor0420.bin\","
            "\"url\":\"https://github.com/zb87/oepl-tlsr/releases/download/fw-tag1.33-ap0.42.0/tlsr-oepl-endor0420.bin\","
            "\"size\":" + std::to_string(fw_e42.size()) + ",\"crc32\":" + std::to_string(read_tail_crc(fw_e42)) +
            ",\"sha256\":\"" + sha256_hex_of(fw_e42) + "\"},"
            "{\"target\":\"xl3na\",\"hardware\":\"Hanshow XL3N@\",\"version\":\"1.33\",\"sw_version\":289,"
            "\"file_version\":18944001,\"hw_type\":99,\"image_type\":578,\"filename\":\"tlsr-oepl-xl3na.bin\","
            "\"url\":\"https://github.com/zb87/oepl-tlsr/releases/download/fw-tag1.33-ap0.42.0/tlsr-oepl-xl3na.bin\","
            "\"size\":" + std::to_string(fw_xl3.size()) + ",\"crc32\":" + std::to_string(read_tail_crc(fw_xl3)) +
            ",\"sha256\":\"" + sha256_hex_of(fw_xl3) + "\"},"
            "{\"target\":\"m3na\",\"hardware\":\"Hanshow M3N@\",\"version\":\"1.33\",\"sw_version\":289,"
            "\"file_version\":18944001,\"hw_type\":69,\"image_type\":561,\"filename\":\"tlsr-oepl-m3na.bin\","
            "\"url\":\"https://github.com/zb87/oepl-tlsr/releases/download/fw-tag1.33-ap0.42.0/tlsr-oepl-m3na.bin\","
            "\"size\":" + std::to_string(fw_m3.size()) + ",\"crc32\":" + std::to_string(read_tail_crc(fw_m3)) +
            ",\"sha256\":\"" + sha256_hex_of(fw_m3) + "\"}"
            "]}";

        int dl_e42_count = 0;
        int dl_m3_count = 0;
        bool tamper_next = false;

        oepl_ap::FirmwareUpdater upd(db, transport);
        upd.set_http_fetch_fn([&](const std::string &url, size_t,
                                  const oepl_ap::HttpChunkFn &on_chunk,
                                  const oepl_ap::HttpProgressFn &on_prog,
                                  std::string *err_out) -> bool {
            const std::vector<uint8_t> *src = nullptr;
            if (url.find("manifest.json") != std::string::npos) {
                return on_chunk(reinterpret_cast<const uint8_t *>(manifest_json.data()), manifest_json.size());
            } else if (url.find("endor0420") != std::string::npos) {
                dl_e42_count++;
                src = &fw_e42;
            } else if (url.find("m3na") != std::string::npos) {
                dl_m3_count++;
                src = &fw_m3;
            } else if (url.find("xl3na") != std::string::npos) {
                src = &fw_xl3;
            } else if (url.find("oepl_tlsr_ap") != std::string::npos) {
                src = &fw_ap;
            }
            if (!src) { *err_out = "404"; return false; }
            std::vector<uint8_t> copy = *src;
            if (tamper_next) {
                tamper_next = false;
                copy[40] ^= 0xFFu;
            }
            if (!on_chunk(copy.data(), copy.size())) return false;
            if (on_prog) on_prog(copy.size(), copy.size());
            return true;
        });

        assert(upd.start_check().ok);
        assert(upd.status().manifest_loaded);

        // Wrong IMAGE_TYPE rejected for exact tag
        auto bad_t = upd.start_apply_tag(mac_e1, "xl3na", 15);
        assert(!bad_t.ok && bad_t.http_status == 400);

        // SHA-256 tamper rejected
        tamper_next = true;
        upd.start_apply_tag(mac_e1, "endor0420", 15);
        assert(upd.status().state == oepl_ap::UpdaterState::ERROR);
        assert(upd.status().error_msg.find("SHA-256") != std::string::npos ||
               upd.status().error_msg.find("CRC-32") != std::string::npos);

        // Batch all_outdated=1: queues mac_e1, mac_e2 (1 download shared!), mac_leg_uniq (1 download)
        // Skips mac_leg_amb (ambiguous 0x63) and ignores mac_ver0 (sw_version==0)
        dl_e42_count = 0;
        dl_m3_count = 0;
        auto batch = upd.start_apply_all_outdated(15);
        assert(batch.ok && batch.batch_total == 3 && batch.batch_skipped == 1);
        assert(upd.status().state == oepl_ap::UpdaterState::DONE);
        assert(upd.status().batch_queued == 3);
        assert(dl_e42_count == 1 && dl_m3_count == 1);

        // Repeating batch skips all 3 already-queued FW tags + 1 ambiguous tag
        auto batch2 = upd.start_apply_all_outdated(15);
        assert(batch2.ok && batch2.batch_total == 0 && batch2.batch_skipped == 4);

        // Shared SPIFFS file refcounting check
        if (!sim_psram) {
            oepl_ap::TagRecord r1, r2;
            assert(db.get_tag(mac_e1, &r1) && db.get_tag(mac_e2, &r2));
            assert(!r1.pending_file.empty() && r1.pending_file == r2.pending_file);
            const std::string shared_path = r1.pending_file;
            assert(db.clear_pending(mac_e1));
            db.flush_deferred_persistence(false);
            FILE *still_there = std::fopen(shared_path.c_str(), "rb");
            assert(still_there != nullptr);
            std::fclose(still_there);
            assert(db.clear_pending(mac_e2));
            db.flush_deferred_persistence(false);
            FILE *gone = std::fopen(shared_path.c_str(), "rb");
            assert(gone == nullptr);
        }

        // AP offline check
        auto ap_off = upd.start_apply_ap(false);
        assert(!ap_off.ok && ap_off.http_status == 503);

        const int rm_rc = std::system(("rm -rf " + dir).c_str());
        assert(rm_rc == 0);
    }
    // Online AP Radio tests: version gating, force=1 reinstall keeping force_type=false, and WAIT_REBOOT interlock
    {
        oepl_ap::set_host_psram_sim_for_test(false);
        const std::string dir = "/tmp/oepl_fwupd_ap_online";
        const int mk_rc = std::system(("rm -rf " + dir + " && mkdir -p " + dir).c_str());
        assert(mk_rc == 0);

        const auto fw_ap = make_fake_telink_fw(0x02F8U, FILE_VERSION, 1028);
        const std::string mjson =
            "{\"schema_version\":1,\"repo\":\"zb87/oepl-tlsr\",\"channel\":\"stable\","
            "\"release_tag\":\"fw-tag1.33-ap0.41.1\",\"commit\":\"abcdef0\",\"built_at\":\"2026-12-30T10:00:00Z\","
            "\"ap_radio\":{\"target\":\"ap-radio\",\"version\":\"0.41.1\",\"fw_version\":41,"
            "\"file_version\":" + std::to_string(FILE_VERSION) + ","
            "\"hw_type\":248,\"image_type\":760,\"filename\":\"oepl_tlsr_ap.bin\","
            "\"url\":\"https://github.com/zb87/oepl-tlsr/releases/download/fw-tag1.33-ap0.41.1/oepl_tlsr_ap.bin\","
            "\"size\":" + std::to_string(fw_ap.size()) + ",\"crc32\":" + std::to_string(read_tail_crc(fw_ap)) +
            ",\"sha256\":\"" + sha256_hex_of(fw_ap) + "\"},"
            "\"tags\":[{\"target\":\"m3na\",\"hardware\":\"Hanshow M3N@\",\"version\":\"1.33\",\"sw_version\":289,"
            "\"file_version\":18944001,\"hw_type\":69,\"image_type\":561,\"filename\":\"tlsr-oepl-m3na.bin\","
            "\"url\":\"https://github.com/zb87/oepl-tlsr/releases/download/fw-tag1.33-ap0.41.1/tlsr-oepl-m3na.bin\","
            "\"size\":1028,\"crc32\":" + std::to_string(read_tail_crc(fw_ap)) +
            ",\"sha256\":\"" + sha256_hex_of(fw_ap) + "\"}]}";

        g_esp_to_tlsr.clear();
        g_tlsr_to_esp.clear();
        g_rf_air_tx.clear();
        std::memset(g_tlsr_flash, 0xFF, sizeof(g_tlsr_flash));
        g_sim_ms = 1000;
        g_tlsr_baud = V2_HANDSHAKE_BAUD;
        g_esp_baud = V2_HANDSHAKE_BAUD;
        g_tlsr_reboot_requested = false;
        std::memcpy(g_tlsr_flash + TLSR_OTA_BANK0_ADDR, fw_ap.data(), fw_ap.size());

        const uint8_t self_mac[8] = {0x01, 0x02, 0x03, 0xFE, 0xFF, 0x04, 0x05, 0x07};
        oepl_mac_init(self_mac, 27, 10);

        oepl_ap::TagDB db(dir);
        {
            auto c = db.get_config();
            c.channel = 27;
            db.set_config(c);
        }
        oepl_ap::V2HostHal hal;
        hal.uart_write = [](const uint8_t *d, size_t n) {
            for (size_t i = 0; i < n; i++) g_esp_to_tlsr.push_back({d[i], g_esp_baud});
        };
        hal.uart_read = [](uint8_t *out, size_t max_len) -> size_t {
            size_t n = 0;
            while (n < max_len && !g_tlsr_to_esp.empty() && g_tlsr_to_esp.front().second == g_esp_baud) {
                out[n++] = g_tlsr_to_esp.front().first;
                g_tlsr_to_esp.pop_front();
            }
            return n;
        };
        hal.uart_set_baud = [](uint32_t b) { g_esp_baud = b; };
        hal.uart_flush_rx = []() { g_tlsr_to_esp.clear(); };
        hal.set_radio_power = [](bool) {};
        hal.millis = []() -> uint32_t { return g_sim_ms; };
        hal.epoch_sec = []() -> uint32_t { return 1767085000u + (g_sim_ms / 1000u); };

        oepl_ap::V2Transport esp(db, hal);
        esp.start();
        pump_loopback(esp, 60, 2);
        assert(esp.is_online());
        assert(esp.info().ota_supported && esp.info().file_version == FILE_VERSION);

        oepl_ap::FirmwareUpdater upd(db, esp);
        upd.set_http_fetch_fn([&](const std::string &url, size_t,
                                  const oepl_ap::HttpChunkFn &on_chunk,
                                  const oepl_ap::HttpProgressFn &on_prog,
                                  std::string *err_out) -> bool {
            if (url.find("manifest.json") != std::string::npos) {
                return on_chunk(reinterpret_cast<const uint8_t *>(mjson.data()), mjson.size());
            }
            if (url.find("oepl_tlsr_ap") != std::string::npos) {
                if (!on_chunk(fw_ap.data(), fw_ap.size())) return false;
                if (on_prog) on_prog(fw_ap.size(), fw_ap.size());
                return true;
            }
            *err_out = "404";
            return false;
        });

        assert(upd.start_check().ok);
        // Up to date with allow_same_or_downgrade=false -> 400
        auto rej = upd.start_apply_ap(false);
        assert(!rej.ok && rej.http_status == 400);

        // force=1 reinstall -> starts OTA with force_type=false and sets ap_ota_started=true
        auto ok_re = upd.start_apply_ap(true);
        assert(ok_re.ok && upd.status().ap_ota_started);
        // While OTA is active (including WAIT_REBOOT), second apply_ap returns 409
        auto busy_re = upd.start_apply_ap(true);
        assert(!busy_re.ok && busy_re.http_status == 409);

        for (int step = 0; step < 600 && !g_tlsr_reboot_requested; step++) {
            pump_loopback(esp, 1, 2);
        }
        assert(g_tlsr_reboot_requested);
        // Verify WAIT_REBOOT interlock specifically returns 409
        assert(esp.ota_status().state == oepl_ap::TlsrOtaState::WAIT_REBOOT);
        auto wr_re = upd.start_apply_ap(true);
        assert(!wr_re.ok && wr_re.http_status == 409);

        g_tlsr_reboot_requested = false;
        g_tlsr_baud = V2_HANDSHAKE_BAUD;
        oepl_mac_init(self_mac, 27, 10);
        for (int step = 0; step < 100 && esp.ota_status().state != oepl_ap::TlsrOtaState::DONE; step++) {
            pump_loopback(esp, 1, 2);
        }
        assert(esp.ota_status().state == oepl_ap::TlsrOtaState::DONE);

        const int rm_rc = std::system(("rm -rf " + dir).c_str());
        assert(rm_rc == 0);
    }
    oepl_ap::set_host_psram_sim_for_test(false);
    printf("PASS: test_tag_db_image_type_and_fw_updater\n");
}

int main() {
    test_tag_db_and_json();
    test_deferred_persistence_and_orphan_cleanup();
    test_streaming_image_pipeline();
    test_esp_tlsr_v2_loopback();
    test_tlsr_ota_loopback();
    test_psram_pipeline_and_ota();
    test_large_xfer_prefetch_and_window();
    test_rf_delivery_stats();
    test_deferred_checkin_preserves_cache();
    test_permit_join_and_allow_list();
    test_auto_channel_selection();
    test_debug_protocol_and_tag_return();
    test_selective_g5_capability_and_label();
    test_fw_updater_helpers_and_security();
    test_tag_db_image_type_and_fw_updater();
    printf("ALL ESP32 AP COMPONENT UNIT TESTS PASSED!\n");
    return 0;
}
