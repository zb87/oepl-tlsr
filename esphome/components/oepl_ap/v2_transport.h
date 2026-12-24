#pragma once

/**
 * @file v2_transport.h
 * @brief ESP32 Master implementation of OEPL Radio Protocol v2.
 */

#include <atomic>
#include <cstdint>
#include <cstdio>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <utility>
#include <vector>

#include "oepl_proto.h"
#include "oepl_radio_v2.h"
#include "psram_buf.h"
#include "tag_db.h"
#include "tlsr_ota.h"

namespace oepl_ap {

enum class RadioLinkState : uint8_t {
    INIT = 0,
    POWER_CYCLE_HIGH,
    POWER_CYCLE_SETTLE,
    ASCII_RDY,
    ASCII_NFO,
    ASCII_FRM1,
    V2_HELLO_WAIT,
    ONLINE,
};

struct RadioInfoSnapshot {
    RadioLinkState state{RadioLinkState::INIT};
    uint8_t hw_type{0};
    uint16_t fw_version{0};
    uint8_t mac[8]{};
    uint16_t cache_kb{0};
    uint16_t cache_used_kb{0};
    uint16_t pending_slots{0};
    uint32_t rx_frames{0};
    uint32_t tx_frames{0};
    uint16_t serial_crc_errors{0};
    uint8_t active_channel{0};
    bool channel_scanning{false};
    int8_t active_power_dbm{0};
    bool ota_supported{false};
    uint8_t active_bank{0};
    uint32_t file_version{0};
    uint16_t ota_max_chunk{224};
    uint32_t ota_max_size{TLSR_OTA_MAX_IMAGE_SIZE};
};

enum class TlsrOtaState : uint8_t {
    IDLE = 0,
    STAGED,
    BEGIN_SENT,
    STREAMING,
    COMMIT_SENT,
    WAIT_REBOOT,
    DONE,
    ERROR,
};

struct TlsrOtaStatus {
    TlsrOtaState state{TlsrOtaState::IDLE};
    uint8_t active_bank{0};
    uint8_t target_bank{0};
    uint32_t old_file_version{0};
    uint32_t new_file_version{0};
    uint32_t bytes_sent{0};
    uint32_t total_bytes{0};
    std::string error_msg;
};

// Hardware abstraction callbacks (wired to ESP-IDF UART/GPIO in oepl_ap_component.cpp, or mocked in host tests)
struct V2HostHal {
    std::function<void(const uint8_t *data, size_t len)> uart_write;
    std::function<size_t(uint8_t *out, size_t max_len)> uart_read;
    std::function<void(uint32_t baud)> uart_set_baud;
    std::function<void()> uart_flush_rx;
    std::function<void(bool power_on)> set_radio_power;
    std::function<uint32_t()> millis;
    std::function<uint32_t()> epoch_sec;
    std::function<void()> yield_ms;
    std::function<void(const uint8_t mac[8])> on_tag_updated;
    std::function<void(const std::string &ws_json)> on_tag_return_json;
    std::function<void(const std::string &msg)> on_log_msg;
    std::function<void(bool active, uint32_t remaining_s)> on_permit_join_changed;
    std::function<void(uint8_t active_channel, bool scanning)> on_channel_changed;
};

class V2Transport {
  public:
    static constexpr uint32_t kDefaultPermitJoinSec = 300u;
    static constexpr uint32_t kMaxPermitJoinSec = 14400u;

    V2Transport(TagDB &db, V2HostHal hal);

    void start();
    void trigger_power_cycle();
    void apply_config_to_radio(bool force_rescan = false);
    void trigger_channel_rescan();
    void sync_allow_list();
    void set_permit_join(bool enable, uint32_t duration_sec = kDefaultPermitJoinSec);
    bool is_permit_join_active() const;
    uint32_t permit_join_remaining_sec() const;
    void allow_add(const uint8_t mac[8]);
    void allow_remove(const uint8_t mac[8]);
    void send_pending(const TagRecord &rec);
    void send_cancel_pending(const uint8_t mac[8]);
    void sync_tag_sleep_policy(const TagRecord &rec);
    void sync_all_sleep_policies();
    void poll();

    bool is_online() const { return state_.load() == RadioLinkState::ONLINE; }
    RadioInfoSnapshot info() const;
    uint32_t last_transfer_activity_ms() const { return last_transfer_activity_ms_.load(); }
    bool is_ota_transfer_active() const;

