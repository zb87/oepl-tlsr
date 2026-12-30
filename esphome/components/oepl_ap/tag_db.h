#pragma once

/**
 * @file tag_db.h
 * @brief Thread-safe OEPL tag database, pending transfer registry, and AP configuration.
 */

#include <atomic>
#include <cstdint>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include "oepl_proto.h"
#include "psram_buf.h"

namespace oepl_ap {

static constexpr int8_t TAG_TX_POWER_AP_DEFAULT = 127;
static constexpr int8_t TAG_TX_POWER_UNKNOWN = 127;

inline bool is_valid_oepl_channel(uint8_t ch) {
    return ch == 11 || ch == 15 || ch == 20 || ch == 25 || ch == 26 || ch == 27;
}

struct ApConfig {
    char alias[32]{"OEPL-AP"};
    uint8_t channel{0};            // 0 = Auto scan, or fixed 11/15/20/25/26/27
    uint8_t last_auto_channel{0};  // Last locked Auto channel hint (0 = none)
    int8_t tx_power_dbm{10};
    int8_t default_tag_tx_power_dbm{3};
    uint8_t lock{1};         // Always boots locked (1); Permit Join opens temporarily in RAM
    uint16_t max_sleep{0};   // extra idle sleep minutes
    uint8_t stop_sleep{0};
    uint8_t preview{1};
    uint8_t nightly_reboot{0};
    uint8_t led{0};
    uint8_t language{0};
};

struct TagRecord {
    uint8_t mac[8]{};
    uint8_t md5[16]{};
    uint32_t last_seen{0};          // Unix epoch seconds (or uptime sec if no SNTP)
    uint32_t next_update{0};
    uint32_t next_checkin{0};
    uint16_t pending_count{0};
    std::string alias;
    uint8_t content_mode{0};
    uint8_t lqi{0};
    int8_t rssi{0};
    uint8_t tag_lqi{0};
    int8_t tag_rssi{0};
    int8_t temperature{0};
    uint16_t battery_mv{0};
    uint8_t hw_type{0};
    uint8_t wakeup_reason{0};
    uint8_t capabilities{0};
    uint8_t rotate{0};
    uint8_t lut{1};
    uint8_t invert{0};
    uint32_t pull_interval_sec{0};  // 0 = AP default; >=5 = custom per-tag interval in seconds
    int8_t tx_power_dbm{TAG_TX_POWER_AP_DEFAULT};       // 127 = AP default; else [-8..10] dBm
    int8_t reported_tx_power_dbm{TAG_TX_POWER_UNKNOWN}; // 127 = unreported/legacy
    bool pending_tx_power_sync{false};
    uint32_t update_count{0};
    uint32_t update_last{0};
    uint8_t current_channel{0};
    uint16_t tag_sw_version{0};
    uint16_t image_type{0};             // Optional Telink IMAGE_TYPE reported in adr.reserved[2..3] (0 = unreported)
    uint8_t image_datatype{0};
    std::string mode_config_json{"{}"};

    // RAM-only RF delivery quality stats (resets on AP reboot, never persisted to flash)
    int8_t tag_tx_success_pct{-1};      // -1 = unreported/legacy, 0..100 from adr.reserved[1]
    uint32_t dl_parts_delivered{0};     // cumulative unique block parts delivered (AP -> Tag)
    uint32_t dl_parts_requested{0};     // cumulative block parts requested across all bursts (AP -> Tag)
    uint32_t dl_xfer_ok{0};             // completed transfers since AP boot
    uint32_t dl_xfer_fail{0};           // timed-out transfers since AP boot
    uint64_t dl_active_ver{0};
    int16_t dl_active_block{-1};
    uint8_t dl_active_last_parts{0};