    bool start_tlsr_ota(const std::string &filepath, uint32_t total_size, uint32_t expected_crc32,
                        uint16_t image_type, uint32_t new_file_version, bool force,
                        std::string *err_out = nullptr);
    bool start_tlsr_ota_buffer(std::shared_ptr<const PsramBuffer> ram_buf, uint32_t expected_crc32,
                               uint16_t image_type, uint32_t new_file_version, bool force,
                               std::string *err_out = nullptr);
    TlsrOtaStatus ota_status() const;

  private:
    static constexpr size_t kChunkWindow = 3;
    static constexpr uint8_t kPreloadLargeBlocks = 2;
    static constexpr uint8_t kPrefetchAheadBlocks = 2;

    struct PendingCmd {
        uint8_t type{0};
        std::vector<uint8_t> payload;
        uint8_t mac_for_clear[8]{};
        bool clear_sync_on_ack{false};
        bool sent{false};
        uint8_t seq{0};
        uint8_t retries{0};
        uint32_t sent_ms{0};
    };

    bool start_tlsr_ota_impl(const std::string &filepath, std::shared_ptr<const PsramBuffer> ram_buf,
                             uint32_t total_size, uint32_t expected_crc32, uint16_t image_type,
                             uint32_t new_file_version, bool force, std::string *err_out);
    void enter_state(RadioLinkState st);
    void enqueue_cmd(uint8_t type, const void *pld, size_t len,
                     const uint8_t *clear_sync_mac = nullptr);
    void send_cmd_entry(PendingCmd &cmd, bool retransmit);
    void handle_ascii_bytes(const uint8_t *buf, size_t n);
    void handle_v2_bytes(const uint8_t *buf, size_t n);
    void handle_v2_frame(const uint8_t *raw, size_t raw_len);
    void handle_radio_event(const struct v2Header *h, const uint8_t *pld, size_t len);
    bool is_block_likely_cached(uint64_t ver, uint8_t block_id) const;
    void shadow_cache_touch(uint64_t ver, uint8_t block_id);
    void shadow_cache_drop_block(uint64_t ver, uint8_t block_id);
    void shadow_cache_drop_ver(uint64_t ver);
    void send_block_chunks(const uint8_t mac[8], uint64_t ver, uint8_t block_id, bool urgent = false);
    void prefetch_blocks(const uint8_t mac[8], uint64_t ver, uint8_t start_block, uint8_t count);
    void sync_all_pending();
    void sync_post_xfer(const uint8_t mac[8]);
    uint32_t permit_join_remaining_ms_locked(uint32_t now_ms) const;
    void fail_ota(const std::string &msg, bool send_abort);
    void send_next_ota_chunk();

    TagDB &db_;
    V2HostHal hal_;

    mutable std::recursive_mutex cmd_mu_;
    std::atomic<RadioLinkState> state_{RadioLinkState::INIT};
    uint32_t state_ts_ms_{0};
    uint8_t handshake_failures_{0};

    std::string ascii_acc_;
    uint8_t rx_cobs_[V2_MAX_FRAME_COBS]{};
    size_t rx_cobs_len_{0};
    bool rx_discard_{false};

    std::deque<PendingCmd> cmd_queue_;
    uint8_t tx_seq_{0};
    std::deque<std::pair<uint64_t, uint8_t>> radio_cache_shadow_;

    int last_ev_seq_{-1};
    uint32_t last_hb_ms_{0};
    uint8_t missed_hb_{0};
    std::atomic<uint32_t> last_transfer_activity_ms_{0};

    bool permit_join_active_{false};
    uint32_t permit_join_start_ms_{0};
    uint32_t permit_join_duration_ms_{0};
    bool last_sent_auto_mode_{false};

    RadioInfoSnapshot info_;

    mutable std::mutex ota_mu_;
    TlsrOtaStatus ota_status_;
    std::string ota_file_path_;
    std::shared_ptr<const PsramBuffer> ota_ram_buf_;
    uint32_t ota_expected_crc_{0};
    uint16_t ota_image_type_{0};
    bool ota_force_{false};
    uint16_t ota_chunk_size_{224};
    uint32_t ota_bytes_sent_{0};
    uint32_t ota_wait_reboot_ms_{0};
    FILE *ota_fp_{nullptr};
};

}  // namespace oepl_ap