    // Pending payload descriptor
    bool has_pending{false};
    uint64_t pending_ver{0};
    uint32_t pending_size{0};
    uint8_t pending_datatype{0};
    uint8_t pending_lut{0};
    uint16_t pending_ttl_min{10};
    uint16_t pending_next_checkin_override{0};
    std::string pending_file;
    std::shared_ptr<const PsramBuffer> pending_ram_data;  // for PSRAM-backed image/OTA payloads
    std::vector<uint8_t> pending_inline_data;             // for small commands/debug (DATATYPE_COMMAND_DATA / DATATYPE_DEBUG_DATA)
    bool needs_radio_sync{false};
};

struct TagReturnMsg {
    uint32_t id{0};
    uint32_t timestamp{0};
    uint32_t timestamp_ms{0};
    std::string mac;
    std::string alias;
    int8_t rssi{0};
    uint8_t lqi{0};
    uint64_t data_ver{0};
    uint8_t data_type{0};
    uint8_t part_id{0};
    bool is_final{false};
    std::vector<uint8_t> payload;
};

struct TagEvent {
    uint32_t id{0};
    uint32_t timestamp{0};
    std::string mac;
    std::string alias;
    std::string kind;        // image_queued, command_queued, image_success, command_success, image_failed, command_failed, xfer_cancelled
    std::string identifier;  // 16-hex dataVer / command ver
    uint32_t size_bytes{0};
    uint8_t datatype{0};
    std::string detail;
};

void mac_to_hex(const uint8_t mac[8], char out[17]);
std::string mac_to_str(const uint8_t mac[8]);
bool hex_to_mac(const std::string &hex, uint8_t mac[8]);

class TagDB {
  public:
    explicit TagDB(const std::string &storage_dir = "/spiffs");

    void set_storage_dir(const std::string &dir) { storage_dir_ = dir; }
    const std::string &storage_dir() const { return storage_dir_; }
    void set_epoch_fn(std::function<uint32_t()> fn) { epoch_fn_ = std::move(fn); }
    void set_event_callback(std::function<void(const std::string &ws_json)> cb) { on_event_json_ = std::move(cb); }

    bool load();
    bool save_db();
    bool save_config();
    bool save_events();
    bool flush_deferred_persistence(bool include_db = true);
    bool has_urgent_persistence() const;
    bool has_pending_persistence() const;
    void cleanup_orphan_files();

    ApConfig get_config() const;
    void set_config(const ApConfig &cfg);

    // Find or upsert tag record on check-in; returns copy + whether tag was newly added
    bool upsert_from_checkin(const uint8_t mac[8], const struct oepl_avail_data_req &adr,
                             int8_t rssi, uint8_t lqi, uint32_t now_epoch, bool is_short,
                             TagRecord *out_copy);

    bool get_tag(const uint8_t mac[8], TagRecord *out_copy) const;
    uint32_t effective_pull_interval_sec(const TagRecord &t) const;
    int8_t effective_tag_tx_power_dbm(const TagRecord &t) const;
    bool update_tag_settings(const uint8_t mac[8], const std::string *alias,
                             const uint8_t *rotate, const uint8_t *lut,
                             const uint8_t *invert, const uint8_t *content_mode,
                             const uint32_t *pull_interval_sec = nullptr,
                             const int8_t *tx_power_dbm = nullptr);
    bool sync_tag_tx_power(const uint8_t mac[8], bool force = false);
    void sync_default_tag_tx_power();
    bool queue_pending_file(const uint8_t mac[8], uint64_t ver, const uint8_t md5[16],
                            uint32_t size, uint8_t datatype, uint8_t lut, uint16_t ttl_min,
                            const std::string &filepath, const std::string &mode_cfg_json);
    bool queue_pending_buffer(const uint8_t mac[8], uint64_t ver, const uint8_t md5[16],
                              uint8_t datatype, uint8_t lut, uint16_t ttl_min,
                              std::shared_ptr<const PsramBuffer> ram_data,
                              const std::string &mode_cfg_json);
    bool queue_pending_command(const uint8_t mac[8], uint8_t cmd_arg,
                               const uint8_t *extra, size_t extra_len);
    bool queue_pending_debug(const uint8_t mac[8], uint8_t opcode, uint64_t ver,
                             uint16_t ttl_min, uint16_t next_checkin_override,
                             const uint8_t *payload, size_t payload_len,
                             std::shared_ptr<const PsramBuffer> ram_data = nullptr,
                             const std::string &filepath = "",
                             uint64_t *assigned_ver_out = nullptr);
    uint32_t record_tag_return(const uint8_t mac[8], int8_t rssi, uint8_t lqi,
                               uint64_t data_ver, uint8_t data_type, uint8_t part_id,
                               const uint8_t *data, size_t len,
                               uint32_t now_epoch, uint32_t now_ms,
                               std::string *ws_json_out = nullptr);
    std::string build_debug_logs_json(const uint8_t *filter_mac, uint32_t since_id,
                                      size_t limit = 64) const;
    void clear_debug_logs(const uint8_t *filter_mac = nullptr);
    bool clear_pending(const uint8_t mac[8]);
    void record_block_served(const uint8_t mac[8], uint64_t ver, uint8_t block_id,
                             uint8_t parts_requested, uint8_t frames_sent);
    bool mark_xfer_complete(const uint8_t mac[8], uint64_t ver, uint32_t now_epoch);
    bool mark_xfer_timeout(const uint8_t mac[8], uint64_t ver);
    bool delete_tag(const uint8_t mac[8]);

    bool read_pending_block(const uint8_t mac[8], uint64_t ver, uint8_t block_id,
                            std::vector<uint8_t> *out_block) const;

    std::vector<TagRecord> snapshot_tags() const;
    std::vector<TagRecord> snapshot_pending_to_sync();
    void clear_radio_sync_flag(const uint8_t mac[8]);

    size_t tag_count() const;
    size_t pending_count() const;
    size_t psram_pending_bytes() const;

    // JSON helpers compatible with OpenEPaperLink Home Assistant integration
    std::string build_get_db_json(const uint8_t *filter_mac, size_t start_pos, size_t max_bytes = 5000) const;
    std::string build_ws_tag_json(const uint8_t mac[8]) const;
    std::string build_events_json(size_t max_items = 50) const;
    std::string build_ap_config_json(int ap_state, bool permit_join = false, uint32_t permit_join_remaining_s = 0) const;
    std::string build_sysinfo_json(const char *env_name, const char *version, const char *mac_str, uint8_t hw_type) const;

    std::string pending_filepath_for(const uint8_t mac[8]) const;
    std::string allocate_pending_filepath(const uint8_t mac[8]);

  private:
    bool queue_pending_common(const uint8_t mac[8], uint64_t ver, const uint8_t md5[16],
                              uint32_t size, uint8_t datatype, uint8_t lut, uint16_t ttl_min,
                              const std::string &filepath,
                              std::shared_ptr<const PsramBuffer> ram_data,
                              const std::string &mode_cfg_json);
    TagRecord *find_mut(const uint8_t mac[8]);
    const TagRecord *find_const(const uint8_t mac[8]) const;
    static void remove_file_quiet(const std::string &path);
    void schedule_delete_locked(std::string &path);
    std::string serialize_db_locked() const;
    std::string serialize_config_locked() const;
    std::string serialize_events_locked() const;
    uint32_t current_epoch_unlocked() const;
    std::string record_event_locked(const TagRecord &t, const std::string &kind,
                                    uint64_t ver, uint32_t size_bytes,
                                    uint8_t datatype, const std::string &detail);
    void emit_event_ws(const std::string &ws_json) const;

    mutable std::mutex mu_;
    mutable std::mutex io_mu_;
    std::string storage_dir_;
    ApConfig config_;
    std::vector<TagRecord> tags_;
    std::vector<TagEvent> events_;
    std::deque<TagReturnMsg> debug_logs_;
    std::vector<std::string> pending_deletes_;
    uint32_t next_event_id_{0};
    uint32_t next_debug_log_id_{0};
    std::atomic<uint32_t> file_seq_{0};
    bool db_dirty_{false};
    bool config_dirty_{false};
    std::function<uint32_t()> epoch_fn_;
    std::function<void(const std::string &ws_json)> on_event_json_;
};

}  // namespace oepl_ap
